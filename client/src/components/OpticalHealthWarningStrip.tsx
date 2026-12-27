import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { canAccessPath } from '../navConfig';
import { opticalHealthNeedsWarning } from '../lib/opticalHealth';
import { formatOpticalAge } from './OpticalRxBadge';

type OpticalHealthSummary = {
  unhealthy: number;
  needsAttention: number;
  offline: number;
};

type SummaryPayload = {
  summary?: OpticalHealthSummary;
  opticalCacheUpdatedAt?: string | null;
};

const REFRESH_MS = 60_000;

function countOf(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/**
 * Compact home warning for degraded cached ONU health.
 * Hidden for roles that cannot open /optical-health, and hidden when the plant is clean.
 */
export default function OpticalHealthWarningStrip({ className = '' }: { className?: string }) {
  const { canAccess, loading } = useAuth();
  const allowed = !loading && canAccessPath('/optical-health', canAccess);
  const [summary, setSummary] = useState<OpticalHealthSummary | null>(null);
  const [cacheUpdatedAt, setCacheUpdatedAt] = useState<string | null>(null);

  useEffect(() => {
    if (!allowed) {
      setSummary(null);
      setCacheUpdatedAt(null);
      return;
    }

    let cancelled = false;
    const load = () => {
      api
        .get<SummaryPayload>('/olts/optical-health', { params: { summaryOnly: 1 } })
        .then((r) => {
          if (cancelled) return;
          const next = r.data?.summary;
          setSummary({
            unhealthy: countOf(next?.unhealthy),
            needsAttention: countOf(next?.needsAttention),
            offline: countOf(next?.offline),
          });
          setCacheUpdatedAt(r.data?.opticalCacheUpdatedAt || null);
        })
        .catch(() => {
          if (cancelled) return;
          setSummary(null);
          setCacheUpdatedAt(null);
        });
    };

    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [allowed]);

  if (!allowed || !opticalHealthNeedsWarning(summary)) return null;

  const unhealthy = summary?.unhealthy ?? 0;
  const needsAttention = summary?.needsAttention ?? 0;
  const offline = summary?.offline ?? 0;
  const age = formatOpticalAge(cacheUpdatedAt);

  return (
    <div
      role="status"
      className={`optical-health-warning-strip mb-4 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-2 sm:px-3 ${className}`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <AlertTriangle size={16} className="shrink-0 text-amber-700" aria-hidden />
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
          <span className="shrink-0 text-xs font-semibold text-amber-950 whitespace-nowrap">Optical Health:</span>
          {unhealthy > 0 ? (
            <Link
              to="/optical-health?health=unhealthy"
              className="shrink-0 inline-flex items-center rounded-full bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-800 ring-1 ring-rose-200/80 whitespace-nowrap hover:bg-rose-100"
            >
              {unhealthy} Unhealthy
            </Link>
          ) : null}
          {needsAttention > 0 ? (
            <Link
              to="/optical-health?health=needs-attention"
              className="shrink-0 inline-flex items-center rounded-full bg-amber-100 px-2 py-1 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-200/80 whitespace-nowrap hover:bg-amber-200/80"
            >
              {needsAttention} Needs attention
            </Link>
          ) : null}
          {offline > 0 ? (
            <Link
              to="/optical-health?health=offline"
              className="shrink-0 inline-flex items-center rounded-full bg-slate-600 px-2 py-1 text-[11px] font-semibold text-white ring-1 ring-slate-400/70 whitespace-nowrap hover:bg-slate-700"
            >
              {offline} ONU offline
            </Link>
          ) : null}
          <Link
            to="/optical-health"
            className="shrink-0 inline-flex items-center rounded-full bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 ring-1 ring-slate-200 whitespace-nowrap hover:bg-slate-50"
          >
            View all
          </Link>
          <span
            className="shrink-0 text-[11px] text-amber-900/80 whitespace-nowrap"
            title={cacheUpdatedAt || undefined}
          >
            {age ? `Cache ${age}` : 'Cache none yet'}
          </span>
        </div>
      </div>
    </div>
  );
}
