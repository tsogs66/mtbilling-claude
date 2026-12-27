import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  Download,
  HelpCircle,
  Power,
  Radio,
  Wifi,
  WifiOff,
} from 'lucide-react';
import Layout from '../components/Layout';
import OpticalRxBadge from '../components/OpticalRxBadge';
import InlineOnuRebootButton from '../components/InlineOnuRebootButton';
import SubscriberInfoDrawer from '../components/SubscriberInfoDrawer';
import PollOltsControls from '../components/PollOltsControls';
import {
  Card,
  EmptyState,
  LoadingPage,
  Modal,
  PageHeader,
  SearchInput,
  StatTile,
  TabPills,
  Toast,
} from '../components/ui';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';

type HealthStatus = 'healthy' | 'needs-attention' | 'unhealthy' | 'offline' | 'unknown';
type RowKind = 'matched' | 'unmatched-onu' | 'unmatched-subscriber';
type MatchedFilter = 'all' | 'matched' | 'unmatched';
type RxFilter = 'all' | 'below-standard' | 'critical' | 'weak';
type SortKey = 'health' | 'subscriber' | 'rx' | 'olt' | 'state';

type Optical = {
  rxDbm: number;
  rxHealth: string;
  source: string;
  updatedAt?: string | null;
  stale?: boolean;
} | null;

type HealthItem = {
  id: string;
  rowKind: RowKind;
  matched: boolean;
  health: HealthStatus;
  belowStandard: boolean;
  optical: Optical;
  onuOnline: boolean | null;
  sessionOnline: boolean | null;
  rxPower: number | null;
  txPower: number | null;
  distanceM: number | null;
  temperatureC: number | null;
  uptimeSec: number | null;
  mac: string | null;
  ponId: string | null;
  onuId: number | null;
  oltId: number | null;
  oltName: string | null;
  napId: number | null;
  napName: string | null;
  plcPort: string | null;
  subscriberId: number | null;
  username: string | null;
  customerName: string | null;
  service: string | null;
  billingStatus: string | null;
  stale: boolean;
  updatedAt: string | null;
};

type OltSummary = {
  oltId: number;
  oltName: string;
  total: number;
  healthy: number;
  needsAttention: number;
  unhealthy: number;
  offline: number;
  unknown: number;
  stale: number;
  updatedAt: string | null;
};

type PonSummary = {
  oltId: number;
  oltName: string;
  ponId: string;
  total: number;
  healthy: number;
  needsAttention: number;
  unhealthy: number;
  offline: number;
  unknown: number;
};

type Payload = {
  summary: {
    total: number;
    healthy: number;
    needsAttention: number;
    unhealthy: number;
    offline: number;
    unknown: number;
    belowStandard: number;
    unmatchedOnus: number;
    oltCount: number;
    polledOltCount: number;
  };
  byOlt: OltSummary[];
  byPon: PonSummary[];
  items: HealthItem[];
  opticalCacheUpdatedAt: string | null;
};

const HEALTH_KEYS: HealthStatus[] = ['healthy', 'needs-attention', 'unhealthy', 'offline', 'unknown'];
const HEALTH_RANK: Record<HealthStatus, number> = {
  offline: 0,
  unhealthy: 1,
  'needs-attention': 2,
  healthy: 3,
  unknown: 4,
};

const HEALTH_LABEL: Record<HealthStatus, string> = {
  healthy: 'Healthy',
  'needs-attention': 'Needs Attention',
  unhealthy: 'Unhealthy',
  offline: 'Offline',
  unknown: 'Unknown',
};

const HEALTH_TONE: Record<HealthStatus, string> = {
  healthy: 'bg-emerald-50 text-emerald-800 ring-emerald-200/80',
  'needs-attention': 'bg-amber-50 text-amber-800 ring-amber-200/80',
  unhealthy: 'bg-rose-50 text-rose-800 ring-rose-200/80',
  offline: 'bg-slate-600 text-white ring-slate-400/70',
  unknown: 'bg-slate-500/25 text-slate-200 ring-slate-400/50',
};

function parseHealth(raw: string | null): HealthStatus | 'all' {
  return HEALTH_KEYS.includes(raw as HealthStatus) ? (raw as HealthStatus) : 'all';
}

function parseMatched(raw: string | null): MatchedFilter {
  if (raw === 'matched' || raw === 'unmatched') return raw;
  return 'all';
}

function parseRx(raw: string | null): RxFilter {
  if (raw === 'below-standard' || raw === 'critical' || raw === 'weak') return raw;
  return 'all';
}

function csvEscape(value: unknown): string {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function downloadFilteredCsv(rows: HealthItem[]) {
  const header = [
    'health',
    'subscriber',
    'username',
    'onuOnline',
    'sessionOnline',
    'rxPower',
    'txPower',
    'distanceM',
    'temperatureC',
    'oltName',
    'ponId',
    'onuId',
    'napName',
    'plcPort',
    'mac',
    'matched',
    'rowKind',
    'billingStatus',
    'service',
    'stale',
    'updatedAt',
  ];
  const body = [
    header.map(csvEscape).join(','),
    ...rows.map((row) =>
      [
        row.health,
        row.customerName,
        row.username,
        row.onuOnline == null ? '' : row.onuOnline ? 'online' : 'offline',
        row.sessionOnline == null ? '' : row.sessionOnline ? 'online' : 'offline',
        row.rxPower,
        row.txPower,
        row.distanceM,
        row.temperatureC,
        row.oltName,
        row.ponId,
        row.onuId,
        row.napName,
        row.plcPort,
        row.mac,
        row.matched ? 'yes' : 'no',
        row.rowKind,
        row.billingStatus,
        row.service,
        row.stale ? 'yes' : 'no',
        row.updatedAt,
      ]
        .map(csvEscape)
        .join(',')
    ),
  ].join('\n');
  const url = URL.createObjectURL(new Blob([body], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `onu-optical-health-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function haystack(row: HealthItem): string {
  return [
    row.customerName,
    row.username,
    row.mac,
    row.oltName,
    row.ponId,
    row.onuId,
    row.napName,
    row.plcPort,
    row.billingStatus,
    row.service,
    row.health,
    row.rowKind,
  ]
    .filter((v) => v != null && String(v).trim() !== '')
    .join(' ')
    .toLowerCase();
}

function matchesRx(row: HealthItem, filter: RxFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'below-standard') return row.belowStandard;
  const health = String(row.optical?.rxHealth || '').toLowerCase();
  if (filter === 'critical') return health === 'critical' || health === 'crit' || (row.rxPower != null && (row.rxPower < -30 || row.rxPower > 0));
  return (
    health === 'warning' ||
    health === 'warn' ||
    health === 'critical' ||
    health === 'crit' ||
    (row.rxPower != null && (row.rxPower < -27 || row.rxPower > -3))
  );
}

function HealthBadge({ health }: { health: HealthStatus }) {
  return (
    <span className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold ring-1 whitespace-nowrap ${HEALTH_TONE[health]}`}>
      {HEALTH_LABEL[health]}
    </span>
  );
}

function StatePair({ item }: { item: HealthItem }) {
  return (
    <span className="inline-flex flex-col gap-0.5 text-[11px] leading-tight">
      <span className={item.onuOnline == null ? 'text-slate-400' : item.onuOnline ? 'text-emerald-700 font-semibold' : 'text-rose-600 font-semibold'}>
        ONU {item.onuOnline == null ? '—' : item.onuOnline ? 'online' : 'offline'}
      </span>
      <span className={item.sessionOnline == null ? 'text-slate-400' : item.sessionOnline ? 'text-emerald-700' : 'text-slate-500'}>
        Session {item.sessionOnline == null ? '—' : item.sessionOnline ? 'online' : 'offline'}
      </span>
    </span>
  );
}

function OpticsMeta({ item }: { item: HealthItem }) {
  const bits = [
    item.txPower != null ? `Tx ${item.txPower.toFixed(1)}` : null,
    item.distanceM != null ? `${Math.round(item.distanceM)} m` : null,
    item.temperatureC != null ? `${Math.round(item.temperatureC)}°C` : null,
  ].filter(Boolean);
  return <span className="text-xs text-slate-500">{bits.join(' · ') || '—'}</span>;
}

function PlantMeta({ item }: { item: HealthItem }) {
  const bits = [
    item.oltName,
    item.ponId ? `PON ${item.ponId}` : null,
    item.napName,
    item.plcPort ? `Port ${item.plcPort}` : null,
  ].filter(Boolean);
  return <span className="text-xs text-slate-600">{bits.join(' · ') || '—'}</span>;
}

function UnmatchedOnuRebootButton({
  item,
  onRebooted,
}: {
  item: HealthItem;
  onRebooted: () => void;
}) {
  const { canAccess, canWrite } = useAuth();
  const canReboot = canWrite && (canAccess('network') || canAccess('tech-tools'));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!canReboot || item.oltId == null || item.onuId == null || !item.mac) return null;

  const fire = async () => {
    setBusy(true);
    setError('');
    try {
      await api.post(
        `/olts/${item.oltId}/onus/reboot`,
        { ponId: item.ponId, onuId: item.onuId, expectedMac: item.mac },
        { timeout: 45000 }
      );
      setOpen(false);
      onRebooted();
    } catch (e: unknown) {
      const err = e as { response?: { data?: { error?: string; message?: string } } };
      setError(err?.response?.data?.error || err?.response?.data?.message || 'ONU reboot failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="inline-flex items-center justify-center rounded-lg text-slate-600 hover:text-rose-600 hover:bg-rose-50 min-h-9 min-w-9 p-1.5"
        title="Reboot unmatched ONU"
        aria-label="Reboot unmatched ONU"
        onClick={() => {
          setError('');
          setOpen(true);
        }}
      >
        <Power size={14} />
      </button>
      {open ? (
        <Modal
          title="Reboot ONU"
          subtitle={`${item.oltName || 'OLT'} · PON ${item.ponId || '—'} / ONU ${item.onuId}`}
          onClose={() => {
            if (!busy) setOpen(false);
          }}
          maxWidth="sm"
          footer={
            <>
              <button type="button" className="btn-secondary w-full sm:w-auto" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn-primary w-full sm:w-auto" disabled={busy} onClick={() => void fire()}>
                {busy ? 'Rebooting…' : 'Reboot ONU'}
              </button>
            </>
          }
        >
          <p className="text-sm text-slate-700">
            Reboot unmatched ONU {item.mac} on {item.oltName || 'this OLT'}?
          </p>
          {error ? <p className="mt-2 text-xs text-rose-700 bg-rose-50 border border-rose-100 rounded-lg px-2.5 py-2">{error}</p> : null}
        </Modal>
      ) : null}
    </span>
  );
}

function RowActions({ item, onRebooted }: { item: HealthItem; onRebooted: () => void }) {
  if (item.subscriberId) {
    return <InlineOnuRebootButton subscriberId={item.subscriberId} subscriberName={item.customerName || item.username || undefined} compact />;
  }
  if (item.rowKind === 'unmatched-onu') {
    return <UnmatchedOnuRebootButton item={item} onRebooted={onRebooted} />;
  }
  return null;
}

export default function OpticalHealth() {
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [infoSubscriberId, setInfoSubscriberId] = useState<number | null>(null);
  const [stripOpen, setStripOpen] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth >= 768));
  const [sortKey, setSortKey] = useState<SortKey>('health');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const health = parseHealth(params.get('health'));
  const rx = parseRx(params.get('rx'));
  const matched = parseMatched(params.get('matched'));
  const olt = params.get('olt') || '';
  const pon = params.get('pon') || '';
  const nap = params.get('nap') || '';
  const query = params.get('q') || '';

  const setFilter = (patch: Record<string, string | null>) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(patch)) {
          if (value == null || value === '' || value === 'all') next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace: true }
    );
  };

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 5000);
  };

  const load = () => {
    setBusy(true);
    setError('');
    return api
      .get('/olts/optical-health')
      .then((r) => setData(r.data))
      .catch((e: { response?: { data?: { error?: string } }; message?: string }) =>
        setError(e?.response?.data?.error || e?.message || 'Could not load optical health')
      )
      .finally(() => setBusy(false));
  };

  useEffect(() => {
    void load();
  }, []);

  const q = query.trim().toLowerCase();
  const visible = useMemo(() => {
    const rows = (data?.items || []).filter((row) => {
      if (health !== 'all' && row.health !== health) return false;
      if (!matchesRx(row, rx)) return false;
      if (matched === 'matched' && row.rowKind !== 'matched') return false;
      if (matched === 'unmatched' && row.rowKind !== 'unmatched-onu') return false;
      if (olt && String(row.oltId ?? '') !== olt && row.oltName !== olt) return false;
      if (pon && String(row.ponId || '') !== pon) return false;
      if (nap && String(row.napId ?? '') !== nap && row.napName !== nap) return false;
      if (q && !haystack(row).includes(q)) return false;
      return true;
    });
    const dir = sortDir === 'asc' ? 1 : -1;
    return rows.slice().sort((a, b) => {
      if (sortKey === 'health') {
        const rank = (HEALTH_RANK[a.health] - HEALTH_RANK[b.health]) * dir;
        if (rank) return rank;
        const aRx = a.rxPower;
        const bRx = b.rxPower;
        if (aRx == null && bRx == null) return 0;
        if (aRx == null) return 1;
        if (bRx == null) return -1;
        return aRx - bRx;
      }
      if (sortKey === 'rx') {
        if (a.rxPower == null && b.rxPower == null) return 0;
        if (a.rxPower == null) return 1;
        if (b.rxPower == null) return -1;
        return (a.rxPower - b.rxPower) * dir;
      }
      if (sortKey === 'subscriber') {
        return String(a.customerName || a.mac || '').localeCompare(String(b.customerName || b.mac || ''), undefined, { sensitivity: 'base' }) * dir;
      }
      if (sortKey === 'olt') {
        return String(a.oltName || '').localeCompare(String(b.oltName || ''), undefined, { sensitivity: 'base' }) * dir;
      }
      const aState = a.onuOnline == null ? 2 : a.onuOnline ? 1 : 0;
      const bState = b.onuOnline == null ? 2 : b.onuOnline ? 1 : 0;
      return (aState - bState) * dir;
    });
  }, [data, health, rx, matched, olt, pon, nap, q, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const napOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of data?.items || []) {
      if (row.napId != null) map.set(String(row.napId), row.napName || `NAP ${row.napId}`);
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], undefined, { sensitivity: 'base' }));
  }, [data]);

  if (!data && !error) {
    return (
      <Layout title="ONU Optical Health">
        <LoadingPage />
      </Layout>
    );
  }

  const summary = data?.summary;

  return (
    <Layout title="ONU Optical Health">
      <PageHeader
        title="ONU Optical Health"
        icon={Activity}
        infoTopic="optical-health"
        info={
          <p>
            Cross-OLT ONU receive power from the last cached poll. Offline ONUs, weak RX, and unmatched plant are listed together so a fiber issue is not confused with a billing-disabled session.
          </p>
        }
        actions={
          <button
            type="button"
            className="btn-secondary shrink-0 inline-flex items-center gap-1.5"
            data-allow-write
            onClick={() => downloadFilteredCsv(visible)}
            disabled={!visible.length}
          >
            <Download size={16} />
            <span className="hidden sm:inline">Export CSV</span>
            <span className="sm:hidden">CSV</span>
          </button>
        }
      />

      {error ? (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 flex flex-wrap items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" className="btn-secondary text-xs py-1" data-allow-write onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : null}

      {summary ? (
        <div className="mb-3 md:mb-4 space-y-2">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2 md:gap-3">
            {(
              [
                ['healthy', summary.healthy, Wifi, 'text-emerald-700'],
                ['needs-attention', summary.needsAttention, AlertTriangle, 'text-amber-700'],
                ['unhealthy', summary.unhealthy, WifiOff, 'text-rose-700'],
                ['offline', summary.offline, Radio, 'text-slate-700'],
                ['unknown', summary.unknown, HelpCircle, 'text-slate-500'],
              ] as const
            ).map(([key, value, icon, tone]) => (
              <button
                key={key}
                type="button"
                className={`text-left rounded-2xl ${health === key ? 'ring-2 ring-brand-400' : ''}`}
                onClick={() => setFilter({ health: health === key ? null : key })}
              >
                <StatTile label={HEALTH_LABEL[key]} value={value} icon={icon} tone={health === key ? tone : 'text-slate-800'} />
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${
                rx === 'below-standard' ? 'bg-amber-100 text-amber-900 ring-amber-300' : 'bg-amber-50 text-amber-800 ring-amber-200/80'
              }`}
              onClick={() => setFilter({ rx: rx === 'below-standard' ? null : 'below-standard' })}
            >
              Below Standard RX · {summary.belowStandard}
            </button>
            <span className="text-xs text-slate-500">
              {summary.total} rows · {summary.unmatchedOnus} unmatched ONUs · {summary.polledOltCount}/{summary.oltCount} OLTs polled
            </span>
          </div>
        </div>
      ) : null}

      {data?.byOlt.length ? (
        <Card className="mb-3 md:mb-4" noPadding>
          <button
            type="button"
            className="w-full text-left px-3 py-2.5 min-h-11 flex items-center gap-2"
            onClick={() => setStripOpen((v) => !v)}
            aria-expanded={stripOpen}
          >
            <ChevronDown size={16} className={`text-slate-400 transition-transform ${stripOpen ? '' : '-rotate-90'}`} />
            <span className="font-semibold text-slate-800 text-sm">OLT / PON health</span>
          </button>
          {stripOpen ? (
            <div className="px-3 pb-3 space-y-2">
              <div className="flex flex-wrap gap-2">
                {data.byOlt.map((row) => {
                  const active = olt === String(row.oltId);
                  return (
                    <button
                      key={row.oltId}
                      type="button"
                      onClick={() => setFilter({ olt: active ? null : String(row.oltId), pon: null })}
                      className={`text-left rounded-xl border px-2.5 py-2 min-w-[9.5rem] ${
                        active ? 'border-brand-400 bg-brand-50' : 'border-slate-200 bg-white'
                      }`}
                    >
                      <span className="block text-xs font-semibold text-slate-800 truncate">{row.oltName}</span>
                      <span className="mt-1 flex flex-wrap gap-x-2 text-[11px] text-slate-500">
                        <span className="text-emerald-700">{row.healthy} ok</span>
                        <span className="text-amber-700">{row.needsAttention} weak</span>
                        <span className="text-rose-700">{row.unhealthy} crit</span>
                        <span>{row.offline} off</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {data.byPon.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {data.byPon
                    .filter((row) => !olt || String(row.oltId) === olt)
                    .map((row) => {
                      const active = pon === row.ponId && (!olt || olt === String(row.oltId));
                      return (
                        <button
                          key={`${row.oltId}-${row.ponId}`}
                          type="button"
                          onClick={() =>
                            setFilter({
                              olt: String(row.oltId),
                              pon: active ? null : row.ponId,
                            })
                          }
                          className={`rounded-full px-2 py-1 text-[11px] font-semibold ring-1 ${
                            active ? 'bg-brand-50 text-brand-700 ring-brand-300' : 'bg-slate-50 text-slate-600 ring-slate-200'
                          }`}
                        >
                          {row.oltName} · PON {row.ponId} · {row.unhealthy + row.needsAttention + row.offline} issues
                        </button>
                      );
                    })}
                </div>
              ) : null}
            </div>
          ) : null}
        </Card>
      ) : null}

      <Card className="mb-3 md:mb-4" noPadding>
        <div className="p-3 md:p-4 space-y-3">
          <div className="flex flex-col md:flex-row gap-2 md:items-center">
            <SearchInput
              value={query}
              onChange={(value) => setFilter({ q: value })}
              placeholder="Search subscriber, ONU, MAC, OLT, NAP…"
              fluid
              className="md:flex-1"
            />
            <select className="input md:w-44" value={olt} onChange={(e) => setFilter({ olt: e.target.value, pon: null })} aria-label="Filter by OLT">
              <option value="">All OLTs</option>
              {(data?.byOlt || []).map((row) => (
                <option key={row.oltId} value={String(row.oltId)}>
                  {row.oltName}
                </option>
              ))}
            </select>
            <select className="input md:w-40" value={pon} onChange={(e) => setFilter({ pon: e.target.value })} aria-label="Filter by PON">
              <option value="">All PONs</option>
              {(data?.byPon || [])
                .filter((row) => !olt || String(row.oltId) === olt)
                .map((row) => (
                  <option key={`${row.oltId}-${row.ponId}`} value={row.ponId}>
                    PON {row.ponId}
                  </option>
                ))}
            </select>
            <select className="input md:w-44" value={nap} onChange={(e) => setFilter({ nap: e.target.value })} aria-label="Filter by NAP">
              <option value="">All NAPs</option>
              {napOptions.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2">
            <TabPills
              tabs={[
                { key: 'all', label: 'All rows' },
                { key: 'matched', label: 'Matched ONUs' },
                { key: 'unmatched', label: 'Unmatched ONUs' },
              ]}
              active={matched}
              onChange={(key) => setFilter({ matched: key })}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <PollOltsControls cacheUpdatedAt={data?.opticalCacheUpdatedAt} onPolled={() => load()} onMessage={showToast} />
              <span className="text-xs text-slate-500">{visible.length} shown</span>
            </div>
          </div>
        </div>
      </Card>

      {!data?.items.length ? (
        <EmptyState message="No cached ONU readings yet. Poll OLTs to fill optical health." icon={Activity} />
      ) : null}

      {data && data.items.length > 0 && visible.length === 0 ? (
        <EmptyState message="No ONUs or subscribers match this filter." icon={Activity} />
      ) : null}

      {visible.length ? (
        <>
          <div className="hidden md:block card overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="text-left px-3 py-2 cursor-pointer" onClick={() => toggleSort('health')}>Health</th>
                  <th className="text-left px-3 py-2 cursor-pointer" onClick={() => toggleSort('subscriber')}>Subscriber / ONU</th>
                  <th className="text-left px-3 py-2 cursor-pointer" onClick={() => toggleSort('state')}>ONU / Session</th>
                  <th className="text-left px-3 py-2 cursor-pointer" onClick={() => toggleSort('rx')}>Optical RX</th>
                  <th className="text-left px-3 py-2">Tx / Dist / Temp</th>
                  <th className="text-left px-3 py-2 cursor-pointer" onClick={() => toggleSort('olt')}>OLT / PON / NAP</th>
                  <th className="text-right px-3 py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => (
                  <tr key={row.id} className="border-t border-slate-100 hover:bg-slate-50/80">
                    <td className="px-3 py-2 align-top">
                      <HealthBadge health={row.health} />
                    </td>
                    <td className="px-3 py-2 align-top min-w-0">
                      {row.subscriberId ? (
                        <button type="button" className="text-left min-w-0" onClick={() => setInfoSubscriberId(row.subscriberId)}>
                          <span className="block font-semibold text-slate-800 truncate">{row.customerName || row.username}</span>
                          <span className="block text-xs text-slate-400 truncate">
                            {row.username}
                            {row.rowKind === 'unmatched-subscriber' ? ' · no OLT ONU' : ''}
                          </span>
                        </button>
                      ) : (
                        <span>
                          <span className="block font-semibold text-slate-800">Unmatched ONU</span>
                          <span className="block text-xs font-mono text-slate-400">{row.mac || '—'}</span>
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 align-top">
                      <StatePair item={row} />
                    </td>
                    <td className="px-3 py-2 align-top">
                      <OpticalRxBadge optical={row.optical} />
                    </td>
                    <td className="px-3 py-2 align-top">
                      <OpticsMeta item={row} />
                    </td>
                    <td className="px-3 py-2 align-top">
                      <PlantMeta item={row} />
                    </td>
                    <td className="px-3 py-2 align-top text-right">
                      <RowActions item={row} onRebooted={() => void load()} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="md:hidden space-y-2">
            {visible.map((row) => (
              <article key={row.id} className="card p-3 overflow-hidden">
                <div className="flex items-start justify-between gap-2">
                  <HealthBadge health={row.health} />
                  <OpticalRxBadge optical={row.optical} showSource={false} />
                </div>
                <div className="mt-2 flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    {row.subscriberId ? (
                      <button type="button" className="text-left w-full min-w-0" onClick={() => setInfoSubscriberId(row.subscriberId)}>
                        <span className="block font-semibold text-slate-800 truncate">{row.customerName || row.username}</span>
                        <span className="block text-xs text-slate-400 truncate">{row.username}</span>
                      </button>
                    ) : (
                      <>
                        <span className="block font-semibold text-slate-800">Unmatched ONU</span>
                        <span className="block text-xs font-mono text-slate-400 truncate">{row.mac || '—'}</span>
                      </>
                    )}
                    <div className="mt-1">
                      <StatePair item={row} />
                    </div>
                    <div className="mt-1">
                      <PlantMeta item={row} />
                    </div>
                    <div className="mt-0.5">
                      <OpticsMeta item={row} />
                    </div>
                  </div>
                  <div className="shrink-0">
                    <RowActions item={row} onRebooted={() => void load()} />
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      ) : null}

      {busy && data ? <p className="mt-2 text-xs text-slate-400">Refreshing…</p> : null}

      <SubscriberInfoDrawer subscriberId={infoSubscriberId} onClose={() => setInfoSubscriberId(null)} />
      <Toast message={toast} />
    </Layout>
  );
}
