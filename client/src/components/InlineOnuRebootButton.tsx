import { useEffect, useState, type MouseEvent } from 'react';
import { Loader2, Power } from 'lucide-react';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { registerNativeSheet } from '../lib/nativeShell';
import OpticalRxBadge from './OpticalRxBadge';
import { Modal, Toast } from './ui';
import type { SubscriberNetworkPayload } from './SubscriberInfoDrawer';

type RebootVia = 'tr069' | 'olt';

function apiError(e: unknown, fallback: string): string {
  const err = e as {
    response?: { status?: number; data?: { error?: string; message?: string; retryAfterSec?: number } };
  };
  const body = err?.response?.data;
  if (err?.response?.status === 429) {
    const wait = Number(body?.retryAfterSec);
    if (Number.isFinite(wait) && wait > 0) {
      return body?.error || `ONU reboot is cooling down. Retry in ${Math.ceil(wait)}s.`;
    }
    return body?.error || body?.message || 'ONU reboot is cooling down. Try again shortly.';
  }
  if (err?.response?.status === 403) {
    return body?.message || body?.error || 'Your role does not have permission for this action.';
  }
  return body?.error || body?.message || fallback;
}

export default function InlineOnuRebootButton({
  subscriberId,
  subscriberName,
  size = 'sm',
  compact = true,
  onRebooted,
}: {
  subscriberId: number;
  subscriberName?: string;
  size?: 'sm' | 'md';
  compact?: boolean;
  onRebooted?: () => void;
}) {
  const { canAccess, canWrite } = useAuth();
  const canReboot = canWrite && (canAccess('network') || canAccess('tech-tools'));
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<SubscriberNetworkPayload | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [toast, setToast] = useState('');

  useEffect(() => {
    if (!open) return;
    registerNativeSheet(true, () => {
      if (!busy) setOpen(false);
    });
    return () => registerNativeSheet(false, () => {});
  }, [open, busy]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(''), 5000);
    return () => window.clearTimeout(t);
  }, [toast]);

  if (!canReboot || !Number.isFinite(subscriberId) || subscriberId <= 0) return null;

  const name = data?.customer_name || data?.username || subscriberName || `Subscriber #${subscriberId}`;
  const reboot = data?.reboot;
  const tr069 = !!reboot?.tr069Available;
  const olt = !!reboot?.oltAvailable;
  const anyPath = tr069 || olt;
  const oltTarget = data?.olt
    ? `${data.olt.oltName} · PON ${data.olt.ponId} / ONU ${data.olt.onuId}`
    : 'matched OLT ONU';
  const tr069Target = data?.tr069?.model || data?.tr069?.serial || data?.acs_device_id || 'linked CPE';

  const showToast = (msg: string) => setToast(msg);

  const loadNetwork = async (refresh = false) => {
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
      setError(apiError(e, refresh ? 'Could not check the live OLT.' : 'Could not load ONU reboot options.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const openModal = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setOpen(true);
    setStatus(null);
    setError('');
    setData(null);
    void loadNetwork(false);
  };

  const closeModal = () => {
    if (busy) return;
    setOpen(false);
  };

  const fire = async (via: RebootVia) => {
    setBusy(true);
    setStatus(null);
    try {
      const r = await api.post(
        `/isp/subscribers/${subscriberId}/onu-reboot`,
        { via },
        { timeout: 45000 }
      );
      const message = r.data?.message || `ONU reboot sent via ${via === 'olt' ? 'OLT' : 'TR-069'}.`;
      setStatus({ type: 'success', text: message });
      showToast(message);
      onRebooted?.();
    } catch (e: unknown) {
      const message = apiError(e, 'ONU reboot failed.');
      setStatus({ type: 'error', text: message });
      showToast(message);
    } finally {
      setBusy(false);
    }
  };

  const iconSize = size === 'md' ? 16 : 14;
  const btnClass = compact
    ? `inline-flex items-center justify-center rounded-lg text-slate-600 hover:text-rose-600 hover:bg-rose-50 transition-colors ${
        size === 'md' ? 'min-h-10 min-w-10 p-2' : 'min-h-9 min-w-9 p-1.5'
      }`
    : `btn-secondary inline-flex items-center gap-1.5 ${size === 'md' ? 'text-sm' : 'text-xs'}`;

  return (
    <span
      className="inline-flex"
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className={btnClass}
        title={`Reboot ONU${subscriberName ? ` · ${subscriberName}` : ''}`}
        aria-label={`Reboot ONU${subscriberName ? ` for ${subscriberName}` : ''}`}
        onClick={openModal}
      >
        <Power size={iconSize} />
        {!compact ? <span>Reboot ONU</span> : null}
      </button>
      {open && (
        <Modal
          title="Reboot ONU"
          subtitle={name}
          onClose={closeModal}
          maxWidth="sm"
          zClass="z-[2300]"
          footer={
            <>
              <button type="button" className="btn-secondary w-full sm:w-auto" disabled={busy} onClick={closeModal}>
                {status?.type === 'success' ? 'Close' : 'Cancel'}
              </button>
              {data && anyPath && status?.type !== 'success' ? (
                tr069 && olt ? (
                  <>
                    <button
                      type="button"
                      className="btn-secondary w-full sm:w-auto"
                      disabled={busy || loading}
                      onClick={() => void fire('tr069')}
                    >
                      {busy ? 'Rebooting…' : 'Reboot via TR-069'}
                    </button>
                    <button
                      type="button"
                      className="btn-primary w-full sm:w-auto"
                      disabled={busy || loading}
                      onClick={() => void fire('olt')}
                    >
                      {busy ? 'Rebooting…' : 'Reboot via OLT'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn-primary w-full sm:w-auto"
                    disabled={busy || loading}
                    onClick={() => void fire(tr069 ? 'tr069' : 'olt')}
                  >
                    {busy ? 'Rebooting…' : tr069 ? 'Reboot via TR-069' : 'Reboot via OLT'}
                  </button>
                )
              ) : null}
            </>
          }
        >
          <div className="space-y-3" onClick={(e) => e.stopPropagation()}>
            {loading && !data ? (
              <p className="text-sm text-slate-500 inline-flex items-center gap-2">
                <Loader2 size={14} className="animate-spin" />
                Checking TR-069 and OLT reboot options…
              </p>
            ) : null}
            {error ? (
              <p className="text-sm text-rose-700 bg-rose-50 border border-rose-100 rounded-lg px-2.5 py-2">{error}</p>
            ) : null}
            {data ? (
              <>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>Optical RX</span>
                  <OpticalRxBadge optical={data.optical} />
                  {data.username ? <span className="font-mono">{data.username}</span> : null}
                </div>
                {anyPath ? (
                  <div className="text-sm text-slate-700 space-y-1">
                    <p>
                      Reboot {name}
                      {tr069 && olt ? '? Choose TR-069 or OLT.' : tr069 ? ' via TR-069?' : ' via OLT?'}
                    </p>
                    <ul className="text-xs text-slate-500 space-y-0.5">
                      {tr069 ? <li>TR-069 · {tr069Target}</li> : null}
                      {olt ? <li>OLT · {oltTarget}</li> : null}
                    </ul>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-sm text-slate-700">
                      Neither TR-069 nor a verified OLT ONU is available to reboot for {name}.
                    </p>
                    {reboot?.oltReason ? <p className="text-xs text-slate-500">{reboot.oltReason}</p> : null}
                    <button
                      type="button"
                      className="btn-secondary text-xs inline-flex items-center gap-1.5"
                      disabled={refreshing || busy}
                      onClick={() => void loadNetwork(true)}
                    >
                      {refreshing ? <Loader2 size={13} className="animate-spin" /> : null}
                      Check live OLT
                    </button>
                  </div>
                )}
              </>
            ) : null}
            {status ? (
              <p
                className={`text-xs rounded-lg px-2.5 py-1.5 border ${
                  status.type === 'success'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-rose-50 text-rose-800 border-rose-200'
                }`}
              >
                {status.text}
              </p>
            ) : null}
          </div>
        </Modal>
      )}
      {toast ? <Toast message={toast} /> : null}
    </span>
  );
}
