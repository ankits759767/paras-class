// Usage: npm run set-password -- admin@parascoaching.in
import readline from 'node:readline/promises';
import { initDatabase, db } from '../db.js';
import { hashPassword } from '../utils/security.js';
import { firebaseAdmin } from '../services/firebaseAuth.js';
import { newPassword } from '../utils/validators.js';

initDatabase();
const email = String(process.argv[2] || '').trim().toLowerCase();
const user = db.get('SELECT id, firebase_uid FROM users WHERE email = ?', email);
if (!user) {
  console.error('User nahi mila. Usage: npm run set-password -- email@example.com');
  process.exit(1);
}
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const password = await rl.question('Naya password: ');
rl.close();
const parsed = newPassword.safeParse(password);
if (!parsed.success) {
  console.error(parsed.error.issues[0].message);
  process.exit(1);
}
if (user.firebase_uid && !firebaseAdmin()) {
  console.error('Ye user Firebase par hai. .env mein Firebase settings lagakar chalayein.');
  process.exit(1);
}
if (user.firebase_uid) {
  await firebaseAdmin().updateUser(user.firebase_uid, { password });
  await firebaseAdmin().revokeRefreshTokens(user.firebase_uid);
}
db.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(password), user.id);
db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
console.log('Password badal gaya.');
process.exit(0);
