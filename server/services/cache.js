import Redis from 'ioredis';
import { REDIS_URL } from '../config.js';
import { CircuitBreaker } from '../utils/circuitBreaker.js';

const MAX_MEMORY_ENTRIES = 500;

/**
 * Dual-tier cache:
 * - L2: Real Redis server (via ioredis) when REDIS_URL is reachable
 * - L1: Bounded in-memory LRU+TTL fallback so the app works reliably even without Redis
 * Every Redis operation is protected by the `redis-cache` Circuit Breaker.
 */
const redisBreaker = new CircuitBreaker({
  name: 'redis-cache',
  failureThreshold: 3,
  successThreshold: 1,
  resetTimeoutMs: 20000,
  callTimeoutMs: 1200,
});

const memoryStore = new Map(); // key -> { value, expiresAt }
const rateBuckets = new Map(); // key -> { count, expiresAt }

let redisClient = null;
let redisReady = false;

const metrics = {
  hits: 0,
  misses: 0,
  sets: 0,
  invalidations: 0,
  redisHits: 0,
  memoryHits: 0,
  redisErrors: 0,
};

if (REDIS_URL) {
  redisClient = new Redis(REDIS_URL, {
    maxRetriesPerRequest: 1,
    enableReadyCheck: true,
    connectTimeout: 2000,
    lazyConnect: false,
    retryStrategy: (times) => Math.min(times * 1000, 15000),
  });

  redisClient.on('ready', () => {
    redisReady = true;
    redisBreaker.reset();
    console.log('[Cache] Connected to Redis:', REDIS_URL.replace(/:[^:@]+@/, ':***@'));
  });

  redisClient.on('error', (err) => {
    redisReady = false;
    metrics.redisErrors += 1;
    // Keep logs quiet after first few errors
    if (metrics.redisErrors <= 2) {
      console.warn('[Cache] Redis unavailable, falling back to L1 memory cache:', err.message);
    }
  });

  redisClient.on('close', () => {
    redisReady = false;
  });
}

function pruneMemory() {
  const now = Date.now();
  for (const [k, entry] of memoryStore) {
    if (entry.expiresAt <= now) memoryStore.delete(k);
  }
  while (memoryStore.size > MAX_MEMORY_ENTRIES) {
    const oldestKey = memoryStore.keys().next().value;
    memoryStore.delete(oldestKey);
  }
}

function memoryGet(key) {
  const entry = memoryStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memoryStore.delete(key);
    return null;
  }
  // Refresh LRU position
  memoryStore.delete(key);
  memoryStore.set(key, entry);
  return entry.value;
}

function memorySet(key, value, ttlSec) {
  if (memoryStore.size >= MAX_MEMORY_ENTRIES) pruneMemory();
  memoryStore.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
}

export async function cacheGet(key) {
  if (redisClient && redisReady) {
    const fromRedis = await redisBreaker.execute(
      async () => {
        const raw = await redisClient.get(key);
        return raw ? JSON.parse(raw) : null;
      },
      () => null
    );
    if (fromRedis !== null) {
      metrics.hits += 1;
      metrics.redisHits += 1;
      return { value: fromRedis, backend: 'redis' };
    }
    // Redis chalu hai to wahi sach hai: replica ki purani memory copy na dein
    metrics.misses += 1;
    return null;
  }

  const fromMem = memoryGet(key);
  if (fromMem !== null) {
    metrics.hits += 1;
    metrics.memoryHits += 1;
    return { value: fromMem, backend: 'memory' };
  }

  metrics.misses += 1;
  return null;
}

export async function cacheSet(key, value, ttlSec = 45) {
  metrics.sets += 1;
  memorySet(key, value, ttlSec);

  if (redisClient && redisReady) {
    await redisBreaker.execute(
      async () => {
        await redisClient.set(key, JSON.stringify(value), 'EX', ttlSec);
        return true;
      },
      () => false
    );
  }
}

export async function cacheInvalidatePrefix(prefix) {
  metrics.invalidations += 1;
  for (const key of memoryStore.keys()) {
    if (key.startsWith(prefix)) memoryStore.delete(key);
  }

  if (redisClient && redisReady) {
    await redisBreaker.execute(
      async () => {
        let cursor = '0';
        do {
          const [nextCursor, keys] = await redisClient.scan(
            cursor,
            'MATCH',
            `${prefix}*`,
            'COUNT',
            100
          );
          cursor = nextCursor;
          if (keys.length > 0) await redisClient.del(...keys);
        } while (cursor !== '0');
        return true;
      },
      () => false
    );
  }
}

export async function cacheFlushAll() {
  metrics.invalidations += 1;
  memoryStore.clear();
  if (redisClient && redisReady) {
    await redisBreaker.execute(
      async () => {
        await redisClient.flushdb();
        return true;
      },
      () => false
    );
  }
}

export async function cacheGetOrSet(key, ttlSec, loader, res = null) {
  const hit = await cacheGet(key);
  if (hit) {
    if (res) {
      res.setHeader('X-Cache', 'HIT');
      res.setHeader('X-Cache-Backend', hit.backend);
    }
    return hit.value;
  }

  const data = await loader();
  await cacheSet(key, data, ttlSec);
  if (res) {
    res.setHeader('X-Cache', 'MISS');
    res.setHeader('X-Cache-Backend', redisReady ? 'redis+memory' : 'memory');
  }
  return data;
}

/**
 * Distributed-ready rate limit counter (Redis INCR+EXPIRE when available, memory fallback).
 */
export async function rateLimitIncr(bucketKey, windowSec) {
  if (redisClient && redisReady) {
    const count = await redisBreaker.execute(
      async () => {
        const val = await redisClient.incr(bucketKey);
        if (val === 1) await redisClient.expire(bucketKey, windowSec);
        return val;
      },
      () => null
    );
    if (count !== null) return count;
  }

  const now = Date.now();
  let bucket = rateBuckets.get(bucketKey);
  if (!bucket || bucket.expiresAt <= now) {
    bucket = { count: 0, expiresAt: now + windowSec * 1000 };
    rateBuckets.set(bucketKey, bucket);
  }
  bucket.count += 1;

  // Periodic cleanup
  if (rateBuckets.size > 2000) {
    for (const [k, v] of rateBuckets) {
      if (v.expiresAt <= now) rateBuckets.delete(k);
    }
  }
  return bucket.count;
}

export async function rateLimitReset(bucketKey) {
  rateBuckets.delete(bucketKey);
  if (redisClient && redisReady) {
    await redisBreaker.execute(() => redisClient.del(bucketKey), () => null);
  }
}

export function getCacheStats() {
  const total = metrics.hits + metrics.misses;
  return {
    mode: redisReady ? 'redis-l2+memory-l1' : 'memory-l1-fallback',
    redisConfigured: Boolean(REDIS_URL),
    redisConnected: redisReady,
    memoryEntries: memoryStore.size,
    hitRatePct: total > 0 ? Number(((metrics.hits / total) * 100).toFixed(1)) : 0,
    ...metrics,
    breaker: redisBreaker.snapshot(),
  };
}
