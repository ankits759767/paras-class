import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import { DATA_DIR, DEFAULT_CLASS_FEES } from '../config.js';
import { db } from '../db.js';
import { requireAuth, requireRole, logAudit } from '../middleware/auth.js';
import { sanitizeHexColor } from '../utils/security.js';
import { cacheGetOrSet, cacheInvalidatePrefix } from '../services/cache.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.mimetype)) {
      return cb(new Error('Logo must be PNG, JPEG, or WebP.'));
    }
    cb(null, true);
  },
});

const settingsSchema = z.object({
  institute_name: z.string().min(2).max(80).optional(),
  tagline: z.string().min(2).max(140).optional(),
  academic_year: z.string().max(20).optional(),
  primary_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  accent_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  surface_tint: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  animations_enabled: z.enum(['true', 'false']).optional(),
  contact_phone: z.string().max(30).optional(),
  contact_email: z.union([z.email().max(100), z.literal('')]).optional(),
  address: z.string().max(200).optional(),
  reminder_day: z.coerce.number().int().min(1).max(28).optional(),
  reminder_template: z.string().min(10).max(600).optional(),
  upi_id: z.union([z.string().trim().regex(/^[A-Za-z0-9._-]{2,60}@[A-Za-z][A-Za-z0-9.-]{1,60}$/, 'UPI ID galat hai (jaise name@okaxis).'), z.literal('')]).optional(),
  class_fees: z.partialRecord(z.enum(['6', '7', '8', '9', '10', '11', '12']), z.coerce.number().int().min(0).max(100000)).optional(),
});

// Public branding endpoint (cached in Redis/L1) so login & PWA theme instantly!
router.get('/public', async (req, res) => {
  const data = await cacheGetOrSet(
    'settings:public',
    120,
    async () => {
      const rows = db.all('SELECT key, value FROM settings');
      const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
      let classFees = DEFAULT_CLASS_FEES;
      try {
        if (map.class_fees) classFees = JSON.parse(map.class_fees);
      } catch {
        classFees = DEFAULT_CLASS_FEES;
      }
      return {
        institute_name: map.institute_name || 'Paras Coaching',
        tagline: map.tagline || 'Focused Excellence for Classes 6 to 12',
        academic_year: map.academic_year || '2026–27',
        primary_color: sanitizeHexColor(map.primary_color, '#0F5132'),
        accent_color: sanitizeHexColor(map.accent_color, '#D97706'),
        surface_tint: sanitizeHexColor(map.surface_tint, '#FAF8F4'),
        animations_enabled: map.animations_enabled !== 'false',
        logo_url: map.logo_url || '/assets/paras-logo.webp',
        contact_phone: map.contact_phone || '',
        contact_email: map.contact_email || '',
        address: map.address || '',
        reminder_day: Number(map.reminder_day || 1),
        reminder_template: map.reminder_template || '',
        upi_id: map.upi_id || '',
        class_fees: classFees,
      };
    },
    res
  );
  res.json(data);
});

router.put('/', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings.' });
  }
  const d = parsed.data;

  db.transaction(() => {
    for (const [key, val] of Object.entries(d)) {
      if (val === undefined) continue;
      let stored = String(val);
      if (key === 'primary_color') stored = sanitizeHexColor(stored, '#0F5132');
      if (key === 'accent_color') stored = sanitizeHexColor(stored, '#D97706');
      if (key === 'surface_tint') stored = sanitizeHexColor(stored, '#FAF8F4');
      if (key === 'class_fees') stored = JSON.stringify(val);

      db.run(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
        key,
        stored
      );
    }
  });

  await cacheInvalidatePrefix('settings:');
  await cacheInvalidatePrefix('fees:');
  logAudit(req, 'SETTINGS_UPDATE', 'settings', 'Updated coaching branding & customization');

  res.json({ ok: true });
});

// Upload custom coaching logo -> auto-converted to 160x160 WebP!
router.post(
  '/logo',
  requireAuth,
  requireRole('admin'),
  (req, res, next) => {
    upload.single('logo')(req, res, (err) => {
      if (err) return res.status(400).json({ error: err.message });
      next();
    });
  },
  async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'Please select a logo image.' });
    const outPath = path.join(DATA_DIR, 'custom-logo.webp');
    await sharp(req.file.buffer)
      .resize(192, 192, { fit: 'cover' })
      .webp({ quality: 88 })
      .toFile(outPath);

    const url = `/assets/custom-logo.webp?v=${Date.now()}`;
    db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES ('logo_url', ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
      url
    );
    await cacheInvalidatePrefix('settings:');
    logAudit(req, 'LOGO_UPLOAD', 'settings', 'Converted custom logo to WebP');
    res.json({ ok: true, logo_url: url });
  }
);

export default router;
