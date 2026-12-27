import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Users, WifiOff, Activity, Layers, Server, ReceiptText, Plus, Pencil, Trash2,
  RefreshCw, Lock, Unlock, Banknote, Loader2, ClipboardCheck, FileDown, FileUp,
  Send, Link2, Mail, MessageSquare, ShieldAlert, Eye,
} from 'lucide-react';
import OpticalRxBadge from '../components/OpticalRxBadge';
import InlineOnuRebootButton from '../components/InlineOnuRebootButton';
import SubscriberInfoDrawer from '../components/SubscriberInfoDrawer';
import OpticalRxFilterBar from '../components/OpticalRxFilterBar';
import { matchesOpticalRxFilter, type OpticalRxFilter } from '../lib/opticalHealth';
import Layout from '../components/Layout';
import {
  StatusBadge, TabBar, ActionBar, DataTable, IconAction, Toast,
  Modal, ModalFooter, FormField, Card, InfoButton,
} from '../components/ui';
import { api, peso } from '../api';
import { useRouterDevice } from '../context/RouterContext';
import { TrafficPair } from '../lib/traffic';
import { copyTextOrPrompt } from '../lib/clipboard';
import { parseCsvObjects } from '../lib/csv';
import RogueMacs from './RogueMacs';

/** Server-side progress for a running IPoE expiry-protocol run. */
type IpoeRecheckJob = {
  running: boolean;
  done: number;
  total: number;
  current?: string;
  message?: string;
  error?: string;
  startedAt?: string;
  preview?: any;
  result?: any;
};

const TABS = [
  { key: 'users', label: 'Users', icon: Users },
  { key: 'offline', label: 'Offline', icon: WifiOff },
  { key: 'active', label: 'Active Connections', icon: Activity },
  { key: 'profiles', label: 'Profiles', icon: Layers },
  { key: 'servers', label: 'Servers', icon: Server },
  { key: 'plans', label: 'Billing Plans', icon: ReceiptText },
  { key: 'rogue', label: 'Rogue MACs', icon: ShieldAlert },
];
const IPOE_TAB_KEYS = TABS.map((t) => t.key);

export default function IPoE() {
  const [, setSearchParams] = useSearchParams();
  const [tab, setTabState] = useState(() => {
    try {
      const initial = new URLSearchParams(window.location.search).get('tab') || '';
      return IPOE_TAB_KEYS.includes(initial) ? initial : 'users';
    } catch {
      return 'users';
    }
  });
  const setTab = (next: string) => {
    setTabState(next);
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      if (next === 'users') p.delete('tab');
      else p.set('tab', next);
      return p;
    }, { replace: true });
  };
  const [leases, setLeases] = useState<any[]>([]);
  const [plans, setPlans] = useState<any[]>([]);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [servers, setServers] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [rxFilter, setRxFilter] = useState<OpticalRxFilter>('all');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [editLease, setEditLease] = useState<any | null>(null);
  const [payLease, setPayLease] = useState<any | null>(null);
  const [profileEdit, setProfileEdit] = useState<any | null>(null);
  const [showProfileAdd, setShowProfileAdd] = useState(false);
  const [serverEdit, setServerEdit] = useState<any | null>(null);
  const [showServerAdd, setShowServerAdd] = useState(false);
  const [planEdit, setPlanEdit] = useState<any | null>(null);
  const [showPlanAdd, setShowPlanAdd] = useState(false);
  const [blockFor, setBlockFor] = useState<any | null>(null);
  const [blockBusy, setBlockBusy] = useState(false);
  const [blockResult, setBlockResult] = useState<{
    action: 'blocked' | 'unblocked';
    name: string;
    mac: string;
    detail: string;
  } | null>(null);
  const [recheckBusy, setRecheckBusy] = useState(false);
  const [recheckPreview, setRecheckPreview] = useState<any | null>(null);
  const [recheckResult, setRecheckResult] = useState<any | null>(null);
  const [recheckJob, setRecheckJob] = useState<IpoeRecheckJob | null>(null);
  const [payLinkFor, setPayLinkFor] = useState<any | null>(null);
  const [payLinkBusy, setPayLinkBusy] = useState(false);
  const [infoSubscriberId, setInfoSubscriberId] = useState<number | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const importFileRef = useRef<HTMLInputElement>(null);
  const { current } = useRouterDevice();

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 5000);
  };

  const loadLeases = (filter?: string, opts?: { silent?: boolean }) => {
    if (!current) {
      setLeases([]);
      return Promise.resolve();
    }
    if (!opts?.silent) {
      setBusy(true);
      setError('');
    }
    const f = filter || (tab === 'offline' ? 'offline' : tab === 'active' ? 'online' : 'all');
    return api
      .get('/ipoe/leases', { params: { routerId: current.id, filter: f } })
      .then((r) => {
        setLeases(r.data.leases || []);
        if (r.data.plans) setPlans(r.data.plans);
        if (r.data.profiles) setProfiles(r.data.profiles);
        if (r.data.error) setError(r.data.error);
      })
      .catch((e) => {
        if (!opts?.silent) {
          setLeases([]);
          setError(e?.response?.data?.error || 'Could not load DHCP leases');
        }
      })
      .finally(() => {
        if (!opts?.silent) setBusy(false);
      });
  };

  const loadProfiles = () => api.get('/ipoe/profiles').then((r) => setProfiles(r.data)).catch(() => setProfiles([]));
  const loadPlans = () => api.get('/ipoe/plans').then((r) => setPlans(r.data)).catch(() => setPlans([]));
  const loadServers = () => {
    if (!current) {
      setServers([]);
      return Promise.resolve();
    }
    setBusy(true);
    setError('');
    return api
      .get('/ipoe/servers', { params: { routerId: current.id } })
      .then((r) => {
        setServers(r.data.servers || []);
        if (r.data.error) setError(r.data.error);
      })
      .catch((e) => {
        setServers([]);
        setError(e?.response?.data?.error || 'Could not load DHCP servers');
      })
      .finally(() => setBusy(false));
  };

  useEffect(() => {
    setLeases([]);
    setSearch('');
    setError('');
    if (tab === 'users' || tab === 'offline' || tab === 'active') loadLeases();
    if (tab === 'profiles') loadProfiles();
    if (tab === 'servers') loadServers();
    if (tab === 'plans') {
      loadPlans();
      loadProfiles();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, current?.id]);

  // Live traffic poll on Users / Offline / Active — 2s while visible, stop when tab is hidden.
  useEffect(() => {
    if (!current?.id) return;
    if (tab !== 'users' && tab !== 'offline' && tab !== 'active') return;

    let cancelled = false;
    let timer: number | null = null;
    let inFlight = false;

    const clearTimer = () => {
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const schedule = (ms: number) => {
      clearTimer();
      if (cancelled || document.visibilityState !== 'visible') return;
      timer = window.setTimeout(() => {
        void tick();
      }, ms);
    };

    const tick = async () => {
      if (cancelled || document.visibilityState !== 'visible' || inFlight) return;
      inFlight = true;
      try {
        await loadLeases(undefined, { silent: true });
      } finally {
        inFlight = false;
        if (!cancelled && document.visibilityState === 'visible') schedule(2000);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') void tick();
      else clearTimer();
    };

    document.addEventListener('visibilitychange', onVisibility);
    void tick();
    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, current?.id]);

  const filteredLeases = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leases.filter((l) => {
      if (!matchesOpticalRxFilter(l.optical, rxFilter)) return false;
      if (!q) return true;
      return (
        String(l.name || '').toLowerCase().includes(q) ||
        String(l.address || '').toLowerCase().includes(q) ||
        String(l.mac || '').toLowerCase().includes(q) ||
        String(l.host || '').toLowerCase().includes(q) ||
        String(l.server || '').toLowerCase().includes(q) ||
        String(l.plan || '').toLowerCase().includes(q)
      );
    });
  }, [leases, search, rxFilter]);

  const changePlan = async (lease: any, plan: string) => {
    try {
      await api.put(`/ipoe/leases/${encodeURIComponent(lease.mac)}`, { plan, routerId: current?.id });
      loadLeases();
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Could not update plan');
    }
  };

  const openBillingRecheck = async () => {
    setRecheckBusy(true);
    setRecheckResult(null);
    try {
      const r = await api.get('/ipoe/billing-recheck', { params: { routerId: current?.id } });
      if (!(r.data.toExpire?.length || r.data.toDisable?.length)) {
        showToast('No overdue or past-grace IPoE leases found.');
        setRecheckPreview(null);
      } else {
        setRecheckPreview(r.data);
      }
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Recheck failed');
    } finally {
      setRecheckBusy(false);
    }
  };

  /**
   * Runs server-side as a background job — blocking a past-grace lease is a
   * router round-trip each, so a large batch used to outlive the browser's own
   * timeout with the button still spinning. Start it, then poll for progress.
   */
  const confirmBillingRecheck = async () => {
    setRecheckBusy(true);
    setRecheckJob(null);
    try {
      const start = await api.post('/ipoe/billing-recheck', { routerId: current?.id });
      setRecheckJob(start.data?.job || null);

      const poll = async (): Promise<void> => {
        const r = await api.get('/ipoe/billing-recheck/job');
        const job: IpoeRecheckJob | null = r.data?.job || null;
        setRecheckJob(job);
        if (job?.running) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          return poll();
        }
        setRecheckPreview(null);
        setRecheckBusy(false);
        if (job?.error) {
          showToast(job.error);
        } else if (job) {
          setRecheckResult({ ok: true, message: job.message, preview: job.preview, result: job.result });
        }
        loadLeases();
      };
      await poll();
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Could not apply expiry protocols');
      setRecheckBusy(false);
      loadLeases();
    }
  };

  const toggleBlock = async () => {
    if (!blockFor) return;
    const lease = blockFor;
    const blocking = !lease.blocked;
    setBlockBusy(true);
    try {
      await api.post(`/ipoe/leases/${encodeURIComponent(lease.mac)}/toggle-block`, {
        routerId: current?.id,
        id: lease.id,
        blocked: blocking,
      });
      setBlockFor(null);
      setBlockResult({
        action: blocking ? 'blocked' : 'unblocked',
        name: lease.name || lease.mac,
        mac: lease.mac,
        detail: blocking
          ? 'Lease is blocked on MikroTik. The client will lose (or be denied) network access until unblocked.'
          : 'Lease is unblocked on MikroTik. The client can obtain/use its DHCP lease again.',
      });
      loadLeases();
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Toggle failed');
    } finally {
      setBlockBusy(false);
    }
  };

  const resolvePayUrl = (data: { url?: string; path?: string; token?: string }) => {
    if (typeof data.url === 'string' && /^https?:\/\//i.test(data.url)) return data.url;
    const path = data.path || (data.token ? `/pay/${data.token}` : '');
    if (!path) return '';
    return `${window.location.origin}${path.startsWith('/') ? path : `/${path}`}`;
  };

  const openSubscriber = async (lease: any) => {
    try {
      const existing = Number(lease.subscriberId || lease.pppoe_user_id || 0);
      if (existing > 0) {
        setInfoSubscriberId(existing);
        return;
      }
      const r = await api.post(`/ipoe/leases/${encodeURIComponent(lease.mac)}/ensure-subscriber`, {
        routerId: current?.id,
      });
      const id = Number(r.data.subscriberId || r.data.id || r.data.pppoe_user_id || 0);
      if (id > 0) setInfoSubscriberId(id);
      else showToast('Could not open subscriber record');
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Could not open subscriber record');
    }
  };

  const sendPayLink = async (channels: Array<'email' | 'sms'> | 'copy') => {
    if (!payLinkFor) return;
    setPayLinkBusy(true);
    try {
      const r = await api.post(`/ipoe/leases/${encodeURIComponent(payLinkFor.mac)}/payment-link`, {
        fallbackOrigin: window.location.origin,
        withinDays: 10,
        routerId: current?.id,
        channels: channels === 'copy' ? [] : channels,
      });
      const full = resolvePayUrl(r.data);
      if (channels === 'copy') {
        if (!full) {
          showToast('Pay link was created but URL is empty.');
          return;
        }
        const ok = await copyTextOrPrompt(full, `Pay link for ${payLinkFor.name || payLinkFor.mac} — copy:`);
        showToast(ok ? `Pay link copied for ${payLinkFor.name || payLinkFor.mac}` : 'Pay link ready — copy from the dialog');
      } else {
        const sent = Array.isArray(r.data.notified) ? r.data.notified : [];
        showToast(
          sent.length
            ? `Payment link sent via ${sent.join(' + ')}`
            : `Link created for ${payLinkFor.name || payLinkFor.mac} (no email/SMS contact configured)`
        );
      }
      setPayLinkFor(null);
      loadLeases(undefined, { silent: true });
    } catch (e: any) {
      showToast(e?.response?.data?.error || e?.response?.data?.message || 'Could not send pay link');
    } finally {
      setPayLinkBusy(false);
    }
  };

  const exportCsv = async () => {
    try {
      const routerQ = current?.id ? `?routerId=${current.id}` : '';
      const r = await api.get(`/ipoe/leases/export.csv${routerQ}`, { responseType: 'blob' });
      const url = URL.createObjectURL(r.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ipoe-leases-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      showToast('Export failed.');
    }
  };

  const importCsvFile = async (file: File) => {
    setImportBusy(true);
    try {
      const text = await file.text();
      const parsed = parseCsvObjects(text);
      if (!parsed.length) {
        showToast('CSV has no data rows.');
        return;
      }
      const leases = parsed.map((row) => ({
        mac: row.mac || row.MAC || row.mac_address || '',
        name: row.name || row.customer || row.customer_name || '',
        plan: row.plan || row.plan_name || row.profile || '',
        due: row.due || row.due_at || row.subscription_due || '',
        payment: row.payment || row.payment_status || row.status || '',
        email: row.email || '',
        contact: row.contact || row.phone || row.mobile || '',
        comment: row.comment || '',
      }));
      const r = await api.post('/ipoe/leases/import-batch', { leases });
      const updated = Number(r.data.updated) || 0;
      const failed = Array.isArray(r.data.failed) ? r.data.failed.length : 0;
      showToast(`Updated ${updated} lease(s)${failed ? `, ${failed} failed` : ''}.`);
      loadLeases();
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Import failed.');
    } finally {
      setImportBusy(false);
    }
  };

  const sectionTitle =
    tab === 'users' ? 'DHCP Leases' : tab === 'offline' ? 'Offline Leases' : tab === 'active' ? 'Active Connections' : '';

  const leaseColumns = [
    { key: 'name', label: 'Name' },
    { key: 'optical', label: 'Optical RX' },
    { key: 'address', label: 'IP Address' },
    { key: 'mac', label: 'MAC' },
    { key: 'host', label: 'Host' },
    { key: 'plan', label: 'Billing Plan' },
    { key: 'speed', label: tab === 'offline' ? 'Speed' : (
      <span>
        Traffic <span className="text-emerald-600">↓</span>/<span className="text-sky-600">↑</span>
      </span>
    ) },
    { key: 'due', label: 'Due' },
    { key: 'payment', label: 'Payment' },
    { key: 'status', label: 'Status' },
    { key: 'server', label: 'Server' },
    { key: 'expires', label: 'Expires' },
    { key: 'lastSeen', label: 'Last Seen' },
    { key: 'actions', label: 'Actions', align: 'right' as const, sortable: false },
  ];

  const leaseRows = filteredLeases.map((l) => ({
    key: l.id || l.mac,
    sortValues: {
      name: l.name,
      optical: l.optical?.rxDbm ?? null,
      address: l.address,
      mac: l.mac,
      host: l.host,
      plan: l.plan,
      speed: (Number(l.downloadBps) || 0) + (Number(l.uploadBps) || 0) || l.downloadMbps || 0,
      due: l.due,
      payment: l.payment,
      status: l.status,
      server: l.server,
      expires: l.expires,
      lastSeen: l.lastSeen,
    },
    cells: [
      <button
        type="button"
        className="font-semibold text-brand-700 hover:underline text-left"
        title="Open subscriber record"
        onClick={() => openSubscriber(l)}
      >
        {l.name}
      </button>,
      <OpticalRxBadge optical={l.optical} />,
      <span className="font-mono text-xs">{l.address}</span>,
      <span className="font-mono text-xs">{l.mac}</span>,
      l.host,
      <select
        className="input py-1 text-xs min-w-[110px]"
        value={l.plan || ''}
        onChange={(e) => changePlan(l, e.target.value)}
      >
        <option value="">—</option>
        {plans.map((p: any) => (
          <option key={p.id || p.name} value={p.name}>{p.name}</option>
        ))}
      </select>,
      <span className="text-xs font-medium text-slate-700 whitespace-nowrap">
        {l.online && (Number(l.downloadBps) > 0 || Number(l.uploadBps) > 0 || tab === 'active' || tab === 'users')
          ? <TrafficPair downloadBps={l.downloadBps} uploadBps={l.uploadBps} />
          : l.speed}
      </span>,
      <span className="text-xs text-slate-500 whitespace-nowrap">{l.due || '—'}</span>,
      <StatusBadge status={l.payment || 'Active'} />,
      <StatusBadge status={l.status} />,
      <span className="text-xs">{l.server}</span>,
      <span className="text-xs font-mono">{l.expires || '—'}</span>,
      <span className="text-xs font-mono">{l.lastSeen || '—'}</span>,
      <div className="flex justify-end gap-1">
        <IconAction icon={Eye} title="Subscriber details" tone="brand" onClick={() => void openSubscriber(l)} />
        {Number(l.subscriberId || l.pppoe_user_id || 0) > 0 ? (
          <InlineOnuRebootButton
            subscriberId={Number(l.subscriberId || l.pppoe_user_id)}
            subscriberName={l.name}
            compact
          />
        ) : null}
        <IconAction icon={Send} title="Send pay link" tone="sky" onClick={() => setPayLinkFor(l)} />
        <IconAction icon={Pencil} title="Edit" tone="sky" onClick={() => setEditLease(l)} />
        <IconAction icon={Banknote} title="Payment" tone="emerald" onClick={() => setPayLease(l)} />
        <IconAction
          icon={l.blocked ? Unlock : Lock}
          title={l.blocked ? 'Unblock' : 'Block'}
          tone={l.blocked ? 'emerald' : 'rose'}
          onClick={() => setBlockFor(l)}
        />
      </div>,
    ],
  }));

  return (
    <Layout title="IPoE Management">
      <Card noPadding interactive className="overflow-hidden">
        <TabBar tabs={TABS} active={tab} onChange={setTab} className="px-2" />

        {(tab === 'users' || tab === 'offline' || tab === 'active') && (
          <>
            <ActionBar
              meta={
                <>
                  <span className="font-semibold text-slate-800">{sectionTitle}</span>
                  <InfoButton title="IPoE leases" helpTopic="ipoe" label="About IPoE leases">
                    <p>DHCP/IPoE subscribers: leases, pay links, CSV import, and rogue MAC blocking.</p>
                  </InfoButton>
                </>
              }
              search={{ value: search, onChange: setSearch, placeholder: 'Search IP / MAC / Host…' }}
              actions={[
                {
                  key: 'refresh',
                  label: 'Refresh',
                  icon: RefreshCw,
                  onClick: () => loadLeases(),
                  disabled: !current,
                  loading: busy,
                },
                {
                  key: 'export',
                  label: 'Export CSV',
                  icon: FileDown,
                  onClick: exportCsv,
                  title: 'Export leases and billing fields to CSV',
                },
                {
                  key: 'import',
                  label: 'Import CSV',
                  icon: FileUp,
                  onClick: () => importFileRef.current?.click(),
                  disabled: importBusy,
                  loading: importBusy,
                  loadingLabel: 'Importing…',
                  title: 'Update lease billing fields from a CSV (mac column required)',
                },
                {
                  key: 'recheck',
                  label: 'Recheck expiry',
                  icon: ClipboardCheck,
                  onClick: openBillingRecheck,
                  disabled: recheckBusy,
                  loading: recheckBusy,
                  loadingLabel: 'Checking…',
                  title: 'Recheck overdue and past-grace leases',
                  tone: 'amber',
                },
              ]}
              extra={
                <input
                  ref={importFileRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) importCsvFile(file);
                  }}
                />
              }
              sheetTitle="Lease actions"
            />
            <div className="p-4 pt-0 space-y-3">
              {!current && (
                <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Select a MikroTik router with API credentials to load DHCP leases.
                </div>
              )}
              {error && <div className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{error}</div>}
              <OpticalRxFilterBar value={rxFilter} onChange={setRxFilter} />
              <div className="md:hidden space-y-2">
                {filteredLeases.length === 0 ? (
                  <p className="text-center text-slate-400 py-10 text-sm">No DHCP leases found.</p>
                ) : (
                  filteredLeases.map((l) => {
                    const subscriberId = Number(l.subscriberId || l.pppoe_user_id || 0);
                    return (
                      <div key={l.id || l.mac} className="rounded-xl border border-slate-100 bg-white px-3 py-2.5">
                        <div className="flex items-start gap-2 min-w-0">
                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              className="font-semibold text-brand-700 hover:underline text-left truncate max-w-full"
                              title="Open subscriber record"
                              onClick={() => openSubscriber(l)}
                            >
                              {l.name}
                            </button>
                            <div className="text-[11px] font-mono text-slate-500 truncate">{l.address || '—'} · {l.mac || '—'}</div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              <StatusBadge status={l.status} />
                              <span className="text-[11px] text-slate-500 truncate">{l.plan || '—'}</span>
                            </div>
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <OpticalRxBadge optical={l.optical} showSource={false} />
                            {subscriberId > 0 ? (
                              <InlineOnuRebootButton subscriberId={subscriberId} subscriberName={l.name} compact />
                            ) : null}
                          </div>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center justify-end gap-0.5">
                          <IconAction icon={Eye} title="Subscriber details" tone="brand" onClick={() => void openSubscriber(l)} />
                          <IconAction icon={Send} title="Send pay link" tone="sky" onClick={() => setPayLinkFor(l)} />
                          <IconAction icon={Pencil} title="Edit" tone="sky" onClick={() => setEditLease(l)} />
                          <IconAction icon={Banknote} title="Payment" tone="emerald" onClick={() => setPayLease(l)} />
                          <IconAction
                            icon={l.blocked ? Unlock : Lock}
                            title={l.blocked ? 'Unblock' : 'Block'}
                            tone={l.blocked ? 'emerald' : 'rose'}
                            onClick={() => setBlockFor(l)}
                          />
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              <div className="hidden md:block">
                <DataTable columns={leaseColumns} rows={leaseRows} emptyMessage="No DHCP leases found." />
              </div>
            </div>
          </>
        )}

        {tab === 'rogue' && (
          <div className="p-4">
            <RogueMacs embedded />
          </div>
        )}

        {tab === 'profiles' && (
          <>
            <ActionBar
              meta={
                <>
                  <span className="font-semibold text-slate-800">IPoE Profiles</span>
                </>
              }
              primary={{
                key: 'add-profile',
                label: 'Add Profile',
                shortLabel: 'Add',
                icon: Plus,
                onClick: () => setShowProfileAdd(true),
              }}
            />
            <div className="p-4 pt-0">
              <DataTable
                columns={[
                  { key: 'name', label: 'Name' },
                  { key: 'down', label: 'Download (Mbps)' },
                  { key: 'up', label: 'Upload (Mbps)' },
                  { key: 'max', label: 'Max Limit' },
                  { key: 'actions', label: 'Actions', align: 'right', sortable: false },
                ]}
                rows={profiles.map((p: any) => ({
                  key: p.id,
                  sortValues: { name: p.name, down: p.downloadMbps, up: p.uploadMbps, max: p.maxLimit },
                  cells: [
                    <span className="font-medium text-slate-800">{p.name}</span>,
                    p.downloadMbps,
                    p.uploadMbps,
                    <span className="font-mono text-xs">{p.maxLimit}</span>,
                    <div className="flex justify-end gap-1">
                      <IconAction icon={Pencil} title="Edit" tone="sky" onClick={() => setProfileEdit(p)} />
                      <IconAction
                        icon={Trash2}
                        title="Delete"
                        tone="rose"
                        onClick={async () => {
                          if (!confirm(`Delete profile "${p.name}"?`)) return;
                          try {
                            await api.delete(`/ipoe/profiles/${p.id}`);
                            loadProfiles();
                          } catch (e: any) {
                            showToast(e?.response?.data?.error || 'Delete failed');
                          }
                        }}
                      />
                    </div>,
                  ],
                }))}
                emptyMessage="No IPoE profiles yet."
              />
            </div>
          </>
        )}

        {tab === 'servers' && (
          <>
            <ActionBar
              meta={
                <>
                  <span className="font-semibold text-slate-800">DHCP Servers</span>
                </>
              }
              primary={{
                key: 'add-server',
                label: 'Add DHCP Server',
                shortLabel: 'Add',
                icon: Plus,
                onClick: () => setShowServerAdd(true),
                disabled: !current,
              }}
              actions={[
                {
                  key: 'refresh',
                  label: 'Refresh',
                  icon: RefreshCw,
                  onClick: loadServers,
                  disabled: !current,
                  loading: busy,
                },
              ]}
              sheetTitle="Server actions"
            />
            <div className="p-4 pt-0 space-y-3">
              {!current && (
                <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Select a MikroTik router to load DHCP servers.
                </div>
              )}
              {error && <div className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{error}</div>}
              <DataTable
                columns={[
                  { key: 'name', label: 'Name' },
                  { key: 'iface', label: 'Interface' },
                  { key: 'pool', label: 'Pool' },
                  { key: 'lease', label: 'Lease' },
                  { key: 'status', label: 'Status' },
                  { key: 'actions', label: 'Actions', align: 'right', sortable: false },
                ]}
                rows={servers.map((s: any) => ({
                  key: s.id,
                  sortValues: { name: s.name, iface: s.interface, pool: s.pool, lease: s.lease, status: s.status },
                  cells: [
                    <span className="font-medium text-slate-800">{s.name}</span>,
                    s.interface,
                    s.pool,
                    s.lease,
                    <span className={s.disabled ? 'text-rose-600' : 'text-emerald-600 font-medium'}>{s.status}</span>,
                    <div className="flex justify-end gap-1">
                      <IconAction icon={Pencil} title="Edit" tone="sky" onClick={() => setServerEdit(s)} />
                      <IconAction
                        icon={Trash2}
                        title="Delete"
                        tone="rose"
                        onClick={async () => {
                          if (!confirm(`Delete DHCP server "${s.name}"?`)) return;
                          try {
                            await api.delete(`/ipoe/servers/${encodeURIComponent(s.id)}`, { params: { routerId: current?.id } });
                            loadServers();
                          } catch (e: any) {
                            showToast(e?.response?.data?.error || 'Delete failed');
                          }
                        }}
                      />
                    </div>,
                  ],
                }))}
                emptyMessage="No DHCP servers on this router."
              />
            </div>
          </>
        )}

        {tab === 'plans' && (
          <>
            <ActionBar
              meta={
                <>
                  <span className="font-semibold text-slate-800">IPoE Billing Plans</span>
                  <InfoButton title="IPoE billing plans" helpTopic="ipoe" label="About IPoE billing plans">
                    <p>IPoE billing plans are stored separately from PPPoE plans.</p>
                  </InfoButton>
                </>
              }
              primary={{
                key: 'add-plan',
                label: 'Add Plan',
                shortLabel: 'Add',
                icon: Plus,
                onClick: () => setShowPlanAdd(true),
              }}
            />
            <div className="p-4 pt-0">
              <DataTable
                columns={[
                  { key: 'name', label: 'Name' },
                  { key: 'price', label: 'Price' },
                  { key: 'cycle', label: 'Cycle' },
                  { key: 'profile', label: 'Profile' },
                  { key: 'speed', label: 'Speed' },
                  { key: 'actions', label: 'Actions', align: 'right', sortable: false },
                ]}
                rows={plans.map((p: any) => ({
                  key: p.id,
                  sortValues: { name: p.name, price: p.price, cycle: p.cycle, profile: p.profile, speed: p.downloadMbps },
                  cells: [
                    <span className="font-medium text-slate-800">{p.name}</span>,
                    peso(p.price),
                    p.cycle,
                    p.profile || '—',
                    p.speed || `${p.downloadMbps}↓ / ${p.uploadMbps}↑ Mbps`,
                    <div className="flex justify-end gap-1">
                      <IconAction icon={Pencil} title="Edit" tone="sky" onClick={() => setPlanEdit(p)} />
                      <IconAction
                        icon={Trash2}
                        title="Delete"
                        tone="rose"
                        onClick={async () => {
                          if (!confirm(`Delete plan "${p.name}"?`)) return;
                          await api.delete(`/ipoe/plans/${p.id}`);
                          loadPlans();
                        }}
                      />
                    </div>,
                  ],
                }))}
                emptyMessage="No IPoE billing plans yet."
              />
            </div>
          </>
        )}
      </Card>

      {editLease && (
        <LeaseEditModal
          lease={editLease}
          plans={plans}
          onClose={() => setEditLease(null)}
          onSaved={() => {
            setEditLease(null);
            showToast('Lease updated');
            loadLeases();
          }}
        />
      )}
      {payLease && (
        <LeasePayModal
          lease={payLease}
          plans={plans}
          onClose={() => setPayLease(null)}
          onSaved={() => {
            setPayLease(null);
            showToast('Payment recorded');
            loadLeases();
          }}
        />
      )}
      {(showProfileAdd || profileEdit) && (
        <IpoeProfileModal
          initial={profileEdit}
          onClose={() => { setShowProfileAdd(false); setProfileEdit(null); }}
          onSaved={() => { setShowProfileAdd(false); setProfileEdit(null); loadProfiles(); showToast('Profile saved'); }}
        />
      )}
      {(showServerAdd || serverEdit) && (
        <DhcpServerModal
          initial={serverEdit}
          routerId={current?.id}
          onClose={() => { setShowServerAdd(false); setServerEdit(null); }}
          onSaved={() => { setShowServerAdd(false); setServerEdit(null); loadServers(); showToast('DHCP server saved'); }}
        />
      )}
      {(showPlanAdd || planEdit) && (
        <IpoePlanModal
          initial={planEdit}
          profiles={profiles}
          onClose={() => { setShowPlanAdd(false); setPlanEdit(null); }}
          onSaved={() => { setShowPlanAdd(false); setPlanEdit(null); loadPlans(); showToast('Plan saved'); }}
        />
      )}

      {blockFor && (
        <Modal
          title={blockFor.blocked ? 'Unblock lease' : 'Block lease'}
          subtitle={`${blockFor.name || 'Lease'} · ${blockFor.mac}`}
          onClose={() => !blockBusy && setBlockFor(null)}
          footer={
            <>
              <button type="button" className="btn-secondary" onClick={() => setBlockFor(null)} disabled={blockBusy}>
                Cancel
              </button>
              <button
                type="button"
                className={blockFor.blocked ? 'btn-primary' : 'btn-primary bg-rose-600 hover:bg-rose-700 from-rose-600 to-rose-700'}
                onClick={toggleBlock}
                disabled={blockBusy}
              >
                {blockBusy ? (
                  <><Loader2 size={16} className="animate-spin" /> Working…</>
                ) : blockFor.blocked ? (
                  'Unblock lease'
                ) : (
                  'Block lease'
                )}
              </button>
            </>
          }
        >
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                blockFor.blocked ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'
              }`}
            >
              {blockFor.blocked ? <Unlock size={22} /> : <Lock size={22} />}
            </div>
            <div className="min-w-0 text-sm text-slate-600 leading-relaxed space-y-2">
              {blockFor.blocked ? (
                <>
                  <p>
                    Unblock <span className="font-semibold text-slate-800">{blockFor.name || blockFor.mac}</span> on MikroTik?
                  </p>
                  <ul className="list-disc pl-4 space-y-1 text-slate-500">
                    <li>DHCP lease will be set to <b className="text-slate-700">enabled</b></li>
                    <li>The client can use this MAC/IP again</li>
                  </ul>
                </>
              ) : (
                <>
                  <p>
                    Block <span className="font-semibold text-slate-800">{blockFor.name || blockFor.mac}</span> on MikroTik?
                  </p>
                  <ul className="list-disc pl-4 space-y-1 text-slate-500">
                    <li>DHCP lease will be set to <b className="text-slate-700">disabled</b></li>
                    <li>Network access for this MAC will be denied</li>
                  </ul>
                </>
              )}
            </div>
          </div>
        </Modal>
      )}

      {blockResult && (
        <Modal
          title={blockResult.action === 'blocked' ? 'Lease blocked' : 'Lease unblocked'}
          subtitle={`${blockResult.name} · ${blockResult.mac}`}
          onClose={() => setBlockResult(null)}
          footer={
            <button type="button" className="btn-primary" onClick={() => setBlockResult(null)}>
              OK
            </button>
          }
        >
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                blockResult.action === 'blocked' ? 'bg-rose-50 text-rose-600' : 'bg-emerald-50 text-emerald-600'
              }`}
            >
              {blockResult.action === 'blocked' ? <Lock size={22} /> : <Unlock size={22} />}
            </div>
            <p className="text-sm text-slate-600 leading-relaxed">{blockResult.detail}</p>
          </div>
        </Modal>
      )}

      {recheckPreview && (
        <Modal
          title="Confirm IPoE expiry protocols"
          subtitle={`Grace ${recheckPreview.graceHours}h from day after due date`}
          onClose={() => !recheckBusy && setRecheckPreview(null)}
          footer={
            <>
              <button type="button" className="btn-secondary" onClick={() => setRecheckPreview(null)} disabled={recheckBusy}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary bg-amber-600 hover:bg-amber-700 from-amber-600 to-amber-700"
                onClick={confirmBillingRecheck}
                disabled={recheckBusy}
              >
                {recheckBusy ? <><Loader2 size={16} className="animate-spin" /> Applying…</> : 'Execute protocols'}
              </button>
            </>
          }
        >
          <div className="space-y-4 text-sm text-slate-600">
            {recheckBusy && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5">
                <div className="flex items-center justify-between gap-2 text-amber-900">
                  <span className="font-semibold flex items-center gap-2">
                    <Loader2 size={14} className="animate-spin" />
                    Applying expiry protocols
                  </span>
                  <span className="tabular-nums text-xs font-semibold">
                    {recheckJob ? `${recheckJob.done} / ${recheckJob.total || '?'}` : 'starting…'}
                  </span>
                </div>
                <div className="mt-2 h-1.5 rounded-full bg-amber-200 overflow-hidden">
                  <div
                    className="h-full bg-amber-600 transition-[width] duration-300"
                    style={{
                      width: recheckJob?.total
                        ? `${Math.min(100, Math.round((recheckJob.done / recheckJob.total) * 100))}%`
                        : '10%',
                    }}
                  />
                </div>
                <p className="mt-1.5 text-xs text-amber-800">
                  {recheckJob?.current
                    ? `Last: ${recheckJob.current}`
                    : 'Blocking a lease is a router round-trip — this keeps running on the server.'}
                </p>
              </div>
            )}
            <div className="flex items-center gap-1">
              Confirm IPoE expiry actions
              <InfoButton title="IPoE expiry recheck" helpTopic="expiry-recheck" label="About IPoE expiry recheck">
                <p>Confirm to mark overdue leases non-payment and block leases past the grace period on MikroTik.</p>
              </InfoButton>
            </div>
            {!!recheckPreview.toExpire?.length && (
              <div>
                <div className="font-semibold text-amber-800 mb-1">Mark non-payment ({recheckPreview.toExpire.length})</div>
                <ul className="max-h-40 overflow-auto rounded-xl border border-amber-100 bg-amber-50/50 divide-y divide-amber-100">
                  {recheckPreview.toExpire.map((l: any) => (
                    <li key={l.mac} className="px-3 py-2 flex justify-between gap-2">
                      <span>
                        <b className="text-slate-800">{l.name}</b>
                        <span className="text-slate-500 font-mono text-xs"> · {l.mac}</span>
                      </span>
                      <span className="text-xs text-amber-700 whitespace-nowrap">{l.daysOverdue}d overdue · due {l.due}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {!!recheckPreview.toDisable?.length && (
              <div>
                <div className="font-semibold text-rose-800 mb-1">Block past grace ({recheckPreview.toDisable.length})</div>
                <ul className="max-h-40 overflow-auto rounded-xl border border-rose-100 bg-rose-50/50 divide-y divide-rose-100">
                  {recheckPreview.toDisable.map((l: any) => (
                    <li key={l.mac} className="px-3 py-2 flex justify-between gap-2">
                      <span>
                        <b className="text-slate-800">{l.name}</b>
                        <span className="text-slate-500 font-mono text-xs"> · {l.mac}</span>
                      </span>
                      <span className="text-xs text-rose-700 whitespace-nowrap">{l.hoursOverdue}h overdue · due {l.due}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Modal>
      )}

      {recheckResult && (
        <Modal
          title="IPoE expiry protocols complete"
          subtitle={recheckResult.message || 'Done'}
          onClose={() => setRecheckResult(null)}
          footer={
            <button type="button" className="btn-primary" onClick={() => setRecheckResult(null)}>
              OK
            </button>
          }
        >
          <div className="text-sm text-slate-600 space-y-2">
            <p>
              Non-payment: <b>{recheckResult.result?.markedNonPayment ?? 0}</b>
              {' · '}
              Blocked: <b>{recheckResult.result?.blocked ?? 0}</b>
              {(recheckResult.result?.routerErrors ?? 0) > 0 && (
                <> · Router errors: <b className="text-rose-600">{recheckResult.result.routerErrors}</b></>
              )}
            </p>
          </div>
        </Modal>
      )}

      {payLinkFor && (
        <Modal
          title="Send payment link"
          subtitle={`${payLinkFor.name || payLinkFor.mac} · expired or due within 10 days`}
          onClose={() => !payLinkBusy && setPayLinkFor(null)}
          maxWidth="sm"
          footer={
            <button type="button" className="btn-secondary w-full sm:w-auto" disabled={payLinkBusy} onClick={() => setPayLinkFor(null)}>
              Cancel
            </button>
          }
        >
          <div className="space-y-2">
            <button type="button" className="btn-secondary w-full justify-center" disabled={payLinkBusy} onClick={() => void sendPayLink(['email'])}>
              <Mail size={16} /> {payLinkBusy ? 'Sending…' : 'Send by email'}
            </button>
            <button type="button" className="btn-secondary w-full justify-center" disabled={payLinkBusy} onClick={() => void sendPayLink(['sms'])}>
              <MessageSquare size={16} /> {payLinkBusy ? 'Sending…' : 'Send by SMS'}
            </button>
            <button type="button" className="btn-primary w-full justify-center" disabled={payLinkBusy} onClick={() => void sendPayLink(['email', 'sms'])}>
              <Send size={16} /> {payLinkBusy ? 'Sending…' : 'Email + SMS'}
            </button>
            <button type="button" className="btn-secondary w-full justify-center border-dashed" disabled={payLinkBusy} onClick={() => void sendPayLink('copy')}>
              <Link2 size={16} /> Copy link only
            </button>
          </div>
        </Modal>
      )}

      <Toast message={toast} />
      <SubscriberInfoDrawer subscriberId={infoSubscriberId} onClose={() => setInfoSubscriberId(null)} />
    </Layout>
  );
}

function LeaseEditModal({ lease, plans, onClose, onSaved }: any) {
  const [name, setName] = useState(lease.name || '');
  const [plan, setPlan] = useState(lease.plan || '');
  const [due, setDue] = useState((lease.due || '').slice(0, 16).replace(' ', 'T'));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.put(`/ipoe/leases/${encodeURIComponent(lease.mac)}`, {
        name,
        plan,
        due: due ? new Date(due).toLocaleString() : '',
      });
      onSaved();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Edit Lease" subtitle={lease.mac} onClose={onClose} footer={<ModalFooter onCancel={onClose} onConfirm={save} busy={busy} />}>
      <div className="space-y-4">
        <FormField label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></FormField>
        <FormField label="Billing Plan">
          <select className="input" value={plan} onChange={(e) => setPlan(e.target.value)}>
            <option value="">—</option>
            {plans.map((p: any) => <option key={p.id || p.name} value={p.name}>{p.name}</option>)}
          </select>
        </FormField>
        <FormField label="Due"><input className="input" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></FormField>
      </div>
    </Modal>
  );
}

function LeasePayModal({ lease, plans, onClose, onSaved }: any) {
  const { current } = useRouterDevice();
  const [plan, setPlan] = useState(lease.plan || plans[0]?.name || '');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const due = new Date();
      due.setMonth(due.getMonth() + 1);
      await api.put(`/ipoe/leases/${encodeURIComponent(lease.mac)}`, {
        plan,
        payment: 'Active',
        due: due.toLocaleString(),
        routerId: current?.id,
        id: lease.id,
      });
      onSaved();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Process Payment" subtitle={lease.name} onClose={onClose} footer={<ModalFooter onCancel={onClose} onConfirm={save} confirmLabel="Mark Paid" busy={busy} />}>
      <FormField label="Billing Plan">
        <select className="input" value={plan} onChange={(e) => setPlan(e.target.value)}>
          {plans.map((p: any) => <option key={p.id || p.name} value={p.name}>{p.name} ({peso(p.price)})</option>)}
        </select>
      </FormField>
      {/non.?pay|disabled|blocked/i.test(String(lease.payment || '')) || lease.blocked ? (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2 mt-3">
          This lease was restricted. Payment will briefly bounce the MikroTik lease (~2s) to refresh the active binding.
        </p>
      ) : null}
    </Modal>
  );
}

function IpoeProfileModal({ initial, onClose, onSaved }: any) {
  const isEdit = !!initial?.id;
  const [name, setName] = useState(initial?.name || '');
  const [down, setDown] = useState(String(initial?.downloadMbps ?? 100));
  const [up, setUp] = useState(String(initial?.uploadMbps ?? 100));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (!name.trim()) return setError('Name required');
    setBusy(true);
    try {
      const payload = { name: name.trim(), downloadMbps: Number(down) || 0, uploadMbps: Number(up) || 0, maxLimit: `${down}M/${up}M` };
      if (isEdit) await api.put(`/ipoe/profiles/${initial.id}`, payload);
      else await api.post('/ipoe/profiles', payload);
      onSaved();
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Save failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={isEdit ? 'Edit Profile' : 'Add Profile'} onClose={onClose} footer={<ModalFooter onCancel={onClose} onConfirm={save} busy={busy} />}>
      {error && <div className="text-sm text-rose-600 mb-3">{error}</div>}
      <div className="space-y-4">
        <FormField label="Name" required><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></FormField>
        <div className="grid grid-cols-2 gap-3">
          <FormField label="Download (Mbps)"><input className="input" type="number" value={down} onChange={(e) => setDown(e.target.value)} /></FormField>
          <FormField label="Upload (Mbps)"><input className="input" type="number" value={up} onChange={(e) => setUp(e.target.value)} /></FormField>
        </div>
      </div>
    </Modal>
  );
}

function DhcpServerModal({ initial, routerId, onClose, onSaved }: any) {
  const isEdit = !!initial?.id;
  const [name, setName] = useState(initial?.name || '');
  const [iface, setIface] = useState(initial?.interface || '');
  const [pool, setPool] = useState(initial?.pool || '');
  const [lease, setLease] = useState(initial?.lease || '30m');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (!name || !iface || !pool) return setError('Name, interface and pool required');
    setBusy(true);
    try {
      const payload = { routerId, name, interface: iface, pool, lease };
      if (isEdit) await api.put(`/ipoe/servers/${encodeURIComponent(initial.id)}`, payload);
      else await api.post('/ipoe/servers', payload);
      onSaved();
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Save failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={isEdit ? 'Edit DHCP Server' : 'Add DHCP Server'} onClose={onClose} footer={<ModalFooter onCancel={onClose} onConfirm={save} busy={busy} />}>
      {error && <div className="text-sm text-rose-600 mb-3">{error}</div>}
      <div className="space-y-4">
        <FormField label="Name" required><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></FormField>
        <FormField label="Interface" required><input className="input" value={iface} onChange={(e) => setIface(e.target.value)} placeholder="bridge-LAN" /></FormField>
        <FormField label="Address Pool" required><input className="input" value={pool} onChange={(e) => setPool(e.target.value)} placeholder="LAN-POOL" /></FormField>
        <FormField label="Lease Time"><input className="input" value={lease} onChange={(e) => setLease(e.target.value)} placeholder="30m" /></FormField>
      </div>
    </Modal>
  );
}

function IpoePlanModal({ initial, profiles, onClose, onSaved }: any) {
  const isEdit = !!initial?.id;
  const [name, setName] = useState(initial?.name || '');
  const [price, setPrice] = useState(String(initial?.price ?? ''));
  const [cycle, setCycle] = useState(initial?.cycle || 'Monthly');
  const [profile, setProfile] = useState(initial?.profile || profiles[0]?.name || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (!name.trim()) return setError('Name required');
    setBusy(true);
    try {
      const payload = { name: name.trim(), price: Number(price) || 0, cycle, profile };
      if (isEdit) await api.put(`/ipoe/plans/${initial.id}`, payload);
      else await api.post('/ipoe/plans', payload);
      onSaved();
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Save failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={isEdit ? 'Edit Plan' : 'Add Plan'} onClose={onClose} footer={<ModalFooter onCancel={onClose} onConfirm={save} busy={busy} />}>
      {error && <div className="text-sm text-rose-600 mb-3">{error}</div>}
      <div className="space-y-4">
        <FormField label="Name" required><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="UNLI100" /></FormField>
        <FormField label="Price"><input className="input" type="number" value={price} onChange={(e) => setPrice(e.target.value)} /></FormField>
        <FormField label="Cycle">
          <select className="input" value={cycle} onChange={(e) => setCycle(e.target.value)}>
            <option>Monthly</option>
            <option>Weekly</option>
            <option>Daily</option>
          </select>
        </FormField>
        <FormField label="Profile">
          <select className="input" value={profile} onChange={(e) => setProfile(e.target.value)}>
            <option value="">—</option>
            {profiles.map((p: any) => <option key={p.id} value={p.name}>{p.name}</option>)}
          </select>
        </FormField>
      </div>
    </Modal>
  );
}

// silence unused helper in case traffic is extended later
