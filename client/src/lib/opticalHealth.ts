export type OpticalHealthBucket = 'good' | 'warn' | 'critical' | 'unknown';

export type OpticalRxFilter = 'all' | 'weak' | 'critical' | 'unknown';

export type OpticalHealthInput = {
  rxDbm?: number | null;
  rxHealth?: string | null;
  updatedAt?: string | null;
} | null | undefined;

/** Same thresholds as NAP Boxes / GET /api/naps/grouped. */
export function opticalHealthBucket(optical: OpticalHealthInput): OpticalHealthBucket {
  if (!optical || optical.rxDbm == null || !Number.isFinite(Number(optical.rxDbm))) return 'unknown';
  const raw = String(optical.rxHealth || '')
    .trim()
    .toLowerCase();
  if (raw === 'ok' || raw === 'good') return 'good';
  if (raw === 'warn' || raw === 'warning') return 'warn';
  if (raw === 'crit' || raw === 'critical') return 'critical';
  if (raw === 'unknown') return 'unknown';
  const rx = Number(optical.rxDbm);
  if (rx < -30 || rx > 0) return 'critical';
  if (rx < -27 || rx > -3) return 'warn';
  return 'good';
}

export function matchesOpticalRxFilter(optical: OpticalHealthInput, filter: OpticalRxFilter): boolean {
  if (filter === 'all') return true;
  const bucket = opticalHealthBucket(optical);
  if (filter === 'weak') return bucket === 'warn' || bucket === 'critical';
  if (filter === 'critical') return bucket === 'critical';
  return bucket === 'unknown';
}

/** Newest `optical.updatedAt` in a list, or null when every row is missing a timestamp. */
export function freshestOpticalUpdatedAt(
  rows: Array<{ optical?: { updatedAt?: string | null } | null } | null | undefined>
): string | null {
  let newest: string | null = null;
  for (const row of rows) {
    const at = row?.optical?.updatedAt;
    if (!at) continue;
    if (!newest || at > newest) newest = at;
  }
  return newest;
}
