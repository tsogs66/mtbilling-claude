import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  Bell,
  Wifi,
  Router,
  CalendarClock,
  Gift,
  UserRound,
  LifeBuoy,
  Share2,
  ShieldAlert,
  ChevronRight,
  ChevronDown,
  CalendarPlus,
  X,
  Loader2,
  CheckCircle2,
  Eye,
  EyeOff,
  Printer,
  RefreshCw,
  Radio,
  ExternalLink,
} from 'lucide-react';
import { peso } from '../../api';
import { getApiBase } from '../../config';
import { HUAWEI_ONT_GUIDES } from '../../lib/huaweiOntGuides';
import ReceiptPrintModal from '../ReceiptPrintModal';
import { InfoButton } from '../InfoButton';
import type { PaymentReceipt } from '../../lib/receiptPrint';
import { formatLocalDateTime } from '../../lib/formatTime';

const TOKEN_KEY = 'mt_portal_token';

async function portalFetch(path: string, opts: RequestInit = {}) {
  const token = localStorage.getItem(TOKEN_KEY) || '';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(opts.headers as any),
  };
  if (token) headers['X-Portal-Token'] = token;
  const res = await fetch(`${getApiBase()}${path}`, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function Section({
  title,
  icon: Icon,
  children,
  hint,
}: {
  title: string;
  icon: typeof Bell;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <section className="portal-glass portal-section">
      <h2 className="font-semibold text-white flex items-center gap-2 mb-1 text-base">
        <Icon size={16} className="text-orange-400" /> {title}
      </h2>
      {hint && <p className="text-sm text-portal-muted mb-3 leading-relaxed">{hint}</p>}
      {children}
    </section>
  );
}

export type PortalActivityJump =
  | { kind: 'ticket'; id: number }
  | { kind: 'payments'; receiptId?: number }
  | { kind: 'outage' }
  | { kind: 'plan' }
  | { kind: 'activity' };

export function activityJumpTarget(it: any): PortalActivityJump {
  const type = String(it?.type || '');
  const entity = String(it?.entityType || '');
  const id = Number(it?.entityId);
  if (entity === 'job_order' && id > 0) return { kind: 'ticket', id };
  if (type === 'ticket' && id > 0) return { kind: 'ticket', id };
  if (type === 'payment' || type === 'payment_cancelled' || entity === 'payment_link' || entity === 'transaction') {
    const receiptId = Number(it?.payload?.transactionId || (entity === 'transaction' ? id : 0));
    return { kind: 'payments', receiptId: receiptId > 0 ? receiptId : undefined };
  }
  if (type === 'outage_notice' || type === 'outage_report' || entity === 'network_outage_notice') {
    return { kind: 'outage' };
  }
  if (type === 'plan_change' || entity === 'plan_change_request') return { kind: 'plan' };
  return { kind: 'activity' };
}

/** Body only — the tabbed Billing container supplies the heading. */
export function PortalActivityBody({
  refreshKey,
  onJump,
  onUnread,
}: {
  refreshKey?: number;
  onJump?: (target: PortalActivityJump, item: any) => void;
  onUnread?: (n: number) => void;
}) {
  const [items, setItems] = useState<any[]>([]);
  const [unread, setUnread] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');

  const load = () => {
    setLoadError('');
    void portalFetch('/public/portal/activity')
      .then((d) => {
        setItems(d.items || []);
        const n = Number(d.unread || 0);
        setUnread(n);
        onUnread?.(n);
        setLoaded(true);
      })
      .catch((e) => {
        setLoaded(true);
        setLoadError(e?.message || 'Could not load activity');
      });
  };

  useEffect(() => {
    load();
  }, [refreshKey]);

  const openItem = (it: any) => {
    if (!it.readAt) {
      void portalFetch('/public/portal/activity/read', {
        method: 'POST',
        body: JSON.stringify({ ids: [it.id] }),
      }).then(load);
    }
    onJump?.(activityJumpTarget(it), it);
  };

  return (
    <>
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="text-sm text-portal-muted">
          {unread ? `${unread} unread update${unread === 1 ? '' : 's'}` : 'Payments, tickets, outages, and plan updates.'}
        </p>
        {unread > 0 && (
          <button
            type="button"
            className="text-xs font-semibold text-orange-300 hover:text-orange-200 shrink-0 min-h-[44px] px-2"
            onClick={() => void portalFetch('/public/portal/activity/read', { method: 'POST', body: '{}' }).then(load)}
          >
            Mark all read
          </button>
        )}
      </div>
      <ul className="space-y-2 max-h-80 overflow-y-auto">
        {items.map((it) => (
          <li key={it.id}>
            <button
              type="button"
              onClick={() => openItem(it)}
              className={`w-full text-left rounded-xl border px-3 py-2.5 min-h-[44px] ${
                it.readAt ? 'border-white/10 bg-white/[0.03]' : 'border-orange-400/30 bg-orange-500/10'
              }`}
            >
              <div className="text-sm font-semibold text-white">{it.title}</div>
              {it.body && <p className="text-xs text-portal-muted mt-0.5 leading-relaxed">{it.body}</p>}
              <div className="text-[11px] text-portal-dim mt-1">
                {formatLocalDateTime(it.createdAt)}
              </div>
            </button>
          </li>
        ))}
        {!loaded && <li className="text-sm text-portal-dim py-2">Loading activity…</li>}
        {loaded && loadError && (
          <li className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-100 flex flex-col sm:flex-row gap-2">
            <span className="flex-1">{loadError}</span>
            <button type="button" className="portal-btn-ghost min-h-[44px] px-3 rounded-lg text-xs font-semibold" onClick={load}>
              Retry
            </button>
          </li>
        )}
        {loaded && !loadError && !items.length && <li className="text-sm text-portal-dim py-2">No activity yet.</li>}
      </ul>
    </>
  );
}

export function PortalOutageNoticesPanel({ refreshKey }: { refreshKey?: number }) {
  const [notices, setNotices] = useState<any[]>([]);
  useEffect(() => {
    void portalFetch('/public/portal/outage-notices')
      .then((d) => setNotices(d.notices || []))
      .catch(() => setNotices([]));
  }, [refreshKey]);
  return (
    <section id="portal-outage-notices" className="portal-glass portal-section">
      <div className="flex items-start justify-between gap-2 mb-2">
        <h2 className="font-semibold text-white flex items-center gap-2 text-base min-w-0">
          <ShieldAlert size={16} className="text-orange-400 shrink-0" /> Network notices
          <InfoButton title="Network notices" label="About network notices" className="!min-h-[44px] !min-w-[44px]">
            <p>Active outage notices for your account. Area-wide repairs are also listed on the public area status page.</p>
          </InfoButton>
        </h2>
        <Link
          to="/area-status"
          className="inline-flex items-center gap-1 text-xs font-semibold text-orange-300 hover:text-orange-200 min-h-[44px] shrink-0"
        >
          Area status <ExternalLink size={13} />
        </Link>
      </div>
      {!notices.length ? (
        <p className="text-sm text-portal-dim">No active outage notices for your account.</p>
      ) : (
        <ul className="space-y-2">
          {notices.slice(0, 5).map((n) => (
            <li key={n.id} className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2.5">
              <div className="text-sm font-semibold text-amber-50">{n.title}</div>
              <p className="text-xs text-amber-100/90 mt-0.5 whitespace-pre-wrap">{n.body}</p>
              <div className="text-[11px] text-amber-200/70 mt-1">
                {formatLocalDateTime(n.sentAt || n.createdAt)}
                {n.expiresAt ? ` · until ${formatLocalDateTime(n.expiresAt)}` : ''}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function fmtRate(bps: number): string {
  const b = Number(bps) || 0;
  if (b >= 1_000_000) return `${(b / 1_000_000).toFixed(1)} Mbps`;
  if (b >= 1_000) return `${Math.round(b / 1_000)} kbps`;
  return `${Math.round(b)} bps`;
}

/**
 * Live line vitals, rendered as a strip inside the portal header card rather
 * than as its own section further down the page — an "am I online?" answer is
 * the first thing a subscriber opens the portal for, so it belongs above the
 * fold next to their name.
 */
function healthTone(label?: string | null) {
  const s = String(label || '').toLowerCase();
  if (s === 'healthy') return 'text-emerald-300';
  if (s === 'needs attention') return 'text-amber-200';
  if (s === 'unhealthy' || s === 'offline') return 'text-rose-300';
  return 'text-portal-muted';
}

function fmtBytes(n: number): string {
  const v = Number(n) || 0;
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(1)} GB`;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)} MB`;
  if (v >= 1_000) return `${Math.round(v / 1_000)} KB`;
  return `${Math.round(v)} B`;
}

export function PortalUsageHistory({ history }: { history?: any[] }) {
  const rows = Array.isArray(history) ? history.slice(-7) : [];
  const max = Math.max(1, ...rows.map((r) => Number(r.rxBytes || 0) + Number(r.txBytes || 0)));
  return (
    <div className="mt-3 rounded-2xl border border-white/12 bg-black/20 px-3 py-3">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="text-[11px] uppercase tracking-[0.14em] font-semibold text-portal-muted">
          7-day usage
        </div>
        <InfoButton title="7-day usage" label="About usage history" className="!min-h-[44px] !min-w-[44px]">
          <p>Daily download and upload totals from the last seven days. Bars scale to the busiest day in this window.</p>
        </InfoButton>
      </div>
      {!rows.length ? (
        <p className="text-sm text-portal-dim">No usage history yet.</p>
      ) : (
        <>
          <div className="grid grid-cols-7 gap-1 sm:gap-2 items-end min-h-[88px]">
            {rows.map((r) => {
              const total = Number(r.rxBytes || 0) + Number(r.txBytes || 0);
              const h = Math.max(8, Math.round((total / max) * 72));
              const day = String(r.day || '').slice(5);
              return (
                <div key={r.day} className="min-w-0 flex flex-col items-center gap-1">
                  <div
                    className="w-full max-w-[28px] rounded-t-md bg-orange-400/80"
                    style={{ height: h }}
                    title={`${r.day}: ${fmtBytes(total)}`}
                  />
                  <div className="text-[10px] text-portal-dim tabular-nums truncate w-full text-center">{day}</div>
                </div>
              );
            })}
          </div>
          <ul className="mt-3 space-y-1.5 sm:hidden">
            {rows.map((r) => (
              <li key={`m-${r.day}`} className="flex items-center justify-between gap-2 text-xs text-portal-muted">
                <span className="tabular-nums">{r.day}</span>
                <span className="tabular-nums text-white">
                  ↓ {fmtBytes(r.rxBytes)} · ↑ {fmtBytes(r.txBytes)}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-3 hidden sm:block overflow-x-hidden">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-wider text-portal-dim">
                  <th className="py-1 font-semibold">Day</th>
                  <th className="py-1 font-semibold text-right">Download</th>
                  <th className="py-1 font-semibold text-right">Upload</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`t-${r.day}`} className="border-t border-white/10">
                    <td className="py-1.5 text-portal-muted tabular-nums">{r.day}</td>
                    <td className="py-1.5 text-right text-white tabular-nums">{fmtBytes(r.rxBytes)}</td>
                    <td className="py-1.5 text-right text-white tabular-nums">{fmtBytes(r.txBytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

export function PortalConnectionStrip({
  refreshKey,
  lineStatus,
}: {
  refreshKey?: number;
  lineStatus?: string | null;
}) {
  const [conn, setConn] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rebootOpen, setRebootOpen] = useState(false);
  const [rebootBusy, setRebootBusy] = useState(false);
  const [rebootMsg, setRebootMsg] = useState('');

  const load = (manual = false) => {
    if (manual) setLoading(true);
    setError('');
    return portalFetch('/public/portal/connection')
      .then((d) => {
        setConn(d);
        setLoading(false);
      })
      .catch((e: any) => {
        setError(e.message || 'Could not load connection status');
        setLoading(false);
      });
  };

  useEffect(() => {
    setLoading(true);
    void load();
  }, [refreshKey]);

  const online = !!conn?.online;
  const optical = conn?.optical || null;
  const healthLabel = optical?.healthLabel || 'Unknown';

  const cells: { label: string; value: string; mono?: boolean }[] = [];
  if (conn?.address) cells.push({ label: 'IP address', value: String(conn.address), mono: true });
  if (conn?.uptime) cells.push({ label: 'Uptime', value: String(conn.uptime) });
  if (online) {
    cells.push({ label: 'Download', value: fmtRate(conn.downloadBps) });
    cells.push({ label: 'Upload', value: fmtRate(conn.uploadBps) });
  }
  cells.push({
    label: 'Optical RX',
    value: optical?.rxDbm != null ? `${Number(optical.rxDbm).toFixed(1)} dBm` : '—',
  });
  cells.push({ label: 'Health', value: healthLabel });
  cells.push({
    label: 'ONU',
    value: optical?.onuOnline == null ? 'Unknown' : optical.onuOnline ? 'Online' : 'Offline',
  });
  cells.push({
    label: 'Reading age',
    value: optical?.readingAgeLabel || 'No cached reading',
  });

  const rebootAllowed = !!conn?.selfOnuReboot;
  const lineBlocked = ['disabled', 'suspended', 'inactive', 'expired'].includes(
    String(lineStatus || '').toLowerCase()
  ) || String(lineStatus || '').toLowerCase().includes('non');

  const confirmReboot = async () => {
    setRebootBusy(true);
    setRebootMsg('');
    try {
      const r = await portalFetch('/public/portal/onu-reboot', { method: 'POST', body: '{}' });
      setRebootMsg(r.message || 'ONU reboot sent.');
      setRebootOpen(false);
      void load(true);
    } catch (e: any) {
      setRebootMsg(e.message || 'ONU reboot failed');
    } finally {
      setRebootBusy(false);
    }
  };

  return (
    <div className="mt-4 rounded-2xl border border-white/12 bg-black/25 px-3.5 py-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`relative flex h-2.5 w-2.5 shrink-0 rounded-full ${
              online ? 'bg-emerald-400' : 'bg-rose-400'
            }`}
          >
            {online && (
              <span className="absolute inset-0 rounded-full bg-emerald-400 animate-ping opacity-70" />
            )}
          </span>
          <span className="text-[11px] uppercase tracking-[0.14em] font-semibold text-portal-muted leading-none">
            Connection
          </span>
          <InfoButton title="Connection health" label="About connection health" className="!min-h-[44px] !min-w-[44px]">
            <p>Session state comes from your last known line status. Optical RX and health use the latest cached OLT reading — opening this page never starts a live OLT poll.</p>
          </InfoButton>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className={`text-sm font-bold ${online ? 'text-emerald-300' : 'text-rose-300'}`}>
            {loading && !conn ? 'Checking…' : online ? 'Online' : 'Offline'}
          </span>
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={loading}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/10 hover:bg-white/15 text-white px-3 min-h-[44px] text-xs font-semibold disabled:opacity-50"
          >
            {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            Refresh
          </button>
        </div>
      </div>

      {error && <p className="mt-2 text-xs text-rose-300">{error}</p>}

      {cells.length > 0 && (
        <dl className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-2.5">
          {cells.map((cell) => (
            <div key={cell.label} className="min-w-0">
              <dt className="text-[10px] uppercase tracking-wider text-portal-dim leading-none">
                {cell.label}
              </dt>
              <dd
                className={`mt-1 text-sm font-semibold truncate ${
                  cell.label === 'Health' ? healthTone(cell.value) : 'text-white'
                } ${cell.mono ? 'font-mono text-xs' : 'tabular-nums'}`}
              >
                {cell.value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {conn?.nap && (
        <div className="mt-2.5 pt-2.5 border-t border-white/10 text-[11px] text-portal-dim">
          NAP <span className="text-portal-muted font-medium">{conn.nap.name}</span>
          {conn.nap.code ? ` (${conn.nap.code})` : ''}
        </div>
      )}

      <PortalUsageHistory history={conn?.history} />

      {rebootAllowed && (
        <div className="mt-3 pt-3 border-t border-white/10">
          <button
            type="button"
            disabled={lineBlocked || rebootBusy}
            onClick={() => setRebootOpen(true)}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-orange-400/35 bg-orange-500/15 hover:bg-orange-500/25 text-orange-50 px-4 min-h-[44px] text-sm font-semibold disabled:opacity-50"
          >
            <Radio size={15} />
            Reboot ONU
          </button>
          {lineBlocked && (
            <p className="text-xs text-portal-dim mt-2">Reboot is unavailable while this line is disabled, suspended, or inactive.</p>
          )}
          {rebootMsg && <p className="text-xs text-portal-muted mt-2">{rebootMsg}</p>}
        </div>
      )}

      {rebootOpen &&
        createPortal(
          <div className="portal-modal-root fixed inset-0 z-[95] flex items-end sm:items-center justify-center p-0 sm:p-4">
            <button type="button" className="absolute inset-0 bg-black/70" onClick={() => setRebootOpen(false)} aria-label="Close" />
            <div className="portal-modal-panel relative w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
              <h3 className="text-lg font-bold text-white">Reboot your ONU?</h3>
              <p className="mt-2 text-sm text-portal-muted leading-relaxed">
                Your internet will drop for a minute or two while the modem restarts.
              </p>
              <div className="mt-5 flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
                <button
                  type="button"
                  className="px-4 py-3 rounded-xl text-sm font-semibold bg-white/10 text-white min-h-[44px]"
                  onClick={() => setRebootOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={rebootBusy}
                  className="portal-cta px-4 py-3 rounded-xl text-sm font-semibold min-h-[44px] disabled:opacity-50"
                  onClick={() => void confirmReboot()}
                >
                  {rebootBusy ? 'Rebooting…' : 'Reboot now'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

export function PortalDeviceHelperPanel() {
  // Starts unset on purpose: showing one model's steps by default reads as
  // "these are your steps", and a subscriber with a different ONT follows them
  // anyway. Nothing is shown until they pick their own.
  const [active, setActive] = useState<string | null>(null);
  const guide = HUAWEI_ONT_GUIDES.find((g) => g.id === active) || null;
  return (
    <Section
      title="Device helper"
      icon={Router}
      hint="Reconnect steps for Huawei ONTs used on our network."
    >
      <p className="text-xs text-portal-dim mb-2">
        Pick the model printed on the sticker underneath your modem.
      </p>
      <div className="flex flex-wrap gap-1.5 mb-3">
        {HUAWEI_ONT_GUIDES.map((g) => (
          <button
            key={g.id}
            type="button"
            onClick={() => setActive((cur) => (cur === g.id ? null : g.id))}
            aria-pressed={active === g.id}
            className={`text-xs px-2.5 py-2 min-h-[36px] rounded-lg border transition ${
              active === g.id
                ? 'bg-orange-500/25 border-orange-400/45 text-orange-100 font-semibold'
                : 'border-white/12 text-portal-muted hover:text-white'
            }`}
          >
            {g.model.replace('Huawei ', '').replace('OptiXstar ', '')}
          </button>
        ))}
      </div>
      {!guide ? (
        <p className="text-sm text-portal-dim">
          Select your router model above to see its reconnect and Wi‑Fi steps.
        </p>
      ) : (
      <>
      <div className="text-sm font-semibold text-white">{guide.model}</div>
      <p className="text-xs text-portal-muted mt-0.5 mb-2">{guide.blurb}</p>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-orange-300/80 mb-1.5">
        Reconnect
      </p>
      <ol className="space-y-1.5 text-sm text-portal-muted list-decimal pl-4">
        {guide.steps.map((s) => (
          <li key={s} className="leading-relaxed">
            {s}
          </li>
        ))}
      </ol>
      <ul className="mt-3 space-y-1 text-xs text-portal-dim">
        {guide.tips.map((t) => (
          <li key={t}>• {t}</li>
        ))}
      </ul>
      {guide.wifiSteps && guide.wifiSteps.length > 0 && (
        <>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-sky-300/90 mt-4 mb-1.5">
            Change Wi‑Fi name & password (2.4G + 5G)
          </p>
          <p className="text-[11px] text-portal-dim mb-2">
            Firmware R022 / R024 — OptiXstar menus match on EG8145X6-10 and EG8041X6-10.
          </p>
          <ol className="space-y-1.5 text-sm text-portal-muted list-decimal pl-4">
            {guide.wifiSteps.map((s) => (
              <li key={s} className="leading-relaxed">
                {s}
              </li>
            ))}
          </ol>
          {guide.wifiTips && guide.wifiTips.length > 0 && (
            <ul className="mt-3 space-y-1 text-xs text-portal-dim">
              {guide.wifiTips.map((t) => (
                <li key={t}>• {t}</li>
              ))}
            </ul>
          )}
        </>
      )}
      </>
      )}
    </Section>
  );
}

export function PortalRemindersPanel() {
  const [prefs, setPrefs] = useState({
    dueReminderEnabled: true,
    dueReminderDays: 3,
    smsEnabled: true,
    emailEnabled: true,
  });
  const [msg, setMsg] = useState('');
  useEffect(() => {
    void portalFetch('/public/portal/reminders')
      .then((d) => d.prefs && setPrefs(d.prefs))
      .catch(() => {});
  }, []);
  const save = async () => {
    setMsg('');
    try {
      await portalFetch('/public/portal/reminders', {
        method: 'PUT',
        body: JSON.stringify(prefs),
      });
      setMsg('Reminder preferences saved.');
    } catch (e: any) {
      setMsg(e.message || 'Could not save');
    }
  };
  return (
    <Section title="Payment reminders" icon={Bell} hint="Opt in to due-date reminders by SMS/email.">
      <label className="flex items-center gap-2 text-sm text-portal-muted">
        <input
          type="checkbox"
          checked={prefs.dueReminderEnabled}
          onChange={(e) => setPrefs((p) => ({ ...p, dueReminderEnabled: e.target.checked }))}
        />
        Remind me before due date
      </label>
      <label className="block mt-2 text-xs text-portal-dim">
        Days before due
        <input
          type="number"
          min={1}
          max={14}
          className="portal-field mt-1 w-24 px-2 py-1.5"
          value={prefs.dueReminderDays}
          onChange={(e) => setPrefs((p) => ({ ...p, dueReminderDays: Number(e.target.value) || 3 }))}
        />
      </label>
      <div className="flex flex-wrap gap-4 mt-2 text-sm text-portal-muted">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={prefs.smsEnabled}
            onChange={(e) => setPrefs((p) => ({ ...p, smsEnabled: e.target.checked }))}
          />
          SMS
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={prefs.emailEnabled}
            onChange={(e) => setPrefs((p) => ({ ...p, emailEnabled: e.target.checked }))}
          />
          Email
        </label>
      </div>
      <button type="button" className="portal-cta mt-3 rounded-xl px-4 py-2.5 text-sm" onClick={() => void save()}>
        Save preferences
      </button>
      {msg && <p className="text-xs text-portal-muted mt-2">{msg}</p>}
    </Section>
  );
}

export function PortalContactPanel({
  contact,
  email,
  onUpdated,
}: {
  contact?: string | null;
  email?: string | null;
  onUpdated?: () => void;
}) {
  const [channel, setChannel] = useState<'sms' | 'email'>('sms');
  const [target, setTarget] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'edit' | 'code'>('edit');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const request = async () => {
    setBusy(true);
    setMsg('');
    try {
      await portalFetch('/public/portal/contact/request-otp', {
        method: 'POST',
        body: JSON.stringify({ channel, target }),
      });
      setStep('code');
      setMsg('Verification code sent.');
    } catch (e: any) {
      setMsg(e.message || 'Failed');
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setBusy(true);
    setMsg('');
    try {
      await portalFetch('/public/portal/contact/verify', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      setMsg('Contact updated.');
      setStep('edit');
      setCode('');
      onUpdated?.();
    } catch (e: any) {
      setMsg(e.message || 'Failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Update contact" icon={UserRound} hint="Change phone or email with a one-time code.">
      <div className="text-xs text-portal-dim mb-2">
        Current phone: <span className="text-portal-muted">{contact || '—'}</span>
        <br />
        Current email: <span className="text-portal-muted">{email || '—'}</span>
      </div>
      {step === 'edit' ? (
        <>
          <div className="flex gap-2 mb-2">
            <button
              type="button"
              className={`text-xs px-2.5 py-1.5 rounded-lg border ${channel === 'sms' ? 'border-orange-400/50 text-orange-200' : 'border-white/12 text-portal-dim'}`}
              onClick={() => setChannel('sms')}
            >
              Phone
            </button>
            <button
              type="button"
              className={`text-xs px-2.5 py-1.5 rounded-lg border ${channel === 'email' ? 'border-orange-400/50 text-orange-200' : 'border-white/12 text-portal-dim'}`}
              onClick={() => setChannel('email')}
            >
              Email
            </button>
          </div>
          <input
            className="portal-field w-full px-3 py-2.5"
            placeholder={channel === 'sms' ? 'New mobile number' : 'New email'}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
          <button
            type="button"
            disabled={busy || !target.trim()}
            className="portal-cta mt-2 rounded-xl px-4 py-2.5 text-sm disabled:opacity-50"
            onClick={() => void request()}
          >
            {busy ? 'Sending…' : 'Send code'}
          </button>
        </>
      ) : (
        <>
          <input
            className="portal-field w-full px-3 py-2.5"
            placeholder="6-digit code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <div className="flex gap-2 mt-2">
            <button
              type="button"
              disabled={busy || code.length < 4}
              className="portal-cta rounded-xl px-4 py-2.5 text-sm disabled:opacity-50"
              onClick={() => void verify()}
            >
              Verify
            </button>
            <button type="button" className="portal-btn-ghost rounded-xl px-3 py-2 text-sm" onClick={() => setStep('edit')}>
              Back
            </button>
          </div>
        </>
      )}
      {msg && <p className="text-xs text-portal-muted mt-2">{msg}</p>}
    </Section>
  );
}

/** How many payments show before the list has to be expanded. */
const PAYMENT_HISTORY_PREVIEW = 5;

/**
 * Body only — no <Section> wrapper, because this renders inside the portal's
 * tabbed Billing container which supplies its own heading.
 */
function proofStatusLabel(status?: string | null) {
  const s = String(status || '').toLowerCase();
  if (s === 'submitted') return 'Awaiting review';
  if (s === 'rejected') return 'Rejected';
  if (s === 'pending') return 'Pending';
  if (s === 'reversed') return 'Reversed';
  if (s === 'paid') return 'Paid';
  return status || '';
}

function proofStatusClass(status?: string | null) {
  const s = String(status || '').toLowerCase();
  if (s === 'paid') return 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/35';
  if (s === 'rejected' || s === 'reversed') return 'bg-rose-500/20 text-rose-200 ring-1 ring-rose-400/35';
  if (s === 'submitted' || s === 'pending') return 'bg-amber-500/20 text-amber-100 ring-1 ring-amber-400/35';
  return 'bg-white/10 text-slate-300 ring-1 ring-white/15';
}

function mergePaymentHistory(d: any): any[] {
  if (Array.isArray(d?.items) && d.items.length) return d.items.slice(0, 40);
  const seen = new Set<number>();
  const tx = (d.transactions || []).map((t: any) => {
    const id = Number(t.transactionId);
    if (id) seen.add(id);
    return {
      key: `tx-${t.transactionId}`,
      kind: 'payment',
      amount: t.amount,
      method: t.method || t.type || 'payment',
      paidAt: t.paidAt,
      transactionId: t.transactionId,
      invoiceNumber: null,
      orNumber: t.orNumber || null,
      status: t.reversedAt ? 'reversed' : 'paid',
      canReceipt: !t.reversedAt,
    };
  });
  const inv = (d.invoicePayments || [])
    .filter((p: any) => {
      const id = Number(p.transactionId);
      return !id || !seen.has(id);
    })
    .map((p: any) => ({
      key: `ip-${p.id}`,
      kind: 'payment',
      amount: p.amount,
      method: p.method || 'payment',
      paidAt: p.paidAt,
      transactionId: p.transactionId,
      invoiceNumber: p.invoiceNumber,
      status: 'paid',
      canReceipt: !!p.transactionId,
    }));
  const proofs = (d.proofs || []).map((p: any) => ({
    key: `proof-${p.id}`,
    kind: 'proof',
    amount: p.amount,
    method: p.payChannel || 'manual',
    paidAt: p.submittedAt || p.createdAt,
    status: p.status,
    rejectionReason: p.status === 'rejected' ? p.reviewNote || p.rejectionReason : null,
    canReceipt: false,
  }));
  return [...tx, ...inv, ...proofs]
    .sort((a, b) => Date.parse(b.paidAt || 0) - Date.parse(a.paidAt || 0))
    .slice(0, 40);
}

export function PortalPaymentHistoryBody() {
  const [rows, setRows] = useState<any[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [receipt, setReceipt] = useState<PaymentReceipt | null>(null);
  const [receiptBusy, setReceiptBusy] = useState<number | null>(null);
  const [receiptErr, setReceiptErr] = useState('');
  const [loadError, setLoadError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const load = () => {
    setLoadError('');
    void portalFetch('/public/portal/payments')
      .then((d) => {
        setRows(mergePaymentHistory(d));
        setLoaded(true);
      })
      .catch((e) => {
        setRows([]);
        setLoaded(true);
        setLoadError(e?.message || 'Could not load payments');
      });
  };
  useEffect(() => {
    load();
  }, []);

  const openReceipt = async (txId: number) => {
    setReceiptErr('');
    setReceiptBusy(txId);
    try {
      const data = await portalFetch(`/public/portal/receipts/${txId}`);
      if (!data?.receipt) throw new Error('Receipt not found');
      setReceipt(data.receipt);
    } catch (e: any) {
      setReceiptErr(e.message || 'Could not load receipt');
    } finally {
      setReceiptBusy(null);
    }
  };

  const visible = expanded ? rows : rows.slice(0, PAYMENT_HISTORY_PREVIEW);
  const hidden = rows.length - visible.length;

  return (
    <>
      <ul className="space-y-2">
        {visible.map((r) => (
          <li
            key={r.key}
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-white/10 px-3 py-2.5"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <div className="text-sm font-semibold text-white tabular-nums">{peso(r.amount)}</div>
                {r.status && r.status !== 'paid' && (
                  <span className={`text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full ${proofStatusClass(r.status)}`}>
                    {proofStatusLabel(r.status)}
                  </span>
                )}
              </div>
              <div className="text-[11px] text-portal-dim leading-snug">
                {formatLocalDateTime(r.paidAt)}
                {r.invoiceNumber ? ` · ${r.invoiceNumber}` : ''}
                {r.method ? ` · ${r.method}` : ''}
                {r.orNumber ? ` · ${r.orNumber}` : ''}
              </div>
              {r.rejectionReason && (
                <div className="text-[11px] text-rose-200 mt-1 leading-snug">Reason: {r.rejectionReason}</div>
              )}
            </div>
            {r.canReceipt && r.transactionId ? (
              <button
                type="button"
                onClick={() => void openReceipt(Number(r.transactionId))}
                disabled={receiptBusy === Number(r.transactionId)}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/10 hover:bg-white/15 text-white px-3 py-2 min-h-[44px] text-xs font-semibold shrink-0 w-full sm:w-auto"
              >
                {receiptBusy === Number(r.transactionId) ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Printer size={14} />
                )}
                View / Print / Share
                {r.orNumber ? ` · ${r.orNumber}` : ' receipt'}
              </button>
            ) : null}
          </li>
        ))}
        {!loaded && <li className="text-sm text-portal-dim">Loading payments…</li>}
        {loaded && loadError && (
          <li className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-100 flex flex-col sm:flex-row gap-2">
            <span className="flex-1">{loadError}</span>
            <button type="button" className="portal-btn-ghost min-h-[44px] px-3 rounded-lg text-xs font-semibold" onClick={load}>
              Retry
            </button>
          </li>
        )}
        {loaded && !loadError && !rows.length && <li className="text-sm text-portal-dim">No payments yet.</li>}
      </ul>
      {receiptErr && <p className="text-xs text-rose-300 mt-2">{receiptErr}</p>}
      {rows.length > PAYMENT_HISTORY_PREVIEW && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="portal-btn-ghost mt-2 w-full inline-flex items-center justify-center gap-1.5 rounded-lg py-2.5 min-h-[44px] text-sm font-semibold text-portal-muted hover:text-white"
        >
          {expanded ? 'Show less' : `Show all ${rows.length} payments`}
          <ChevronDown
            size={15}
            className={`transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`}
          />
        </button>
      )}
      {hidden > 0 && !expanded && (
        <p className="text-[11px] text-portal-dim mt-1 text-center">{hidden} more not shown</p>
      )}
      {receipt && <ReceiptPrintModal receipt={receipt} onClose={() => setReceipt(null)} appearance="portal" />}
    </>
  );
}

export function PortalAddonsPanel() {
  const [catalog, setCatalog] = useState<any[]>([]);
  const [pending, setPending] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const load = () => {
    void portalFetch('/public/portal/addons')
      .then((d) => {
        setCatalog(d.catalog || []);
        setPending(d.pending || []);
      })
      .catch(() => {});
  };
  useEffect(() => {
    load();
  }, []);
  const request = async (addonId: number) => {
    setMsg('');
    try {
      await portalFetch('/public/portal/addons/request', {
        method: 'POST',
        body: JSON.stringify({ addonId }),
      });
      setMsg('Request sent — awaiting ISP approval.');
      load();
    } catch (e: any) {
      setMsg(e.message || 'Failed');
    }
  };
  return (
    <Section title="Add-ons & promos" icon={Gift} hint="Request extras like static IP or temporary boosts.">
      {pending.length > 0 && (
        <div className="mb-3 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
          Pending: {pending.map((p) => p.name).join(', ')}
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {catalog.map((a) => (
          <div key={a.id} className="rounded-xl border border-white/12 p-3">
            <div className="font-semibold text-white text-sm">{a.name}</div>
            <p className="text-xs text-portal-dim mt-0.5">{a.description}</p>
            <div className="flex items-center justify-between mt-2">
              <span className="text-sm font-bold text-white">{Number(a.price) > 0 ? peso(a.price) : 'Ask ISP'}</span>
              <button
                type="button"
                className="text-xs font-semibold text-orange-300"
                onClick={() => void request(a.id)}
              >
                Request
              </button>
            </div>
          </div>
        ))}
      </div>
      {msg && <p className="text-xs text-portal-muted mt-2">{msg}</p>}
    </Section>
  );
}

/**
 * Temporary reconnect and Extend my service, sharing one tab strip that sits
 * directly under Balance due — both are what a subscriber reaches for at the
 * same moment (money is due and the line is at risk), and both used to sit far
 * down the page past everything else.
 *
 * Nothing is expanded until a tab is tapped, and tapping the open tab closes it
 * again. Staying collapsed is what lets the strip live in the header at all.
 *
 * Both fetches live here rather than inside the bodies, because the strip has
 * to know which tabs are even offerable before it decides to render.
 */
export function PortalRequestTabs({
  status,
  refreshKey,
}: {
  status?: string | null;
  refreshKey?: number;
}) {
  const [recon, setRecon] = useState<any>(null);
  const [ext, setExt] = useState<any>(null);
  const [open, setOpen] = useState<'reconnect' | 'extension' | null>(null);

  const [reconReason, setReconReason] = useState('');
  const [reconMsg, setReconMsg] = useState('');
  const [reconBusy, setReconBusy] = useState(false);

  const [extReason, setExtReason] = useState('');
  const [extMsg, setExtMsg] = useState('');
  const [extBusy, setExtBusy] = useState(false);

  const loadRecon = () =>
    void portalFetch('/public/portal/reconnect-request')
      .then((d) => setRecon(d.request ?? null))
      .catch(() => setRecon(null));
  const loadExt = () =>
    void portalFetch('/public/portal/extension-request')
      .then((d) => setExt(d))
      .catch(() => setExt(null));

  useEffect(() => {
    loadRecon();
    loadExt();
  }, [refreshKey]);

  const st = String(status || '').toLowerCase();
  const lapsed = st.includes('non') || st === 'disabled' || st === 'expired' || st === 'suspended';
  const reconPending = recon?.status === 'pending';
  const extPending = ext?.request?.status === 'pending';

  const tabs: {
    id: 'reconnect' | 'extension';
    label: string;
    icon: typeof ShieldAlert;
    pending?: boolean;
  }[] = [];
  if (lapsed || reconPending) {
    tabs.push({ id: 'reconnect', label: 'Reconnect', icon: ShieldAlert, pending: reconPending });
  }
  if (ext?.eligible || extPending || (ext && ext.remaining === 0 && (ext.daysUntilDue ?? 1) <= 7)) {
    tabs.push({ id: 'extension', label: 'Extend service', icon: CalendarPlus, pending: extPending });
  }
  if (!tabs.length) return null;

  const submitRecon = async () => {
    setReconMsg('');
    setReconBusy(true);
    try {
      await portalFetch('/public/portal/reconnect-request', {
        method: 'POST',
        body: JSON.stringify({ reason: reconReason }),
      });
      setReconMsg('Request sent.');
      loadRecon();
    } catch (e: any) {
      setReconMsg(e.message || 'Failed');
    } finally {
      setReconBusy(false);
    }
  };

  const submitExt = async () => {
    setExtMsg('');
    setExtBusy(true);
    try {
      await portalFetch('/public/portal/extension-request', {
        method: 'POST',
        body: JSON.stringify({ reason: extReason }),
      });
      setExtMsg('Done. Your due date has been moved.');
      setExtReason('');
      loadExt();
    } catch (e: any) {
      setExtMsg(e.message || 'Could not send request');
    } finally {
      setExtBusy(false);
    }
  };

  const d = ext?.daysUntilDue;
  const dueLine =
    d == null
      ? 'Your account is due for renewal.'
      : d < 0
        ? `Your service lapsed ${Math.abs(d)} day${Math.abs(d) === 1 ? '' : 's'} ago.`
        : d === 0
          ? 'Your service is due today.'
          : `Your service is due in ${d} day${d === 1 ? '' : 's'}.`;
  const last = ext?.request;

  return (
    <div className="mt-3 sm:mt-4 portal-glass rounded-2xl p-3">
      <div role="tablist" aria-label="Service requests" className="flex items-center gap-1.5">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = open === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              aria-expanded={active}
              aria-controls={`request-panel-${t.id}`}
              onClick={() => setOpen(active ? null : t.id)}
              className={`flex-1 min-w-0 inline-flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2.5 min-h-[44px] text-xs sm:text-sm font-semibold transition ${
                active
                  ? 'bg-orange-500/25 text-orange-100 ring-1 ring-orange-400/40'
                  : 'bg-white/[0.04] text-portal-muted hover:text-white ring-1 ring-white/10'
              }`}
            >
              <Icon size={15} className="shrink-0" />
              <span className="truncate">{t.label}</span>
              {t.pending && (
                <span
                  className="shrink-0 h-1.5 w-1.5 rounded-full bg-amber-300"
                  title="Pending review"
                  aria-label="Pending review"
                />
              )}
              <ChevronDown
                size={14}
                className={`shrink-0 transition-transform duration-200 ${active ? 'rotate-180' : ''}`}
              />
            </button>
          );
        })}
      </div>

      {open === 'reconnect' && (
        <div id="request-panel-reconnect" role="tabpanel" className="mt-3 pt-3 border-t border-white/10">
          <p className="text-sm font-semibold text-white mb-1">Temporary reconnect</p>
          <p className="text-sm text-portal-muted mb-2 leading-relaxed">
            Ask for a short-term restore while you settle your balance.
          </p>
          {reconPending ? (
            <div className="rounded-xl border border-amber-400/30 bg-amber-500/15 px-3 py-2.5 text-sm text-amber-100">
              Pending review{recon.reason ? `: ${recon.reason}` : ''}.
            </div>
          ) : (
            <>
              <textarea
                className="portal-field w-full px-3 py-2.5"
                placeholder="Reason (optional)"
                value={reconReason}
                onChange={(e) => setReconReason(e.target.value)}
              />
              <button
                type="button"
                className="portal-cta mt-2 rounded-xl px-4 py-2.5 text-sm disabled:opacity-50"
                disabled={reconBusy}
                onClick={() => void submitRecon()}
              >
                {reconBusy ? 'Sending…' : 'Request reconnect'}
              </button>
            </>
          )}
          {reconMsg && <p className="text-xs text-portal-muted mt-2">{reconMsg}</p>}
        </div>
      )}

      {open === 'extension' && (
        <div id="request-panel-extension" role="tabpanel" className="mt-3 pt-3 border-t border-white/10">
          <p className="text-sm font-semibold text-white mb-1">Extend my service</p>
          <p className="text-sm text-portal-muted mb-2 leading-relaxed">
            Need a few more days before you can pay? Move your due date yourself, no waiting.
          </p>
          <p className="text-sm text-portal-muted mb-3">
            {dueLine}
            {ext?.due ? (
              <span className="text-portal-dim"> Due date {String(ext.due).slice(0, 10)}.</span>
            ) : null}
          </p>
          {extPending && (
            <div className="mb-3 rounded-xl border border-amber-400/30 bg-amber-500/15 px-3 py-2.5 text-sm text-amber-100">
              An older request is still waiting for review. Sending a new one replaces it.
            </div>
          )}
          {last?.status === 'accepted' && (
            <div className="mb-3 rounded-xl border border-emerald-400/30 bg-emerald-500/15 px-3 py-2.5 text-sm text-emerald-100">
              Last extension approved — {last.grantedDays} day{last.grantedDays === 1 ? '' : 's'} added
              {last.newDue ? `, new due date ${String(last.newDue).slice(0, 10)}` : ''}.
            </div>
          )}
          <p className="text-sm text-portal-muted mb-3">
            Extensions are approved right away: <b className="text-white">{ext?.days ?? 3} days</b> each.
            You have <b className="text-white">{ext?.remaining ?? 0} of {ext?.maxUses ?? 3}</b> left.
          </p>
          {(ext?.remaining ?? 0) > 0 ? (
            <>
              {(ext?.remaining ?? 0) === 1 && (
                <div className="mb-3 rounded-xl border border-rose-400/30 bg-rose-500/15 px-3 py-2.5 text-sm text-rose-100">
                  This is your last extension. If the balance is still unpaid when it ends, your account goes to
                  non-payment and is disabled.
                </div>
              )}
              <textarea
                className="portal-field w-full px-3 py-2.5 mt-1"
                placeholder="Reason (optional), e.g. salary comes in on Friday"
                value={extReason}
                onChange={(e) => setExtReason(e.target.value)}
              />
              <button
                type="button"
                className="portal-cta mt-2 rounded-xl px-4 py-2.5 text-sm disabled:opacity-50"
                disabled={extBusy}
                onClick={() => void submitExt()}
              >
                {extBusy ? 'Extending…' : `Extend ${ext?.days ?? 3} days now`}
              </button>
              <p className="text-[11px] text-portal-dim mt-2 leading-relaxed">
                An extension moves your due date. It does not clear your balance.
              </p>
            </>
          ) : (
            <div className="rounded-xl border border-rose-400/30 bg-rose-500/15 px-3 py-2.5 text-sm text-rose-100">
              You have used all your extensions. Please pay your balance to keep or restore your service.
            </div>
          )}
          {extMsg && <p className="text-xs text-portal-muted mt-2">{extMsg}</p>}
        </div>
      )}
    </div>
  );
}

export function PortalWifiPanel() {
  const [info, setInfo] = useState<{ available: boolean; ssid: string | null; maxPerHour: number } | null>(null);
  const [ssid, setSsid] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () =>
    void portalFetch('/public/portal/wifi')
      .then((d) => setInfo(d))
      .catch(() => setInfo(null));
  useEffect(() => {
    load();
  }, []);

  if (!info?.available) return null;

  const pwTooShort = password.length > 0 && password.length < 8;
  const canSave = !busy && (ssid.trim() !== '' || password !== '') && !pwTooShort;

  const save = async () => {
    const changing = [ssid.trim() ? 'name' : '', password ? 'password' : ''].filter(Boolean).join(' and ');
    if (
      !window.confirm(
        `Change your Wi-Fi ${changing}? Phones, TVs and other devices will disconnect and need ${
          password ? 'the new password' : 'to join the new name'
        }.`
      )
    ) {
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await portalFetch('/public/portal/wifi', {
        method: 'POST',
        body: JSON.stringify({ ssid: ssid.trim() || undefined, password: password || undefined }),
      });
      setMsg({ ok: true, text: 'Sent to your router. It can take a minute to apply; your devices will then need to reconnect.' });
      setPassword('');
      setSsid('');
      load();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message || 'Could not change Wi-Fi' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Wi-Fi name and password" icon={Wifi} hint="Change what your router broadcasts. Leave a box empty to keep it as it is.">
      <p className="text-sm text-portal-muted mb-3">
        Current name: <b className="text-white">{info.ssid || 'not reported yet'}</b>
      </p>
      <label className="block text-xs text-portal-dim mb-2">
        New Wi-Fi name
        <input
          className="portal-field w-full px-3 py-2.5 mt-1"
          value={ssid}
          maxLength={32}
          autoComplete="off"
          placeholder="Up to 32 characters"
          onChange={(e) => setSsid(e.target.value)}
        />
      </label>
      <label className="block text-xs text-portal-dim mb-1">
        New Wi-Fi password
        <div className="relative mt-1">
          <input
            className="portal-field w-full px-3 py-2.5 pr-11"
            type={show ? 'text' : 'password'}
            value={password}
            maxLength={63}
            autoComplete="new-password"
            placeholder="8 to 63 characters"
            onChange={(e) => setPassword(e.target.value)}
          />
          <button
            type="button"
            className="absolute right-1 top-1/2 -translate-y-1/2 p-2.5 text-portal-muted hover:text-white"
            aria-label={show ? 'Hide password' : 'Show password'}
            onClick={() => setShow((v) => !v)}
          >
            {show ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        </div>
      </label>
      {pwTooShort && <p className="text-xs text-amber-300 mb-1">The password needs at least 8 characters.</p>}
      <button
        type="button"
        className="portal-cta mt-2 rounded-xl px-4 py-2.5 text-sm disabled:opacity-50"
        disabled={!canSave}
        onClick={() => void save()}
      >
        {busy ? 'Sending…' : 'Update Wi-Fi'}
      </button>
      {msg && (
        <p className={`text-xs mt-2 leading-relaxed ${msg.ok ? 'text-emerald-300' : 'text-rose-300'}`}>{msg.text}</p>
      )}
    </Section>
  );
}

export function PortalVisitsPanel({ openJobs }: { openJobs?: any[] }) {
  const visits = useMemo(
    () =>
      (openJobs || []).filter((j) => j.scheduled_at || j.scheduledAt).sort((a, b) => {
        const ta = Date.parse(a.scheduled_at || a.scheduledAt || 0);
        const tb = Date.parse(b.scheduled_at || b.scheduledAt || 0);
        return ta - tb;
      }),
    [openJobs]
  );
  const [extra, setExtra] = useState<any[]>([]);
  useEffect(() => {
    void portalFetch('/public/portal/visits')
      .then((d) => setExtra(d.visits || []))
      .catch(() => {});
  }, []);
  const list = extra.length ? extra : visits;
  if (!list.length) return null;
  return (
    <Section title="Technician visits" icon={CalendarClock} hint="Scheduled job orders for your account.">
      <ul className="space-y-2">
        {list.map((v: any) => (
          <li key={v.id} className="rounded-xl border border-white/12 px-3 py-2.5 text-sm">
            <div className="font-semibold text-white">{v.number}</div>
            <div className="text-xs text-portal-muted mt-0.5 capitalize">
              {v.type} · {v.status}
              {(v.assignedTo || v.assigned_to) && ` · ${v.assignedTo || v.assigned_to}`}
            </div>
            <div className="text-xs text-orange-300 mt-1 font-medium">
              {formatLocalDateTime(v.scheduledAt || v.scheduled_at)}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function PortalReferralPanel() {
  const [code, setCode] = useState('');
  const [leads, setLeads] = useState<any[]>([]);
  const [form, setForm] = useState({ name: '', contact: '', address: '' });
  const [msg, setMsg] = useState('');
  const load = () => {
    void portalFetch('/public/portal/referral')
      .then((d) => {
        setCode(d.code || '');
        setLeads(d.leads || []);
      })
      .catch(() => {});
  };
  useEffect(() => {
    load();
  }, []);
  const submit = async () => {
    setMsg('');
    try {
      await portalFetch('/public/portal/referral', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setForm({ name: '', contact: '', address: '' });
      setMsg('Referral submitted — thank you!');
      load();
    } catch (e: any) {
      setMsg(e.message || 'Failed');
    }
  };
  return (
    <Section title="Refer a neighbor" icon={Share2} hint="Share your code or submit a lead for a new install.">
      {code && (
        <div className="mb-3 rounded-xl border border-white/12 bg-white/[0.04] px-3 py-2 text-sm">
          Your code: <span className="font-mono font-bold text-orange-300">{code}</span>
        </div>
      )}
      <div className="space-y-2">
        <input
          className="portal-field w-full px-3 py-2.5"
          placeholder="Friend’s name"
          value={form.name}
          onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
        />
        <input
          className="portal-field w-full px-3 py-2.5"
          placeholder="Mobile number"
          value={form.contact}
          onChange={(e) => setForm((f) => ({ ...f, contact: e.target.value }))}
        />
        <input
          className="portal-field w-full px-3 py-2.5"
          placeholder="Address (optional)"
          value={form.address}
          onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
        />
        <button type="button" className="portal-cta rounded-xl px-4 py-2.5 text-sm" onClick={() => void submit()}>
          Submit referral
        </button>
      </div>
      {msg && <p className="text-xs text-portal-muted mt-2">{msg}</p>}
      {leads.length > 0 && (
        <ul className="mt-3 space-y-1 text-xs text-portal-dim">
          {leads.slice(0, 5).map((l) => (
            <li key={l.id}>
              {l.name} · {l.status}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function PortalTicketThread({
  jobId,
  onClose,
  refreshKey,
}: {
  jobId: number;
  onClose: () => void;
  refreshKey?: number;
}) {
  const [job, setJob] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [body, setBody] = useState('');
  const [fileData, setFileData] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = () => {
    void portalFetch(`/public/portal/tickets/${jobId}/messages`)
      .then((d) => {
        setJob(d.job);
        setMessages(d.messages || []);
      })
      .catch((e) => setErr(e.message));
  };

  useEffect(() => {
    load();
  }, [jobId, refreshKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const send = async () => {
    setBusy(true);
    setErr('');
    try {
      await portalFetch(`/public/portal/tickets/${jobId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body, attachment: fileData }),
      });
      setBody('');
      setFileData(null);
      load();
    } catch (e: any) {
      setErr(e.message || 'Failed');
    } finally {
      setBusy(false);
    }
  };

  const onFile = (file: File | null) => {
    if (!file) return setFileData(null);
    const reader = new FileReader();
    reader.onload = () => setFileData(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const closed = ['completed', 'cancelled'].includes(String(job?.status || '').toLowerCase());

  return createPortal(
    <div className="portal-modal-root fixed inset-0 z-[90] flex items-end sm:items-center justify-center p-0 sm:p-4">
      <button type="button" className="absolute inset-0 bg-black/70" onClick={onClose} aria-label="Close" />
      <div className="portal-modal-panel relative w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl flex flex-col max-h-[90vh] pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <div className="flex items-start justify-between gap-2 p-4 border-b border-white/10">
          <div>
            <h3 className="font-bold text-white flex items-center gap-2">
              <LifeBuoy size={16} className="text-orange-400" />
              {job?.number || 'Ticket'}
            </h3>
            <p className="text-xs text-portal-dim capitalize mt-0.5">{job?.status}</p>
          </div>
          <button type="button" onClick={onClose} className="p-2 min-h-[44px] min-w-[44px] text-portal-dim">
            <X size={18} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {job?.description && (
            <div className="rounded-xl border border-white/10 px-3 py-2 text-xs text-portal-muted whitespace-pre-wrap">
              {job.description}
            </div>
          )}
          {messages.map((m) => (
            <div
              key={m.id}
              className={`rounded-xl px-3 py-2 text-sm ${
                m.authorRole === 'subscriber'
                  ? 'bg-orange-500/15 border border-orange-400/25 ml-6'
                  : 'bg-white/[0.05] border border-white/10 mr-6'
              }`}
            >
              <div className="text-[11px] text-portal-dim mb-0.5">
                {m.authorName || m.authorRole} · {formatLocalDateTime(m.createdAt)}
              </div>
              <div className="text-portal-muted whitespace-pre-wrap">{m.body}</div>
            </div>
          ))}
          {!messages.length && (
            <p className="text-sm text-portal-dim">
              {closed ? 'No replies on this closed ticket.' : 'No replies yet — send a message below.'}
            </p>
          )}
        </div>
        {!closed && (
          <div className="p-4 border-t border-white/10 space-y-2">
            <textarea
              className="portal-field w-full px-3 py-2"
              rows={2}
              placeholder="Write a reply…"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            <input
              type="file"
              accept="image/*"
              className="text-xs text-portal-dim w-full"
              onChange={(e) => onFile(e.target.files?.[0] || null)}
            />
            {err && <p className="text-xs text-rose-300">{err}</p>}
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy || !body.trim()}
                className="portal-cta flex-1 rounded-xl py-2.5 min-h-[44px] text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
                onClick={() => void send()}
              >
                {busy ? <Loader2 size={16} className="animate-spin" /> : <ChevronRight size={16} />}
                Send
              </button>
              <button
                type="button"
                className="portal-btn-ghost rounded-xl px-3 py-2 min-h-[44px] text-xs"
                onClick={() =>
                  void portalFetch(`/public/portal/tickets/${jobId}/close`, { method: 'POST', body: '{}' }).then(
                    onClose
                  )
                }
              >
                Close ticket
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

export function PortalPlanCancelButton({
  pending,
  onCancelled,
}: {
  pending: any;
  onCancelled: () => void;
}) {
  const [busy, setBusy] = useState(false);
  if (!pending) return null;
  return (
    <button
      type="button"
      disabled={busy}
      className="mt-2 text-xs font-semibold text-rose-300 hover:text-rose-200"
      onClick={() => {
        setBusy(true);
        void portalFetch('/public/portal/plan-change/cancel', { method: 'POST', body: '{}' })
          .then(onCancelled)
          .catch(() => {})
          .finally(() => setBusy(false));
      }}
    >
      {busy ? 'Cancelling…' : 'Cancel this request'}
    </button>
  );
}

export function PortalExtrasStack({
  me,
  refreshKey: _refreshKey,
  onReloadMe,
}: {
  me: any;
  refreshKey?: number;
  onReloadMe?: () => void;
}) {
  void _refreshKey;
  // Activity, payment history and the statement now live in the tabbed Billing
  // container that ClientPortal renders directly under Change plan, and the
  // connection panel was folded into the header card — so none of the three
  // appear here any more.
  return (
    <>
      {/* Outage notices now render at the top of /portal. */}
      <PortalVisitsPanel openJobs={me?.openJobs} />
      <PortalRemindersPanel />
      <PortalContactPanel
        contact={me?.customer?.contact}
        email={me?.customer?.email}
        onUpdated={onReloadMe}
      />
      <PortalWifiPanel />
      <PortalDeviceHelperPanel />
      <PortalReferralPanel />
      <p className="text-[11px] text-portal-dim text-center flex items-center justify-center gap-1 py-1">
        <CheckCircle2 size={12} className="text-emerald-400" /> Self-service tools for your PANORTH account
      </p>
    </>
  );
}
