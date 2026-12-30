import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth, requireRole, logAudit } from '../middleware/auth.js';
import { hashPassword } from '../utils/security.js';
import { createAuthAccount, disableAuthAccount } from '../services/firebaseAuth.js';
import * as v from '../utils/validators.js';
import { cacheGetOrSet, cacheInvalidatePrefix } from '../services/cache.js';

const router = Router();

const createStaffSchema = z.object({
  fullName: v.text(2, 100),
  email: v.email,
  password: v.newPassword,
  phone: v.optionalPhone,
  subjectSpecialty: v.text(2, 60),
  assignedClasses: z.array(z.coerce.number().int().min(6).max(12)).min(1),
});

router.get('/', requireAuth, requireRole('admin'), async (req, res) => {
  const data = await cacheGetOrSet(
    'staff:list',
    30,
    async () => {
      // Single batched query with LEFT JOIN attendance summary (no N+1)
      const rows = db.all(
        `SELECT u.id, u.full_name, u.email, u.phone, u.assigned_classes,
                u.subject_specialty, u.created_at,
                SUM(CASE WHEN a.status IN ('present','late') THEN 1 ELSE 0 END) AS present_days,
                SUM(CASE WHEN a.status != 'holiday' AND a.id IS NOT NULL THEN 1 ELSE 0 END) AS total_days
         FROM users u
         LEFT JOIN attendance a ON a.user_id = u.id
         WHERE u.role = 'staff' AND u.is_active = 1
         GROUP BY u.id
         ORDER BY u.full_name ASC`
      );
      return {
        staff: rows.map((r) => ({
          id: r.id,
          fullName: r.full_name,
          email: r.email,
          phone: r.phone || '',
          subjectSpecialty: r.subject_specialty || '',
          assignedClasses: JSON.parse(r.assigned_classes || '[]'),
          presentDays: r.present_days || 0,
          totalDays: r.total_days || 0,
        })),
      };
    },
    res
  );
  res.json(data);
});

router.post('/', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = createStaffSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid staff details.' });
  }
  const d = parsed.data;
  const email = d.email.trim().toLowerCase();
  if (db.get('SELECT id FROM users WHERE email = ?', email)) {
    return res.status(409).json({ error: 'Email is already registered.' });
  }
  const uniqueClasses = [...new Set(d.assignedClasses)].sort((a, b) => a - b);

  let firebaseUid;
  try {
    firebaseUid = await createAuthAccount(email, d.password, d.fullName);
  } catch (err) {
    const exists = err.code === 'auth/email-already-exists';
    return res.status(exists ? 409 : 502).json({
      error: exists ? 'Ye email Firebase mein pehle se hai.' : 'Firebase account nahi ban paya.',
    });
  }

  const info = db.run(
    `INSERT INTO users (full_name, email, password_hash, role, phone, assigned_classes, subject_specialty)
     VALUES (?, ?, ?, 'staff', ?, ?, ?)`,
    d.fullName.trim(),
    email,
    hashPassword(d.password),
    d.phone || '',
    JSON.stringify(uniqueClasses),
    d.subjectSpecialty.trim()
  );

  db.run('UPDATE users SET firebase_uid = ? WHERE id = ?', firebaseUid, Number(info.lastInsertRowid));

  await cacheInvalidatePrefix('staff:');
  await cacheInvalidatePrefix('dash:');
  logAudit(req, 'STAFF_CREATE', 'users', `Added staff ${d.fullName}`);

  res.status(201).json({ id: Number(info.lastInsertRowid), ok: true });
});

router.delete('/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid staff ID.' });
  db.run(`UPDATE users SET is_active = 0 WHERE id = ? AND role = 'staff'`, id);
  const removed = db.get(`SELECT firebase_uid FROM users WHERE id = ? AND role = 'staff'`, id);
  await disableAuthAccount(removed?.firebase_uid).catch((e) => console.error('[Firebase]', e.message));
  await cacheInvalidatePrefix('staff:');
  await cacheInvalidatePrefix('dash:');
  logAudit(req, 'STAFF_REMOVE', 'users', `Deactivated staff #${id}`);
  res.json({ ok: true });
});

export default router;
