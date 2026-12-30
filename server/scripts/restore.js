// PEHLE SERVER BAND KAREIN. Usage: npm run restore -- backups/backup-... --yes
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DB_PATH, DATA_DIR, UPLOADS_DIR } from '../config.js';

const [folder, confirm] = process.argv.slice(2);
const source = folder && path.resolve(folder, 'paras-coaching.db');
if (!source || !fs.existsSync(source) || confirm !== '--yes') {
  console.error('Server band karke chalayein: npm run restore -- <backup folder> --yes');
  process.exit(1);
}
const check = new DatabaseSync(source, { readOnly: true });
const ok = check.prepare('PRAGMA integrity_check').get().integrity_check === 'ok';
check.close();
if (!ok) {
  console.error('Backup database kharab hai. Koi aur backup chunein.');
  process.exit(1);
}
fs.mkdirSync(DATA_DIR, { recursive: true });
const stamp = Date.now();
for (const suffix of ['', '-wal', '-shm']) {
  // Current data delete nahi, side mein rakh dete hain
  if (fs.existsSync(DB_PATH + suffix)) fs.renameSync(DB_PATH + suffix, `${DB_PATH}.before-restore-${stamp}${suffix}`);
}
fs.copyFileSync(source, DB_PATH);
const uploads = path.resolve(folder, 'uploads');
if (fs.existsSync(uploads)) fs.cpSync(uploads, UPLOADS_DIR, { recursive: true });
const logo = path.resolve(folder, 'custom-logo.webp');
if (fs.existsSync(logo)) fs.copyFileSync(logo, path.join(DATA_DIR, 'custom-logo.webp'));
console.log('Restore ho gaya. Ab server start karein.');
