// Existing users ko Firebase Authentication mein daalta hai (passwords wahi rehte hain).
// Usage: npm run firebase:migrate            (--link-existing: Firebase mein pehle se bane email ko jod de)
import crypto from 'node:crypto';
import { initDatabase, db } from '../db.js';
import { firebaseAdmin } from '../services/firebaseAuth.js';

const auth = firebaseAdmin();
if (!auth) {
  console.error('Pehle .env mein FIREBASE_API_KEY aur FIREBASE_SERVICE_ACCOUNT_PATH set karein.');
  process.exit(1);
}
initDatabase();
const linkExisting = process.argv.includes('--link-existing');
const users = db.all('SELECT id, email, full_name, password_hash, is_active FROM users WHERE firebase_uid IS NULL');
const save = (uid, id) => db.run('UPDATE users SET firebase_uid = ? WHERE id = ?', uid, id);
const pending = { bcrypt: [], scrypt: [] };

for (const u of users) {
  const existing = await auth.getUserByEmail(u.email).catch((e) => {
    if (e.code === 'auth/user-not-found') return null;
    throw e;
  });
  if (existing) {
    if (linkExisting) { save(existing.uid, u.id); console.log(`Linked: ${u.email}`); }
    else console.warn(`SKIP (Firebase mein pehle se hai): ${u.email}. Aapne banaya ho to --link-existing chalayein.`);
    continue;
  }
  const record = { uid: `pc-${crypto.randomUUID()}`, email: u.email, displayName: u.full_name, disabled: !u.is_active };
  if (u.password_hash.startsWith('$2')) {
    pending.bcrypt.push({ id: u.id, ...record, passwordHash: Buffer.from(u.password_hash) });
  } else {
    const [salt, key] = u.password_hash.split(':');
    pending.scrypt.push({ id: u.id, ...record, passwordHash: Buffer.from(key, 'hex'), passwordSalt: Buffer.from(salt) });
  }
}

const hashOptions = {
  bcrypt: { algorithm: 'BCRYPT' },
  // Node crypto.scryptSync ke default parameters
  scrypt: { algorithm: 'STANDARD_SCRYPT', memoryCost: 16384, blockSize: 8, parallelization: 1, derivedKeyLength: 64 },
};
for (const [kind, list] of Object.entries(pending)) {
  for (let i = 0; i < list.length; i += 1000) {
    const batch = list.slice(i, i + 1000);
    const result = await auth.importUsers(batch.map(({ id, ...r }) => r), { hash: hashOptions[kind] });
    const failed = new Map(result.errors.map((e) => [e.index, e.error.message]));
    batch.forEach((r, n) => {
      if (failed.has(n)) console.error(`FAILED ${r.email}: ${failed.get(n)}`);
      else { save(r.uid, r.id); console.log(`Imported: ${r.email}`); }
    });
  }
}
console.log('Done.');
process.exit(0);
