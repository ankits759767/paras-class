import { Router } from 'express';
import { z } from 'zod';
import { RAZORPAY_KEY_ID } from '../config.js';
import { db } from '../db.js';
import { requireAuth, requireRole, logAudit } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/botGuard.js';
import { idempotent } from '../middleware/idempotency.js';
import { generateReceiptNo } from '../utils/security.js';
import { writeFeePayment, invalidateFeeCaches } from '../services/feeLedger.js';
import * as razorpay from '../services/razorpay.js';

const router = Router();
const limiter = createRateLimiter({ name: 'payments', max: 20, windowSec: 60 });

const orderSchema = z.strictObject({ monthsCount: z.number().int().min(1).max(12) });
const verifySchema = z.object({
  razorpay_order_id: z.string().regex(/^order_[A-Za-z0-9]+$/).max(64),
  razorpay_payment_id: z.string().regex(/^pay_[A-Za-z0-9]+$/).max(64),
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/),
});

/**
 * Razorpay se confirm karke receipt banata hai. Browser verify aur webhook dono isi ko
 * call karte hain; ek order se sirf EK receipt banti hai.
 */
async function settleOrder(orderId, paymentId) {
  const order = db.get('SELECT * FROM payment_orders WHERE order_id = ?', orderId);
  if (!order) return null;

  if (order.status !== 'paid') {
    let payment = await razorpay.fetchPayment(paymentId);
    if (payment.order_id !== orderId || payment.amount !== order.amount * 100 || payment.currency !== 'INR') {
      throw Object.assign(new Error('Payment does not match the order.'), { status: 400 });
    }
    if (payment.status === 'authorized') {
      payment = await razorpay.capturePayment(paymentId, order.amount * 100);
    }
    if (payment.status !== 'captured') {
      throw Object.assign(new Error('Payment is not completed yet.'), { status: 409 });
    }

    db.transaction(() => {
      // Transaction ke andar dobara check: verify + webhook saath aa sakte hain
      const fresh = db.get('SELECT status FROM payment_orders WHERE order_id = ?', orderId);
      if (fresh.status === 'paid') return;
      const receiptNo = generateReceiptNo();
      writeFeePayment({
        studentId: order.student_id,
        receiptNo,
        amount: order.amount,
        monthsCount: order.months_count,
        mode: 'razorpay',
        referenceId: paymentId,
        recordedBy: null,
      });
      db.run(
        `UPDATE payment_orders SET status = 'paid', payment_id = ?, receipt_no = ? WHERE order_id = ?`,
        paymentId, receiptNo, orderId
      );
    });
    await invalidateFeeCaches();
  }

  return db.get('SELECT receipt_no, amount FROM payment_orders WHERE order_id = ?', orderId);
}

// Student apni fees ka order banata hai. Amount HAMESHA server tay karta hai.
router.post('/order', requireAuth, requireRole('student'), limiter, idempotent, async (req, res) => {
  if (!razorpay.onlinePaymentsEnabled) {
    return res.status(503).json({ error: 'Online payment abhi set up nahi hai.' });
  }
  const parsed = orderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Months 1 se 12 ke beech hone chahiye.' });

  const { monthsCount } = parsed.data;
  const amount = req.user.monthlyFee * monthsCount;
  if (amount <= 0) return res.status(400).json({ error: 'Aapki fees set nahi hai. Office se sampark karein.' });

  let order;
  try {
    order = await razorpay.createOrder({
      amountPaise: amount * 100,
      receipt: generateReceiptNo(),
      notes: { studentId: String(req.user.id), months: String(monthsCount) },
    });
  } catch (err) {
    console.error('[Payments] order failed:', err.message);
    return res.status(502).json({ error: 'Payment gateway se connect nahi ho paya. Dobara koshish karein.' });
  }

  db.run(
    'INSERT INTO payment_orders (order_id, student_id, amount, months_count) VALUES (?, ?, ?, ?)',
    order.id, req.user.id, amount, monthsCount
  );
  res.status(201).json({
    keyId: RAZORPAY_KEY_ID,
    orderId: order.id,
    amountPaise: amount * 100,
    name: req.user.fullName,
    email: req.user.email,
    phone: req.user.parentPhone || req.user.phone,
  });
});

router.post('/verify', requireAuth, requireRole('student'), limiter, async (req, res) => {
  const parsed = verifySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid payment details.' });
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: sig } = parsed.data;

  const own = db.get('SELECT 1 AS ok FROM payment_orders WHERE order_id = ? AND student_id = ?', orderId, req.user.id);
  if (!own) return res.status(404).json({ error: 'Order not found.' });
  if (!razorpay.isValidCheckoutSignature(orderId, paymentId, sig)) {
    return res.status(400).json({ error: 'Payment signature verification failed.' });
  }

  try {
    const result = await settleOrder(orderId, paymentId);
    logAudit(req, 'ONLINE_FEE_PAYMENT', 'fee_payments', `${result.receipt_no}: ₹${result.amount}`);
    res.json({ ok: true, receiptNo: result.receipt_no, amount: result.amount });
  } catch (err) {
    console.error('[Payments] verify failed:', err.message);
    res.status(err.status || 502).json({
      error: 'Payment confirm nahi ho paya. Paise kat gaye hon to dobara pay na karein, office se sampark karein.',
    });
  }
});

/** Razorpay server-to-server webhook (browser band ho jaye tab bhi receipt bane). */
export async function razorpayWebhook(req, res) {
  const signature = String(req.headers['x-razorpay-signature'] || '');
  if (!Buffer.isBuffer(req.body) || !razorpay.isValidWebhookSignature(req.body, signature)) {
    return res.status(400).json({ error: 'Invalid signature.' });
  }
  try {
    const event = JSON.parse(req.body.toString('utf8'));
    const payment = event?.payload?.payment?.entity;
    if (['payment.captured', 'order.paid'].includes(event.event) && payment?.order_id) {
      await settleOrder(payment.order_id, payment.id);
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[Payments] webhook failed:', err.message);
    res.status(500).json({ error: 'Retry later.' }); // Razorpay dobara bhejega
  }
}

export default router;
