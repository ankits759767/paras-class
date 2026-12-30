import crypto from 'node:crypto';
import path from 'node:path';
import bcrypt from 'bcrypt';
import { SESSION_SECRET } from '../config.js';

const BCRYPT_ROUNDS = 12;

/** bcrypt hash (salt hash ke andar hi hota hai). */
export function hashPassword(plainPassword) {
  return bcrypt.hashSync(String(plainPassword), BCRYPT_ROUNDS);
}

export const isLegacyHash = (storedHash) => !String(storedHash).startsWith('$2');

// Unknown email par bhi utna hi time lage, taaki email guess na ho sake
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_ROUNDS);

export async function verifyPassword(plainPassword, storedHash) {
  if (!storedHash) {
    await bcrypt.compare(String(plainPassword), DUMMY_HASH);
    return false;
  }
  if (!isLegacyHash(storedHash)) return bcrypt.compare(String(plainPassword), storedHash);
  // Purane scrypt hashes: login hone par bcrypt mein badal jaate hain
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const expected = Buffer.from(keyHex, 'hex');
  const actual = crypto.scryptSync(String(plainPassword), salt, expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

export function generateToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function signSessionCookie(token) {
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(token)
    .digest('base64url');
  return `${token}.${sig}`;
}

export function verifySignedSessionCookie(signedValue) {
  if (!signedValue || typeof signedValue !== 'string') return null;
  const idx = signedValue.lastIndexOf('.');
  if (idx <= 0) return null;
  const token = signedValue.slice(0, idx);
  const sig = signedValue.slice(idx + 1);
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(token)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length) return null;
  if (!crypto.timingSafeEqual(a, b)) return null;
  return token;
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Prevent path traversal when reading/writing uploaded note files.
 */
export function resolveSafeChildPath(baseDir, filename) {
  const base = path.resolve(baseDir);
  const target = path.resolve(base, path.basename(filename));
  if (!target.startsWith(base + path.sep)) {
    throw new Error('Unsafe file path rejected');
  }
  return target;
}

export function sanitizeHexColor(input, fallback = '#0F5132') {
  if (typeof input !== 'string') return fallback;
  const trimmed = input.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

export function sanitizeCsvCell(value) {
  const str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

export function escapePhoneForWa(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.length === 10 ? `91${digits}` : digits;
}

export function generateReceiptNo() {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `PC-${datePart}-${rand}`;
}
