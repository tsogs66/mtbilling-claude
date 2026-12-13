import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Gauge,
  Globe2,
  MapPin,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { api } from '../api';

type ScopeId = 'global' | 'regional' | 'local';
export type UptimeProbeMode = 'auto' | 'router' | 'panel';

interface Sample {
  t: number;
  up: boolean;
  ms: number | null;
}
interface Monitor {
  id: string;
  name: string;
  category: string;
  url: string;
  status: 'up' | 'down' | 'degraded' | 'pending';
  latencyMs: number | null;
  code: number;
  lastChecked: number | null;
  uptimePct: number;
  avgMs: number | null;
  history: Sample[];
  lastError?: string | null;
  detail?: string;
  reportCount1h?: number;
  regionStatus?: string;
  scope?: ScopeId;
}
interface Summary {
  total: number;
  up: number;
  degraded: number;
  down: number;
  avgMs: number | null;
  reports1h?: number;
  scope?: ScopeId;
  lastRun: number | null;
}
interface ScopeMeta {
  id: ScopeId;
  label: string;
  description: string;
}

const STATUS: Record<string, { label: string; color: string }> = {
  up: { label: 'Operational', color: '#34d399' },
  degraded: { label: 'Degraded', color: '#fbbf24' },
  down: { label: 'Down', color: '#fb7185' },
  pending: { label: 'Checking...', color: '#64748b' },
};

const SCOPE_ICONS: Record<ScopeId, typeof Globe2> = {
  global: Globe2,
  regional: Building2,
  local: MapPin,
};

const STORAGE_KEY = 'mt_uptime_scope';

const DEFAULT_SCOPES: ScopeMeta[] = [
  { id: 'global', label: 'Global', description: 'Worldwide outage feeds' },
  { id: 'regional', label: 'Regional (Asia)', description: 'Asia / SEA status pages' },
  { id: 'local', label: 'Local (Philippines)', description: 'Reachability from this panel' },
];

function ago(ts: number | null) {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

/** Green segments for good samples, red for bad. */
function Sparkline({ history }: { history: Sample[] }) {
  const pts = history.slice(-24);
  if (pts.length < 2) {
    return <div className="h-8 flex items-center text-[11px] text-slate-500">collecting…</div>;
  }

  const hasLatency = pts.some((p) => p.up && p.ms != null && p.ms > 0);
  const vals = pts.map((p) => (p.up ? (hasLatency ? p.ms ?? 0 : 1) : 0));
  const max = Math.max(1, ...vals);
  const w = 120;
  const h = 32;
  const step = w / (pts.length - 1);
  const yFor = (p: Sample) => {
    if (!p.up) return h - 2;
    if (!hasLatency) return 8;
    return h - ((p.ms ?? 0) / max) * (h - 4) - 2;
  };

  return (
    <svg width={w} height={h} className="overflow-visible" aria-hidden>
      {pts.map((p, i) => {
        const next = pts[i + 1];
        if (!next) return null;
        const good = p.up && next.up;
        return (
          <line
            key={`l${i}`}
            x1={i * step}
            y1={yFor(p)}
            x2={(i + 1) * step}
            y2={yFor(next)}
            stroke={good ? '#34d399' : '#fb7185'}
            strokeWidth={1.8}
            strokeLinecap="round"
          />
        );
      })}
      {pts.map((p, i) => (
        <circle key={`c${i}`} cx={i * step} cy={yFor(p)} r={1.8} fill={p.up ? '#34d399' : '#fb7185'} />
      ))}
    </svg>
  );
}

/**
 * Global / Asia / Philippines reachability that used to live on its own page.
 * Probe mode is owned by Status Hub so both views share one control.
 */
export default function UptimeScopePanel({
  probeMode,
  routerId,
  routerName,
}: {
  probeMode: UptimeProbeMode;
  routerId: number | null;
  routerName?: string;
}) {
  const [scope, setScope] = useState<ScopeId>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'global' || saved === 'regional' || saved === 'local') return saved;
    } catch {
      /* ignore */
    }
    return 'global';
  });
  const [scopes, setScopes] = useState<ScopeMeta[]>(DEFAULT_SCOPES);
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');

  const load = (sc = scope, rid = routerId, mode = probeMode) =>
    api
      .get('/uptime', { params: { scope: sc, ...(rid ? { routerId: rid } : {}), probeMode: mode } })
      .then((r) => {
        setMonitors(r.data.monitors || []);
        setSummary(r.data.summary);
        if (Array.isArray(r.data.scopes) && r.data.scopes.length) setScopes(r.data.scopes);
        setError('');
      })
      .catch((e) => {
        setError(e?.response?.data?.error || 'Could not load uptime data');
      });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, scope);
    } catch {
      /* ignore */
    }
    let cancelled = false;
    setChecking(true);
    api
      .post('/uptime/check', { scope, probeMode, ...(routerId ? { routerId } : {}) })
      .then((r) => {
        if (cancelled) return;
        setMonitors(r.data.monitors || []);
        setSummary(r.data.summary);
        if (Array.isArray(r.data.scopes) && r.data.scopes.length) setScopes(r.data.scopes);
        setError('');
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e?.response?.data?.error || 'Could not load uptime data');
        load(scope, routerId, probeMode);
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });

    const t = setInterval(() => load(scope, routerId, probeMode), 30000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
    // load is recreated each render; the effect already closes over the latest scope and probe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, routerId, probeMode]);

  const changeScope = (next: ScopeId) => {
    if (next === scope) return;
    setScope(next);
    setMonitors([]);
    setSummary(null);
  };

  const refresh = async () => {
    setChecking(true);
    setError('');
    try {
      const r = await api.post('/uptime/check', { scope, probeMode, ...(routerId ? { routerId } : {}) });
      setMonitors(r.data.monitors || []);
      setSummary(r.data.summary);
      if (Array.isArray(r.data.scopes) && r.data.scopes.length) setScopes(r.data.scopes);
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Check failed');
    } finally {
      setChecking(false);
    }
  };

  const grouped = useMemo(() => {
    const g: Record<string, Monitor[]> = {};
    for (const m of monitors) (g[m.category] ||= []).push(m);
    return g;
  }, [monitors]);

  const activeMeta = scopes.find((s) => s.id === scope) || DEFAULT_SCOPES.find((s) => s.id === scope);
  const probeSource =
    probeMode === 'panel'
      ? 'Panel server (forced)'
      : probeMode === 'router'
        ? routerName
          ? `MikroTik router “${routerName}” (forced)`
          : 'MikroTik router (forced — none selected)'
        : routerName
          ? `MikroTik router “${routerName}”`
          : 'Panel server (no router selected)';

  const tiles = [
    { label: 'Monitored', value: summary?.total ?? '—', icon: Activity, tone: '#94a3b8' },
    { label: 'Operational', value: summary?.up ?? '—', icon: CheckCircle2, tone: '#34d399' },
    { label: 'Degraded', value: summary?.degraded ?? '—', icon: AlertTriangle, tone: '#fbbf24' },
    { label: 'Down', value: summary?.down ?? '—', icon: XCircle, tone: '#fb7185' },
    {
      label: scope === 'local' ? 'Avg latency' : 'Reports (1h)',
      value:
        scope === 'local' ? (summary?.avgMs != null ? `${summary.avgMs} ms` : '—') : (summary?.reports1h ?? '—'),
      icon: scope === 'local' ? Gauge : Globe2,
      tone: '#22d3ee',
    },
  ];

  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-2">
        {scopes.map((s) => {
          const Icon = SCOPE_ICONS[s.id] || Globe2;
          const active = s.id === scope;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => changeScope(s.id)}
              className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-sm font-semibold transition-colors ${
                active
                  ? 'border-cyan-400/60 bg-cyan-400/15 text-cyan-100'
                  : 'border-white/10 bg-white/5 text-slate-400 hover:border-white/20 hover:text-slate-200'
              }`}
            >
              <Icon size={15} className={active ? 'text-cyan-300' : 'text-slate-500'} />
              {s.label}
            </button>
          );
        })}
      </div>

      <div className="mb-5 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 text-sm text-slate-300 max-w-4xl">
        <div className="font-semibold text-slate-100">{activeMeta?.label}</div>
        <div className="text-slate-400 mt-0.5">{activeMeta?.description}</div>
        {scope === 'local' && (
          <>
            <div className="mt-2 text-xs text-slate-400">
              Probe source: <span className="font-semibold text-slate-200">{probeSource}</span>
              <span className="text-slate-500"> · uses the Probe mode control above</span>
            </div>
            {probeMode === 'router' && !routerId && (
              <div className="mt-1.5 text-xs text-amber-300">
                Select a router in the top bar to use “Via Router” — otherwise every target will show as down.
              </div>
            )}
          </>
        )}
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-6">
        {tiles.map((s) => (
          <div key={s.label} className="rounded-2xl border border-white/10 bg-white/[0.03] backdrop-blur-md px-4 py-3.5">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] uppercase tracking-widest text-slate-500">{s.label}</span>
              <s.icon size={15} style={{ color: s.tone }} />
            </div>
            <div className="text-2xl font-semibold text-white tabular-nums" style={{ textShadow: `0 0 18px ${s.tone}55` }}>
              {s.value}
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
        <div className="text-sm text-slate-500">
          Last check: <span className="font-medium text-slate-300">{ago(summary?.lastRun ?? null)}</span>
          {' · '}graph: <span className="text-emerald-400 font-medium">green</span> good /{' '}
          <span className="text-rose-400 font-medium">red</span> bad
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={checking}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm font-semibold text-cyan-100 border border-cyan-400/30 bg-cyan-400/10 hover:bg-cyan-400/20 disabled:opacity-60"
        >
          <RefreshCw size={15} className={checking ? 'animate-spin' : ''} />
          {checking ? 'Checking…' : 'Check now'}
        </button>
      </div>

      {error && (
        <div className="mb-4 text-sm text-rose-200 bg-rose-500/10 border border-rose-400/30 rounded-xl px-3 py-2">
          {error}
        </div>
      )}

      <div className="space-y-8">
        {Object.entries(grouped).map(([category, list]) => (
          <section key={category}>
            <div className="flex items-center gap-3 mb-3">
              <div className="h-px flex-1 bg-gradient-to-r from-cyan-400/40 to-transparent" />
              <h2 className="text-xs font-semibold uppercase tracking-[0.22em] text-cyan-200/90 shrink-0">{category}</h2>
              <span className="text-[10px] font-mono text-slate-500">{list.length}</span>
              <div className="h-px flex-1 bg-gradient-to-l from-cyan-400/40 to-transparent" />
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {list.map((m) => {
                const st = STATUS[m.status] || STATUS.pending;
                const metric =
                  scope === 'local'
                    ? m.latencyMs != null
                      ? `${m.latencyMs} ms`
                      : '—'
                    : m.reportCount1h
                      ? `${m.reportCount1h} rpt`
                      : m.regionStatus && m.regionStatus !== 'unknown'
                        ? 'Asia'
                        : 'Global';
                return (
                  <article
                    key={m.id}
                    className="flex items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] px-3 py-3"
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ background: st.color, boxShadow: `0 0 10px ${st.color}88` }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-slate-100 truncate">{m.name}</div>
                      <div className="text-[11px] text-slate-500 truncate" title={m.detail || m.lastError || m.url}>
                        {m.detail || m.lastError || m.url.replace(/^https?:\/\//, '')}
                      </div>
                    </div>
                    <div className="hidden sm:block">
                      <Sparkline history={m.history} />
                    </div>
                    <div className="text-right w-16 shrink-0">
                      <div className="text-sm font-semibold text-slate-200">{metric}</div>
                      <div className="text-[11px] text-slate-500">{m.uptimePct}% up</div>
                    </div>
                    <span
                      className="text-[10px] uppercase tracking-wider font-semibold px-2 py-1 rounded-lg w-24 text-center shrink-0"
                      style={{ color: st.color, background: `${st.color}18` }}
                    >
                      {st.label}
                    </span>
                  </article>
                );
              })}
            </div>
          </section>
        ))}
        {monitors.length === 0 && !error && (
          <div className="text-sm text-slate-500 py-10 text-center">Loading monitors…</div>
        )}
      </div>
    </div>
  );
}
