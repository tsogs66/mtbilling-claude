/**
 * BIR official-receipt series. One allocator so every payment channel that
 * issues an OR consumes the same sequence, and a failed post rolls the
 * number back with the rest of the SQLite transaction.
 */
import { db } from './db.js';

export function allocateOfficialReceiptNumber(): string {
  const s = db.prepare('SELECT bir_or_prefix, bir_or_next FROM isp_settings WHERE id = 1').get() as
    | { bir_or_prefix?: string | null; bir_or_next?: number | null }
    | undefined;
  if (!s) throw new Error('Official receipt series is not configured');
  const n = Number(s.bir_or_next) || 1;
  const prefix = String(s.bir_or_prefix || 'OR').replace(/[^A-Za-z0-9-]/g, '') || 'OR';
  db.prepare('UPDATE isp_settings SET bir_or_next = ? WHERE id = 1').run(n + 1);
  return `${prefix}-${String(n).padStart(6, '0')}`;
}
