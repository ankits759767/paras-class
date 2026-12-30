// UPI QR payment: student scan karke pay karta hai aur UTR bhejta hai.
// Paise aaye ya nahi, ye ADMIN bank/UPI app mein dekhkar approve karta hai.
import { Router } from 'express';
import { z } from 'zod';
import QRCode from 'qrcode';
import { db } from '../db.js';
import { requireAuth, requireRole, logAudit } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/botGuard.js';
import { idempotent } from '../middleware/idempotency.js';
import { generateReceiptNo } from '../utils/security.js';
import { writeFeePayment, invalidateFeeCaches } from '../services/feeLedger.js';

const router = Router();
const limiter = createRateLimiter({ name: 'upi', max: 20, windowSec: 60 });

const months = z.number().int().min(1).max(12);
const claimSchema = z.strictObject({
  monthsCount: months,
  utr: z.string().trim().regex(/^\d{12}$/, 'UTR / UPI Ref No 12 digit ka hota hai.'),
});

export function getUpiSettings() {
  const rows = db.all(`SELECT key, value FROM settings WHERE key IN ('upi_id','institute_name')`);
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { upiId: map.upi_id || '', payee: map.institute_name || 'Paras Coaching' };
}

router.get('/qr', requireAuth, requireRole('student'), limiter, async (req, res) => {
  const parsed = months.safeParse(Number(req.query.months));
  if (!parsed.success) return res.status(400).json({ error: 'Months 1 se 12 ke beech hone chahiye.' });
  const { upiId, payee } = getUpiSettings();
  if (!upiId) return res.status(503).json({ error: 'UPI payment abhi set up nahi hai.' });

  const amount = req.user.monthlyFee * parsed.data;
  if (amount <= 0) return res.status(400).json({ error: 'Aapki fees set nahi hai.' });
  const query = [
    ['pa', upiId],
    ['pn', payee],
    ['am', amount.toFixed(2)],
    ['cu', 'INR'],
    ['tn', `Fees ${req.user.rollNo || req.user.id}`],
  ].map(([k, v]) => `${k}=${encodeURIComponent(v).replace(/%40/g, '@')}`).join('&');
  const uri = `upi://pay?${query}`;
  res.json({ upiId, payee, amount, uri, qr: await QRCode.toDataURL(uri, { width: 240, margin: 2 }) });
});

router.post('/claims', requireAuth, requireRole('student'), limiter, idempotent, (req, res) => {
  const parsed = claimSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  if (!getUpiSettings().upiId) return res.status(503).json({ error: 'UPI payment abhi set up nahi hai.' });
  const { monthsCount, utr } = parsed.data;
  const amount = req.user.monthlyFee * monthsCount;
  if (amount <= 0) return res.status(400).json({ error: 'Aapki fees set nahi hai.' });

  try {
    db.run('INSERT INTO upi_claims (student_id, amount, months_count, utr) VALUES (?, ?, ?, ?)',
      req.user.id, amount, monthsCount, utr);
  } catch (err) {
    if (!/UNIQUE/.test(err.message)) throw err;
    return res.status(409).json({ error: 'Ye UTR pehle bheja ja chuka hai, ya aapki ek payment pehle se pending hai.' });
  }
  logAudit(req, 'UPI_CLAIM', 'upi_claims', `UTR ${utr}: ₹${amount}`);
  res.status(201).json({ ok: true });
});

router.get('/claims', requireAuth, requireRole('admin'), (_req, res) => {
  const claims = db.all(
    `SELECT c.id, c.amount, c.months_count, c.utr, c.created_at, u.full_name, u.class_grade, u.roll_no
     FROM upi_claims c INNER JOIN users u ON u.id = c.student_id
     WHERE c.status = 'pending' ORDER BY c.id ASC`
  );
  res.json({ claims });
});

router.post('/claims/:id/:action', requireAuth, requireRole('admin'), async (req, res) => {
  const id = Number(req.params.id);
  const { action } = req.params;
  if (!Number.isInteger(id) || !['approve', 'reject'].includes(action)) {
    return res.status(400).json({ error: 'Invalid request.' });
  }

  // Status check aur receipt ek hi transaction mein: do baar approve = ek hi receipt
  const outcome = db.transaction(() => {
    const claim = db.get(`SELECT * FROM upi_claims WHERE id = ? AND status = 'pending'`, id);
    if (!claim) return null;
    let receiptNo = null;
    if (action === 'approve') {
      receiptNo = generateReceiptNo();
      writeFeePayment({
        studentId: claim.student_id,
        receiptNo,
        amount: claim.amount,
        monthsCount: claim.months_count,
        mode: 'upi',
        referenceId: claim.utr,
        recordedBy: req.user.id,
      });
    }
    db.run('UPDATE upi_claims SET status = ?, receipt_no = ?, reviewed_by = ? WHERE id = ?',
      action === 'approve' ? 'approved' : 'rejected', receiptNo, req.user.id, id);
    return { receiptNo };
  });
  if (!outcome) return res.status(409).json({ error: 'Ye payment pehle hi review ho chuki hai.' });

  await invalidateFeeCaches();
  logAudit(req, `UPI_${action.toUpperCase()}`, 'upi_claims', `Claim #${id}`);
  res.json({ ok: true, ...outcome });
});

export default router;
