import os from 'node:os';
import { Router } from 'express';
import { INSTANCE_ID, NODE_ENV, USING_EPHEMERAL_SECRET } from '../config.js';
import { db, getDbMetrics } from '../db.js';
import { requireAuth, requireRole, logAudit } from '../middleware/auth.js';
import { getCacheStats, cacheFlushAll } from '../services/cache.js';
import { queueStats } from '../services/queue.js';
import { getBotGuardStats } from '../middleware/botGuard.js';
import { getAllCircuitBreakers, getCircuitBreaker } from '../utils/circuitBreaker.js';

const router = Router();

// Admin-only full observability: Redis Cache, Circuit Breakers, Anti-N+1 DB telemetry, Bot Guard, Audit logs
router.get('/telemetry', requireAuth, requireRole('admin'), (req, res) => {
  const mem = process.memoryUsage();
  const auditLogs = db.all(
    `SELECT a.id, a.action, a.entity, a.detail, a.ip_address, a.created_at, u.full_name AS actor
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.user_id
     ORDER BY a.id DESC LIMIT 18`
  );

  res.json({
    instance: {
      id: INSTANCE_ID,
      pid: process.pid,
      hostname: os.hostname(),
      nodeVersion: process.version,
      env: NODE_ENV,
      uptimeSec: Math.round(process.uptime()),
      rssMb: Number((mem.rss / 1024 / 1024).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / 1024 / 1024).toFixed(1)),
      ephemeralSecretWarning: USING_EPHEMERAL_SECRET,
    },
    cache: getCacheStats(),
    circuitBreakers: getAllCircuitBreakers(),
    database: getDbMetrics(),
    botGuard: getBotGuardStats(),
    queue: queueStats(),
    auditLogs,
    securityPosture: {
      brotliCompression: true,
      secureCookies: true,
      csrfProtection: true,
      bcryptPasswordHashing: true,
      rbacEnforced: true,
      parameterizedSql: true,
      webpPipeline: true,
      loadBalancerConfig: 'nginx.conf + docker-compose.yml',
      horizontalScalingReady: true,
    },
  });
});

router.post('/cache/flush', requireAuth, requireRole('admin'), async (req, res) => {
  await cacheFlushAll();
  logAudit(req, 'CACHE_FLUSH', 'cache', 'Cleared L1/Redis cache');
  res.json({ ok: true });
});

router.post('/breakers/:name/:action', requireAuth, requireRole('admin'), (req, res) => {
  const { name, action } = req.params;
  const breaker = getCircuitBreaker(name);
  if (!breaker) return res.status(404).json({ error: 'Circuit breaker not found.' });

  if (action === 'trip') {
    breaker.trip('Simulated fault from Admin Health panel');
    logAudit(req, 'BREAKER_TRIP', 'circuit_breaker', `Tripped ${name}`);
  } else if (action === 'reset') {
    breaker.reset();
    logAudit(req, 'BREAKER_RESET', 'circuit_breaker', `Reset ${name}`);
  } else {
    return res.status(400).json({ error: 'Action must be "trip" or "reset".' });
  }

  res.json({ ok: true, breaker: breaker.snapshot() });
});

export default router;
