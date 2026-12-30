import { Router } from 'express';
import { CLASSES, getCurrentMonthKey, getTodayDateKey } from '../config.js';
import { db } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { cacheGetOrSet } from '../services/cache.js';

const router = Router();

router.get('/summary', requireAuth, async (req, res) => {
  const today = getTodayDateKey();
  const currMonth = getCurrentMonthKey();
  const user = req.user;

  const cacheKey = `dash:${user.role}:${user.id}:${today}:${currMonth}`;

  const data = await cacheGetOrSet(
    cacheKey,
    30,
    async () => {
      if (user.role === 'admin') {
        // Batched aggregate queries — ZERO N+1!
        const counts = db.get(
          `SELECT
             SUM(CASE WHEN role = 'student' AND is_active = 1 THEN 1 ELSE 0 END) AS totalStudents,
             SUM(CASE WHEN role = 'staff' AND is_active = 1 THEN 1 ELSE 0 END) AS totalStaff,
             SUM(CASE WHEN role = 'student' AND is_active = 1 AND (paid_until = '' OR paid_until < ?) THEN 1 ELSE 0 END) AS unpaidStudents,
             SUM(CASE WHEN role = 'student' AND is_active = 1 AND (paid_until = '' OR paid_until < ?) THEN monthly_fee ELSE 0 END) AS pendingAmount
           FROM users`,
          currMonth,
          currMonth
        );

        const classRows = db.all(
          `SELECT
             u.class_grade,
             COUNT(u.id) AS student_count,
             SUM(CASE WHEN u.paid_until = '' OR u.paid_until < ? THEN 1 ELSE 0 END) AS unpaid_count,
             SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present_today,
             SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_today
           FROM users u
           LEFT JOIN attendance a
             ON a.user_id = u.id AND a.date = ?
           WHERE u.role = 'student' AND u.is_active = 1
           GROUP BY u.class_grade
           ORDER BY u.class_grade ASC`,
          currMonth,
          today
        );

        const classMap = new Map(classRows.map((r) => [r.class_grade, r]));
        const classes = CLASSES.map((grade) => {
          const r = classMap.get(grade);
          return {
            grade,
            studentCount: r?.student_count || 0,
            unpaidCount: r?.unpaid_count || 0,
            presentToday: r?.present_today || 0,
            absentToday: r?.absent_today || 0,
          };
        });

        const monthCollection = db.get(
          `SELECT COALESCE(SUM(amount), 0) AS collected, COUNT(*) AS receipts
           FROM fee_payments
           WHERE strftime('%Y-%m', paid_at) = ?`,
          currMonth
        );

        const notesCount = db.get('SELECT COUNT(*) AS cnt FROM notes').cnt;
        const upcomingHolidays = db.all(
          `SELECT id, date, title, description, type FROM holidays
           WHERE date >= ? ORDER BY date ASC LIMIT 4`,
          today
        );
        const todayHoliday = db.get('SELECT id, date, title, type FROM holidays WHERE date = ?', today);

        const staffAttendanceToday = db.get(
          `SELECT
             SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) AS present,
             SUM(CASE WHEN status IN ('absent','leave') THEN 1 ELSE 0 END) AS away
           FROM attendance WHERE role = 'staff' AND date = ?`,
          today
        );

        const recentReminders = db.all(
          `SELECT COUNT(*) AS cnt FROM fee_reminders WHERE billing_month = ?`,
          currMonth
        );

        return {
          role: 'admin',
          today,
          currMonth,
          todayHoliday: todayHoliday || null,
          kpis: {
            totalStudents: counts.totalStudents || 0,
            totalStaff: counts.totalStaff || 0,
            unpaidStudents: counts.unpaidStudents || 0,
            pendingAmount: counts.pendingAmount || 0,
            collectedThisMonth: monthCollection.collected || 0,
            receiptsThisMonth: monthCollection.receipts || 0,
            notesCount,
            staffPresentToday: staffAttendanceToday?.present || 0,
            remindersSentThisMonth: recentReminders?.cnt || 0,
          },
          classes,
          upcomingHolidays,
        };
      }

      if (user.role === 'staff') {
        const assigned = user.assignedClasses || [];
        const placeholders = assigned.length > 0 ? assigned.map(() => '?').join(',') : '0';

        const studentsSummary = db.get(
          `SELECT COUNT(*) AS totalStudents
           FROM users WHERE role = 'student' AND is_active = 1 AND class_grade IN (${placeholders})`,
          ...assigned
        );

        const classRows = db.all(
          `SELECT u.class_grade,
                  COUNT(u.id) AS student_count,
                  SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present_today
           FROM users u
           LEFT JOIN attendance a ON a.user_id = u.id AND a.date = ?
           WHERE u.role = 'student' AND u.is_active = 1 AND u.class_grade IN (${placeholders})
           GROUP BY u.class_grade
           ORDER BY u.class_grade ASC`,
          today,
          ...assigned
        );

        const notesRow = db.get(
          `SELECT COUNT(*) AS cnt FROM notes
           WHERE visibility IN ('all','staff_only') AND class_grade IN (${placeholders})`,
          ...assigned
        );

        const myAtt = db.get(
          `SELECT status FROM attendance WHERE user_id = ? AND date = ?`,
          user.id,
          today
        );

        const myMonthAtt = db.get(
          `SELECT
             SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) AS presentDays,
             COUNT(*) AS totalDays
           FROM attendance WHERE user_id = ? AND strftime('%Y-%m', date) = ?`,
          user.id,
          currMonth
        );

        const upcomingHolidays = db.all(
          `SELECT id, date, title, description, type FROM holidays
           WHERE date >= ? ORDER BY date ASC LIMIT 4`,
          today
        );
        const todayHoliday = db.get('SELECT id, date, title, type FROM holidays WHERE date = ?', today);

        return {
          role: 'staff',
          today,
          currMonth,
          todayHoliday: todayHoliday || null,
          assignedClasses: assigned,
          myTodayStatus: myAtt?.status || 'unmarked',
          kpis: {
            myStudents: studentsSummary?.totalStudents || 0,
            assignedClassesCount: assigned.length,
            notesAvailable: notesRow?.cnt || 0,
            myPresentDays: myMonthAtt?.presentDays || 0,
            myRecordedDays: myMonthAtt?.totalDays || 0,
          },
          classes: classRows.map((r) => ({
            grade: r.class_grade,
            studentCount: r.student_count,
            presentToday: r.present_today || 0,
          })),
          upcomingHolidays,
        };
      }

      // STUDENT dashboard — strictly scoped to ONLY this student & their class!
      const attSummary = db.get(
        `SELECT
           SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) AS presentDays,
           SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) AS absentDays,
           SUM(CASE WHEN status = 'late' THEN 1 ELSE 0 END) AS lateDays,
           COUNT(*) AS totalDays
         FROM attendance WHERE user_id = ? AND status != 'holiday'`,
        user.id
      );

      const recentAtt = db.all(
        `SELECT date, status, remark FROM attendance
         WHERE user_id = ? ORDER BY date DESC LIMIT 7`,
        user.id
      );

      const notes = db.all(
        `SELECT n.id, n.title, n.subject, n.created_at, n.original_name, u.full_name AS teacher_name
         FROM notes n
         LEFT JOIN users u ON u.id = n.uploaded_by
         WHERE n.class_grade = ? AND n.visibility = 'all'
         ORDER BY n.created_at DESC LIMIT 5`,
        user.classGrade
      );

      const noteTotal = db.get(
        `SELECT COUNT(*) AS cnt FROM notes WHERE class_grade = ? AND visibility = 'all'`,
        user.classGrade
      ).cnt;

      const upcomingHolidays = db.all(
        `SELECT id, date, title, description, type FROM holidays
         WHERE date >= ? ORDER BY date ASC LIMIT 4`,
        today
      );
      const todayHoliday = db.get('SELECT id, date, title, type FROM holidays WHERE date = ?', today);

      const isFeeDue = !user.paidUntil || user.paidUntil < currMonth;

      return {
        role: 'student',
        today,
        currMonth,
        todayHoliday: todayHoliday || null,
        classGrade: user.classGrade,
        feeStatus: {
          monthlyFee: user.monthlyFee,
          paidUntil: user.paidUntil,
          isDue: isFeeDue,
        },
        kpis: {
          presentDays: attSummary?.presentDays || 0,
          absentDays: attSummary?.absentDays || 0,
          lateDays: attSummary?.lateDays || 0,
          totalDays: attSummary?.totalDays || 0,
          attendancePct:
            attSummary?.totalDays > 0
              ? Math.round((((attSummary.presentDays || 0) + (attSummary.lateDays || 0)) / attSummary.totalDays) * 100)
              : 100,
          notesCount: noteTotal,
        },
        recentAttendance: recentAtt,
        recentNotes: notes,
        upcomingHolidays,
      };
    },
    res
  );

  res.json(data);
});

export default router;
