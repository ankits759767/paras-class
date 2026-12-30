import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import { UPLOADS_DIR } from '../config.js';
import { db } from '../db.js';
import { requireAuth, requireRole, canAccessClass, logAudit } from '../middleware/auth.js';
import { resolveSafeChildPath } from '../utils/security.js';
import { enqueue } from '../services/queue.js';
import { createRateLimiter } from '../middleware/botGuard.js';
import { cacheGetOrSet, cacheInvalidatePrefix } from '../services/cache.js';

const router = Router();
const uploadLimiter = createRateLimiter({ name: 'upload', max: 20, windowSec: 60 });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const ALLOWED_MIMES = new Set([
  'application/pdf',
  'text/plain',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB max
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIMES.has(file.mimetype)) {
      return cb(new Error('Unsupported file type. Allowed: PDF, PNG, JPG, WebP, DOC, DOCX, TXT.'));
    }
    cb(null, true);
  },
});

const noteMetaSchema = z.object({
  title: z.string().trim().min(2).max(120),
  description: z.string().max(400).optional().default(''),
  classGrade: z.coerce.number().int().min(6).max(12),
  subject: z.string().trim().min(2).max(60),
  visibility: z.enum(['all', 'staff_only', 'admin_only']).default('all'),
});

// List notes — strict role visibility!
// Admin sees ALL (all, staff_only, admin_only) across classes 6-12
// Staff sees (all, staff_only) for their assigned classes
// Student sees ONLY (all) for their OWN class!
router.get('/', requireAuth, async (req, res) => {
  const user = req.user;
  const requestedClass = req.query.classGrade ? Number(req.query.classGrade) : null;
  const subject = String(req.query.subject || '').trim().slice(0, 60);
  const search = String(req.query.q || '').trim().slice(0, 80);

  const cacheKey = `notes:${user.role}:${user.id}:${requestedClass || 'all'}:${subject}:${search.toLowerCase()}`;

  const data = await cacheGetOrSet(
    cacheKey,
    30,
    async () => {
      const conds = [];
      const params = [];

      if (user.role === 'student') {
        conds.push(`n.class_grade = ?`);
        params.push(user.classGrade);
        conds.push(`n.visibility = 'all'`);
      } else if (user.role === 'staff') {
        const assigned = user.assignedClasses || [];
        if (assigned.length === 0) return { notes: [] };
        conds.push(`n.visibility IN ('all','staff_only')`);
        if (requestedClass && assigned.includes(requestedClass)) {
          conds.push(`n.class_grade = ?`);
          params.push(requestedClass);
        } else if (requestedClass && !assigned.includes(requestedClass)) {
          return { notes: [] };
        } else {
          conds.push(`n.class_grade IN (${assigned.map(() => '?').join(',')})`);
          params.push(...assigned);
        }
      } else {
        // Admin sees everything
        if (requestedClass && requestedClass >= 6 && requestedClass <= 12) {
          conds.push(`n.class_grade = ?`);
          params.push(requestedClass);
        }
      }

      if (subject && subject !== 'all') {
        conds.push(`n.subject = ?`);
        params.push(subject);
      }

      if (search) {
        conds.push(`(n.title LIKE ? OR n.description LIKE ? OR n.subject LIKE ?)`);
        const like = `%${search}%`;
        params.push(like, like, like);
      }

      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

      const rows = db.all(
        `SELECT n.id, n.title, n.description, n.class_grade, n.subject, n.visibility,
                n.original_name, n.mime_type, n.file_size, n.is_webp, n.downloads,
                n.created_at, u.full_name AS uploaded_by_name, u.role AS uploaded_by_role
         FROM notes n
         LEFT JOIN users u ON u.id = n.uploaded_by
         ${where}
         ORDER BY n.created_at DESC`,
        ...params
      );

      return {
        notes: rows.map((r) => ({
          id: r.id,
          title: r.title,
          description: r.description || '',
          classGrade: r.class_grade,
          subject: r.subject,
          visibility: r.visibility,
          originalName: r.original_name,
          mimeType: r.mime_type,
          fileSize: r.file_size,
          isWebp: Boolean(r.is_webp),
          downloads: r.downloads,
          uploadedByName: r.uploaded_by_name || 'Faculty',
          uploadedByRole: r.uploaded_by_role || 'staff',
          createdAt: r.created_at,
        })),
      };
    },
    res
  );

  res.json(data);
});

// Upload note — automatically converts uploaded PNG/JPEG images to optimized WebP via sharp!
router.post(
  '/',
  requireAuth,
  requireRole('admin', 'staff'),
  uploadLimiter,
  (req, res, next) => {
    upload.single('file')(req, res, (err) => {
      if (err) return res.status(400).json({ error: err.message });
      next();
    });
  },
  async (req, res) => {
    const parsed = noteMetaSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid note metadata.' });
    }
    const meta = parsed.data;

    if (!req.file) {
      return res.status(400).json({ error: 'Please select a file to upload.' });
    }

    if (req.user.role === 'staff') {
      if (!canAccessClass(req.user, meta.classGrade)) {
        return res.status(403).json({
          error: `You can only upload notes for your assigned classes (${req.user.assignedClasses.join(', ')}).`,
        });
      }
      if (meta.visibility === 'admin_only') {
        meta.visibility = 'staff_only';
      }
    }

    let finalName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    const finalMime = req.file.mimetype;
    const finalBuffer = req.file.buffer;
    const isImage = req.file.mimetype.startsWith('image/');

    try {
      let ext = path.extname(req.file.originalname || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
      if (isImage) {
        // Sirf header padhkar jaanch; bhaari conversion queue mein hoga
        const format = await sharp(finalBuffer).metadata().then((m) => m.format, () => null);
        if (!['png', 'jpeg', 'webp'].includes(format)) {
          return res.status(400).json({ error: 'Image file kharab hai.' });
        }
        ext = `.${format}`;
      }
      finalName += ext || '.bin';

      const destPath = resolveSafeChildPath(UPLOADS_DIR, finalName);
      fs.writeFileSync(destPath, finalBuffer);

      const safeOrig = path
        .basename(req.file.originalname || finalName)
        .replace(/[^\w.\- ()]/g, '_');

      const info = db.run(
        `INSERT INTO notes
          (title, description, class_grade, subject, visibility, file_name, original_name, mime_type, file_size, is_webp, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        meta.title.trim(),
        meta.description.trim(),
        meta.classGrade,
        meta.subject.trim(),
        meta.visibility,
        finalName,
        safeOrig,
        finalMime,
        finalBuffer.length,
        0,
        req.user.id
      );
      if (isImage) enqueue('optimize-image', { noteId: Number(info.lastInsertRowid) });

      await cacheInvalidatePrefix('notes:');
      await cacheInvalidatePrefix('dash:');
      logAudit(req, 'NOTE_UPLOAD', 'notes', `Class ${meta.classGrade} ${meta.subject}: ${meta.title}`);

      res.status(201).json({
        ok: true,
        id: Number(info.lastInsertRowid),
        optimizing: isImage,
        fileSize: finalBuffer.length,
      });
    } catch (err) {
      res.status(500).json({ error: 'Failed to process uploaded file.' });
    }
  }
);

// Protected RBAC download endpoint (prevents unauthorized cross-role/cross-class access!)
router.get('/:id/download', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid note ID.' });

  const note = db.get('SELECT * FROM notes WHERE id = ?', id);
  if (!note) return res.status(404).json({ error: 'Note not found.' });

  // Strict RBAC check
  if (req.user.role === 'student') {
    if (note.visibility !== 'all' || note.class_grade !== req.user.classGrade) {
      return res.status(403).json({ error: 'You do not have permission to access this note.' });
    }
  } else if (req.user.role === 'staff') {
    if (note.visibility === 'admin_only' || !canAccessClass(req.user, note.class_grade)) {
      return res.status(403).json({ error: 'Access restricted to authorized staff/admin.' });
    }
  }

  let filePath;
  try {
    filePath = resolveSafeChildPath(UPLOADS_DIR, note.file_name);
  } catch {
    return res.status(400).json({ error: 'Invalid file reference.' });
  }
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'File no longer exists on server.' });
  }

  db.run('UPDATE notes SET downloads = downloads + 1 WHERE id = ?', id);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', note.mime_type);
  const inline = req.query.inline === '1' && note.mime_type.startsWith('image/');
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename="${note.original_name.replace(/"/g, '')}"`
  );
  fs.createReadStream(filePath).pipe(res);
});

router.delete('/:id', requireAuth, requireRole('admin', 'staff'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid note ID.' });

  const note = db.get('SELECT * FROM notes WHERE id = ?', id);
  if (!note) return res.status(404).json({ error: 'Note not found.' });

  if (req.user.role === 'staff' && note.uploaded_by !== req.user.id) {
    return res.status(403).json({ error: 'Staff can only delete notes they uploaded.' });
  }

  try {
    const filePath = resolveSafeChildPath(UPLOADS_DIR, note.file_name);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore missing file
  }
  db.run('DELETE FROM notes WHERE id = ?', id);
  await cacheInvalidatePrefix('notes:');
  await cacheInvalidatePrefix('dash:');
  logAudit(req, 'NOTE_DELETE', 'notes', `Deleted note #${id}`);
  res.json({ ok: true });
});

export default router;
