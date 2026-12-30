import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { dateKey } from '../utils/validators.js';
import { requireAuth, requireRole, logAudit } from '../middleware/auth.js';
import { cacheGetOrSet, cacheInvalidatePrefix } from '../services/cache.js';

const router = Router();

const holidaySchema = z.object({
  date: dateKey,
  title: z.string().trim().min(2).max(100),
  description: z.string().max(300).optional().default(''),
  type: z.enum(['holiday', 'exam_break', 'festival', 'maintenance']).default('holiday'),
});

router.get('/', requireAuth, async (req, res) => {
  const data = await cacheGetOrSet(
    'holidays:all',
    120,
    async () => {
      const holidays = db.all(
        `SELECT h.id, h.date, h.title, h.description, h.type, u.full_name AS created_by_name
         FROM holidays h
         LEFT JOIN users u ON u.id = h.created_by
         ORDER BY h.date ASC`
      );
      return { holidays };
    },
    res
  );
  res.json(data);
});

router.post('/', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = holidaySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid holiday data.' });
  }
  const d = parsed.data;
  try {
    const info = db.run(
      `INSERT INTO holidays (date, title, description, type, created_by)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET
         title = excluded.title,
         description = excluded.description,
         type = excluded.type`,
      d.date,
      d.title.trim(),
      d.description.trim(),
      d.type,
      req.user.id
    );
    await cacheInvalidatePrefix('holidays:');
    await cacheInvalidatePrefix('dash:');
    await cacheInvalidatePrefix('att:');
    logAudit(req, 'HOLIDAY_SAVE', 'holidays', `${d.date}: ${d.title}`);
    res.status(201).json({ id: Number(info.lastInsertRowid), ok: true, holiday: d });
  } catch (err) {
    res.status(500).json({ error: 'Could not save holiday.' });
  }
});

router.delete('/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid holiday ID.' });
  db.run('DELETE FROM holidays WHERE id = ?', id);
  await cacheInvalidatePrefix('holidays:');
  await cacheInvalidatePrefix('dash:');
  await cacheInvalidatePrefix('att:');
  logAudit(req, 'HOLIDAY_DELETE', 'holidays', `Deleted holiday #${id}`);
  res.json({ ok: true });
});

export default router;
