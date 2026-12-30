import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { verifyPassword, hashPassword, isLegacyHash } from '../utils/security.js';
import { email as emailSchema } from '../utils/validators.js';
import { IS_PROD } from '../config.js';
import { rateLimitIncr, rateLimitReset } from '../services/cache.js';
import { firebaseEnabled, firebaseSignIn } from '../services/firebaseAuth.js';
import {
  createSession,
  destroySession,
  requireAuth,
  sanitizeUser,
  ensureCsrfCookie,
  logAudit,
} from '../middleware/auth.js';
import {
  createRateLimiter,
  getClientIp,
  verifyHumanFormSubmission,
} from '../middleware/botGuard.js';

const router = Router();

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(4).max(128),
});

// 1) Har IP se total login requests
const loginLimiter = createRateLimiter({ name: 'auth-login', max: 10, windowSec: 60 });

// 2) Galat password ki limit: 15 minute mein
const FAIL_WINDOW_SEC = 15 * 60;
const MAX_PER_ACCOUNT_IP = 5;
const MAX_PER_ACCOUNT = 20;
const DEMO_PASSWORDS = new Set(['Admin@123', 'Staff@123', 'Student@123']);

router.get('/csrf', ensureCsrfCookie, (req, res) => {
  res.json({ csrfToken: req.csrfToken });
});

router.post('/login', loginLimiter, verifyHumanFormSubmission, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please enter a valid email and password.' });
  }
  const { email, password } = parsed.data;

  const ipKey = `rl:fail:${email}:${getClientIp(req)}`;
  const accountKey = `rl:fail:${email}`;
  // Pehle count, phir check: ek saath bheji requests bhi limit paar na karein
  const ipTries = await rateLimitIncr(ipKey, FAIL_WINDOW_SEC);
  const accountTries = ipTries <= MAX_PER_ACCOUNT_IP ? await rateLimitIncr(accountKey, FAIL_WINDOW_SEC) : 0;
  if (ipTries > MAX_PER_ACCOUNT_IP || accountTries > MAX_PER_ACCOUNT) {
    res.setHeader('Retry-After', String(FAIL_WINDOW_SEC));
    return res.status(429).json({ error: 'Bahut zyada galat koshish. 15 minute baad try karein.', code: 'RATE_LIMITED' });
  }

  const user = db.get(`SELECT * FROM users WHERE email = ? AND is_active = 1`, email);

  let valid = false;
  try {
    if (firebaseEnabled) {
      const uid = await firebaseSignIn(email, password);
      // uid bhi match hona chahiye, sirf email nahi
      valid = Boolean(uid && user && user.firebase_uid === uid);
    } else {
      valid = (await verifyPassword(password, user?.password_hash)) && Boolean(user);
    }
  } catch (err) {
    console.error('[Auth]', err.message);
    return res.status(503).json({ error: 'Login service abhi available nahi hai.' });
  }

  if (!valid) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  await rateLimitReset(ipKey);
  await rateLimitReset(accountKey);

  if (IS_PROD && DEMO_PASSWORDS.has(password)) {
    return res.status(403).json({ error: 'Demo password live site par band hai. Admin se naya password set karwayein.' });
  }
  if (!firebaseEnabled && isLegacyHash(user.password_hash)) {
    db.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(password), user.id);
  }

  const csrfToken = createSession(req, res, user.id);
  req.user = sanitizeUser(user);
  logAudit(req, 'LOGIN', 'auth', `Signed in as ${user.role}`);

  return res.json({
    user: req.user,
    csrfToken,
  });
});

router.post('/logout', (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, ensureCsrfCookie, (req, res) => {
  res.json({
    user: req.user,
    csrfToken: req.csrfToken,
  });
});

export default router;
