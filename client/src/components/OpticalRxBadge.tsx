export type OpticalRxHealth = 'ok' | 'warning' | 'critical' | 'unknown' | 'warn' | 'crit' | string | null;

export type OpticalBadgeInput = {
  rxDbm?: number | null;
  rxHealth?: OpticalRxHealth;
  source?: 'olt' | 'tr069' | string | null;
  updatedAt?: string | null;
  stale?: boolean;
} | null | undefined;

type HealthTone = 'ok' | 'warn' | 'crit' | 'muted';

function normalizeHealth(health: OpticalRxHealth | undefined, rxDbm: number | null): HealthTone {
  const raw = String(health || '').trim().toLowerCase();
  if (raw === 'ok') return 'ok';
  if (raw === 'warn' || raw === 'warning') return 'warn';
  if (raw === 'crit' || raw === 'critical') return 'crit';
  if (rxDbm == null) return 'muted';
  if (rxDbm < -30 || rxDbm > 0) return 'crit';
  if (rxDbm < -27 || rxDbm > -3) return 'warn';
  return 'ok';
}

function sourceLabel(source: string | null | undefined): string | null {
  const raw = String(source || '').trim().toLowerCase();
  if (raw === 'olt') return 'OLT';
  if (raw === 'tr069' || raw === 'tr-069') return 'TR-069';
  return null;
}

function formatRx(rxDbm: number): string {
  return `${rxDbm.toFixed(1)} dBm`;
}

/** Compact age for badge tooltips, e.g. `4m ago`. */
export function formatOpticalAge(updatedAt: string | null | undefined, now = Date.now()): string | null {
  if (!updatedAt) return null;
  const t = new Date(updatedAt).getTime();
  if (Number.isNaN(t)) return null;
  const sec = Math.max(0, Math.round((now - t) / 1000));
  if (sec < 45) return 'just now';
  if (sec < 90) return '1m ago';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 48) return `${hr}h ago`;
  return `${Math.round(hr / 24)}d ago`;
}

const TONE_CLASS: Record<HealthTone, string> = {
  ok: 'bg-emerald-50 text-emerald-800 ring-emerald-200/80',
  warn: 'bg-amber-50 text-amber-800 ring-amber-200/80',
  crit: 'bg-rose-50 text-rose-800 ring-rose-200/80',
  muted: 'bg-slate-100 text-slate-400 ring-slate-200/70',
};

const STALE_TONE_CLASS: Record<HealthTone, string> = {
  ok: 'bg-emerald-50/70 text-emerald-700/80 border-emerald-300/80',
  warn: 'bg-amber-50/70 text-amber-700/80 border-amber-300/80',
  crit: 'bg-rose-50/70 text-rose-700/80 border-rose-300/80',
  muted: 'bg-slate-50 text-slate-400 border-slate-300/80',
};

export default function OpticalRxBadge({
  optical,
  rxDbm,
  rxHealth,
  source,
  updatedAt,
  stale,
  showSource = true,
  className = '',
}: {
  optical?: OpticalBadgeInput;
  rxDbm?: number | null;
  rxHealth?: OpticalRxHealth;
  source?: 'olt' | 'tr069' | string | null;
  updatedAt?: string | null;
  stale?: boolean;
  showSource?: boolean;
  className?: string;
}) {
  const value = rxDbm ?? optical?.rxDbm ?? null;
  const health = rxHealth ?? optical?.rxHealth ?? null;
  const src = source ?? optical?.source ?? null;
  const at = updatedAt ?? optical?.updatedAt ?? null;
  const isStale = stale ?? optical?.stale ?? false;
  const finite = value != null && Number.isFinite(Number(value)) ? Number(value) : null;
  const tone = finite == null ? 'muted' : normalizeHealth(health, finite);
  const tag = sourceLabel(src);
  const age = formatOpticalAge(at);
  const title = [
    finite == null ? 'No optical RX reading' : formatRx(finite),
    tag,
    age,
    isStale ? 'stale' : null,
    finite != null ? (tone === 'ok' ? 'healthy' : tone === 'warn' ? 'warning' : tone === 'crit' ? 'critical' : null) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none whitespace-nowrap ${
        isStale
          ? `border border-dashed ${STALE_TONE_CLASS[tone]}`
          : `ring-1 ${TONE_CLASS[tone]}`
      } ${className}`}
      title={title}
    >
      <span className="font-mono tabular-nums">{finite == null ? '—' : formatRx(finite)}</span>
      {showSource && tag && finite != null ? (
        <span className="text-[9px] font-medium uppercase tracking-wide opacity-70">{tag}</span>
      ) : null}
    </span>
  );
}
