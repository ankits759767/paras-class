import { Router } from 'express';
import { z } from 'zod';
import { getTodayDateKey } from '../config.js';
import { db } from '../db.js';
import { dateKey } from '../utils/validators.js';
import { requireAuth, requireRole, canAccessClass, logAudit } from '../middleware/auth.js';
import { cacheGetOrSet, cacheInvalidatePrefix } from '../services/cache.js';

const router = Router();

const markSchema = z.object({
  date: dateKey,
  records: z
    .array(
      z.object({
        userId: z.coerce.number().int().positive(),
        status: z.enum(['present', 'absent', 'late', 'holiday', 'leave']),
        remark: z.string().max(160).optional().default(''),
      })
    )
    .min(1)
    .max(200),
});

// Daily sheet for Admin (all roles & classes 6-12), Staff (own + assigned classes), Student (self only)
router.get('/daily', requireAuth, async (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || ''))
    ? String(req.query.date)
    : getTodayDateKey();
  const targetRole = String(req.query.role || 'student');
  if (!['admin', 'staff', 'student'].includes(targetRole)) {
    return res.status(400).json({ error: 'Invalid role.' });
  }
  const classGrade = req.query.classGrade ? Number(req.query.classGrade) : null;

  // Strict RBAC check
  if (req.user.role === 'student') {
    const holiday = db.get('SELECT id, date, title, type FROM holidays WHERE date = ?', date);
    const history = db.all(
      `SELECT date, status, remark FROM attendance
       WHERE user_id = ? ORDER BY date DESC LIMIT 31`,
      req.user.id
    );
    const todayRec = history.find((h) => h.date === date);
    return res.json({
      date,
      holiday: holiday || null,
      myStatus: holiday ? 'holiday' : todayRec?.status || 'unmarked',
      history,
    });
  }

  if (req.user.role === 'staff' && targetRole === 'admin') {
    return res.status(403).json({ error: 'Staff cannot view admin attendance records.' });
  }

  if (req.user.role === 'staff' && targetRole === 'staff') {
    const holiday = db.get('SELECT id, date, title, type FROM holidays WHERE date = ?', date);
    const myRec = db.get(
      `SELECT status, remark FROM attendance WHERE user_id = ? AND date = ?`,
      req.user.id,
      date
    );
    return res.json({
      date,
      role: 'staff',
      holiday: holiday || null,
      entries: [
        {
          userId: req.user.id,
          fullName: req.user.fullName,
          role: 'staff',
          subjectSpecialty: req.user.subjectSpecialty,
          status: holiday ? 'holiday' : myRec?.status || 'unmarked',
          remark: myRec?.remark || '',
        },
      ],
    });
  }

  const cacheKey = `att:${req.user.role}:${req.user.id}:${date}:${targetRole}:${classGrade || 'all'}`;
  const data = await cacheGetOrSet(
    cacheKey,
    15,
    async () => {
      const holiday = db.get('SELECT id, date, title, description, type FROM holidays WHERE date = ?', date);
      const conds = [`u.is_active = 1`, `u.role = ?`];
      const params = [date, targetRole];

      if (targetRole === 'student') {
        if (req.user.role === 'staff') {
          const assigned = req.user.assignedClasses || [];
          if (assigned.length === 0 || (classGrade && !assigned.includes(classGrade))) {
            return { date, role: targetRole, holiday: holiday || null, entries: [] };
          }
          conds.push(`u.class_grade IN (${assigned.map(() => '?').join(',')})`);
          params.push(...assigned);
        }
        if (classGrade && classGrade >= 6 && classGrade <= 12) {
          conds.push(`u.class_grade = ?`);
          params.push(classGrade);
        }
      }

      // Single LEFT JOIN query — zero N+1!
      const rows = db.all(
        `SELECT u.id AS user_id, u.full_name, u.role, u.class_grade, u.roll_no,
                u.subject_specialty, a.status, a.remark, a.updated_at
         FROM users u
         LEFT JOIN attendance a
           ON a.user_id = u.id AND a.date = ?
         WHERE ${conds.join(' AND ')}
         ORDER BY COALESCE(u.class_grade, 0) ASC, u.full_name ASC`,
        ...params
      );

      return {
        date,
        role: targetRole,
        classGrade: classGrade || null,
        holiday: holiday || null,
        entries: rows.map((r) => ({
          userId: r.user_id,
          fullName: r.full_name,
          role: r.role,
          classGrade: r.class_grade,
          rollNo: r.roll_no || '',
          subjectSpecialty: r.subject_specialty || '',
          status: r.status || (holiday ? 'holiday' : 'unmarked'),
          remark: r.remark || '',
          updatedAt: r.updated_at || null,
        })),
      };
    },
    res
  );

  res.json(data);
});

// Batch upsert attendance (Optimistic UI friendly!)
router.post('/mark', requireAuth, requireRole('admin', 'staff'), async (req, res) => {
  const parsed = markSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid attendance payload.' });
  }
  const { date, records } = parsed.data;
  const ids = [...new Set(records.map((r) => r.userId))];

  // Batch fetch target users in ONE query (no N+1)
  const placeholders = ids.map(() => '?').join(',');
  const users = db.all(
    `SELECT id, role, class_grade FROM users WHERE id IN (${placeholders}) AND is_active = 1`,
    ...ids
  );
  const userMap = new Map(users.map((u) => [u.id, u]));

  // Verify RBAC for every record before writing
  for (const rec of records) {
    const target = userMap.get(rec.userId);
    if (!target) {
      return res.status(404).json({ error: `User #${rec.userId} not found.` });
    }
    if (req.user.role === 'staff') {
      const isSelf = target.id === req.user.id;
      const isAllowedStudent =
        target.role === 'student' && canAccessClass(req.user, target.class_grade);
      if (!isSelf && !isAllowedStudent) {
        return res.status(403).json({
          error: 'Staff can only mark their own attendance or students in their assigned classes.',
        });
      }
    }
  }

  db.transaction(() => {
    for (const rec of records) {
      const target = userMap.get(rec.userId);
      db.run(
        `INSERT INTO attendance (user_id, role, class_grade, date, status, remark, marked_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(user_id, date) DO UPDATE SET
           status = excluded.status,
           remark = excluded.remark,
           marked_by = excluded.marked_by,
           updated_at = datetime('now')`,
        target.id,
        target.role,
        target.class_grade,
        date,
        rec.status,
        rec.remark || '',
        req.user.id
      );
    }
  });

  await cacheInvalidatePrefix('att:');
  await cacheInvalidatePrefix('dash:');
  await cacheInvalidatePrefix('students:');
  logAudit(req, 'ATTENDANCE_MARK', 'attendance', `${date}: updated ${records.length} record(s)`);

  res.json({ ok: true, date, updatedCount: records.length });
});

export default router;
