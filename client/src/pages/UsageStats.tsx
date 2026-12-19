import { useEffect, useMemo, useState } from 'react';
import { Globe2, RefreshCw, Users } from 'lucide-react';
import Layout from '../components/Layout';
import LiveTrafficDetailSheet from '../components/LiveTrafficDetailSheet';
import { Card, TabBar, Toolbar, ActionBar, DataTable, InfoButton } from '../components/ui';
import { api } from '../api';
import { formatBps } from '../lib/traffic';
import { useRouterDevice } from '../context/RouterContext';

function formatBytes(n: number): string {
  const v = Number(n) || 0;
  if (v >= 1e12) return `${(v / 1e12).toFixed(2)} TB`;
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)} GB`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)} MB`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)} KB`;
  return `${Math.round(v)} B`;
}

const TABS = [
  { key: 'users', label: 'Per User', icon: Users },
  { key: 'services', label: 'Websites & Platforms', icon: Globe2 },
];

export default function UsageStats({ embedded = false }: { embedded?: boolean }) {
  const { current } = useRouterDevice();
  const [tab, setTab] = useState('users');
  const [days, setDays] = useState(7);
  const [users, setUsers] = useState<any[]>([]);
  const [services, setServices] = useState<any[]>([]);
  const [note, setNote] = useState('');
  const [sampleCount, setSampleCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<any | null>(null);
  const [toast, setToast] = useState('');

  const closeDetail = () => setSelected(null);

  const load = () => {
    setBusy(true);
    api
      .get('/usage/summary', { params: { days, ...(current?.id ? { routerId: current.id } : {}) } })
      .then((r) => {
        setUsers(r.data.users || []);
        setServices(r.data.services || []);
        setNote(r.data.note || '');
        setSampleCount(Number(r.data.sampleCount) || 0);
      })
      .catch(() => {
        setUsers([]);
        setServices([]);
      })
      .finally(() => setBusy(false));
  };

  useEffect(() => {
    setSelected(null);
    load();
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 30_000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days, current?.id]);

  const openUser = (u: any) => setSelected(u);

  const poll = async () => {
    setBusy(true);
    setToast('');
    try {
      const r = await api.post('/usage/poll', current?.id ? { routerId: current.id } : {});
      const d = r.data || {};
      setToast(
        `Sampled ${d.samples || 0} online session(s)` +
          (d.bytesDelta != null ? ` · +${formatBytes(d.bytesDelta)} since last poll` : '')
      );
      load();
    } catch (e: any) {
      setToast(e?.response?.data?.error || 'Sample failed — check router API credentials');
    } finally {
      setBusy(false);
    }
  };

  const maxServiceHits = Math.max(1, ...services.map((s) => Number(s.hits) || 0));

  const userColumns = useMemo(
    () => [
      { key: 'subscriber', label: 'Subscriber' },
      { key: 'plan', label: 'Plan' },
      { key: 'download', label: 'Download', align: 'right' as const },
      { key: 'upload', label: 'Upload', align: 'right' as const },
      { key: 'peak', label: 'Peak ↓', align: 'right' as const },
    ],
    []
  );

  const userRows = useMemo(
    () =>
      users.map((u) => {
        const active = selected?.username === u.username;
        return {
          key: u.username,
          sortValues: {
            subscriber: `${u.username} ${u.customer || ''}`,
            plan: u.profile || '',
            download: Number(u.rxBytes) || 0,
            upload: Number(u.txBytes) || 0,
            peak: Number(u.peakRxBps) || 0,
          },
          cells: [
            <button
              type="button"
              key="sub"
              className={`usage-user-btn ${active ? 'is-selected' : ''}`}
              onClick={() => openUser(u)}
            >
              <div className="usage-user-name font-semibold text-slate-800">{u.username}</div>
              <div className="text-xs text-slate-400">{u.customer}</div>
            </button>,
            <span key="plan" className="text-slate-600">
              {u.profile || '—'}
            </span>,
            <span key="dl" className="font-medium text-emerald-700">
              {formatBytes(u.rxBytes)}
            </span>,
            <span key="ul" className="font-medium text-sky-700">
              {formatBytes(u.txBytes)}
            </span>,
            <span key="peak" className="text-xs text-slate-500">
              {formatBps(u.peakRxBps)}
            </span>,
          ],
        };
      }),
    [users, selected?.username]
  );

  const serviceColumns = useMemo(
    () => [
      { key: 'name', label: 'Platform' },
      { key: 'category', label: 'Category' },
      { key: 'hits', label: 'DNS hits', align: 'right' as const },
      { key: 'share', label: 'Share', align: 'right' as const, sortable: false },
    ],
    []
  );

  const serviceRows = useMemo(
    () =>
      services.map((s) => {
        const hits = Number(s.hits) || 0;
        const pct = Math.max(4, (hits / maxServiceHits) * 100);
        return {
          key: s.id,
          sortValues: {
            name: s.name || '',
            category: s.category || '',
            hits,
          },
          cells: [
            <span key="n" className="font-semibold text-slate-800">
              {s.name}
            </span>,
            <span key="c" className="text-xs text-slate-500">
              {s.category}
            </span>,
            <span key="h" className="font-semibold text-slate-700">
              {hits}
            </span>,
            <div key="bar" className="min-w-[100px] h-2.5 rounded-full bg-slate-100 overflow-hidden ml-auto">
              <div className="h-full rounded-full bg-brand-500" style={{ width: `${pct}%` }} />
            </div>,
          ],
        };
      }),
    [services, maxServiceHits]
  );

  const body = (
    <>
      {toast && (
        <div className="mb-4 text-sm text-slate-700 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">{toast}</div>
      )}
      <Card noPadding interactive className="overflow-hidden">
        <TabBar tabs={TABS} active={tab} onChange={setTab} className="px-2" />
        <div className="hidden md:block">
          <Toolbar
            left={
              <div className="text-sm text-slate-500">
                Live counters
                {current ? ` · ${current.name}` : ''}
                {' · last '}
                <select
                  className="input py-1 text-xs inline-block w-auto ml-1"
                  value={days}
                  onChange={(e) => setDays(Number(e.target.value))}
                >
                  <option value={1}>1 day</option>
                  <option value={7}>7 days</option>
                  <option value={30}>30 days</option>
                </select>
                {sampleCount > 0 && (
                  <span className="ml-2 text-xs text-slate-400">{sampleCount} samples (24h)</span>
                )}
              </div>
            }
            right={
              <button type="button" className="btn-secondary" onClick={poll} disabled={busy}>
                <RefreshCw size={16} className={busy ? 'animate-spin' : ''} /> Sample now
              </button>
            }
          />
        </div>
        <div className="md:hidden">
          <ActionBar
            meta={
              <>
                Live counters
                {current ? ` · ${current.name}` : ''}
                {sampleCount > 0 ? ` · ${sampleCount} samples` : ''}
              </>
            }
            filters={
              <select
                className="input py-1 text-xs w-full"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              >
                <option value={1}>Last 1 day</option>
                <option value={7}>Last 7 days</option>
                <option value={30}>Last 30 days</option>
              </select>
            }
            primary={{
              key: 'sample',
              label: 'Sample now',
              shortLabel: 'Sample',
              icon: RefreshCw,
              onClick: poll,
              disabled: busy,
              loading: busy,
              allowWrite: true,
            }}
            sheetTitle="Usage actions"
          />
        </div>

        {tab === 'users' && (
          <div className="p-4 pt-0">
            <p className="text-xs text-slate-400 mb-3 inline-flex items-center gap-1">
              {note || 'Per-user traffic since sampling started.'}
              <InfoButton title="Usage sampling" helpTopic="pppoe" label="About usage sampling">
                <p>Download/Upload totals are real traffic measured from each subscriber’s &lt;pppoe-*&gt; interface since sampling started. The first sample sets a baseline; usage accumulates after that. Click a subscriber for the live traffic graph and services.</p>
              </InfoButton>
            </p>
            <DataTable
              columns={userColumns}
              rows={userRows}
              emptyMessage="No usage yet. Online PPPoE sessions are sampled every minute — click Sample now while clients are connected."
            />
          </div>
        )}

        {tab === 'services' && (
          <div className="p-4 pt-0 space-y-3">
            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 inline-flex items-center gap-1">
              DNS popularity snapshot — not bytes per website
              <InfoButton title="Usage services" helpTopic="pppoe" label="About usage services">
                <p>This tab is a DNS cache / connection popularity snapshot from MikroTik — not exact bytes per website. Click Sample now to refresh. For per-subscriber live services, open a user under Per User.</p>
              </InfoButton>
            </div>
            <DataTable
              columns={serviceColumns}
              rows={serviceRows}
              emptyMessage="No platform data yet. Sample now (works even with no PPPoE sessions). Prefer router DNS so the cache fills with real hostnames."
            />
          </div>
        )}
      </Card>

      {selected && tab === 'users' && (
        <LiveTrafficDetailSheet
          open
          username={selected.username}
          customer={selected.customer}
          routerId={current?.id}
          seedDownloadBps={Number(selected.downloadBps) || 0}
          seedUploadBps={Number(selected.uploadBps) || 0}
          onClose={closeDetail}
        />
      )}
    </>
  );
  if (embedded) return body;
  return <Layout title="Usage Statistics">{body}</Layout>;
}
