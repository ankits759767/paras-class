import crypto from 'node:crypto';
import { db } from '../db.js';

/** Same Idempotency-Key dobara aaye to kaam dobara nahi hota, pehla jawab milta hai. */
export function idempotent(req, res, next) {
  const key = String(req.headers['idempotency-key'] || '');
  if (!/^[A-Za-z0-9-]{16,80}$/.test(key)) {
    return res.status(400).json({ error: 'Idempotency-Key header zaroori hai. Page refresh karein.' });
  }
  const userId = req.user.id;
  const hash = crypto
    .createHash('sha256')
    .update(`${req.method} ${req.baseUrl}${req.path} ${JSON.stringify(req.body ?? {})}`)
    .digest('hex');

  const inserted = db.run(
    'INSERT OR IGNORE INTO idempotency_keys (user_id, key, request_hash) VALUES (?, ?, ?)',
    userId, key, hash
  );
  if (!inserted.changes) {
    const row = db.get('SELECT * FROM idempotency_keys WHERE user_id = ? AND key = ?', userId, key);
    if (row.request_hash !== hash) {
      return res.status(422).json({ error: 'Ye key kisi aur request mein use ho chuki hai.' });
    }
    if (!row.response) return res.status(409).json({ error: 'Ye request abhi process ho rahi hai.' });
    res.setHeader('Idempotent-Replayed', 'true');
    return res.status(row.status).json(JSON.parse(row.response));
  }

  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode < 400) {
      db.run('UPDATE idempotency_keys SET status = ?, response = ? WHERE user_id = ? AND key = ?',
        res.statusCode, JSON.stringify(body), userId, key);
    } else {
      // Fail hua to usi key se dobara try karne dein
      db.run('DELETE FROM idempotency_keys WHERE user_id = ? AND key = ?', userId, key);
    }
    return json(body);
  };
  next();
}
