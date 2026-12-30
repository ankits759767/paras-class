import { Router } from 'express';
import { z } from 'zod';
import { DEFAULT_CLASS_FEES, getCurrentMonthKey } from '../config.js';
import { db } from '../db.js';
import { requireAuth, requireRole, logAudit } from '../middleware/auth.js';
import { hashPassword } from '../utils/security.js';
import { createAuthAccount, disableAuthAccount } from '../services/firebaseAuth.js';
import * as v from '../utils/validators.js';
import { cacheGetOrSet, cacheInvalidatePrefix } from '../services/cache.js';

const router = Router();

const createStudentSchema = z.object({
  fullName: v.text(2, 100),
  email: v.email,
  password: v.newPassword,
  classGrade: z.coerce.number().int().min(6).max(12),
  rollNo: z.string().trim().max(30).optional(),
  phone: v.optionalPhone,
  parentName: v.text(2, 100),
  parentPhone: v.phone,
  monthlyFee: z.coerce.number().int().min(0).max(100000).optional(),
  paidUntil: z.union([v.monthKey, z.literal('')]).optional(),
});

const updateStudentSchema = z.object({
  fullName: v.text(2, 100).optional(),
  classGrade: z.coerce.number().int().min(6).max(12).optional(),
  rollNo: z.string().trim().max(30).optional(),
  phone: v.optionalPhone,
  parentName: v.text(2, 100).optional(),
  parentPhone: v.phone.optional(),
  monthlyFee: z.coerce.number().int().min(0).max(100000).optional(),
  paidUntil: z.union([v.monthKey, z.literal('')]).optional(),
});

// List students — Admin sees all (6-12), Staff sees ONLY their assigned classes, Student blocked!
router.get('/', requireAuth, requireRole('admin', 'staff'), async (req, res) => {
  const currMonth = getCurrentMonthKey();
  const classFilter = req.query.classGrade ? Number(req.query.classGrade) : null;
  const search = String(req.query.q || '').trim().slice(0, 80);
  const feeFilter = String(req.query.feeStatus || 'all');

  const cacheKey = `students:${req.user.role}:${req.user.id}:${classFilter || 'all'}:${feeFilter}:${search.toLowerCase()}`;

  const result = await cacheGetOrSet(
    cacheKey,
    25,
    async () => {
      const conditions = [`u.role = 'student'`, `u.is_active = 1`];
      const params = [];

      if (req.user.role === 'staff') {
        const assigned = req.user.assignedClasses || [];
        if (assigned.length === 0) return { students: [], currMonth };
        if (classFilter && !assigned.includes(classFilter)) {
          return { students: [], currMonth };
        }
        conditions.push(`u.class_grade IN (${assigned.map(() => '?').join(',')})`);
        params.push(...assigned);
      }

      if (classFilter && classFilter >= 6 && classFilter <= 12) {
        conditions.push(`u.class_grade = ?`);
        params.push(classFilter);
      }

      if (search) {
        conditions.push(
          `(u.full_name LIKE ? OR u.email LIKE ? OR u.roll_no LIKE ? OR u.parent_name LIKE ? OR u.parent_phone LIKE ?)`
        );
        const like = `%${search}%`;
        params.push(like, like, like, like, like);
      }

      if (feeFilter === 'due') {
        conditions.push(`(u.paid_until = '' OR u.paid_until < ?)`);
        params.push(currMonth);
      } else if (feeFilter === 'paid') {
        conditions.push(`u.paid_until >= ?`);
        params.push(currMonth);
      }

      // Single batched JOIN + GROUP BY query — eliminates N+1 when loading student list with attendance!
      const rows = db.all(
        `SELECT u.id, u.full_name, u.email, u.phone, u.class_grade, u.roll_no,
                u.parent_name, u.parent_phone, u.monthly_fee, u.paid_until, u.created_at,
                SUM(CASE WHEN a.status IN ('present','late') THEN 1 ELSE 0 END) AS present_days,
                SUM(CASE WHEN a.status != 'holiday' AND a.id IS NOT NULL THEN 1 ELSE 0 END) AS total_att_days
         FROM users u
         LEFT JOIN attendance a ON a.user_id = u.id
         WHERE ${conditions.join(' AND ')}
         GROUP BY u.id
         ORDER BY u.class_grade ASC, u.roll_no ASC, u.full_name ASC`,
        ...params
      );

      const students = rows.map((r) => ({
        id: r.id,
        fullName: r.full_name,
        email: r.email,
        phone: r.phone || '',
        classGrade: r.class_grade,
        rollNo: r.roll_no || '',
        parentName: r.parent_name || '',
        parentPhone: r.parent_phone || '',
        monthlyFee: r.monthly_fee,
        paidUntil: r.paid_until || '',
        isFeeDue: !r.paid_until || r.paid_until < currMonth,
        presentDays: r.present_days || 0,
        totalAttDays: r.total_att_days || 0,
        attendancePct:
          r.total_att_days > 0 ? Math.round(((r.present_days || 0) / r.total_att_days) * 100) : 100,
      }));

      // Hide parent contact & fee financials for staff if desired? Keep class list clean:
      if (req.user.role === 'staff') {
        return {
          currMonth,
          students: students.map(({ monthlyFee, paidUntil, isFeeDue, parentPhone, phone, ...rest }) => rest),
        };
      }

      return { currMonth, students };
    },
    res
  );

  res.json(result);
});

router.post('/', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = createStudentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid student data.' });
  }
  const d = parsed.data;
  const email = d.email.trim().toLowerCase();

  const existing = db.get('SELECT id FROM users WHERE email = ?', email);
  if (existing) {
    return res.status(409).json({ error: 'A user with this email already exists.' });
  }

  let defaultFee = DEFAULT_CLASS_FEES[d.classGrade] || 1500;
  try {
    const row = db.get("SELECT value FROM settings WHERE key = 'class_fees'");
    if (row) {
      const feeMap = JSON.parse(row.value);
      if (feeMap[d.classGrade]) defaultFee = Number(feeMap[d.classGrade]);
    }
  } catch {
    // fallback
  }

  const countInClass = db.get(
    `SELECT COUNT(*) AS cnt FROM users WHERE role = 'student' AND class_grade = ?`,
    d.classGrade
  ).cnt;
  const rollNo = d.rollNo?.trim() || `PC${d.classGrade}-${String(countInClass + 1).padStart(2, '0')}`;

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
    `INSERT INTO users
      (full_name, email, password_hash, role, phone, class_grade, roll_no, parent_name, parent_phone, monthly_fee, paid_until)
     VALUES (?, ?, ?, 'student', ?, ?, ?, ?, ?, ?, ?)`,
    d.fullName.trim(),
    email,
    hashPassword(d.password),
    d.phone || d.parentPhone,
    d.classGrade,
    rollNo,
    d.parentName.trim(),
    d.parentPhone.trim(),
    d.monthlyFee ?? defaultFee,
    d.paidUntil || ''
  );

  db.run('UPDATE users SET firebase_uid = ? WHERE id = ?', firebaseUid, Number(info.lastInsertRowid));

  await cacheInvalidatePrefix('students:');
  await cacheInvalidatePrefix('dash:');
  await cacheInvalidatePrefix('fees:');
  logAudit(req, 'STUDENT_CREATE', 'users', `Added ${d.fullName} (Class ${d.classGrade})`);

  res.status(201).json({ id: Number(info.lastInsertRowid), rollNo, ok: true });
});

router.patch('/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const id = Number(req.params.id);
  const parsed = updateStudentSchema.safeParse(req.body);
  if (!parsed.success || !Number.isInteger(id)) {
    return res.status(400).json({ error: 'Invalid update payload.' });
  }
  const d = parsed.data;
  const student = db.get(`SELECT id FROM users WHERE id = ? AND role = 'student'`, id);
  if (!student) return res.status(404).json({ error: 'Student not found.' });

  const fields = [];
  const params = [];
  const map = {
    fullName: 'full_name',
    classGrade: 'class_grade',
    rollNo: 'roll_no',
    phone: 'phone',
    parentName: 'parent_name',
    parentPhone: 'parent_phone',
    monthlyFee: 'monthly_fee',
    paidUntil: 'paid_until',
  };
  for (const [k, col] of Object.entries(map)) {
    if (d[k] !== undefined) {
      fields.push(`${col} = ?`);
      params.push(d[k]);
    }
  }
  if (fields.length > 0) {
    params.push(id);
    db.run(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, ...params);
  }

  await cacheInvalidatePrefix('students:');
  await cacheInvalidatePrefix('dash:');
  await cacheInvalidatePrefix('fees:');
  logAudit(req, 'STUDENT_UPDATE', 'users', `Updated student #${id}`);

  res.json({ ok: true });
});

router.delete('/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid student ID.' });

  db.run(`UPDATE users SET is_active = 0 WHERE id = ? AND role = 'student'`, id);
  const removed = db.get(`SELECT firebase_uid FROM users WHERE id = ? AND role = 'student'`, id);
  await disableAuthAccount(removed?.firebase_uid).catch((e) => console.error('[Firebase]', e.message));
  await cacheInvalidatePrefix('students:');
  await cacheInvalidatePrefix('dash:');
  await cacheInvalidatePrefix('fees:');
  logAudit(req, 'STUDENT_REMOVE', 'users', `Deactivated student #${id}`);

  res.json({ ok: true });
});

export default router;
