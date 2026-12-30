import { Router } from 'express';
import { z } from 'zod';
import { getCurrentMonthKey, formatMonthLabel } from '../config.js';
import { db } from '../db.js';
import { requireAuth, requireRole, logAudit } from '../middleware/auth.js';
import { escapePhoneForWa, generateReceiptNo } from '../utils/security.js';
import { cacheGetOrSet, cacheInvalidatePrefix } from '../services/cache.js';
import { buildReminderMessage } from '../services/notifier.js';
import { enqueue, getJob } from '../services/queue.js';
import { getUpiSettings } from './upi.js';
import { idempotent } from '../middleware/idempotency.js';
import { writeFeePayment, invalidateFeeCaches } from '../services/feeLedger.js';
import { onlinePaymentsEnabled } from '../services/razorpay.js';
import { monthKey } from '../utils/validators.js';

const router = Router();

const recordPaymentSchema = z.object({
  studentId: z.coerce.number().int().positive(),
  monthsCount: z.coerce.number().int().min(1).max(12).default(1),
  mode: z.enum(['upi', 'cash', 'card', 'bank']).default('upi'),
  referenceId: z.string().trim().max(80).optional().default(''),
});

const reminderSchema = z.object({
  forceResend: z.boolean().optional().default(false),
  billingMonth: monthKey.optional(),
});

// Admin fee overview + overdue list + reminder logs (Student sees ONLY their own fee info!)
router.get('/overview', requireAuth, async (req, res) => {
  const currMonth = getCurrentMonthKey();

  if (req.user.role === 'staff') {
    return res.status(403).json({ error: 'Financial records are restricted to Admin and the respective Student.' });
  }

  if (req.user.role === 'student') {
    const me = db.get(
      `SELECT id, full_name, class_grade, roll_no, monthly_fee, paid_until, parent_name, parent_phone
       FROM users WHERE id = ?`,
      req.user.id
    );
    const payments = db.all(
      `SELECT id, receipt_no, amount, months_covered, paid_until_after, mode, reference_id, paid_at
       FROM fee_payments WHERE student_id = ? ORDER BY paid_at DESC LIMIT 20`,
      req.user.id
    );
    const reminders = db.all(
      `SELECT id, billing_month, amount_due, status, sent_at, message_body
       FROM fee_reminders WHERE student_id = ? ORDER BY sent_at DESC LIMIT 10`,
      req.user.id
    );
    return res.json({
      role: 'student',
      onlinePayments: onlinePaymentsEnabled,
      upiEnabled: Boolean(getUpiSettings().upiId),
      upiClaim: db.get('SELECT amount, utr, status FROM upi_claims WHERE student_id = ? ORDER BY id DESC LIMIT 1', req.user.id) || null,
      currMonth,
      student: {
        id: me.id,
        fullName: me.full_name,
        classGrade: me.class_grade,
        rollNo: me.roll_no,
        monthlyFee: me.monthly_fee,
        paidUntil: me.paid_until || '',
        paidUntilLabel: formatMonthLabel(me.paid_until),
        isDue: !me.paid_until || me.paid_until < currMonth,
      },
      payments: payments.map((p) => ({
        ...p,
        monthsCovered: JSON.parse(p.months_covered || '[]'),
      })),
      reminders,
    });
  }

  const classFilter = req.query.classGrade ? Number(req.query.classGrade) : null;
  const statusFilter = String(req.query.status || 'all');

  const cacheKey = `fees:admin:${currMonth}:${classFilter || 'all'}:${statusFilter}`;
  const data = await cacheGetOrSet(
    cacheKey,
    20,
    async () => {
      const settingsRows = db.all('SELECT key, value FROM settings');
      const settings = Object.fromEntries(settingsRows.map((r) => [r.key, r.value]));

      const conds = [`u.role = 'student'`, `u.is_active = 1`];
      const params = [currMonth];
      const orderParams = [currMonth];
      if (classFilter && classFilter >= 6 && classFilter <= 12) {
        conds.push(`u.class_grade = ?`);
        params.push(classFilter);
      }
      if (statusFilter === 'due') {
        conds.push(`(u.paid_until = '' OR u.paid_until < ?)`);
        params.push(currMonth);
      } else if (statusFilter === 'paid') {
        conds.push(`u.paid_until >= ?`);
        params.push(currMonth);
      }

      // Single JOIN query — no N+1!
      const students = db.all(
        `SELECT u.id, u.full_name, u.class_grade, u.roll_no, u.parent_name, u.parent_phone,
                u.monthly_fee, u.paid_until,
                fr.status AS reminder_status, fr.sent_at AS reminder_sent_at
         FROM users u
         LEFT JOIN fee_reminders fr
           ON fr.student_id = u.id AND fr.billing_month = ?
         WHERE ${conds.join(' AND ')}
         ORDER BY (CASE WHEN u.paid_until = '' OR u.paid_until < ? THEN 0 ELSE 1 END) ASC,
                  u.class_grade ASC, u.full_name ASC`,
        ...params,
        ...orderParams
      );

      const recentPayments = db.all(
        `SELECT p.id, p.receipt_no, p.amount, p.months_covered, p.paid_until_after, p.mode,
                p.reference_id, p.paid_at, u.full_name AS student_name, u.class_grade
         FROM fee_payments p
         INNER JOIN users u ON u.id = p.student_id
         ORDER BY p.paid_at DESC LIMIT 20`
      );

      const reminderLogs = db.all(
        `SELECT r.id, r.student_id, r.billing_month, r.parent_name, r.parent_phone,
                r.amount_due, r.channel, r.status, r.message_body, r.sent_at,
                u.full_name AS student_name, u.class_grade
         FROM fee_reminders r
         INNER JOIN users u ON u.id = r.student_id
         ORDER BY r.sent_at DESC LIMIT 25`
      );

      const enriched = students.map((s) => {
        const isDue = !s.paid_until || s.paid_until < currMonth;
        const msg = buildReminderMessage({
          template: settings.reminder_template,
          settings,
          student: s,
          billingMonth: currMonth,
        });
        return {
          id: s.id,
          fullName: s.full_name,
          classGrade: s.class_grade,
          rollNo: s.roll_no,
          parentName: s.parent_name,
          parentPhone: s.parent_phone,
          monthlyFee: s.monthly_fee,
          paidUntil: s.paid_until || '',
          paidUntilLabel: formatMonthLabel(s.paid_until),
          isDue,
          reminderStatus: s.reminder_status || null,
          reminderSentAt: s.reminder_sent_at || null,
          waLink: `https://wa.me/${escapePhoneForWa(s.parent_phone)}?text=${encodeURIComponent(msg)}`,
        };
      });

      const summary = {
        totalStudents: enriched.length,
        paidCount: enriched.filter((s) => !s.isDue).length,
        dueCount: enriched.filter((s) => s.isDue).length,
        pendingAmount: enriched.filter((s) => s.isDue).reduce((sum, s) => sum + s.monthlyFee, 0),
      };

      return {
        role: 'admin',
        currMonth,
        currMonthLabel: formatMonthLabel(currMonth),
        summary,
        students: enriched,
        recentPayments: recentPayments.map((p) => ({
          ...p,
          monthsCovered: JSON.parse(p.months_covered || '[]'),
        })),
        reminderLogs: reminderLogs.map((r) => ({
          ...r,
          waLink: `https://wa.me/${escapePhoneForWa(r.parent_phone)}?text=${encodeURIComponent(r.message_body)}`,
        })),
      };
    },
    res
  );

  res.json(data);
});

// Create payment receipt (Admin records fee payment -> updates paid_until cleanly!)
router.post('/pay', requireAuth, requireRole('admin'), idempotent, async (req, res) => {
  const parsed = recordPaymentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid payment payload.' });
  }
  const { studentId, monthsCount, mode, referenceId } = parsed.data;
  const student = db.get(
    `SELECT id, full_name, monthly_fee, paid_until FROM users WHERE id = ? AND role = 'student' AND is_active = 1`,
    studentId
  );
  if (!student) return res.status(404).json({ error: 'Student not found.' });

  const amount = student.monthly_fee * monthsCount;
  const receiptNo = generateReceiptNo();
  const { monthsCovered, paidUntilAfter } = db.transaction(() =>
    writeFeePayment({
      studentId: student.id,
      receiptNo,
      amount,
      monthsCount,
      mode,
      referenceId,
      recordedBy: req.user.id,
    })
  );

  await invalidateFeeCaches();
  logAudit(req, 'FEE_PAYMENT', 'fee_payments', `${receiptNo}: ₹${amount} for ${student.full_name} until ${paidUntilAfter}`);

  res.status(201).json({
    ok: true,
    receiptNo,
    amount,
    monthsCovered,
    paidUntilAfter,
    paidUntilLabel: formatMonthLabel(paidUntilAfter),
  });
});

// Trigger start-of-month parent reminder batch immediately (Admin test / manual run)
router.post('/reminders/run', requireAuth, requireRole('admin'), idempotent, (req, res) => {
  const parsed = reminderSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid reminder request.' });
  const { forceResend, billingMonth = getCurrentMonthKey() } = parsed.data;

  const jobId = enqueue('fee-reminders', { billingMonth, forceResend, triggeredBy: `admin:${req.user.email}` });
  logAudit(req, 'FEE_REMINDERS_QUEUED', 'fee_reminders', `Month ${billingMonth}: job #${jobId}`);
  res.status(202).json({ jobId });
});

router.get('/reminders/jobs/:id', requireAuth, requireRole('admin'), (req, res) => {
  const job = getJob(Number(req.params.id) || 0);
  if (!job || job.type !== 'fee-reminders') return res.status(404).json({ error: 'Job not found.' });
  res.json({ status: job.status, result: job.result ? JSON.parse(job.result) : null });
});

export default router;
