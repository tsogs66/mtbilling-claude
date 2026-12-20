export type OpticalRxHealth = 'ok' | 'warning' | 'critical' | 'unknown' | 'warn' | 'crit' | string | null;

export type OpticalBadgeInput = {
  rxDbm?: number | null;
  rxHealth?: OpticalRxHealth;
  source?: 'olt' | 'tr069' | string | null;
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

const TONE_CLASS: Record<HealthTone, string> = {
  ok: 'bg-emerald-50 text-emerald-800 ring-emerald-200/80',
  warn: 'bg-amber-50 text-amber-800 ring-amber-200/80',
  crit: 'bg-rose-50 text-rose-800 ring-rose-200/80',
  muted: 'bg-slate-100 text-slate-400 ring-slate-200/70',
};

export default function OpticalRxBadge({
  optical,
  rxDbm,
  rxHealth,
  source,
  showSource = true,
  className = '',
}: {
  optical?: OpticalBadgeInput;
  rxDbm?: number | null;
  rxHealth?: OpticalRxHealth;
  source?: 'olt' | 'tr069' | string | null;
  showSource?: boolean;
  className?: string;
}) {
  const value = rxDbm ?? optical?.rxDbm ?? null;
  const health = rxHealth ?? optical?.rxHealth ?? null;
  const src = source ?? optical?.source ?? null;
  const finite = value != null && Number.isFinite(Number(value)) ? Number(value) : null;
  const tone = finite == null ? 'muted' : normalizeHealth(health, finite);
  const tag = sourceLabel(src);
  const title = [
    finite == null ? 'No optical RX reading' : `RX ${formatRx(finite)}`,
    tag ? `via ${tag}` : null,
    tone === 'ok' ? 'healthy' : tone === 'warn' ? 'warning' : tone === 'crit' ? 'critical' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none ring-1 whitespace-nowrap ${TONE_CLASS[tone]} ${className}`}
      title={title}
    >
      <span className="font-mono tabular-nums">{finite == null ? '—' : formatRx(finite)}</span>
      {showSource && tag && finite != null ? (
        <span className="text-[9px] font-medium uppercase tracking-wide opacity-70">{tag}</span>
      ) : null}
    </span>
  );
}
