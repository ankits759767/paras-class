import { z } from 'zod';

const isRealDate = (v) => {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

export const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date YYYY-MM-DD format mein ho.').refine(isRealDate, 'Ye date exist nahi karti.');
export const monthKey = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month YYYY-MM format mein ho.');
export const text = (min, max) => z.string().trim().min(min).max(max);
export const email = z.string().trim().toLowerCase().pipe(z.email('Sahi email daalein.').max(120));
export const phone = z.string().trim().regex(/^\+?[0-9 -]{8,20}$/, 'Sahi phone number daalein.');
export const optionalPhone = z.union([phone, z.literal('')]).optional();
// bcrypt sirf pehle 72 bytes padhta hai, isliye usse lamba password reject
export const newPassword = z
  .string()
  .min(8, 'Password kam se kam 8 characters ka ho.')
  .refine((v) => Buffer.byteLength(v, 'utf8') <= 72, 'Password bahut lamba hai.')
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), 'Password mein letter aur number dono hon.')
  .refine((v) => !['Admin@123', 'Staff@123', 'Student@123'].includes(v), 'Demo password allowed nahi hai.');
