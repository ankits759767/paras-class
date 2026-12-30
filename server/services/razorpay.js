import crypto from 'node:crypto';
import { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET } from '../config.js';
import { paymentBreaker } from './payments.js';
import { safeEqual } from '../utils/security.js';

export const onlinePaymentsEnabled = Boolean(RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET);

async function razorpayApi(path, body) {
  const { ok, status, data } = await paymentBreaker.execute(async () => {
    const res = await fetch(`https://api.razorpay.com/v1${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Basic ${Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString('base64')}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(3500),
    });
    // Sirf gateway ki kharabi (5xx/429) breaker ko kholti hai, galat request nahi
    if (res.status >= 500 || res.status === 429) throw new Error(`Razorpay HTTP ${res.status}`);
    return { ok: res.ok, status: res.status, data: await res.json() };
  });
  if (!ok) throw new Error(data?.error?.description || `Razorpay error ${status}`);
  return data;
}

export const createOrder = ({ amountPaise, receipt, notes }) =>
  razorpayApi('/orders', { amount: amountPaise, currency: 'INR', receipt, notes });
export const fetchPayment = (id) => razorpayApi(`/payments/${encodeURIComponent(id)}`);
export const capturePayment = (id, amountPaise) =>
  razorpayApi(`/payments/${encodeURIComponent(id)}/capture`, { amount: amountPaise, currency: 'INR' });

const hmacHex = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

export function isValidCheckoutSignature(orderId, paymentId, signature) {
  return safeEqual(hmacHex(RAZORPAY_KEY_SECRET, `${orderId}|${paymentId}`), signature);
}

export function isValidWebhookSignature(rawBody, signature) {
  if (!RAZORPAY_WEBHOOK_SECRET) return false;
  return safeEqual(hmacHex(RAZORPAY_WEBHOOK_SECRET, rawBody), signature);
}
