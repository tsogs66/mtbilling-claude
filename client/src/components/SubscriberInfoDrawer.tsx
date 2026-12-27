import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  ExternalLink,
  Loader2,
  MapPin,
  Phone,
  Power,
  RefreshCw,
  X,
} from 'lucide-react';
import { api, peso } from '../api';
import { useAuth } from '../context/AuthContext';
import { isNativeApp } from '../config';
import { registerNativeSheet } from '../lib/nativeShell';
import { formatBps } from '../lib/traffic';
import { Modal, StatusBadge } from './ui';
import OpticalRxBadge from './OpticalRxBadge';

export type RxHealth = 'ok' | 'warning' | 'critical' | 'unknown' | string;

export type SubscriberNetworkOlt = {
  oltId: number;
  oltName: string;
  ponId: string;
  onuId: number;
  mac: string;
  status: 'online' | 'offline' | string;
  rxPower: number | null;
  txPower: number | null;
  rxHealth: RxHealth;
  distance: number | null;
  temperature: number | null;
  uptime: number | null;
  matchedVia: string | null;
  matchRule: string | null;
  polledAt: string | null;
  rebootSupported: boolean;
};

export type SubscriberNetworkTr069 = {
  deviceId: string;
  model: string | null;
  manufacturer: string | null;
  serial: string | null;
  softwareVersion: string | null;
  lastInform: string | null;
  online: boolean;
  rxDbm: number | null;
  txDbm: number | null;
  rxDisplay: string | null;
  txDisplay: string | null;
  rxHealth: RxHealth;
  wanIp: string | null;
  wifiSsids: string[];
};

export type SubscriberNetworkPayload = {
  id: number;
  username: string;
  customer_name: string | null;
  account_number: string | null;
  plan_name: string | null;
  plan_price: number | null;
  profile: string | null;
  status: string | null;
  contact: string | null;
  email: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  expiration: string | null;
  days_past_due: number | null;
  open_balance: number | null;
  router_id: number | null;
  router_name: string | null;
  nap: { id: number; name: string; plc_port: string | null } | null;
  cpe_mac: string | null;
  onu_serial: string | null;
  acs_device_id: string | null;
  online: boolean;
  ip: string | null;
  caller_id: string | null;
  uptime: string | null;
  rx_rate: number | null;
  tx_rate: number | null;
  olt: SubscriberNetworkOlt | null;
  oltMatch?: 'matched' | 'ambiguous' | 'none' | string;
  tr069: SubscriberNetworkTr069 | null;
  optical: {
    rxDbm: number | null;
    txDbm: number | null;
    rxHealth: RxHealth;
    source: 'olt' | 'tr069' | null;
    updatedAt: string | null;
    stale?: boolean;
    oltRxDbm: number | null;
    tr069RxDbm: number | null;
  } | null;
  reboot: {
    canReboot: boolean;
    tr069Available: boolean;
    oltAvailable: boolean;
    oltReason?: string;
  };
};

type RebootVia = 'tr069' | 'olt';

function apiError(e: unknown, fallback: string): string {
  const err = e as { response?: { status?: number; data?: { error?: string; message?: string } } };
  const body = err?.response?.data;
  if (err?.response?.status === 403) {
    return body?.message || body?.error || 'Your role does not have permission for this action.';
  }
  return body?.error || body?.message || fallback;
}

function dash(value: unknown): string {
  if (value == null) return '—';
  const s = String(value).trim();
  return s ? s : '—';
}

function formatWhen(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString();
}

function formatDbm(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return `${Number(value).toFixed(1)} dBm`;
}

function formatUptimeSec(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(Number(sec))) return '—';
  const n = Math.max(0, Math.floor(Number(sec)));
  const d = Math.floor(n / 86400);
  const h = Math.floor((n % 86400) / 3600);
  const m = Math.floor((n % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

function Kv({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] uppercase tracking-wide text-slate-400">{label}</div>
      <div className="text-sm text-slate-800 break-words">{children}</div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5 space-y-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
      {children}
    </section>
  );
}

export function useSubscriberNetwork(subscriberId: number | null) {
  const [data, setData] = useState<SubscriberNetworkPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(
    async (refresh = false) => {
      if (!subscriberId) {
        setData(null);
        setError('');
        return;
      }
      if (refresh) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const r = await api.get(`/isp/subscribers/${subscriberId}/network`, {
          params: refresh ? { refresh: 1 } : undefined,
          timeout: refresh ? 30000 : 20000,
        });
        setData(r.data);
      } catch (e: unknown) {
        if (!refresh) setData(null);
        setError(apiError(e, 'Could not load subscriber network details.'));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [subscriberId]
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  return { data, loading, refreshing, error, reload: load, setError };
}

export function OnuRebootControls({
  data,
  onDone,
}: {
  data: SubscriberNetworkPayload;
  onDone?: (message: string) => void;
}) {
  const { canAccess, canWrite } = useAuth();
  const roleAllows = canWrite && (canAccess('network') || canAccess('tech-tools'));
  const reboot = data.reboot;
  const [confirmVia, setConfirmVia] = useState<RebootVia | 'choose' | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!confirmVia) return;
    registerNativeSheet(true, () => {
      if (!busy) setConfirmVia(null);
    });
    return () => registerNativeSheet(false, () => {});
  }, [confirmVia, busy]);

  if (!roleAllows || !reboot?.canReboot) return null;

  const tr069 = !!reboot.tr069Available;
  const olt = !!reboot.oltAvailable;
  const anyPath = tr069 || olt;
  const name = data.customer_name || data.username;
  const oltTarget = data.olt
    ? `${data.olt.oltName} · PON ${data.olt.ponId} / ONU ${data.olt.onuId}`
    : 'matched OLT ONU';
  const tr069Target = data.tr069?.model || data.tr069?.serial || data.acs_device_id || 'linked CPE';

  const fire = async (via: RebootVia) => {
    setBusy(true);
    setStatus(null);
    try {
      const r = await api.post(
        `/isp/subscribers/${data.id}/onu-reboot`,
        { via },
        { timeout: 45000 }
      );
      const message = r.data?.message || `ONU reboot sent via ${via === 'olt' ? 'OLT' : 'TR-069'}.`;
      setStatus({ type: 'success', text: message });
      onDone?.(message);
      setConfirmVia(null);
    } catch (e: unknown) {
      setStatus({ type: 'error', text: apiError(e, 'ONU reboot failed.') });
    } finally {
      setBusy(false);
    }
  };

  const openConfirm = () => {
    if (!anyPath) return;
    if (tr069 && olt) setConfirmVia('choose');
    else setConfirmVia(tr069 ? 'tr069' : 'olt');
  };

  const confirmTitle =
    confirmVia === 'choose'
      ? 'Reboot ONU'
      : confirmVia === 'olt'
        ? 'Reboot ONU (OLT)'
        : 'Reboot ONU (TR-069)';

  const confirmBody =
    confirmVia === 'olt'
      ? `Reboot ${name} via OLT ${oltTarget}?`
      : confirmVia === 'tr069'
        ? `Reboot ${name} via TR-069 (${tr069Target})?`
        : `Reboot ${name}? Choose TR-069 or OLT.`;

  return (
    <div className="space-y-2">
      {anyPath ? (
        <button
          type="button"
          className="btn-primary text-xs inline-flex items-center gap-1.5"
          disabled={busy}
          onClick={openConfirm}
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Power size={14} />}
          {tr069 && olt ? 'Reboot ONU' : tr069 ? 'Reboot ONU (TR-069)' : 'Reboot ONU (OLT)'}
        </button>
      ) : (
        <button
          type="button"
          className="btn-secondary text-xs inline-flex items-center gap-1.5 opacity-70 cursor-not-allowed"
          disabled
          title={reboot.oltReason || 'Neither TR-069 nor a verified OLT ONU is available to reboot.'}
        >
          <Power size={14} />
          Reboot ONU unavailable
        </button>
      )}
      {status && (
        <p
          className={`text-xs rounded-lg px-2.5 py-1.5 border ${
            status.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-rose-50 text-rose-800 border-rose-200'
          }`}
        >
          {status.text}
        </p>
      )}
      {confirmVia && (
        <Modal
          title={confirmTitle}
          subtitle={name}
          onClose={() => {
            if (!busy) setConfirmVia(null);
          }}
          maxWidth="sm"
          zClass="z-[2300]"
          footer={
            <>
              <button type="button" className="btn-secondary w-full sm:w-auto" disabled={busy} onClick={() => setConfirmVia(null)}>
                Cancel
              </button>
              {confirmVia === 'choose' ? (
                <>
                  <button
                    type="button"
                    className="btn-secondary w-full sm:w-auto"
                    disabled={busy}
                    onClick={() => void fire('tr069')}
                  >
                    {busy ? 'Rebooting…' : 'Reboot via TR-069'}
                  </button>
                  <button
                    type="button"
                    className="btn-primary w-full sm:w-auto"
                    disabled={busy}
                    onClick={() => void fire('olt')}
                  >
                    {busy ? 'Rebooting…' : 'Reboot via OLT'}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn-primary w-full sm:w-auto"
                  disabled={busy}
                  onClick={() => void fire(confirmVia)}
                >
                  {busy ? 'Rebooting…' : confirmVia === 'olt' ? 'Reboot via OLT' : 'Reboot via TR-069'}
                </button>
              )}
            </>
          }
        >
          <p className="text-sm text-slate-700">{confirmBody}</p>
          {confirmVia === 'choose' && (
            <ul className="mt-2 text-xs text-slate-500 space-y-1">
              <li>TR-069 · {tr069Target}</li>
              <li>OLT · {oltTarget}</li>
            </ul>
          )}
        </Modal>
      )}
    </div>
  );
}

export function SubscriberNetworkDetails({
  data,
  onRebootDone,
}: {
  data: SubscriberNetworkPayload;
  onRebootDone?: (message: string) => void;
}) {
  const optical = data.optical;
  const hasCoords = data.lat != null && data.lng != null && Number.isFinite(Number(data.lat)) && Number.isFinite(Number(data.lng));
  const wifi = (data.tr069?.wifiSsids || []).filter(Boolean);

  return (
    <div className="space-y-2.5">
      <Section title="Optical & ONU / CPE">
        <div className="flex flex-wrap items-center gap-2">
          <OpticalRxBadge
            optical={optical}
            className="text-sm px-2 py-1"
          />
          <span className="text-xs text-slate-500">TX {formatDbm(optical?.txDbm)}</span>
          {optical?.updatedAt ? (
            <span className="text-[11px] text-slate-400">updated {formatWhen(optical.updatedAt)}</span>
          ) : null}
        </div>
        {(optical?.oltRxDbm != null || optical?.tr069RxDbm != null) && (
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
            {optical?.oltRxDbm != null && <span>OLT RX {formatDbm(optical.oltRxDbm)}</span>}
            {optical?.tr069RxDbm != null && <span>TR-069 RX {formatDbm(optical.tr069RxDbm)}</span>}
          </div>
        )}
        <div className="grid sm:grid-cols-2 gap-2">
          <div className="rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-2 space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">OLT</div>
            {data.olt ? (
              <div className="grid grid-cols-2 gap-1.5">
                <Kv label="OLT">{dash(data.olt.oltName)}</Kv>
                <Kv label="PON / ONU">{dash(data.olt.ponId)} / {dash(data.olt.onuId)}</Kv>
                <Kv label="MAC"><span className="font-mono text-xs">{dash(data.olt.mac)}</span></Kv>
                <Kv label="Status">{dash(data.olt.status)}</Kv>
                <Kv label="Distance">{data.olt.distance != null ? `${data.olt.distance} m` : '—'}</Kv>
                <Kv label="Temp">{data.olt.temperature != null ? `${data.olt.temperature} °C` : '—'}</Kv>
                <Kv label="Uptime">{formatUptimeSec(data.olt.uptime)}</Kv>
                <Kv label="Match">{[data.olt.matchedVia, data.olt.matchRule].filter(Boolean).join(' · ') || '—'}</Kv>
              </div>
            ) : data.oltMatch === 'ambiguous' ? (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                Multiple ONUs matched this subscriber&apos;s MAC or serial, so OLT reboot is disabled for safety. Confirm the CPE MAC and ONU serial on the subscriber record, then refresh.
              </p>
            ) : (
              <p className="text-xs text-slate-400">No OLT match</p>
            )}
          </div>
          <div className="rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-2 space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">TR-069</div>
            {data.tr069 ? (
              <div className="grid grid-cols-2 gap-1.5">
                <Kv label="Model">{dash(data.tr069.model)}</Kv>
                <Kv label="Vendor">{dash(data.tr069.manufacturer)}</Kv>
                <Kv label="Serial"><span className="font-mono text-xs">{dash(data.tr069.serial)}</span></Kv>
                <Kv label="RX">{dash(data.tr069.rxDisplay) !== '—' ? data.tr069.rxDisplay : formatDbm(data.tr069.rxDbm)}</Kv>
                <Kv label="WAN IP"><span className="font-mono text-xs">{dash(data.tr069.wanIp)}</span></Kv>
                <Kv label="Last inform">{formatWhen(data.tr069.lastInform)}</Kv>
                <div className="col-span-2">
                  <Kv label="Wi-Fi">{wifi.length ? wifi.join(', ') : '—'}</Kv>
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-400">No TR-069 CPE linked</p>
            )}
          </div>
        </div>
        <OnuRebootControls data={data} onDone={onRebootDone} />
      </Section>

      <Section title="Live session">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          <Kv label="State">
            <StatusBadge status={data.online ? 'online' : 'offline'} />
          </Kv>
          <Kv label="IP"><span className="font-mono text-xs">{dash(data.ip)}</span></Kv>
          <Kv label="Caller ID"><span className="font-mono text-xs">{dash(data.caller_id)}</span></Kv>
          <Kv label="Uptime">{dash(data.uptime)}</Kv>
          <Kv label="RX / TX">{formatBps(Number(data.rx_rate) || 0)} / {formatBps(Number(data.tx_rate) || 0)}</Kv>
          <Kv label="Router">{dash(data.router_name)}</Kv>
        </div>
      </Section>

      <Section title="Billing & plan">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          <Kv label="Plan">{dash(data.plan_name)}{data.plan_price != null ? ` · ${peso(Number(data.plan_price) || 0)}` : ''}</Kv>
          <Kv label="Profile"><span className="font-mono text-xs">{dash(data.profile)}</span></Kv>
          <Kv label="Expires">{dash(data.expiration)}</Kv>
          <Kv label="Days past due">{data.days_past_due != null && data.days_past_due > 0 ? data.days_past_due : '0'}</Kv>
          <Kv label="Open balance">{peso(Number(data.open_balance) || 0)}</Kv>
          <Kv label="Status">{dash(data.status)}</Kv>
        </div>
      </Section>

      <Section title="Contact & location">
        <div className="grid grid-cols-2 gap-2">
          <Kv label="Contact">
            {data.contact ? (
              <a className="text-brand-700 hover:underline inline-flex items-center gap-1" href={`tel:${data.contact}`}>
                <Phone size={12} /> {data.contact}
              </a>
            ) : '—'}
          </Kv>
          <Kv label="Email">
            {data.email ? <a className="text-brand-700 hover:underline break-all" href={`mailto:${data.email}`}>{data.email}</a> : '—'}
          </Kv>
          <div className="col-span-2">
            <Kv label="Address">{dash(data.address)}</Kv>
          </div>
          <Kv label="Coordinates">
            {hasCoords ? (
              <Link className="text-brand-700 hover:underline inline-flex items-center gap-1" to="/map">
                <MapPin size={12} />
                {Number(data.lat).toFixed(5)}, {Number(data.lng).toFixed(5)}
              </Link>
            ) : '—'}
          </Kv>
          <Kv label="NAP">{data.nap ? `${data.nap.name}${data.nap.plc_port ? ` · port ${data.nap.plc_port}` : ''}` : '—'}</Kv>
          <Kv label="CPE MAC"><span className="font-mono text-xs">{dash(data.cpe_mac)}</span></Kv>
          <Kv label="ONU serial"><span className="font-mono text-xs">{dash(data.onu_serial)}</span></Kv>
          <div className="col-span-2">
            <Kv label="ACS device"><span className="font-mono text-xs break-all">{dash(data.acs_device_id)}</span></Kv>
          </div>
        </div>
      </Section>
    </div>
  );
}

export default function SubscriberInfoDrawer({
  subscriberId,
  onClose,
}: {
  subscriberId: number | null;
  onClose: () => void;
}) {
  const open = subscriberId != null && subscriberId > 0;
  const { data, loading, refreshing, error, reload } = useSubscriberNetwork(open ? subscriberId : null);
  const [compact, setCompact] = useState(() =>
    typeof window !== 'undefined' && (isNativeApp() || !window.matchMedia('(min-width: 768px)').matches)
  );
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' ? ((document.fullscreenElement as HTMLElement | null) || document.body) : null
  );

  useEffect(() => {
    if (!open) return;
    const mq = window.matchMedia('(min-width: 768px)');
    const sync = () => setCompact(isNativeApp() || !mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [open]);

  useEffect(() => {
    const syncRoot = () => {
      setPortalRoot((document.fullscreenElement as HTMLElement | null) || document.body);
    };
    syncRoot();
    document.addEventListener('fullscreenchange', syncRoot);
    return () => document.removeEventListener('fullscreenchange', syncRoot);
  }, []);

  useEffect(() => {
    registerNativeSheet(open, onClose);
    return () => registerNativeSheet(false, () => {});
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  const title = data?.customer_name || data?.username || 'Subscriber';
  const header = useMemo(
    () => (
      <div className="flex items-start gap-2 shrink-0">
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-slate-900 truncate">{title}</div>
          <div className="text-xs text-slate-500 truncate">
            {data ? `${data.username}${data.account_number ? ` · ${data.account_number}` : ''}` : 'Loading…'}
          </div>
          {data && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <StatusBadge status={data.status || '—'} />
              <StatusBadge status={data.online ? 'online' : 'offline'} />
              <Link
                to={`/ops?subscriber=${data.id}`}
                className="inline-flex items-center gap-1 text-[11px] text-brand-700 hover:underline"
              >
                Operations Desk <ExternalLink size={11} />
              </Link>
            </div>
          )}
        </div>
        <button
          type="button"
          className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
          title="Refresh live OLT / network data"
          aria-label="Refresh"
          disabled={!open || refreshing || loading}
          onClick={() => void reload(true)}
        >
          <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
        </button>
        <button
          type="button"
          className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
          title="Close"
          aria-label="Close"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </div>
    ),
    [title, data, open, refreshing, loading, reload, onClose]
  );

  if (!open || !portalRoot) return null;

  const body = (
    <div className="space-y-3">
      {error && <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">{error}</p>}
      {loading && !data && (
        <div className="flex items-center gap-2 text-sm text-slate-500 py-8 justify-center">
          <Loader2 size={16} className="animate-spin" /> Loading subscriber…
        </div>
      )}
      {data && <SubscriberNetworkDetails data={data} />}
    </div>
  );

  if (compact) {
    return createPortal(
      <div className="fixed inset-0 z-[2200] flex flex-col justify-end" role="presentation">
        <button type="button" className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm animate-fade-in" aria-label="Close" onClick={onClose} />
        <aside
          className="theme-modal relative z-[1] w-full max-h-[min(92dvh,100%)] overflow-y-auto rounded-t-2xl border border-slate-200 bg-white shadow-2xl p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,calc(env(safe-area-inset-bottom)+0.75rem))] animate-fade-in-up"
          role="dialog"
          aria-modal="true"
          aria-label={`Subscriber ${title}`}
        >
          {header}
          <div className="mt-3">{body}</div>
        </aside>
      </div>,
      portalRoot
    );
  }

  return createPortal(
    <div className="fixed inset-0 z-[2200]" role="presentation">
        <button type="button" className="theme-modal-backdrop absolute inset-0 bg-slate-900/50" aria-label="Close" onClick={onClose} />
      <aside
        className="theme-modal absolute inset-y-0 right-0 w-[min(440px,100vw)] bg-white shadow-2xl border-l border-slate-200 flex flex-col animate-fade-in"
        role="dialog"
        aria-modal="true"
        aria-label={`Subscriber ${title}`}
      >
        <div className="px-4 py-3 border-b border-slate-100 pt-[max(0.75rem,env(safe-area-inset-top))]">{header}</div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-3 pb-[max(1rem,env(safe-area-inset-bottom))]">{body}</div>
      </aside>
    </div>,
    portalRoot
  );
}
