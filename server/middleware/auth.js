import {
  SESSION_COOKIE_NAME,
  CSRF_COOKIE_NAME,
  SESSION_TTL_MS,
  getCookieOptions,
} from '../config.js';
import { db } from '../db.js';
import {
  generateToken,
  hashToken,
  signSessionCookie,
  verifySignedSessionCookie,
  safeEqual,
} from '../utils/security.js';
import { getClientIp } from './botGuard.js';

export function ensureCsrfCookie(req, res, next) {
  let csrf = req.cookies?.[CSRF_COOKIE_NAME];
  if (!csrf || csrf.length < 16) {
    csrf = generateToken(24);
    res.cookie(
      CSRF_COOKIE_NAME,
      csrf,
      getCookieOptions({ httpOnly: false, maxAge: SESSION_TTL_MS }, req)
    );
  }
  req.csrfToken = csrf;
  next();
}

/**
 * Double-submit CSRF protection for all mutating API endpoints (except initial login).
 */
export function csrfProtection(req, res, next) {
  const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
  if (safeMethods.has(req.method)) return next();

  // Enforce Origin match if present
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      const isSameHost = originHost === host;
      const isLoopbackPair =
        /^((localhost|127\.0\.0\.1)(:\d+)?)$/.test(originHost) &&
        /^((localhost|127\.0\.0\.1)(:\d+)?)$/.test(host) &&
        originHost.split(':')[1] === host.split(':')[1];
      if (!isSameHost && !isLoopbackPair) {
        console.warn('[CSRF] Origin mismatch:', { originHost, host, path: req.originalUrl });
        return res.status(403).json({
          error: 'Cross-origin request blocked (CSRF protection).',
          code: 'CSRF_ORIGIN_MISMATCH',
        });
      }
    } catch {
      return res.status(403).json({ error: 'Invalid Origin header.' });
    }
  }

  // Allow initial unauthenticated login POST without pre-existing CSRF token
  if (req.path === '/auth/login' && !req.cookies?.[SESSION_COOKIE_NAME]) {
    return next();
  }

  // Double-submit token check for authenticated cookie-based mutations
  const cookieToken = req.cookies?.[CSRF_COOKIE_NAME];
  const headerToken = req.headers['x-csrf-token'];
  if (cookieToken && headerToken && safeEqual(String(cookieToken), String(headerToken))) {
    return next();
  }

  // Reject if user holds an active session cookie without valid CSRF token
  if (req.cookies?.[SESSION_COOKIE_NAME]) {
    console.warn('[CSRF] Missing/invalid CSRF token on:', req.originalUrl);
    return res.status(403).json({
      error: 'Missing or invalid CSRF security token. Please refresh the page.',
      code: 'CSRF_INVALID',
    });
  }

  next();
}

export function createSession(req, res, userId) {
  const rawToken = generateToken(32);
  const tokenHash = hashToken(rawToken);
  const expiresAt = Date.now() + SESSION_TTL_MS;

  db.run(
    `INSERT INTO sessions (user_id, token_hash, ip_address, user_agent, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    userId,
    tokenHash,
    getClientIp(req),
    String(req.headers['user-agent'] || '').slice(0, 200),
    expiresAt
  );

  const signed = signSessionCookie(rawToken);
  res.cookie(SESSION_COOKIE_NAME, signed, getCookieOptions({ httpOnly: true }, req));

  const csrf = generateToken(24);
  res.cookie(
    CSRF_COOKIE_NAME,
    csrf,
    getCookieOptions({ httpOnly: false, maxAge: SESSION_TTL_MS }, req)
  );
  return csrf;
}

export function destroySession(req, res) {
  const rawCookie = req.cookies?.[SESSION_COOKIE_NAME];
  const rawToken = verifySignedSessionCookie(rawCookie);
  if (rawToken) {
    db.run('DELETE FROM sessions WHERE token_hash = ?', hashToken(rawToken));
  }
  res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
}

export function sanitizeUser(user) {
  if (!user) return null;
  let assignedClasses = [];
  try {
    assignedClasses = JSON.parse(user.assigned_classes || '[]');
  } catch {
    assignedClasses = [];
  }
  return {
    id: user.id,
    fullName: user.full_name,
    email: user.email,
    role: user.role,
    phone: user.phone || '',
    classGrade: user.class_grade,
    assignedClasses,
    subjectSpecialty: user.subject_specialty || '',
    rollNo: user.roll_no || '',
    parentName: user.parent_name || '',
    parentPhone: user.parent_phone || '',
    monthlyFee: user.monthly_fee || 0,
    paidUntil: user.paid_until || '',
    isActive: Boolean(user.is_active),
    createdAt: user.created_at,
  };
}

export function requireAuth(req, res, next) {
  const rawCookie = req.cookies?.[SESSION_COOKIE_NAME];
  const rawToken = verifySignedSessionCookie(rawCookie);
  if (!rawToken) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }

  const row = db.get(
    `SELECT s.id AS session_id, s.expires_at,
            u.id, u.full_name, u.email, u.role, u.phone, u.class_grade,
            u.assigned_classes, u.subject_specialty, u.roll_no,
            u.parent_name, u.parent_phone, u.monthly_fee, u.paid_until,
            u.is_active, u.created_at
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND u.is_active = 1`,
    hashToken(rawToken)
  );

  if (!row || row.expires_at < Date.now()) {
    if (row) db.run('DELETE FROM sessions WHERE id = ?', row.session_id);
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  }

  req.user = sanitizeUser(row);
  req.sessionId = row.session_id;
  next();
}

export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Access denied. Only ${allowedRoles.join(' / ')} can perform this action.`,
        code: 'RBAC_FORBIDDEN',
      });
    }
    next();
  };
}

export function canAccessClass(user, classGrade) {
  const grade = Number(classGrade);
  if (user.role === 'admin') return true;
  if (user.role === 'staff') {
    return Array.isArray(user.assignedClasses) && user.assignedClasses.includes(grade);
  }
  if (user.role === 'student') {
    return user.classGrade === grade;
  }
  return false;
}

export function logAudit(req, action, entity, detail = '') {
  try {
    db.run(
      `INSERT INTO audit_logs (user_id, action, entity, detail, ip_address)
       VALUES (?, ?, ?, ?, ?)`,
      req.user?.id || null,
      action,
      entity,
      String(detail).slice(0, 300),
      getClientIp(req)
    );
  } catch {
    // Non-fatal
  }
}
