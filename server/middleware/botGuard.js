import { TURNSTILE_SECRET_KEY } from '../config.js';
import { rateLimitIncr } from '../services/cache.js';

const botStats = {
  blockedRequests: 0,
  rateLimited: 0,
  honeypotTrips: 0,
  timingTrips: 0,
  badUserAgents: 0,
  recentEvents: [],
};

const BAD_UA_REGEX =
  /(sqlmap|nikto|acunetix|nmap|masscan|zgrab|dirbuster|gobuster|wpscan|hydra|medusa|nessus|openvas|scrapy)/i;

function recordBotEvent(type, req, reason) {
  botStats.blockedRequests += 1;
  if (type === 'rate_limit') botStats.rateLimited += 1;
  if (type === 'honeypot') botStats.honeypotTrips += 1;
  if (type === 'timing') botStats.timingTrips += 1;
  if (type === 'user_agent') botStats.badUserAgents += 1;

  botStats.recentEvents.unshift({
    type,
    ip: getClientIp(req),
    path: req.originalUrl || req.path,
    reason,
    at: new Date().toISOString(),
  });
  if (botStats.recentEvents.length > 20) botStats.recentEvents.length = 20;
}

export function getClientIp(req) {
  // X-Forwarded-For client khud bhej sakta hai; req.ip sirf trusted proxy ko maanta hai
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * Global bad-scanner & automated abuse guard.
 */
export function badBotUaGuard(req, res, next) {
  const ua = String(req.headers['user-agent'] || '');
  if (BAD_UA_REGEX.test(ua)) {
    recordBotEvent('user_agent', req, `Blocked scanner UA: ${ua.slice(0, 60)}`);
    return res.status(403).json({
      error: 'Request blocked by bot protection policy.',
      code: 'BOT_BLOCKED',
    });
  }
  next();
}

/**
 * Distributed sliding-window rate limiter (Redis-backed when connected, memory fallback).
 */
export function createRateLimiter({ name = 'api', max = 120, windowSec = 60 } = {}) {
  return async (req, res, next) => {
    try {
      const ip = getClientIp(req);
      const bucketKey = `rl:${name}:${ip}`;
      const count = await rateLimitIncr(bucketKey, windowSec);
      const remaining = Math.max(0, max - count);

      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', String(remaining));

      if (count > max) {
        recordBotEvent('rate_limit', req, `Exceeded ${max} req/${windowSec}s on ${name}`);
        res.setHeader('Retry-After', String(windowSec));
        return res.status(429).json({
          error: 'Bahut zyada requests aa gayi hain. Kripya thodi der baad dobara koshish karein.',
          code: 'RATE_LIMITED',
        });
      }
      next();
    } catch {
      next();
    }
  };
}

/**
 * Form bot protection: honeypot trap + inhuman submission timing + optional Turnstile check.
 */
export async function verifyHumanFormSubmission(req, res, next) {
  const body = req.body || {};

  // 1. Honeypot trap — real users never fill hidden fields
  if (body.website_url || body.company_fax || body.hp_field) {
    recordBotEvent('honeypot', req, 'Hidden honeypot field was populated');
    return res.status(403).json({
      error: 'Automated submission rejected.',
      code: 'BOT_HONEYPOT',
    });
  }

  // 2. Minimum form fill duration (optional client timestamp)
  if (body._formRenderedAt) {
    const renderedAt = Number(body._formRenderedAt);
    const elapsed = Date.now() - renderedAt;
    if (Number.isFinite(renderedAt) && elapsed >= 0 && elapsed < 350) {
      recordBotEvent('timing', req, `Form submitted in ${elapsed}ms`);
      return res.status(403).json({
        error: 'Submission was too fast. Please try again.',
        code: 'BOT_TIMING',
      });
    }
  }

  // 3. Optional Cloudflare Turnstile verification if configured in env
  if (TURNSTILE_SECRET_KEY) {
    const token = body.turnstileToken || body['cf-turnstile-response'];
    if (!token) {
      recordBotEvent('turnstile', req, 'Missing Turnstile verification token');
      return res.status(400).json({ error: 'Please complete the human verification challenge.' });
    }
    try {
      const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          secret: TURNSTILE_SECRET_KEY,
          response: String(token),
          remoteip: getClientIp(req),
        }),
      });
      const data = await verifyRes.json();
      if (!data.success) {
        recordBotEvent('turnstile', req, 'Turnstile token failed verification');
        return res.status(403).json({ error: 'Human verification failed.' });
      }
    } catch {
      return res.status(503).json({ error: 'Bot verification service temporarily unavailable.' });
    }
  }

  next();
}

export function getBotGuardStats() {
  return {
    ...botStats,
    turnstileEnabled: Boolean(TURNSTILE_SECRET_KEY),
    recentEvents: botStats.recentEvents.slice(0, 12),
  };
}
