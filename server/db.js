import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import {
  DATA_DIR,
  DB_PATH,
  UPLOADS_DIR,
  DEFAULT_CLASS_FEES,
  getCurrentMonthKey,
  getTodayDateKey,
  addMonths,
} from './config.js';
import { hashPassword } from './utils/security.js';

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

export const queryContext = new AsyncLocalStorage();

const rawDb = new DatabaseSync(DB_PATH);
rawDb.exec('PRAGMA busy_timeout = 5000;');
// Kai processes ek saath start hon to WAL switch turant "locked" de sakta hai, isliye retry
for (let attempt = 1; ; attempt++) {
  try {
    rawDb.exec('PRAGMA journal_mode = WAL;');
    break;
  } catch (err) {
    if (attempt >= 50) throw err;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}
rawDb.exec('PRAGMA foreign_keys = ON;');

const dbMetrics = {
  totalQueries: 0,
  recentRequests: [],
};

function trackQuery(sql) {
  dbMetrics.totalQueries += 1;
  const ctx = queryContext.getStore();
  if (ctx) {
    ctx.count += 1;
    if (ctx.samples.length < 10) {
      ctx.samples.push(sql.replace(/\s+/g, ' ').trim().slice(0, 90));
    }
  }
}

export function recordRequestQueryStats(pathStr, method, count, durationMs) {
  dbMetrics.recentRequests.unshift({
    path: pathStr,
    method,
    queryCount: count,
    durationMs: Number(durationMs.toFixed(2)),
    at: new Date().toISOString(),
  });
  if (dbMetrics.recentRequests.length > 25) {
    dbMetrics.recentRequests.length = 25;
  }
}

export function getDbMetrics() {
  const avg =
    dbMetrics.recentRequests.length > 0
      ? dbMetrics.recentRequests.reduce((acc, r) => acc + r.queryCount, 0) /
        dbMetrics.recentRequests.length
      : 0;
  return {
    totalQueries: dbMetrics.totalQueries,
    avgQueriesPerRequest: Number(avg.toFixed(2)),
    nPlusOneDetected: dbMetrics.recentRequests.some((r) => r.queryCount > 12),
    recentRequests: dbMetrics.recentRequests.slice(0, 12),
  };
}

/**
 * Instrumented parameterized SQL helpers (prevents SQL injection + counts queries per request).
 */
export const db = {
  exec(sql) {
    return rawDb.exec(sql);
  },
  get(sql, ...params) {
    trackQuery(sql);
    return rawDb.prepare(sql).get(...params);
  },
  all(sql, ...params) {
    trackQuery(sql);
    return rawDb.prepare(sql).all(...params);
  },
  run(sql, ...params) {
    trackQuery(sql);
    return rawDb.prepare(sql).run(...params);
  },
  transaction(fn) {
    rawDb.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      rawDb.exec('COMMIT;');
      return result;
    } catch (err) {
      rawDb.exec('ROLLBACK;');
      throw err;
    }
  },
};

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','staff','student')),
      phone TEXT DEFAULT '',
      class_grade INTEGER CHECK(class_grade IS NULL OR (class_grade BETWEEN 6 AND 12)),
      assigned_classes TEXT DEFAULT '[]',
      subject_specialty TEXT DEFAULT '',
      roll_no TEXT DEFAULT '',
      parent_name TEXT DEFAULT '',
      parent_phone TEXT DEFAULT '',
      monthly_fee INTEGER DEFAULT 0,
      paid_until TEXT DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      ip_address TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('admin','staff','student')),
      class_grade INTEGER CHECK(class_grade IS NULL OR (class_grade BETWEEN 6 AND 12)),
      date TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('present','absent','late','holiday','leave')),
      remark TEXT DEFAULT '',
      marked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, date)
    );

    CREATE TABLE IF NOT EXISTS holidays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      type TEXT NOT NULL DEFAULT 'holiday' CHECK(type IN ('holiday','exam_break','festival','maintenance')),
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      class_grade INTEGER NOT NULL CHECK(class_grade BETWEEN 6 AND 12),
      subject TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'all' CHECK(visibility IN ('all','staff_only','admin_only')),
      file_name TEXT NOT NULL,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL DEFAULT 0,
      is_webp INTEGER NOT NULL DEFAULT 0,
      uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      downloads INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS fee_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      receipt_no TEXT NOT NULL UNIQUE,
      amount INTEGER NOT NULL,
      months_covered TEXT NOT NULL DEFAULT '[]',
      paid_until_after TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'upi' CHECK(mode IN ('upi','cash','card','bank','razorpay')),
      reference_id TEXT DEFAULT '',
      recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      paid_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payment_orders (
      order_id TEXT PRIMARY KEY,
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      amount INTEGER NOT NULL,
      months_count INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'created' CHECK(status IN ('created','paid')),
      payment_id TEXT UNIQUE,
      receipt_no TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS upi_claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      amount INTEGER NOT NULL,
      months_count INTEGER NOT NULL,
      utr TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
      receipt_no TEXT,
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- Ek UTR ek hi baar, aur ek student ki ek hi pending payment
    CREATE UNIQUE INDEX IF NOT EXISTS idx_upi_utr ON upi_claims(utr) WHERE status != 'rejected';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_upi_pending ON upi_claims(student_id) WHERE status = 'pending';

    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','done','failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      run_at INTEGER NOT NULL DEFAULT (unixepoch()),
      locked_at INTEGER,
      dedupe_key TEXT UNIQUE,
      result TEXT,
      last_error TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, run_at);

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      user_id INTEGER NOT NULL,
      key TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      status INTEGER,
      response TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      PRIMARY KEY (user_id, key)
    );

    CREATE TABLE IF NOT EXISTS fee_reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      billing_month TEXT NOT NULL,
      parent_name TEXT DEFAULT '',
      parent_phone TEXT DEFAULT '',
      amount_due INTEGER NOT NULL,
      channel TEXT NOT NULL DEFAULT 'whatsapp_ready',
      message_body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'sent' CHECK(status IN ('sent','queued_fallback','failed')),
      sent_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(student_id, billing_month)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      entity TEXT DEFAULT '',
      detail TEXT DEFAULT '',
      ip_address TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_users_role_class ON users(role, class_grade, is_active);
    CREATE INDEX IF NOT EXISTS idx_attendance_date_role ON attendance(date, role, class_grade);
    CREATE INDEX IF NOT EXISTS idx_attendance_user_date ON attendance(user_id, date);
    CREATE INDEX IF NOT EXISTS idx_notes_class_vis ON notes(class_grade, visibility, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_fee_payments_student ON fee_payments(student_id, paid_at DESC);
    CREATE INDEX IF NOT EXISTS idx_fee_reminders_month ON fee_reminders(billing_month, student_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_hash ON sessions(token_hash);
  `);

  // Transaction: kai replicas ek saath start hon to column do baar add na ho
  db.transaction(() => {
    if (!db.all('PRAGMA table_info(users)').some((c) => c.name === 'firebase_uid')) {
      db.exec('ALTER TABLE users ADD COLUMN firebase_uid TEXT');
    }
  });
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_uid ON users(firebase_uid)');

  seedIfEmpty();
}

function seedSampleNoteFile(filename, content) {
  const fullPath = path.join(UPLOADS_DIR, filename);
  if (!fs.existsSync(fullPath)) {
    fs.writeFileSync(fullPath, content, 'utf8');
  }
  return fs.statSync(fullPath).size;
}

function seedIfEmpty() {
  const hasUsers = () => db.get('SELECT COUNT(*) AS cnt FROM users').cnt > 0;
  if (hasUsers()) return;
  // Hash transaction ke bahar (bcrypt slow hai, lock lamba na ho)
  const adminHash = hashPassword('Admin@123');
  const staffHash = hashPassword('Staff@123');
  const studentHash = hashPassword('Student@123');

  console.log('[DB] Seeding Paras Coaching sample data for classes 6–12...');
  const currMonth = getCurrentMonthKey();
  const prevMonth = addMonths(currMonth, -1);
  const twoMonthsAgo = addMonths(currMonth, -2);
  const nextMonth = addMonths(currMonth, 1);
  const twoMonthsAhead = addMonths(currMonth, 2);
  const today = getTodayDateKey();

  const defaultSettings = {
    institute_name: 'Paras Coaching',
    tagline: 'Focused Excellence for Classes 6 to 12',
    academic_year: '2026–27',
    primary_color: '#0F5132',
    accent_color: '#D97706',
    surface_tint: '#FAF8F4',
    animations_enabled: 'true',
    logo_url: '/assets/paras-logo.webp',
    contact_phone: '+91 98765 43210',
    contact_email: 'info@parascoaching.in',
    address: 'Sector 14, Main Academic Road, Near City Library',
    reminder_day: '1',
    reminder_template:
      'Namaste {parent_name}, {institute_name} ki taraf se reminder hai ki {student_name} (Class {class_grade}) ki {month_label} mahine ki fees ₹{amount} pending hai. Kripya samay par jama karein. Dhanyawad!',
    class_fees: JSON.stringify(DEFAULT_CLASS_FEES),
  };

  db.transaction(() => {
    if (hasUsers()) return; // doosre replica ne seed kar diya
    for (const [k, v] of Object.entries(defaultSettings)) {
      db.run('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', k, v);
    }

    // 1. Admin
    const adminRes = db.run(
      `INSERT INTO users (full_name, email, password_hash, role, phone)
       VALUES (?, ?, ?, 'admin', ?)`,
      'Paras Sharma',
      'admin@parascoaching.in',
      adminHash,
      '9876543210'
    );
    const adminId = Number(adminRes.lastInsertRowid);

    // 2. Staff teachers
    const staffSeed = [
      {
        name: 'Rajesh Verma',
        email: 'teacher@parascoaching.in',
        phone: '9811122233',
        classes: [9, 10, 11, 12],
        subject: 'Mathematics',
      },
      {
        name: 'Sunita Nair',
        email: 'sunita.staff@parascoaching.in',
        phone: '9811122244',
        classes: [6, 7, 8, 9],
        subject: 'Science',
      },
      {
        name: 'Vikramaditya Joshi',
        email: 'vikram.staff@parascoaching.in',
        phone: '9811122255',
        classes: [11, 12],
        subject: 'Physics',
      },
      {
        name: 'Meenakshi Gupta',
        email: 'meenakshi.staff@parascoaching.in',
        phone: '9811122266',
        classes: [6, 7, 8, 10],
        subject: 'English',
      },
    ];

    const staffIds = [];
    for (const s of staffSeed) {
      const r = db.run(
        `INSERT INTO users (full_name, email, password_hash, role, phone, assigned_classes, subject_specialty)
         VALUES (?, ?, ?, 'staff', ?, ?, ?)`,
        s.name,
        s.email,
        staffHash,
        s.phone,
        JSON.stringify(s.classes),
        s.subject
      );
      staffIds.push(Number(r.lastInsertRowid));
    }

    // 3. Students across EVERY class 6–12 (3 students per class = 21 students)
    const studentsByClass = {
      6: [
        ['Aryan Tiwari', 'aryan.6@parascoaching.in', 'Ramesh Tiwari', '9820011001', currMonth],
        ['Khushi Yadav', 'khushi.6@parascoaching.in', 'Suresh Yadav', '9820011002', prevMonth],
        ['Reyansh Kulkarni', 'reyansh.6@parascoaching.in', 'Amit Kulkarni', '9820011003', nextMonth],
      ],
      7: [
        ['Diya Chatterjee', 'diya.7@parascoaching.in', 'Subhash Chatterjee', '9820011004', currMonth],
        ['Kabir Malhotra', 'kabir.7@parascoaching.in', 'Sanjay Malhotra', '9820011005', twoMonthsAgo],
        ['Anvi Dubey', 'anvi.7@parascoaching.in', 'Prakash Dubey', '9820011006', nextMonth],
      ],
      8: [
        ['Vihaan Saxena', 'vihaan.8@parascoaching.in', 'Deepak Saxena', '9820011007', prevMonth],
        ['Ishita Mishra', 'ishita.8@parascoaching.in', 'Manoj Mishra', '9820011008', currMonth],
        ['Shaurya Patel', 'shaurya.8@parascoaching.in', 'Kiran Patel', '9820011009', nextMonth],
      ],
      9: [
        ['Riya Banerjee', 'riya.9@parascoaching.in', 'Ashok Banerjee', '9820011010', currMonth],
        ['Aditya Chauhan', 'aditya.9@parascoaching.in', 'Rajeev Chauhan', '9820011011', prevMonth],
        ['Navya Iyer', 'navya.9@parascoaching.in', 'Venkat Iyer', '9820011012', twoMonthsAhead],
      ],
      10: [
        ['Aarav Sharma', 'aarav.10@parascoaching.in', 'Mohit Sharma', '9820011013', prevMonth],
        ['Ananya Singh', 'ananya.10@parascoaching.in', 'Vivek Singh', '9820011014', currMonth],
        ['Rohan Verma', 'rohan.10@parascoaching.in', 'Anil Verma', '9820011015', nextMonth],
      ],
      11: [
        ['Priya Agarwal', 'priya.11@parascoaching.in', 'Nitin Agarwal', '9820011016', currMonth],
        ['Devansh Kapoor', 'devansh.11@parascoaching.in', 'Tarun Kapoor', '9820011017', twoMonthsAgo],
        ['Sanya Mehta', 'sanya.11@parascoaching.in', 'Rakesh Mehta', '9820011018', nextMonth],
      ],
      12: [
        ['Arjun Deshmukh', 'arjun.12@parascoaching.in', 'Pravin Deshmukh', '9820011019', nextMonth],
        ['Sneha Joshi', 'sneha.12@parascoaching.in', 'Harish Joshi', '9820011020', prevMonth],
        ['Karan Rathore', 'karan.12@parascoaching.in', 'Mahendra Rathore', '9820011021', currMonth],
      ],
    };

    const studentRecords = [];
    for (const [gradeStr, list] of Object.entries(studentsByClass)) {
      const grade = Number(gradeStr);
      const fee = DEFAULT_CLASS_FEES[grade];
      list.forEach(([name, email, parentName, parentPhone, paidUntil], idx) => {
        const rollNo = `PC${grade}-${String(idx + 1).padStart(2, '0')}`;
        const r = db.run(
          `INSERT INTO users
            (full_name, email, password_hash, role, phone, class_grade, roll_no, parent_name, parent_phone, monthly_fee, paid_until)
           VALUES (?, ?, ?, 'student', ?, ?, ?, ?, ?, ?, ?)`,
          name,
          email,
          studentHash,
          parentPhone,
          grade,
          rollNo,
          parentName,
          parentPhone,
          fee,
          paidUntil
        );
        const studentId = Number(r.lastInsertRowid);
        studentRecords.push({ id: studentId, grade, fee, paidUntil, name, parentName, parentPhone });

        // Seed payment receipt for their last paid month
        db.run(
          `INSERT INTO fee_payments (student_id, receipt_no, amount, months_covered, paid_until_after, mode, reference_id, recorded_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          studentId,
          `PC-SEED-${grade}${idx + 1}`,
          fee,
          JSON.stringify([paidUntil]),
          paidUntil,
          idx % 2 === 0 ? 'upi' : 'cash',
          idx % 2 === 0 ? `UPI${grade}009${idx}42` : 'CASH-DESK',
          adminId
        );
      });
    }

    // 4. Seed recent 6 days of attendance (excluding Sundays)
    const now = new Date();
    const recentDates = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      if (d.getDay() !== 0) {
        recentDates.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
      }
    }

    recentDates.forEach((dateStr, dIdx) => {
      db.run(
        `INSERT OR IGNORE INTO attendance (user_id, role, class_grade, date, status, marked_by)
         VALUES (?, 'admin', NULL, ?, 'present', ?)`,
        adminId,
        dateStr,
        adminId
      );
      staffIds.forEach((sid, sIdx) => {
        const status = dIdx === 2 && sIdx === 3 ? 'leave' : 'present';
        db.run(
          `INSERT OR IGNORE INTO attendance (user_id, role, class_grade, date, status, marked_by)
           VALUES (?, 'staff', NULL, ?, ?, ?)`,
          sid,
          dateStr,
          status,
          adminId
        );
      });
      studentRecords.forEach((st, stIdx) => {
        let status = 'present';
        if ((stIdx + dIdx) % 9 === 0) status = 'absent';
        else if ((stIdx + dIdx) % 13 === 0) status = 'late';
        db.run(
          `INSERT OR IGNORE INTO attendance (user_id, role, class_grade, date, status, marked_by)
           VALUES (?, 'student', ?, ?, ?, ?)`,
          st.id,
          st.grade,
          dateStr,
          status,
          staffIds[0]
        );
      });
    });

    // Ensure today is seeded cleanly
    db.run(
      `INSERT OR IGNORE INTO attendance (user_id, role, class_grade, date, status, marked_by)
       VALUES (?, 'admin', NULL, ?, 'present', ?)`,
      adminId,
      today,
      adminId
    );

    // 5. Holidays (upcoming & monthly)
    const currYear = now.getFullYear();
    const currMon = String(now.getMonth() + 1).padStart(2, '0');
    const nextMonthDate = new Date(currYear, now.getMonth() + 1, 1);
    const nextMon = String(nextMonthDate.getMonth() + 1).padStart(2, '0');
    const nextYr = nextMonthDate.getFullYear();

    const holidays = [
      [`${nextYr}-${nextMon}-01`, 'New Year Academic Break', 'Institute closed for New Year celebration.', 'festival'],
      [`${nextYr}-${nextMon}-14`, 'Makar Sankranti Holiday', 'Scheduled festival holiday for all batches (6–12).', 'festival'],
      [`${nextYr}-${nextMon}-26`, 'Republic Day', 'National holiday — flag hoisting at 8:30 AM, no regular classes.', 'holiday'],
      [`${currYear}-${currMon}-25`, 'Winter Festival Holiday', 'Closed for annual winter festival.', 'festival'],
    ];
    for (const [date, title, desc, type] of holidays) {
      db.run(
        `INSERT OR IGNORE INTO holidays (date, title, description, type, created_by)
         VALUES (?, ?, ?, ?, ?)`,
        date,
        title,
        desc,
        type,
        adminId
      );
    }

    // 6. Seed Notes across classes 6–12 (with role-scoped visibility!)
    const notesSeed = [
      {
        grade: 6,
        subject: 'Mathematics',
        title: 'Fractions & Decimals Formula Sheet',
        desc: 'Quick revision rules with 15 solved practice problems.',
        vis: 'all',
        by: staffIds[1],
        file: 'class6-fractions-sheet.txt',
        content: 'PARAS COACHING — CLASS 6 MATHEMATICS\nChapter: Fractions & Decimals\n\n1. Equivalent fractions multiply/divide numerator and denominator by the same non-zero number.\n2. Addition: Find LCM of denominators first.\n3. Decimal place value: tenths (0.1), hundredths (0.01), thousandths (0.001).\n',
      },
      {
        grade: 7,
        subject: 'Science',
        title: 'Heat & Temperature Lab Notes',
        desc: 'Conduction, convection, and radiation comparisons.',
        vis: 'all',
        by: staffIds[1],
        file: 'class7-heat-notes.txt',
        content: 'PARAS COACHING — CLASS 7 SCIENCE\nChapter: Heat & Temperature\n\nConduction: Solids\nConvection: Liquids & Gases\nRadiation: Requires no medium (e.g., sunlight).\n',
      },
      {
        grade: 8,
        subject: 'English',
        title: 'Active & Passive Voice Master Guide',
        desc: 'Complete tense conversion table and exam worksheet.',
        vis: 'all',
        by: staffIds[3],
        file: 'class8-voice-guide.txt',
        content: 'PARAS COACHING — CLASS 8 ENGLISH\nGrammar: Active & Passive Voice\n\nSimple Present: is/am/are + V3\nSimple Past: was/were + V3\nPresent Continuous: is/am/are + being + V3\n',
      },
      {
        grade: 9,
        subject: 'Mathematics',
        title: 'Polynomials & Identities Summary',
        desc: 'All algebraic identities with board-level examples.',
        vis: 'all',
        by: staffIds[0],
        file: 'class9-polynomials.txt',
        content: 'PARAS COACHING — CLASS 9 MATHEMATICS\nChapter: Polynomials\n\n(a+b)^2 = a^2 + 2ab + b^2\n(a-b)^2 = a^2 - 2ab + b^2\na^3 + b^3 = (a+b)(a^2 - ab + b^2)\n',
      },
      {
        grade: 10,
        subject: 'Mathematics',
        title: 'Trigonometry Board Revision Notes',
        desc: 'Standard angle value table, identities, and height & distance tips.',
        vis: 'all',
        by: staffIds[0],
        file: 'class10-trigonometry-revision.txt',
        content: 'PARAS COACHING — CLASS 10 MATHEMATICS\nTrigonometric Identities:\n1. sin²θ + cos²θ = 1\n2. 1 + tan²θ = sec²θ\n3. 1 + cot²θ = cosec²θ\n\nBoard Exam Tip: Always convert tan/cot/sec/cosec to sin & cos first!\n',
      },
      {
        grade: 10,
        subject: 'Physics',
        title: 'Electricity & Ohm’s Law Numericals',
        desc: 'Series/parallel resistance circuits and power formulas.',
        vis: 'all',
        by: staffIds[0],
        file: 'class10-electricity-numericals.txt',
        content: 'PARAS COACHING — CLASS 10 SCIENCE (PHYSICS)\nV = I * R\nP = V * I = I²R = V²/R\nSeries: R_eq = R1 + R2 + R3\nParallel: 1/R_eq = 1/R1 + 1/R2 + 1/R3\n',
      },
      {
        grade: 10,
        subject: 'Mathematics',
        title: 'Staff Answer Key — Pre-Board Mock 2',
        desc: 'Internal faculty marking scheme (hidden from students).',
        vis: 'staff_only',
        by: staffIds[0],
        file: 'class10-staff-answer-key.txt',
        content: 'CONFIDENTIAL — STAFF ONLY\nClass 10 Pre-Board Mock 2 Marking Scheme\nAward step marks for formula selection.\n',
      },
      {
        grade: 11,
        subject: 'Physics',
        title: 'Kinematics & Projectile Motion',
        desc: 'Derivations for range, maximum height, and time of flight.',
        vis: 'all',
        by: staffIds[2],
        file: 'class11-kinematics.txt',
        content: 'PARAS COACHING — CLASS 11 PHYSICS\nProjectile Motion:\nT = 2u sinθ / g\nH_max = u² sin²θ / (2g)\nR = u² sin2θ / g\n',
      },
      {
        grade: 12,
        subject: 'Physics',
        title: 'Electrostatics & Gauss Law Sheet',
        desc: 'Board + JEE important derivations and PYQs.',
        vis: 'all',
        by: staffIds[2],
        file: 'class12-electrostatics.txt',
        content: 'PARAS COACHING — CLASS 12 PHYSICS\nCoulomb Law: F = k q1 q2 / r²\nGauss Law: ∮ E·dA = q_enclosed / ε0\n',
      },
      {
        grade: 12,
        subject: 'Mathematics',
        title: 'Admin Audit — Board Blueprint 2027',
        desc: 'Admin-only strategic syllabus review document.',
        vis: 'admin_only',
        by: adminId,
        file: 'class12-admin-blueprint.txt',
        content: 'ADMIN ONLY — PARAS COACHING\nBoard Exam 2027 Syllabus & Batch Planning\n',
      },
    ];

    for (const n of notesSeed) {
      const size = seedSampleNoteFile(n.file, n.content);
      db.run(
        `INSERT INTO notes (title, description, class_grade, subject, visibility, file_name, original_name, mime_type, file_size, is_webp, uploaded_by, downloads)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'text/plain', ?, 0, ?, ?)`,
        n.title,
        n.desc,
        n.grade,
        n.subject,
        n.vis,
        n.file,
        n.file,
        size,
        n.by,
        Math.floor(Math.random() * 18) + 4
      );
    }

    db.run(
      `INSERT INTO audit_logs (user_id, action, entity, detail, ip_address)
       VALUES (?, 'SYSTEM_INIT', 'database', 'Initial seed completed for Classes 6–12', '127.0.0.1')`,
      adminId
    );
  });
}
