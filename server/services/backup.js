import fs from 'node:fs';
import path from 'node:path';
import { BACKUP_DIR, BACKUP_KEEP, DATA_DIR, UPLOADS_DIR } from '../config.js';
import { db } from '../db.js';

/** Database (consistent snapshot) + uploads + logo. Purane backups hata deta hai. */
export function createBackup() {
  const name = `backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const tmp = path.join(BACKUP_DIR, `.${name}.tmp`);
  fs.mkdirSync(tmp, { recursive: true });

  db.run('VACUUM INTO ?', path.join(tmp, 'paras-coaching.db')); // chalte server par bhi safe
  if (fs.existsSync(UPLOADS_DIR)) fs.cpSync(UPLOADS_DIR, path.join(tmp, 'uploads'), { recursive: true });
  const logo = path.join(DATA_DIR, 'custom-logo.webp');
  if (fs.existsSync(logo)) fs.copyFileSync(logo, path.join(tmp, 'custom-logo.webp'));

  const dest = path.join(BACKUP_DIR, name);
  fs.renameSync(tmp, dest); // adhoora backup kabhi "poora" nahi dikhega

  const all = fs.readdirSync(BACKUP_DIR).filter((d) => d.startsWith('backup-')).sort();
  for (const old of all.slice(0, Math.max(0, all.length - BACKUP_KEEP))) {
    fs.rmSync(path.join(BACKUP_DIR, old), { recursive: true, force: true });
  }
  return { folder: dest };
}
