import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import {
  PORT,
  IS_PROD,
  INSTANCE_ID,
  PUBLIC_DIR,
  TRUST_PROXY,
  DATA_DIR,
  RUN_WORKER,
} from './config.js';
import {
  initDatabase,
  db,
  queryContext,
  recordRequestQueryStats,
} from './db.js';
import { brotliCompression } from './middleware/compression.js';
import { badBotUaGuard, createRateLimiter } from './middleware/botGuard.js';
import { ensureCsrfCookie, csrfProtection } from './middleware/auth.js';
import { startBackgroundJobs } from './services/jobs.js';

import authRoutes from './routes/auth.js';
import dashboardRoutes from './routes/dashboard.js';
import studentsRoutes from './routes/students.js';
import staffRoutes from './routes/staff.js';
import attendanceRoutes from './routes/attendance.js';
import holidaysRoutes from './routes/holidays.js';
import notesRoutes from './routes/notes.js';
import feesRoutes from './routes/fees.js';
import settingsRoutes from './routes/settings.js';
import systemRoutes from './routes/system.js';
import upiRoutes from './routes/upi.js';
import paymentRoutes, { razorpayWebhook } from './routes/payments.js';
import { firebaseEnabled } from './services/firebaseAuth.js';

initDatabase();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', TRUST_PROXY);

// 1. Instance identification header for Load Balancer / horizontal scaling diagnostics
app.use((_req, res, next) => {
  res.setHeader('X-Instance-Id', INSTANCE_ID);
  next();
});

// 2. Real Brotli (br) + Gzip HTTP response compression
app.use(brotliCompression({ thresholdBytes: 400, brotliQuality: 4 }));

// 3. Hardened HTTP Security Headers (no loopholes!)
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
        frameSrc: ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://*.razorpay.com'],
        connectSrc: ["'self'", 'https://api.razorpay.com', 'https://lumberjack.razorpay.com'],
        manifestSrc: ["'self'"],
        workerSrc: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        upgradeInsecureRequests: IS_PROD ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' }, // bank/UPI popups
    hsts: IS_PROD ? { maxAge: 31536000, includeSubDomains: true } : false,
  })
);

// 4. Bot & vulnerability scanner UA guard
app.use(badBotUaGuard);

// Webhook ko raw body chahiye aur CSRF nahi (signature se verify hota hai)
app.post('/api/payments/webhook', express.raw({ type: 'application/json', limit: '100kb' }), razorpayWebhook);

// 5. Parsers with tight payload limits (prevents DoS large-body attacks)
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(cookieParser());

// 6. Health & Readiness probes for Nginx / Kubernetes / Load Balancer
app.get('/healthz', (_req, res) => {
  res.json({
    status: 'ok',
    instance: INSTANCE_ID,
    uptimeSec: Math.round(process.uptime()),
  });
});

app.get('/readyz', (_req, res) => {
  try {
    db.get('SELECT 1 AS ok');
    res.json({ status: 'ready', instance: INSTANCE_ID });
  } catch (err) {
    res.status(503).json({ status: 'not_ready', error: err.message });
  }
});

// Uploaded logo DATA_DIR mein hai, taaki saare replicas ko mile
app.get('/assets/custom-logo.webp', (_req, res, next) => {
  res.sendFile('custom-logo.webp', { root: DATA_DIR, dotfiles: 'allow' }, (err) => err && next());
});

// 7. Static files with smart caching (WebP/icons immutable-ish, SW no-cache)
app.use(
  express.static(PUBLIC_DIR, {
    etag: true,
    setHeaders(res, filePath) {
      if (filePath.endsWith('sw.js') || filePath.endsWith('manifest.webmanifest')) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      } else if (/\.(webp|png|jpg|jpeg|svg|woff2)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=604800');
      } else if (/\.(css|js)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=300');
      }
    },
  })
);

// 8. API Query Counter (proves ZERO N+1 queries live!), CSRF, Rate Limiting
const apiLimiter = createRateLimiter({ name: 'api-global', max: 240, windowSec: 60 });

app.use('/api', apiLimiter, ensureCsrfCookie, csrfProtection, (req, res, next) => {
  const start = performance.now();
  const ctx = { count: 0, samples: [] };
  const originalEnd = res.end.bind(res);
  res.end = (...args) => {
    const ms = performance.now() - start;
    if (!res.headersSent) {
      res.setHeader('X-Query-Count', String(ctx.count));
      res.setHeader('X-Response-Time', `${ms.toFixed(1)}ms`);
    }
    if (res.statusCode >= 400 && !(req.path === '/auth/me' && res.statusCode === 401)) {
      console.warn(`[API ${res.statusCode}] ${req.method} ${req.originalUrl} origin=${req.headers.origin || '-'} host=${req.headers.host} ua=${String(req.headers['user-agent'] || '').slice(0, 60)}`);
    }
    recordRequestQueryStats(req.path, req.method, ctx.count, ms);
    return originalEnd(...args);
  };
  queryContext.run(ctx, () => next());
});

// 9. Mount API Routes
app.use('/api/auth', authRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/students', studentsRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/holidays', holidaysRoutes);
app.use('/api/notes', notesRoutes);
app.use('/api/fees', feesRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/upi', upiRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/system', systemRoutes);

// 404 for unknown API routes
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// SPA fallback for client routes (Express 5 compatible)
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Global error handler — never leaks stack traces to clients!
app.use((err, _req, res, _next) => {
  console.error('[Server Error]', err?.message || err);
  res.status(err?.status || 500).json({
    error: IS_PROD ? 'Something went wrong. Please try again.' : err?.message || 'Server error',
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  🚀 Paras Coaching Platform ready on http://localhost:${PORT}`);
  console.log(`  🏷  Instance ID: ${INSTANCE_ID}`);
  console.log(`  🛡  Security: ${firebaseEnabled ? 'Firebase Auth' : 'bcrypt'} + Signed HttpOnly Cookies + CSRF + Bot Guard + RBAC`);
  console.log(`  ⚡ Perf: Brotli (br) + Redis/L1 Cache + WebP + Anti-N+1 SQL Telemetry\n`);
  if (RUN_WORKER) startBackgroundJobs();
});
