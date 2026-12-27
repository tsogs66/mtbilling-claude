/** Format a SQLite / ISO timestamp in the viewer's local timezone. */
export function formatLocalDateTime(raw?: string | null, opts?: { withSeconds?: boolean }) {
  const s = String(raw || '').trim();
  if (!s) return '—';
  const normalized = (() => {
    if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) return s;
    if (s.includes('T')) return `${s}Z`;
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s)) return `${s.replace(' ', 'T')}Z`;
    return s;
  })();
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) {
    return s.replace('T', ' ').slice(0, opts?.withSeconds ? 19 : 16);
  }
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(opts?.withSeconds ? { second: '2-digit' } : {}),
  });
}

export function formatLocalDate(raw?: string | null) {
  const s = String(raw || '').trim();
  if (!s) return '—';
  const day = s.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(day) && s.length <= 10) {
    const d = new Date(`${day}T00:00:00`);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    }
  }
  return formatLocalDateTime(s).replace(/,?\s+\d{1,2}:\d{2}.*$/, '');
}
