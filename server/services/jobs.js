import fs from 'node:fs';
import sharp from 'sharp';
import cron from 'node-cron';
import { UPLOADS_DIR, getCurrentMonthKey, getTodayDateKey } from '../config.js';
import { db } from '../db.js';
import { resolveSafeChildPath } from '../utils/security.js';
import { registerJob, enqueue, startWorker } from './queue.js';
import { runMonthlyFeeReminders } from './notifier.js';
import { createBackup } from './backup.js';
import { cacheInvalidatePrefix } from './cache.js';

registerJob('fee-reminders', async (payload, job) => {
  // Retry mein sirf wahi jayein jo pehli baar nahi gaye
  const summary = await runMonthlyFeeReminders({ ...payload, forceResend: payload.forceResend && job.attempts === 1 });
  if (summary.queuedFallbackCount > 0 && job.attempts < job.max_attempts) {
    throw new Error(`${summary.queuedFallbackCount} reminder(s) nahi gaye; retry hoga`);
  }
  const { totalUnpaid, sentCount, queuedFallbackCount } = summary;
  return { totalUnpaid, sentCount, queuedFallbackCount };
});

registerJob('optimize-image', async ({ noteId }) => {
  const note = db.get('SELECT file_name, original_name, is_webp FROM notes WHERE id = ?', noteId);
  if (!note || note.is_webp) return null;
  const source = resolveSafeChildPath(UPLOADS_DIR, note.file_name);
  const fileName = `${note.file_name.replace(/\.[^.]+$/, '')}-opt.webp`;
  const buffer = await sharp(fs.readFileSync(source))
    .rotate()
    .resize({ width: 1400, withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer();
  fs.writeFileSync(resolveSafeChildPath(UPLOADS_DIR, fileName), buffer);
  db.run(
    `UPDATE notes SET file_name = ?, original_name = ?, mime_type = 'image/webp', file_size = ?, is_webp = 1 WHERE id = ?`,
    fileName, note.original_name.replace(/\.[^.]+$/, '.webp'), buffer.length, noteId
  );
  fs.rmSync(source, { force: true });
  await cacheInvalidatePrefix('notes:');
  return { bytes: buffer.length };
});

registerJob('backup', async () => {
  const result = createBackup();
  db.run(`DELETE FROM idempotency_keys WHERE created_at < unixepoch() - 86400`);
  db.run(`DELETE FROM jobs WHERE status IN ('done','failed') AND run_at < unixepoch() - 2592000`);
  return result;
});

const queueBackup = () => enqueue('backup', {}, { dedupeKey: `backup:${getTodayDateKey()}` });
const queueReminders = () => {
  const month = getCurrentMonthKey();
  return enqueue('fee-reminders', { billingMonth: month, triggeredBy: 'scheduler' }, { dedupeKey: `reminders:${month}` });
};

/** Worker + schedules. Kai replicas hon to bhi dedupeKey se ek hi job banti hai. */
export function startBackgroundJobs() {
  const options = { timezone: 'Asia/Kolkata' };
  cron.schedule('0 2 * * *', queueBackup, options);
  cron.schedule('0 9 1 * *', queueReminders, options);
  queueBackup(); // computer raat ko band tha to start hote hi aaj ka backup
  queueReminders();
  startWorker();
}
