import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Router, RefreshCw, Power, ExternalLink, Loader2, Settings2, ChevronRight, Save, Wifi,
} from 'lucide-react';
import Layout from '../components/Layout';
import { Card, Flash, FormField, InfoButton, MobileOverflowCluster, SearchInput } from '../components/ui';
import { api } from '../api';

type AcsConfig = {
  enabled: boolean;
  nbiUrl: string;
  uiUrl: string;
  username: string;
  passwordSet: boolean;
};

type DeviceRow = {
  id: string;
  displayId?: string;
  lastInform: string | null;
  dataModel?: string | null;
  tags: string[];
  subscriber: { id: number; name: string; username: string } | null;
};

type WifiRadio = {
  id: string;
  instance: string;
  band: string;
  ssid: string | null;
  ssidPath: string | null;
  enabled: string | null;
  channel: string | null;
  passwordPath: string | null;
  passwordValue: string | null;
  passwordWriteOnly: boolean;
};

type WanLink = {
  id: string;
  kind: 'pppoe' | 'ip';
  name: string | null;
  status: string | null;
  externalIp: string | null;
  username: string | null;
  mac: string | null;
  uptime: string | null;
};

type LanHost = {
  hostname: string | null;
  ip: string | null;
  mac: string | null;
  interfaceType: string | null;
  active: boolean;
};

type Telemetry = {
  dataModel: 'tr098' | 'tr181' | null;
  dataModelLabel: 'TR-098' | 'TR-181' | 'Unknown';
  sparse: boolean;
  lastInform: string | null;
  device: {
    manufacturer: string | null;
    model: string | null;
    serialNumber: string | null;
    softwareVersion: string | null;
    hardwareVersion: string | null;
    uptime: string | null;
  };
  optical: {
    rxDbm: number | null;
    txDbm: number | null;
    rxDisplay: string | null;
    txDisplay: string | null;
    temperature: string | null;
    voltage: string | null;
    biasCurrent: string | null;
    rxPath: string | null;
    txPath: string | null;
  };
  wan: WanLink[];
  wifi: WifiRadio[];
  hosts: LanHost[];
};

type AcsFaultRow = {
  id: string;
  code: string | null;
  message: string | null;
  detail: string | null;
  timestamp: string | null;
};

type DeviceDetail = {
  parameters: { path: string; value: string }[];
  parametersTruncated?: boolean;
  subscriber: { id: number; username: string; customer_name: string } | null;
  lastInform: string | null;
  dataModelLabel: string;
  sparse: boolean;
  refreshQueued: boolean;
  faults: AcsFaultRow[];
  telemetry: Telemetry;
};

type SubscriberPick = {
  id: number;
  username: string;
  customer_name: string;
  account_number: string;
  acs_device_id: string | null;
  status: string;
};

const PARAM_PAGE = 100;
const POLL_DELAYS_MS = [2500, 2500, 3000, 3000, 3000];

function emptyTelemetry(): Telemetry {
  return {
    dataModel: null,
    dataModelLabel: 'Unknown',
    sparse: false,
    lastInform: null,
    device: {
      manufacturer: null,
      model: null,
      serialNumber: null,
      softwareVersion: null,
      hardwareVersion: null,
      uptime: null,
    },
    optical: {
      rxDbm: null,
      txDbm: null,
      rxDisplay: null,
      txDisplay: null,
      temperature: null,
      voltage: null,
      biasCurrent: null,
      rxPath: null,
      txPath: null,
    },
    wan: [],
    wifi: [],
    hosts: [],
  };
}

function asDetail(body: any): DeviceDetail {
  const base = emptyTelemetry();
  const raw = body?.telemetry && typeof body.telemetry === 'object' ? body.telemetry : {};
  const telemetry: Telemetry = {
    ...base,
    ...raw,
    device: { ...base.device, ...(raw.device || {}) },
    optical: { ...base.optical, ...(raw.optical || {}) },
    wan: Array.isArray(raw.wan) ? raw.wan : [],
    wifi: Array.isArray(raw.wifi) ? raw.wifi : [],
    hosts: Array.isArray(raw.hosts) ? raw.hosts : [],
  };
  return {
    parameters: Array.isArray(body?.parameters) ? body.parameters : [],
    parametersTruncated: !!body?.parametersTruncated,
    subscriber: body?.subscriber ?? null,
    lastInform: body?.lastInform ?? telemetry.lastInform ?? null,
    dataModelLabel: body?.dataModelLabel || telemetry.dataModelLabel || 'Unknown',
    sparse: body?.sparse ?? telemetry.sparse ?? false,
    refreshQueued: !!body?.refreshQueued,
    faults: Array.isArray(body?.faults)
      ? body.faults.filter((f: { id?: string }) => f && typeof f.id === 'string' && f.id !== '')
      : [],
    telemetry,
  };
}

function detailSignature(d: DeviceDetail | null): string {
  if (!d) return '';
  let hash = 0;
  for (const p of d.parameters) {
    const s = `${p.path}=${p.value}`;
    for (let i = 0; i < s.length; i++) hash = (Math.imul(hash, 31) + s.charCodeAt(i)) | 0;
  }
  const t = d.telemetry;
  return [
    d.lastInform || '',
    String(d.parameters.length),
    String(hash),
    t.device.softwareVersion || '',
    t.device.uptime || '',
    t.optical.rxDisplay || '',
    t.optical.txDisplay || '',
    t.wan.map((w) => `${w.id}:${w.status}:${w.externalIp}:${w.username}`).join('|'),
    t.wifi.map((w) => `${w.id}:${w.ssid}:${w.channel}:${w.enabled}`).join('|'),
    t.hosts.map((h) => `${h.mac}:${h.ip}`).join('|'),
  ].join('~');
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatWhen(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString();
}

function shortPath(id: string): string {
  const parts = id.split('.');
  const i = parts.findIndex((p) => p === 'WANConnectionDevice' || p === 'PPP' || p === 'IP');
  if (i >= 0) return parts.slice(i).join('.');
  return parts.slice(-4).join('.');
}

function rxTone(dbm: number | null): string {
  if (dbm == null) return 'text-slate-800';
  if (dbm <= -27) return 'text-rose-600';
  if (dbm <= -24) return 'text-amber-600';
  return 'text-emerald-700';
}

function NotReported() {
  return <span className="badge bg-slate-100 text-slate-500 ring-1 ring-slate-200/60">Not reported</span>;
}

function InfoItem({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2 min-w-0">
      <div className="text-[10px] uppercase tracking-wide text-slate-400">{label}</div>
      <div className="text-sm mt-0.5 break-all">
        {value ? <span className="text-slate-800">{value}</span> : <NotReported />}
      </div>
    </div>
  );
}

function Section({ title, children, extra }: { title: string; children: ReactNode; extra?: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white">
      <div className="px-3 py-2 border-b border-slate-100 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
        {extra}
      </div>
      <div className="p-3">{children}</div>
    </section>
  );
}

export default function CpeTr069() {
  const [config, setConfig] = useState<AcsConfig | null>(null);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DeviceDetail | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState('');
  const [customPath, setCustomPath] = useState('');
  const [customValue, setCustomValue] = useState('');
  const [autolinkBusy, setAutolinkBusy] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [linkSearch, setLinkSearch] = useState('');
  const [linkHits, setLinkHits] = useState<SubscriberPick[]>([]);
  const [linkSearchBusy, setLinkSearchBusy] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const [selectedDisplayId, setSelectedDisplayId] = useState('');
  const [wifiEdits, setWifiEdits] = useState<Record<string, { ssid: string; password: string }>>({});
  const [paramQuery, setParamQuery] = useState('');
  const [paramPage, setParamPage] = useState(0);
  const pollGen = useRef(0);

  const flash = (m: string) => {
    setBanner(m);
    setTimeout(() => setBanner(''), 6000);
  };

  const loadConfig = useCallback(() => api.get('/acs/config').then((r) => setConfig(r.data)), []);

  const loadDevices = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get('/acs/devices', { params: { limit: 300 } });
      setDevices(r.data);
    } catch (e: any) {
      setDevices([]);
      const err = e?.response?.data?.error;
      flash(
        err === 'fetch failed' || err === 'acs-disabled'
          ? 'GenieACS is disabled or not reachable — install ACS, open port 7547 for CPE CWMP, and set the NBI URL in System Settings.'
          : err || 'Could not list CPE devices — check GenieACS settings.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const runAutolink = async () => {
    setAutolinkBusy(true);
    try {
      const r = await api.post('/acs/autolink', {});
      flash(`Autolink: ${r.data.linked} linked, ${r.data.tagsSynced} tag sync(s), ${r.data.skipped} skipped.`);
      await loadDevices();
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Autolink failed');
    } finally {
      setAutolinkBusy(false);
    }
  };

  useEffect(() => {
    loadConfig().then(() => loadDevices());
  }, [loadConfig, loadDevices]);

  useEffect(() => {
    return () => {
      pollGen.current += 1;
    };
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return devices;
    return devices.filter(
      (d) =>
        d.id.toLowerCase().includes(q) ||
        (d.displayId || '').toLowerCase().includes(q) ||
        d.subscriber?.name?.toLowerCase().includes(q) ||
        d.subscriber?.username?.toLowerCase().includes(q)
    );
  }, [devices, search]);

  const selectedRow = useMemo(
    () => (selectedId ? devices.find((d) => d.id === selectedId) ?? null : null),
    [devices, selectedId]
  );

  const filteredParams = useMemo(() => {
    const rows = detail?.parameters ?? [];
    const q = paramQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((p) => p.path.toLowerCase().includes(q) || String(p.value).toLowerCase().includes(q));
  }, [detail, paramQuery]);

  const paramPages = Math.max(1, Math.ceil(filteredParams.length / PARAM_PAGE));
  const safeParamPage = Math.min(paramPage, paramPages - 1);
  const paramSlice = filteredParams.slice(safeParamPage * PARAM_PAGE, safeParamPage * PARAM_PAGE + PARAM_PAGE);

  useEffect(() => {
    setParamPage(0);
  }, [paramQuery, selectedId]);

  useEffect(() => {
    const q = linkSearch.trim();
    if (q.length < 2) {
      setLinkHits([]);
      return;
    }
    const t = window.setTimeout(() => {
      setLinkSearchBusy(true);
      api
        .get('/acs/subscribers/search', { params: { q } })
        .then((r) => setLinkHits(r.data as SubscriberPick[]))
        .catch(() => setLinkHits([]))
        .finally(() => setLinkSearchBusy(false));
    }, 300);
    return () => window.clearTimeout(t);
  }, [linkSearch]);

  const applyDetail = (body: any, id: string) => {
    const d = asDetail(body);
    setSelectedDisplayId(body?.displayId || body?.deviceId || id);
    setDetail(d);
    setDetailError('');
    setWifiEdits((prev) => {
      const next: Record<string, { ssid: string; password: string }> = {};
      for (const radio of d.telemetry.wifi) {
        const cur = prev[radio.id];
        next[radio.id] = {
          ssid: cur?.ssid != null && cur.ssid !== '' ? cur.ssid : radio.ssid || '',
          password: cur?.password || '',
        };
      }
      return next;
    });
    return d;
  };

  const loadDetail = async (id: string, opts?: { fresh?: boolean }) => {
    const r = await api.post('/acs/devices/detail', { deviceId: id, fresh: !!opts?.fresh }, { timeout: 60000 });
    return applyDetail(r.data, id);
  };

  const pollFresh = async (id: string, beforeSig: string) => {
    const gen = ++pollGen.current;
    setRefreshing(true);
    try {
      for (let i = 0; i < POLL_DELAYS_MS.length; i++) {
        setRefreshNote(`Waiting for the CPE to report… check ${i + 1} of ${POLL_DELAYS_MS.length}`);
        await sleep(POLL_DELAYS_MS[i]);
        if (pollGen.current !== gen) return;
        try {
          const next = await loadDetail(id, { fresh: true });
          if (pollGen.current !== gen) return;
          if (detailSignature(next) !== beforeSig) {
            setRefreshNote('');
            flash('CPE reported updated parameters.');
            return;
          }
        } catch {
          if (pollGen.current !== gen) return;
        }
      }
      if (pollGen.current !== gen) return;
      setRefreshNote('Refresh is queued. The CPE has not reported new values yet.');
      flash('Refresh is queued. The CPE has not reported new values yet.');
    } finally {
      if (pollGen.current === gen) setRefreshing(false);
    }
  };

  const openDevice = async (id: string) => {
    pollGen.current += 1;
    setRefreshing(false);
    setRefreshNote('');
    setSelectedId(id);
    setSelectedDisplayId('');
    setDetail(null);
    setDetailError('');
    setWifiEdits({});
    setParamQuery('');
    setLinkSearch('');
    setLinkHits([]);
    setDetailBusy(true);
    try {
      const loaded = await loadDetail(id, { fresh: false });
      if (loaded.refreshQueued) {
        flash(
          loaded.sparse
            ? 'Only basic inform data is cached. Asking the CPE for WAN, Wi-Fi, optical, and connected hosts…'
            : 'Optical power is not cached yet. Asking the ONU for the PON signal…'
        );
        void pollFresh(id, detailSignature(loaded));
      }
    } catch (e: any) {
      const status = e?.response?.status;
      const msg =
        e?.response?.data?.error ||
        (e?.code === 'ECONNABORTED' ? 'Timed out loading device from GenieACS (try Refresh list, then open again)' : null) ||
        (status ? `GenieACS detail failed (HTTP ${status})` : null) ||
        e?.message ||
        'Failed to load device parameters from GenieACS';
      setDetailError(msg);
      flash(`${msg} — you can still link this CPE to a subscriber below.`);
    } finally {
      setDetailBusy(false);
    }
  };

  const linkToSubscriber = async (sub: SubscriberPick) => {
    if (!selectedId) return;
    if (
      sub.acs_device_id &&
      sub.acs_device_id !== selectedId &&
      !window.confirm(
        `${sub.customer_name} is already linked to another CPE (${sub.acs_device_id}). Replace with this device?`
      )
    ) {
      return;
    }
    setLinkBusy(true);
    try {
      await api.put('/acs/link', { pppoeUserId: sub.id, deviceId: selectedId });
      flash(`Linked ${selectedId} to ${sub.customer_name} (${sub.username}).`);
      await loadDevices();
      await openDevice(selectedId);
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Link failed');
    } finally {
      setLinkBusy(false);
    }
  };

  const unlinkSubscriber = async () => {
    if (!selectedId || !detail?.subscriber) return;
    if (!window.confirm('Remove ACS device link from this subscriber?')) return;
    setLinkBusy(true);
    try {
      await api.put('/acs/link', { pppoeUserId: detail.subscriber.id, deviceId: null });
      flash('Device unlinked.');
      await loadDevices();
      await openDevice(selectedId);
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Unlink failed');
    } finally {
      setLinkBusy(false);
    }
  };

  const clearFaults = async () => {
    if (!selectedId) return;
    setDetailBusy(true);
    try {
      const r = await api.post(`/acs/devices/${encodeURIComponent(selectedId)}/faults/clear`, {});
      const n = Number(r.data?.deletedFaults || 0);
      flash(n > 0 ? `Cleared ${n} GenieACS fault${n === 1 ? '' : 's'}.` : 'GenieACS faults cleared.');
      await loadDetail(selectedId, { fresh: true });
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Could not clear GenieACS faults');
    } finally {
      setDetailBusy(false);
    }
  };

  const queueRefresh = async (kind: 'refresh' | 'fetch-all') => {
    if (!selectedId || !detail) return;
    const before = detailSignature(detail);
    setDetailBusy(true);
    try {
      const path = kind === 'fetch-all' ? 'fetch-all' : 'refresh';
      await api.post(`/acs/devices/${encodeURIComponent(selectedId)}/${path}`, {});
      flash(kind === 'fetch-all' ? 'Full parameter fetch queued. Waiting for the CPE…' : 'Refresh queued. Waiting for the CPE…');
      void pollFresh(selectedId, before);
    } catch (e: any) {
      flash(e?.response?.data?.error || (kind === 'fetch-all' ? 'Fetch all failed' : 'Refresh failed'));
    } finally {
      setDetailBusy(false);
    }
  };

  const reboot = async () => {
    if (!selectedId) return;
    if (!window.confirm('Reboot this CPE now?')) return;
    setDetailBusy(true);
    try {
      await api.post(`/acs/devices/${encodeURIComponent(selectedId)}/reboot`, {});
      flash('Reboot queued.');
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Reboot failed');
    } finally {
      setDetailBusy(false);
    }
  };

  const pushWifi = async (radio: WifiRadio) => {
    if (!selectedId) return;
    const edit = wifiEdits[radio.id] || { ssid: '', password: '' };
    const ssid = edit.ssid.trim();
    const password = edit.password;
    const ssidChanged = !!radio.ssidPath && ssid !== '' && ssid !== (radio.ssid || '');
    const passChanged = !!radio.passwordPath && password.trim() !== '';
    if (!ssidChanged && !passChanged) {
      flash('Enter a new SSID or a new password to push.');
      return;
    }
    if (ssidChanged && ssid.length > 32) {
      flash('The Wi-Fi name can be at most 32 characters.');
      return;
    }
    if (passChanged && (password.length < 8 || password.length > 63)) {
      flash('The Wi-Fi password must be 8 to 63 characters.');
      return;
    }
    const before = detailSignature(detail);
    setDetailBusy(true);
    try {
      if (ssidChanged && radio.ssidPath) {
        await api.post(`/acs/devices/${encodeURIComponent(selectedId)}/set-parameter`, {
          path: radio.ssidPath,
          value: ssid,
        });
      }
      if (passChanged && radio.passwordPath) {
        await api.post(`/acs/devices/${encodeURIComponent(selectedId)}/set-parameter`, {
          path: radio.passwordPath,
          value: password,
        });
      }
      setWifiEdits((v) => ({ ...v, [radio.id]: { ssid: v[radio.id]?.ssid ?? ssid, password: '' } }));
      flash('Wi-Fi change queued. The router hides the password over TR-069, so a blank field is expected.');
      void pollFresh(selectedId, before);
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Wi-Fi push failed');
    } finally {
      setDetailBusy(false);
    }
  };

  const pushCustom = async () => {
    if (!selectedId || !customPath.trim()) return;
    const before = detailSignature(detail);
    setDetailBusy(true);
    try {
      await api.post(`/acs/devices/${encodeURIComponent(selectedId)}/set-parameter`, {
        path: customPath.trim(),
        value: customValue,
      });
      flash('Custom parameter pushed.');
      setCustomPath('');
      setCustomValue('');
      void pollFresh(selectedId, before);
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Push failed');
    } finally {
      setDetailBusy(false);
    }
  };

  const telemetry = detail?.telemetry;
  const lastInform = formatWhen(detail?.lastInform || telemetry?.lastInform || selectedRow?.lastInform);
  const busy = detailBusy || refreshing;

  return (
    <Layout title="CPE / TR-069 (GenieACS)">
      <Flash message={banner} onDismiss={() => setBanner('')} />

      <div className="mb-3 md:mb-4 flex items-start md:items-center justify-between gap-2 md:gap-3">
        <div className="min-w-0 inline-flex items-center gap-1 text-sm text-slate-600">
          CPE / TR-069
          <InfoButton title="CPE / TR-069" helpTopic="tr069" label="About CPE / TR-069">
            <p>
              Manage customer Huawei and other TR-069 CPEs through{' '}
              <a href="https://genieacs.com/" className="text-brand-600 hover:underline" target="_blank" rel="noreferrer">
                GenieACS
              </a>
              . MikroTik PPPoE/IPoE stays the access server; ACS handles CPE configuration over CWMP.
            </p>
          </InfoButton>
        </div>
        <MobileOverflowCluster
          className="shrink-0"
          sheetTitle="CPE actions"
          primary={
            <button type="button" className="btn-primary text-sm inline-flex items-center gap-1.5 px-3" onClick={loadDevices} disabled={loading}>
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
            </button>
          }
          actions={[
            ...(config?.uiUrl
              ? [{
                  key: 'genieacs',
                  label: 'GenieACS UI',
                  icon: ExternalLink,
                  href: config.uiUrl,
                  target: '_blank',
                  rel: 'noreferrer',
                  allowWrite: true,
                }]
              : []),
            {
              key: 'settings',
              label: 'ACS settings',
              icon: Settings2,
              to: '/settings',
              allowWrite: true,
            },
            {
              key: 'autolink',
              label: 'Run autolink',
              icon: RefreshCw,
              onClick: runAutolink,
              disabled: autolinkBusy || loading,
              loading: autolinkBusy,
            },
          ]}
        >
          {config?.uiUrl ? (
            <a href={config.uiUrl} target="_blank" rel="noreferrer" className="btn-secondary text-sm inline-flex items-center gap-1.5">
              <ExternalLink size={14} /> GenieACS UI
            </a>
          ) : null}
          <Link to="/settings" className="btn-secondary text-sm inline-flex items-center gap-1.5">
            <Settings2 size={14} /> ACS settings
          </Link>
          <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1.5" onClick={runAutolink} disabled={autolinkBusy || loading}>
            <RefreshCw size={14} className={autolinkBusy ? 'animate-spin' : ''} /> Run autolink
          </button>
          <button type="button" className="btn-primary text-sm inline-flex items-center gap-1.5" onClick={loadDevices} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh list
          </button>
        </MobileOverflowCluster>
      </div>

      {!config?.enabled && (
        <Card className="mb-4 border-amber-200 bg-amber-50 text-amber-950 text-sm">
          TR-069 integration is disabled. Open{' '}
          <Link to="/settings" className="font-medium underline">
            System Settings → TR-069 / GenieACS
          </Link>{' '}
          to enable and set the GenieACS NBI URL (default <code className="text-xs">http://127.0.0.1:7557</code>).
        </Card>
      )}

      <div className="flex flex-col lg:grid lg:grid-cols-5 gap-4 min-w-0">
        <Card className="lg:col-span-2 p-0 overflow-hidden order-1 min-w-0">
          <div className="p-3 border-b border-slate-100">
            <SearchInput fluid value={search} onChange={setSearch} placeholder="Search device ID or subscriber…" />
          </div>
          <div className="max-h-[min(70vh,560px)] overflow-y-auto divide-y divide-slate-100">
            {loading && (
              <div className="p-6 text-center text-slate-400 text-sm flex items-center justify-center gap-2">
                <Loader2 size={16} className="animate-spin" /> Loading devices…
              </div>
            )}
            {!loading && filtered.length === 0 && (
              <div className="p-6 text-center text-slate-400 text-sm">No devices — ensure CPEs inform to GenieACS CWMP (port 7547).</div>
            )}
            {filtered.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => openDevice(d.id)}
                className={`w-full text-left px-3 py-2.5 hover:bg-slate-50 flex items-start gap-2 ${selectedId === d.id ? 'bg-brand-50' : ''}`}
              >
                <Router size={16} className="text-slate-400 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-xs text-slate-800 truncate">{d.displayId || d.id}</div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                    {d.dataModel ? (
                      <span className="text-[10px] rounded bg-slate-100 text-slate-600 px-1.5 py-0.5">{d.dataModel}</span>
                    ) : null}
                    {d.subscriber ? (
                      <span className="text-xs text-slate-500 truncate">{d.subscriber.name} ({d.subscriber.username})</span>
                    ) : (
                      <span className="text-xs text-slate-400">Not linked to a subscriber</span>
                    )}
                  </div>
                  {d.lastInform && (
                    <div className="text-[10px] text-slate-400 mt-0.5">Last inform: {formatWhen(d.lastInform)}</div>
                  )}
                </div>
                <ChevronRight size={14} className="text-slate-300 shrink-0 mt-1" />
              </button>
            ))}
          </div>
        </Card>

        <Card className="lg:col-span-3 p-4 order-2 min-w-0 overflow-hidden">
          {!selectedId && (
            <div className="text-sm text-slate-500 py-12 text-center">Select a CPE to read or push TR-069 parameters.</div>
          )}
          {selectedId && detailBusy && !detail && !detailError && (
            <div className="py-12 flex justify-center text-slate-400 gap-2 text-sm">
              <Loader2 className="animate-spin" size={18} /> Loading device…
            </div>
          )}
          {selectedId && (detail || detailError || !detailBusy) && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="font-mono text-sm text-slate-900 break-all">{selectedDisplayId || selectedRow?.displayId || selectedId}</div>
                    {detail?.dataModelLabel ? (
                      <span className="text-[10px] rounded-full bg-brand-50 text-brand-700 px-2 py-0.5 font-medium">{detail.dataModelLabel}</span>
                    ) : null}
                  </div>
                  {(detail?.subscriber || selectedRow?.subscriber) ? (
                    <div className="text-xs text-slate-500 mt-1">
                      Linked:{' '}
                      {detail?.subscriber?.customer_name ?? selectedRow?.subscriber?.name ?? ''}{' '}
                      <Link to="/pppoe" className="text-brand-600 hover:underline">
                        ({detail?.subscriber?.username ?? selectedRow?.subscriber?.username})
                      </Link>
                    </div>
                  ) : (
                    <div className="text-xs text-amber-700 mt-1">Not linked to a subscriber — search below to attach this CPE.</div>
                  )}
                  {lastInform && <div className="text-[11px] text-slate-400 mt-1">Last inform: {lastInform}</div>}
                  {detailError && (
                    <div className="text-xs text-rose-700 mt-1 rounded-lg bg-rose-50 border border-rose-100 px-2 py-1">
                      {detailError}
                    </div>
                  )}
                </div>
                <MobileOverflowCluster
                  className="shrink-0"
                  sheetTitle="Device actions"
                  primary={
                    <button type="button" className="btn-secondary text-xs inline-flex items-center gap-1" onClick={() => queueRefresh('refresh')} disabled={busy || !detail}>
                      <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} /> Refresh
                    </button>
                  }
                  actions={[
                    {
                      key: 'fetch-all',
                      label: 'Fetch all parameters',
                      icon: RefreshCw,
                      onClick: () => queueRefresh('fetch-all'),
                      disabled: busy || !detail,
                    },
                    {
                      key: 'reboot',
                      label: 'Reboot',
                      icon: Power,
                      onClick: reboot,
                      disabled: busy || !detail,
                      destructive: true,
                    },
                  ]}
                >
                  <button type="button" className="btn-secondary text-xs inline-flex items-center gap-1" onClick={() => queueRefresh('refresh')} disabled={busy || !detail}>
                    <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} /> Refresh
                  </button>
                  <button type="button" className="btn-secondary text-xs inline-flex items-center gap-1" onClick={() => queueRefresh('fetch-all')} disabled={busy || !detail}>
                    <RefreshCw size={12} /> Fetch all parameters
                  </button>
                  <button type="button" className="btn-secondary text-xs text-rose-700 border-rose-200 inline-flex items-center gap-1" onClick={reboot} disabled={busy || !detail}>
                    <Power size={12} /> Reboot
                  </button>
                </MobileOverflowCluster>
              </div>

              {refreshing && (
                <div className="rounded-lg border border-sky-200 bg-sky-50 text-sky-900 text-xs px-3 py-2 flex items-center gap-2" role="status">
                  <Loader2 size={14} className="animate-spin shrink-0" />
                  <span>{refreshNote || 'Refreshing from the ONU…'}</span>
                </div>
              )}
              {!refreshing && refreshNote && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 text-amber-950 text-xs px-3 py-2" role="status">
                  {refreshNote}
                </div>
              )}

              {detail && detail.faults.length > 0 && (
                <section className="rounded-xl border border-rose-200 bg-rose-50/70">
                  <div className="px-3 py-2 border-b border-rose-100 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-rose-900">
                      GenieACS faults
                      <span className="ml-2 text-[10px] font-medium text-rose-700">{detail.faults.length}</span>
                    </h3>
                    <button
                      type="button"
                      className="btn-secondary text-xs text-rose-700 border-rose-200"
                      onClick={clearFaults}
                      disabled={busy}
                    >
                      Clear faults
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[28rem] text-xs text-left">
                      <thead className="text-rose-800/70">
                        <tr>
                          <th className="py-1.5 px-3 font-medium">Code</th>
                          <th className="py-1.5 pr-3 font-medium">Message</th>
                          <th className="py-1.5 pr-3 font-medium">Detail</th>
                        </tr>
                      </thead>
                      <tbody className="text-rose-950">
                        {detail.faults.map((f) => (
                          <tr key={f.id} className="border-t border-rose-100 align-top">
                            <td className="py-1.5 px-3 font-mono whitespace-nowrap">{f.code || 'fault'}</td>
                            <td className="py-1.5 pr-3">{f.message || '—'}</td>
                            <td className="py-1.5 pr-3 break-all">{f.detail || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3">
                <div className="text-sm font-semibold text-slate-800 mb-2">Subscriber link</div>
                {detail?.subscriber ? (
                  <button type="button" className="btn-secondary text-xs text-rose-700 border-rose-200" onClick={unlinkSubscriber} disabled={linkBusy}>
                    Unlink from subscriber
                  </button>
                ) : (
                  <>
                    <SearchInput
                      fluid
                      value={linkSearch}
                      onChange={setLinkSearch}
                      placeholder="Search name, username, or account #…"
                    />
                    {linkSearchBusy && (
                      <div className="text-xs text-slate-400 mt-2 flex items-center gap-1">
                        <Loader2 size={12} className="animate-spin" /> Searching…
                      </div>
                    )}
                    {!linkSearchBusy && linkSearch.trim().length >= 2 && linkHits.length === 0 && (
                      <div className="text-xs text-slate-400 mt-2">No matching subscribers.</div>
                    )}
                    <ul className="mt-2 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white overflow-hidden">
                      {linkHits.map((s) => (
                        <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                          <div className="min-w-0">
                            <div className="font-medium text-slate-800 truncate">{s.customer_name}</div>
                            <div className="text-xs text-slate-500 truncate">
                              {s.username} · {s.account_number || 'no account #'}
                              {s.acs_device_id ? ` · linked: ${s.acs_device_id}` : ''}
                            </div>
                          </div>
                          <button type="button" className="btn-primary text-xs shrink-0" onClick={() => linkToSubscriber(s)} disabled={linkBusy}>
                            Link here
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>

              {!detail && detailError && (
                <p className="text-xs text-slate-500 inline-flex items-center gap-1">
                  Parameter view unavailable
                  <InfoButton title="TR-069 parameter view" helpTopic="tr069" label="About unavailable TR-069 parameters">
                    <p>TR-069 parameter view is unavailable until GenieACS returns this device. Linking still saves the device ID on the subscriber for autolink and provisioning.</p>
                  </InfoButton>
                </p>
              )}

              {detail && telemetry && (
                <>
                  {telemetry.sparse && (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">
                      GenieACS only has basic inform fields for this CPE. Refresh or Fetch all parameters to pull WAN, Wi-Fi, optical, and LAN hosts.
                    </p>
                  )}

                  <Section title="Device info" extra={<span className="text-[10px] text-slate-400">{detail.dataModelLabel}</span>}>
                    <div className="grid grid-cols-2 gap-2">
                      <InfoItem label="Manufacturer" value={telemetry.device.manufacturer} />
                      <InfoItem label="Model" value={telemetry.device.model} />
                      <InfoItem label="Serial number" value={telemetry.device.serialNumber} />
                      <InfoItem label="Firmware / software" value={telemetry.device.softwareVersion} />
                      <InfoItem label="Hardware version" value={telemetry.device.hardwareVersion} />
                      <InfoItem label="Uptime" value={telemetry.device.uptime} />
                      <InfoItem label="Last inform" value={lastInform} />
                      <InfoItem label="Data model" value={detail.dataModelLabel === 'Unknown' ? null : detail.dataModelLabel} />
                    </div>
                  </Section>

                  <Section title="Optical / PON signal">
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      <div className="rounded-lg bg-slate-50 px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-slate-400">Rx optical power</div>
                        <div className={`text-lg font-semibold mt-0.5 ${rxTone(telemetry.optical.rxDbm)}`}>
                          {telemetry.optical.rxDisplay || <NotReported />}
                        </div>
                        {telemetry.optical.rxPath && (
                          <div className="text-[10px] font-mono text-slate-400 mt-1 break-all">{telemetry.optical.rxPath}</div>
                        )}
                      </div>
                      <div className="rounded-lg bg-slate-50 px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-slate-400">Tx optical power</div>
                        <div className="text-lg font-semibold text-slate-800 mt-0.5">
                          {telemetry.optical.txDisplay || <NotReported />}
                        </div>
                        {telemetry.optical.txPath && (
                          <div className="text-[10px] font-mono text-slate-400 mt-1 break-all">{telemetry.optical.txPath}</div>
                        )}
                      </div>
                      <InfoItem label="Temperature" value={telemetry.optical.temperature} />
                      <InfoItem label="Voltage" value={telemetry.optical.voltage} />
                      <InfoItem label="Bias current" value={telemetry.optical.biasCurrent} />
                    </div>
                  </Section>

                  <Section title="WAN / PPPoE">
                    {telemetry.wan.length === 0 ? (
                      <p className="text-xs text-slate-500">No WAN or PPPoE session was reported. <NotReported /></p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[40rem] text-xs text-left">
                          <thead className="text-slate-400">
                            <tr>
                              <th className="py-1 pr-2 font-medium">Instance</th>
                              <th className="py-1 pr-2 font-medium">Type</th>
                              <th className="py-1 pr-2 font-medium">Status</th>
                              <th className="py-1 pr-2 font-medium">IP</th>
                              <th className="py-1 pr-2 font-medium">Username</th>
                              <th className="py-1 pr-2 font-medium">MAC</th>
                              <th className="py-1 font-medium">Uptime</th>
                            </tr>
                          </thead>
                          <tbody className="text-slate-700">
                            {telemetry.wan.map((w) => (
                              <tr key={w.id} className="border-t border-slate-100 align-top">
                                <td className="py-1.5 pr-2 font-mono text-[10px] break-all">{shortPath(w.id)}</td>
                                <td className="py-1.5 pr-2">{w.kind === 'pppoe' ? 'PPPoE' : 'IP'}</td>
                                <td className={`py-1.5 pr-2 ${/^(connected|up)$/i.test(w.status || '') ? 'text-emerald-700' : ''}`}>{w.status || '—'}</td>
                                <td className="py-1.5 pr-2 font-mono">{w.externalIp || '—'}</td>
                                <td className="py-1.5 pr-2">{w.username || '—'}</td>
                                <td className="py-1.5 pr-2 font-mono">{w.mac || '—'}</td>
                                <td className="py-1.5">{w.uptime || '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </Section>

                  <Section title="Wi-Fi" extra={<Wifi size={14} className="text-slate-400" />}>
                    {telemetry.wifi.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        No Wi-Fi radios were reported. Fetch all parameters if this CPE should have WLAN data. <NotReported />
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {telemetry.wifi.map((radio) => {
                          const edit = wifiEdits[radio.id] || { ssid: radio.ssid || '', password: '' };
                          return (
                            <div key={radio.id} className="rounded-lg border border-slate-100 bg-slate-50/70 p-3">
                              <div className="flex flex-wrap items-center gap-2 mb-2">
                                <span className="text-sm font-medium text-slate-800">{radio.band}</span>
                                <span className="text-[10px] font-mono text-slate-400">WLAN {radio.instance}</span>
                                {radio.enabled ? (
                                  <span className={`text-[10px] rounded px-1.5 py-0.5 ${radio.enabled === 'Enabled' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}`}>{radio.enabled}</span>
                                ) : (
                                  <NotReported />
                                )}
                                <span className="text-[11px] text-slate-500">
                                  Channel {radio.channel || '—'}
                                </span>
                              </div>
                              <div className="grid sm:grid-cols-2 gap-2">
                                <FormField label="SSID">
                                  <input
                                    className="input text-sm font-mono"
                                    value={edit.ssid}
                                    onChange={(e) =>
                                      setWifiEdits((v) => ({
                                        ...v,
                                        [radio.id]: { ssid: e.target.value, password: v[radio.id]?.password || '' },
                                      }))
                                    }
                                    placeholder="SSID"
                                  />
                                </FormField>
                                <FormField
                                  label="Password"
                                  hint="Enter a new password to update"
                                  info="Write-only over TR-069 (hidden by router for security — enter a new password to update)."
                                  infoTopic="tr069"
                                >
                                  <input
                                    className="input text-sm font-mono"
                                    value={edit.password}
                                    autoComplete="new-password"
                                    onChange={(e) =>
                                      setWifiEdits((v) => ({
                                        ...v,
                                        [radio.id]: { ssid: v[radio.id]?.ssid ?? edit.ssid, password: e.target.value },
                                      }))
                                    }
                                    placeholder="New password"
                                  />
                                </FormField>
                              </div>
                              {radio.passwordValue ? (
                                <p className="text-[11px] text-emerald-700 mt-1">Cached value: {radio.passwordValue}</p>
                              ) : null}
                              <div className="text-[10px] font-mono text-slate-400 mt-1 break-all">
                                {radio.ssidPath || radio.passwordPath}
                              </div>
                              <button type="button" className="btn-primary text-xs mt-2 inline-flex items-center gap-1" onClick={() => pushWifi(radio)} disabled={busy}>
                                <Save size={12} /> Push Wi-Fi
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </Section>

                  <Section title="Connected LAN devices">
                    {telemetry.hosts.length === 0 ? (
                      <p className="text-xs text-slate-500">No active LAN hosts were reported. <NotReported /></p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[32rem] text-xs text-left">
                          <thead className="text-slate-400">
                            <tr>
                              <th className="py-1 pr-2 font-medium">Hostname</th>
                              <th className="py-1 pr-2 font-medium">IP</th>
                              <th className="py-1 pr-2 font-medium">MAC</th>
                              <th className="py-1 font-medium">Interface</th>
                            </tr>
                          </thead>
                          <tbody className="text-slate-700">
                            {telemetry.hosts.map((h, i) => (
                              <tr key={`${h.mac || ''}-${h.ip || ''}-${i}`} className="border-t border-slate-100">
                                <td className="py-1.5 pr-2">{h.hostname || '—'}</td>
                                <td className="py-1.5 pr-2 font-mono">{h.ip || '—'}</td>
                                <td className="py-1.5 pr-2 font-mono">{h.mac || '—'}</td>
                                <td className="py-1.5">{h.interfaceType || '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </Section>

                  <div>
                    <div className="text-sm font-semibold text-slate-800 mb-2">Custom parameter</div>
                    <div className="grid sm:grid-cols-2 gap-2">
                      <FormField label="TR-069 path">
                        <input className="input text-xs font-mono" value={customPath} onChange={(e) => setCustomPath(e.target.value)} placeholder="InternetGatewayDevice.… or Device.…" />
                      </FormField>
                      <FormField label="Value">
                        <input className="input text-sm" value={customValue} onChange={(e) => setCustomValue(e.target.value)} />
                      </FormField>
                    </div>
                    <button type="button" className="btn-primary text-sm mt-2" onClick={pushCustom} disabled={busy || !customPath.trim()}>
                      Push custom parameter
                    </button>
                  </div>

                  <details className="text-xs rounded-xl border border-slate-200 bg-white">
                    <summary className="cursor-pointer px-3 py-2 text-slate-600 hover:text-slate-800">
                      Raw cached parameters ({detail.parameters.length}
                      {detail.parametersTruncated ? ', list truncated — fetch all to pull more' : ''})
                    </summary>
                    <div className="px-3 pb-3 space-y-2">
                      <SearchInput value={paramQuery} onChange={setParamQuery} placeholder="Filter by path or value…" />
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span>
                          {filteredParams.length === 0
                            ? 'No parameters match.'
                            : `Showing ${safeParamPage * PARAM_PAGE + 1}–${Math.min(filteredParams.length, safeParamPage * PARAM_PAGE + paramSlice.length)} of ${filteredParams.length}`}
                        </span>
                        <span className="flex gap-1">
                          <button type="button" className="btn-secondary text-[11px] px-2 py-1" disabled={safeParamPage <= 0} onClick={() => setParamPage((p) => Math.max(0, p - 1))}>
                            Previous
                          </button>
                          <button type="button" className="btn-secondary text-[11px] px-2 py-1" disabled={safeParamPage >= paramPages - 1} onClick={() => setParamPage((p) => p + 1)}>
                            Next
                          </button>
                        </span>
                      </div>
                      <div className="max-h-96 overflow-y-auto font-mono bg-slate-900 text-slate-100 rounded-lg p-2 space-y-0.5">
                        {paramSlice.map((p) => (
                          <div key={p.path} className="break-all">
                            <span className="text-slate-400">{p.path}=</span>
                            {p.value === '' ? <span className="text-slate-500">(empty)</span> : p.value}
                          </div>
                        ))}
                      </div>
                    </div>
                  </details>
                </>
              )}
            </div>
          )}
        </Card>
      </div>
    </Layout>
  );
}
