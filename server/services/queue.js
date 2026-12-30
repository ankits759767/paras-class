// SQLite par durable job queue: server restart ho to bhi job nahi khoti, aur
// kai replicas/workers mein ek job ek hi worker uthata hai.
import { db } from '../db.js';

const handlers = new Map();
const HEARTBEAT_MS = 20_000;
const STALE_SEC = 120;

export const registerJob = (type, handler) => handlers.set(type, handler);

/** dedupeKey wali job sirf ek baar banti hai (jaise ek din ka ek backup). */
export function enqueue(type, payload = {}, { dedupeKey = null, maxAttempts = 3 } = {}) {
  const info = db.run(
    `INSERT OR IGNORE INTO jobs (type, payload, dedupe_key, max_attempts) VALUES (?, ?, ?, ?)`,
    type, JSON.stringify(payload), dedupeKey, maxAttempts
  );
  return info.changes ? Number(info.lastInsertRowid) : null;
}

export const getJob = (id) => db.get('SELECT * FROM jobs WHERE id = ?', id);

export const queueStats = () =>
  Object.fromEntries(db.all('SELECT status, COUNT(*) AS n FROM jobs GROUP BY status').map((r) => [r.status, r.n]));

function claim() {
  // Jis worker ka process beech mein band hua, uski job wapas line mein (ya fail)
  db.run(
    `UPDATE jobs SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END,
       last_error = 'Worker stopped while running'
     WHERE status = 'running' AND locked_at < unixepoch() - ?`,
    STALE_SEC
  );
  // Ek hi UPDATE statement = atomic claim
  return db.get(
    `UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_at = unixepoch()
     WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND run_at <= unixepoch() ORDER BY id LIMIT 1)
     RETURNING *`
  );
}

export async function runNextJob() {
  const job = claim();
  if (!job) return false;
  const heartbeat = setInterval(
    () => db.run('UPDATE jobs SET locked_at = unixepoch() WHERE id = ?', job.id),
    HEARTBEAT_MS
  );
  try {
    const handler = handlers.get(job.type);
    if (!handler) throw new Error(`No handler for job type ${job.type}`);
    const result = await handler(JSON.parse(job.payload), job);
    db.run(`UPDATE jobs SET status = 'done', result = ?, last_error = NULL WHERE id = ?`,
      JSON.stringify(result ?? null), job.id);
  } catch (err) {
    console.error(`[Queue] job #${job.id} ${job.type} failed:`, err.message);
    const final = job.attempts >= job.max_attempts;
    db.run(`UPDATE jobs SET status = ?, last_error = ?, run_at = unixepoch() + ? WHERE id = ?`,
      final ? 'failed' : 'queued', String(err.message).slice(0, 300), 30 * 2 ** (job.attempts - 1), job.id);
  } finally {
    clearInterval(heartbeat);
  }
  return true;
}

export function startWorker(pollMs = 1000) {
  const tick = async () => {
    let worked = false;
    try {
      worked = await runNextJob();
    } catch (err) {
      console.error('[Queue]', err.message);
    }
    setTimeout(tick, worked ? 0 : pollMs).unref();
  };
  tick();
}
