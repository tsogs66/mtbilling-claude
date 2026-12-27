import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Boxes,
  ChevronDown,
  MapPin,
  Radio,
  RefreshCw,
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
  PageHeader,
  SearchInput,
  StatTile,
  TabPills,
  Toast,
} from '../components/ui';
import { api } from '../api';
import { opticalHealthBucket } from '../lib/opticalHealth';

type Optical = { rxDbm: number; rxHealth: string; source: string; updatedAt?: string | null; stale?: boolean } | null;

type NapSubscriber = {
  id: number;
  name: string;
  username: string;
  plan: string | null;
  online: boolean;
  status: string | null;
  contact: string | null;
  phone: string | null;
  address: string | null;
  cpeMac: string | null;
  mac: string | null;
  onuSerial: string | null;
  plcPort: string | null;
  service: string;
  optical: Optical;
};

type NapBox = {
  id: number;
  name: string;
  code: string | null;
  parentId: number | null;
  parentName: string | null;
  oltName: string | null;
  ponPort: number | null;
  splitterRatio: string | null;
  ports: number;
  totalPorts: number;
  usedPorts: number;
  lat: number | null;
  lng: number | null;
  address: string | null;
  online: number;
  offline: number;
  optical: { good: number; warn: number; critical: number; unknown: number };
  subscribers: NapSubscriber[];
};

type GroupedPayload = {
  naps: NapBox[];
  unassigned: NapSubscriber[];
  opticalCacheUpdatedAt?: string | null;
  summary: {
    napCount: number;
    assignedSubscribers: number;
    unassignedSubscribers: number;
    online: number;
    offline: number;
    weakRx: number;
    criticalRx: number;
    weakCriticalRx: number;
  };
};

type QuickFilter = 'all' | 'offline' | 'weak';

function isWeak(optical: Optical) {
  const bucket = opticalHealthBucket(optical);
  return bucket === 'warn' || bucket === 'critical';
}

function haystack(parts: Array<string | number | null | undefined>) {
  return parts
    .filter((p) => p != null && String(p).trim() !== '')
    .join(' ')
    .toLowerCase();
}

function subscriberMatches(sub: NapSubscriber, q: string) {
  if (!q) return true;
  return haystack([sub.name, sub.username, sub.contact, sub.phone, sub.cpeMac, sub.mac, sub.onuSerial, sub.plan, sub.plcPort]).includes(q);
}

function napSelfMatches(nap: NapBox, q: string) {
  if (!q) return true;
  return haystack([nap.name, nap.code, nap.parentName, nap.oltName, nap.ponPort, nap.splitterRatio, nap.address]).includes(q);
}

function parentKey(nap: NapBox) {
  return nap.parentName || nap.oltName || '';
}

function SubscriberRow({
  sub,
  onOpen,
}: {
  sub: NapSubscriber;
  onOpen: (id: number) => void;
}) {
  const mac = sub.cpeMac || sub.mac;
  const open = () => onOpen(sub.id);
  return (
    <div className="w-full px-3 py-2.5 min-h-12 border-t border-slate-100 hover:bg-slate-500/10 transition-colors">
      <div className="flex items-start gap-1.5">
        <div
          role="button"
          tabIndex={0}
          onClick={open}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              open();
            }
          }}
          className="min-w-0 flex-1 text-left cursor-pointer"
          aria-label={`Open ${sub.name}`}
        >
          <div className="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] md:grid-cols-[3rem_minmax(0,1.4fr)_minmax(0,0.8fr)_5.5rem_minmax(0,0.9fr)_minmax(0,1.1fr)_auto] gap-x-2 gap-y-1 items-center">
            <span className="font-mono text-xs font-semibold text-slate-500 tabular-nums">
              {sub.plcPort ? `#${sub.plcPort}` : '—'}
            </span>
            <span className="min-w-0">
              <span className="block font-semibold text-slate-800 truncate">{sub.name}</span>
              <span className="block text-xs text-slate-400 truncate">{sub.username}</span>
            </span>
            <span className="hidden md:block text-sm text-slate-600 truncate">{sub.plan || '—'}</span>
            <span className="inline-flex items-center gap-1 text-xs font-semibold">
              {sub.online ? (
                <span className="inline-flex items-center gap-1 text-emerald-700">
                  <Wifi size={13} /> Online
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-rose-600">
                  <WifiOff size={13} /> Offline
                </span>
              )}
            </span>
            <span className="hidden md:block text-sm text-slate-600 truncate">{sub.contact || sub.phone || '—'}</span>
            <span className="hidden md:block min-w-0">
              <span className="block font-mono text-[11px] text-slate-600 truncate">{mac || '—'}</span>
              <span className="block font-mono text-[11px] text-slate-400 truncate">{sub.onuSerial || sub.service.toUpperCase()}</span>
            </span>
            <span className="hidden md:inline-flex justify-self-end">
              <OpticalRxBadge optical={sub.optical} />
            </span>
            <span className="md:hidden col-span-3 text-xs text-slate-500 truncate">
              {[sub.plan, sub.contact || sub.phone, mac, sub.onuSerial, sub.service.toUpperCase()].filter(Boolean).join(' · ') || '—'}
            </span>
          </div>
        </div>
        <span className="inline-flex items-center gap-0.5 shrink-0 pt-0.5">
          <span className="md:hidden">
            <OpticalRxBadge optical={sub.optical} showSource={false} />
          </span>
          <InlineOnuRebootButton subscriberId={sub.id} subscriberName={sub.name} compact />
        </span>
      </div>
    </div>
  );
}

export default function NapBoxes() {
  const [data, setData] = useState<GroupedPayload | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [parentFilter, setParentFilter] = useState('');
  const [quick, setQuick] = useState<QuickFilter>('all');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [unassignedOpen, setUnassignedOpen] = useState(false);
  const [infoSubscriberId, setInfoSubscriberId] = useState<number | null>(null);
  const [toast, setToast] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 5000);
  };

  const load = () => {
    setBusy(true);
    setError('');
    return api
      .get('/naps/grouped')
      .then((r) => setData(r.data))
      .catch((e: any) => setError(e?.response?.data?.error || e?.message || 'Could not load NAP boxes'))
      .finally(() => setBusy(false));
  };

  useEffect(() => {
    void load();
  }, []);

  const q = query.trim().toLowerCase();
  const parents = useMemo(() => {
    const names = new Set<string>();
    for (const nap of data?.naps || []) {
      const name = parentKey(nap);
      if (name) names.add(name);
    }
    return [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }, [data]);

  const visibleNaps = useMemo(() => {
    return (data?.naps || [])
      .filter((nap) => !parentFilter || parentKey(nap) === parentFilter)
      .map((nap) => {
        const selfHit = napSelfMatches(nap, q);
        const subscribers = nap.subscribers.filter((sub) => {
          if (quick === 'offline' && sub.online) return false;
          if (quick === 'weak' && !isWeak(sub.optical)) return false;
          if (!q) return true;
          return selfHit || subscriberMatches(sub, q);
        });
        const subscriberHit = !!q && nap.subscribers.some((sub) => subscriberMatches(sub, q));
        return { nap, subscribers, selfHit, subscriberHit };
      })
      .filter(({ nap, subscribers, selfHit }) => {
        if (q && !selfHit && subscribers.length === 0) return false;
        if ((quick === 'offline' || quick === 'weak') && subscribers.length === 0) return false;
        if (!q && quick === 'all') return true;
        return subscribers.length > 0 || (!!q && selfHit) || nap.subscribers.length === 0;
      });
  }, [data, parentFilter, q, quick]);

  const visibleUnassigned = useMemo(() => {
    return (data?.unassigned || []).filter((sub) => {
      if (quick === 'offline' && sub.online) return false;
      if (quick === 'weak' && !isWeak(sub.optical)) return false;
      if (!q) return true;
      return subscriberMatches(sub, q);
    });
  }, [data, q, quick]);

  useEffect(() => {
    if (!q) return;
    setExpanded((prev) => {
      const next = { ...prev };
      for (const row of visibleNaps) {
        if (row.subscriberHit) next[`nap-${row.nap.id}`] = true;
      }
      return next;
    });
    if (visibleUnassigned.length) setUnassignedOpen(true);
  }, [q, visibleNaps, visibleUnassigned.length]);

  const expandAll = () => {
    const next: Record<string, boolean> = {};
    for (const nap of data?.naps || []) next[`nap-${nap.id}`] = true;
    setExpanded(next);
    setUnassignedOpen(true);
  };

  const collapseAll = () => {
    setExpanded({});
    setUnassignedOpen(false);
  };

  const toggleNap = (id: number) => {
    const key = `nap-${id}`;
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  if (!data && !error) {
    return (
      <Layout title="NAP Boxes">
        <LoadingPage />
      </Layout>
    );
  }

  const summary = data?.summary;

  return (
    <Layout title="NAP Boxes">
      <PageHeader
        title="NAP Boxes"
        icon={Boxes}
        infoTopic="naps"
        info={
          <p>
            Subscribers grouped by NAP box and PLC port. Optical RX is the last cached ONU reading.
          </p>
        }
        actions={
          <button type="button" className="btn-secondary shrink-0" data-allow-write onClick={() => void load()} disabled={busy}>
            <RefreshCw size={16} className={busy ? 'animate-spin' : ''} />
            <span className="hidden sm:inline">Refresh</span>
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
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 md:gap-3 mb-3 md:mb-4">
          <button type="button" className="text-left" onClick={() => setQuick('all')}>
            <StatTile label="NAP boxes" value={summary.napCount} icon={Boxes} />
          </button>
          <button type="button" className="text-left" onClick={() => setQuick('all')}>
            <StatTile
              label="Connected"
              value={summary.assignedSubscribers}
              icon={Radio}
            />
          </button>
          <button type="button" className="text-left" onClick={() => setQuick(quick === 'offline' ? 'all' : 'offline')}>
            <StatTile
              label="Online / offline"
              value={`${summary.online} / ${summary.offline}`}
              icon={Wifi}
              tone={quick === 'offline' ? 'text-rose-700' : 'text-slate-800'}
            />
          </button>
          <button type="button" className="text-left" onClick={() => setQuick(quick === 'weak' ? 'all' : 'weak')}>
            <StatTile
              label="Weak / critical RX"
              value={summary.weakCriticalRx}
              icon={WifiOff}
              tone={summary.weakCriticalRx ? 'text-amber-700' : 'text-slate-800'}
            />
          </button>
        </div>
      ) : null}

      <Card className="mb-3 md:mb-4" noPadding>
        <div className="p-3 md:p-4 space-y-3">
          <div className="flex flex-col md:flex-row gap-2 md:items-center">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder="Search NAP, OLT, PON, subscriber, MAC, ONU…"
              fluid
              className="md:flex-1"
            />
            {parents.length > 0 ? (
              <select
                className="input md:w-56"
                value={parentFilter}
                onChange={(e) => setParentFilter(e.target.value)}
                aria-label="Filter by OLT or parent"
              >
                <option value="">All OLTs / parents</option>
                {parents.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          <div className="flex flex-col gap-2">
            <TabPills
              tabs={[
                { key: 'all', label: 'All' },
                { key: 'offline', label: 'Offline only' },
                { key: 'weak', label: 'Weak/Critical RX' },
              ]}
              active={quick}
              onChange={setQuick}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <PollOltsControls
                cacheUpdatedAt={data?.opticalCacheUpdatedAt}
                onPolled={() => load()}
                onMessage={showToast}
              />
              <div className="flex gap-2 ml-auto">
                <button type="button" className="btn-secondary text-xs py-1.5" data-allow-write onClick={expandAll}>
                  Expand all
                </button>
                <button type="button" className="btn-secondary text-xs py-1.5" data-allow-write onClick={collapseAll}>
                  Collapse all
                </button>
              </div>
            </div>
          </div>
        </div>
      </Card>

      {!data?.naps.length && !data?.unassigned.length ? (
        <EmptyState message="No NAP boxes or subscribers yet." icon={Boxes} />
      ) : null}

      <div className="space-y-2 md:space-y-3">
        {visibleNaps.map(({ nap, subscribers }) => {
          const open = !!expanded[`nap-${nap.id}`];
          const weakCount = nap.optical.warn + nap.optical.critical;
          const hasCoords = nap.lat != null && nap.lng != null;
          return (
            <section key={nap.id} className="card overflow-hidden">
              <div className="flex items-stretch">
                <button
                  type="button"
                  onClick={() => toggleNap(nap.id)}
                  className="flex-1 min-w-0 text-left px-3 py-3 min-h-12 flex items-start gap-2"
                  aria-expanded={open}
                >
                  <ChevronDown
                    size={16}
                    className={`mt-1 shrink-0 text-slate-400 transition-transform ${open ? '' : '-rotate-90'}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-semibold text-slate-900">{nap.name}</span>
                      {nap.code ? <span className="text-xs font-mono text-slate-400">{nap.code}</span> : null}
                      {weakCount > 0 ? (
                        <span className="inline-flex items-center rounded-full bg-amber-50 text-amber-800 ring-1 ring-amber-200/80 px-1.5 py-0.5 text-[11px] font-semibold">
                          {weakCount} weak/critical
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-500">
                      {nap.oltName || nap.parentName ? <span>{nap.oltName || nap.parentName}</span> : null}
                      {nap.ponPort != null ? <span>PON {nap.ponPort}</span> : null}
                      {nap.splitterRatio ? <span>{nap.splitterRatio}</span> : null}
                      <span>
                        {nap.usedPorts}/{nap.totalPorts || nap.ports} ports
                      </span>
                      <span className="text-emerald-700">{nap.online} online</span>
                      <span className="text-rose-600">{nap.offline} offline</span>
                    </span>
                  </span>
                </button>
                {hasCoords ? (
                  <Link
                    to={`/map?nap=${nap.id}`}
                    className="shrink-0 px-3 flex items-center text-brand-600 hover:text-brand-700"
                    title="View on Clients Map"
                    aria-label={`View ${nap.name} on Clients Map`}
                  >
                    <MapPin size={16} />
                  </Link>
                ) : null}
              </div>
              {open ? (
                subscribers.length ? (
                  <div>
                    <div className="hidden md:flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400 bg-slate-50">
                      <div className="min-w-0 flex-1 grid grid-cols-[3rem_minmax(0,1.4fr)_minmax(0,0.8fr)_5.5rem_minmax(0,0.9fr)_minmax(0,1.1fr)_auto] gap-x-2">
                        <span>Port</span>
                        <span>Subscriber</span>
                        <span>Plan</span>
                        <span>State</span>
                        <span>Contact</span>
                        <span>MAC / ONU</span>
                        <span className="text-right">RX</span>
                      </div>
                      <span className="w-9 shrink-0" aria-hidden="true" />
                    </div>
                    {subscribers.map((sub) => (
                      <SubscriberRow key={sub.id} sub={sub} onOpen={setInfoSubscriberId} />
                    ))}
                  </div>
                ) : (
                  <p className="px-3 py-3 text-sm text-slate-400 border-t border-slate-100">No subscribers in this filter.</p>
                )
              ) : null}
            </section>
          );
        })}
      </div>

      {data && (data.unassigned.length > 0 || visibleUnassigned.length > 0) ? (
        <section className="card overflow-hidden mt-3 md:mt-4">
          <button
            type="button"
            onClick={() => setUnassignedOpen((v) => !v)}
            className="w-full text-left px-3 py-3 min-h-12 flex items-start gap-2"
            aria-expanded={unassignedOpen}
          >
            <ChevronDown
              size={16}
              className={`mt-1 shrink-0 text-slate-400 transition-transform ${unassignedOpen ? '' : '-rotate-90'}`}
            />
            <span>
              <span className="font-semibold text-slate-900">Unassigned subscribers</span>
              <span className="block text-xs text-slate-500 mt-0.5">
                {visibleUnassigned.length} shown · {data.unassigned.length} without a NAP
              </span>
            </span>
          </button>
          {unassignedOpen ? (
            visibleUnassigned.length ? (
              visibleUnassigned.map((sub) => <SubscriberRow key={sub.id} sub={sub} onOpen={setInfoSubscriberId} />)
            ) : (
              <p className="px-3 py-3 text-sm text-slate-400 border-t border-slate-100">No unassigned subscribers in this filter.</p>
            )
          ) : null}
        </section>
      ) : null}

      {data && visibleNaps.length === 0 && visibleUnassigned.length === 0 && (data.naps.length > 0 || data.unassigned.length > 0) ? (
        <EmptyState message="No NAP boxes match this search or filter." icon={Boxes} />
      ) : null}

      <SubscriberInfoDrawer subscriberId={infoSubscriberId} onClose={() => setInfoSubscriberId(null)} />
      <Toast message={toast} />
    </Layout>
  );
}
