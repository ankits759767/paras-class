import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export const PORT = Number(process.env.PORT || 3000);
export const NODE_ENV = process.env.NODE_ENV || 'development';
export const IS_PROD = NODE_ENV === 'production';

// Unique instance identifier for horizontal scaling / load-balancer visibility
export const INSTANCE_ID =
  process.env.INSTANCE_ID || `${os.hostname()}-${process.pid}`;

// Secret used for HMAC signing cookies/tokens (override via env in production)
const ephemeralSecret = crypto.randomBytes(32).toString('hex');
export const SESSION_SECRET = process.env.SESSION_SECRET || ephemeralSecret;
export const USING_EPHEMERAL_SECRET = !process.env.SESSION_SECRET;

export const SESSION_COOKIE_NAME = 'paras_sid';
export const CSRF_COOKIE_NAME = 'paras_csrf';
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export const REDIS_URL = process.env.REDIS_URL || '';
export const TURNSTILE_SECRET_KEY = process.env.TURNSTILE_SECRET_KEY || '';
export const NOTIFIER_WEBHOOK_URL = process.env.NOTIFIER_WEBHOOK_URL || '';
export const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || '';
export const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
export const RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || '';
export const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || '';
export const FIREBASE_SERVICE_ACCOUNT_PATH = process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '';
// Server ke aage kitne reverse proxy hain (nginx / Render = 1, seedha = 0)
export const TRUST_PROXY = Number(process.env.TRUST_PROXY || 0);

export const ROOT_DIR = path.resolve(process.cwd());
export const DATA_DIR = process.env.DATA_DIR || path.join(ROOT_DIR, 'data');
export const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'paras-coaching.db');
export const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(ROOT_DIR, 'uploads', 'notes');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

export const BACKUP_DIR = process.env.BACKUP_DIR || path.join(ROOT_DIR, 'backups');
export const BACKUP_KEEP = Math.max(1, Number(process.env.BACKUP_KEEP) || 14);
export const RUN_WORKER = process.env.RUN_WORKER !== 'false';
if (IS_PROD && (SESSION_SECRET.length < 32 || /change-this|replace-with/.test(SESSION_SECRET))) {
  throw new Error('Production mein SESSION_SECRET kam se kam 32 random characters ka set karein.');
}

export const CLASSES = [6, 7, 8, 9, 10, 11, 12];
export const SUBJECTS = [
  'Mathematics',
  'Science',
  'Physics',
  'Chemistry',
  'Biology',
  'English',
  'Social Science',
  'Hindi',
  'Computer Science',
];

export const DEFAULT_CLASS_FEES = {
  6: 1200,
  7: 1300,
  8: 1400,
  9: 1700,
  10: 1900,
  11: 2400,
  12: 2600,
};

export function getCookieOptions({ httpOnly = true, maxAge = SESSION_TTL_MS } = {}, req = null) {
  const isHttps =
    IS_PROD ||
    Boolean(req?.secure) ||
    req?.headers?.['x-forwarded-proto'] === 'https';

  return {
    httpOnly,
    sameSite: 'lax',
    secure: isHttps,
    path: '/',
    maxAge,
  };
}

export function getCurrentMonthKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function getTodayDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addMonths(monthKey, delta) {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthLabel(monthKey) {
  if (!monthKey || !/^\d{4}-\d{2}$/.test(monthKey)) return 'Unpaid';
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-IN', {
    month: 'short',
    year: 'numeric',
  });
}
