import { getCurrentMonthKey, addMonths } from '../config.js';
import { db } from '../db.js';
import { cacheInvalidatePrefix } from './cache.js';

/** Kaunse mahine cover honge. */
export function monthsToCover(paidUntil, count) {
  const curr = getCurrentMonthKey();
  const base = paidUntil && paidUntil >= curr ? addMonths(paidUntil, 1) : curr;
  return Array.from({ length: count }, (_, i) => addMonths(base, i));
}

/** Receipt + paid_until update. Hamesha db.transaction() ke andar call karein. */
export function writeFeePayment({ studentId, receiptNo, amount, monthsCount, mode, referenceId, recordedBy }) {
  const { paid_until: paidUntil } = db.get('SELECT paid_until FROM users WHERE id = ?', studentId);
  const monthsCovered = monthsToCover(paidUntil, monthsCount);
  const paidUntilAfter = monthsCovered.at(-1);
  db.run(
    `INSERT INTO fee_payments (student_id, receipt_no, amount, months_covered, paid_until_after, mode, reference_id, recorded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    studentId, receiptNo, amount, JSON.stringify(monthsCovered), paidUntilAfter, mode, referenceId, recordedBy
  );
  db.run('UPDATE users SET paid_until = ? WHERE id = ?', paidUntilAfter, studentId);
  return { monthsCovered, paidUntilAfter };
}

export async function invalidateFeeCaches() {
  await cacheInvalidatePrefix('fees:');
  await cacheInvalidatePrefix('students:');
  await cacheInvalidatePrefix('dash:');
}
