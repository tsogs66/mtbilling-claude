import { startTransition, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Users, WifiOff, Activity, Layers, Server, ReceiptText, Plus, Pencil, Trash2, KeyRound, Eye, EyeOff, MapPin, DownloadCloud, RefreshCw, Link2, ShieldOff, ShieldCheck, Loader2, ClipboardCheck, FileDown, FileUp, Send, Mail, MessageSquare, PieChart, ShieldAlert } from 'lucide-react';
import Layout from '../components/Layout';
import {
  StatusBadge, TabBar, ActionBar, DataTable, IconAction, Toast,
  Modal, ModalFooter, FormField, Card, InfoButton,
} from '../components/ui';
import { api, peso, currencySymbol } from '../api';
import LocationEditor, { DEFAULT_PIN } from '../components/LocationEditor';
import { useRouterDevice } from '../context/RouterContext';
import { TrafficPair, UsagePair } from '../lib/traffic';
import { copyTextOrPrompt } from '../lib/clipboard';
import { parseCsvObjects } from '../lib/csv';
import ReceiptPrintModal from '../components/ReceiptPrintModal';
import LiveTrafficDetailSheet from '../components/LiveTrafficDetailSheet';
import OpticalRxBadge from '../components/OpticalRxBadge';
import InlineOnuRebootButton from '../components/InlineOnuRebootButton';
import SubscriberInfoDrawer from '../components/SubscriberInfoDrawer';
import OpticalRxFilterBar from '../components/OpticalRxFilterBar';
import PollOltsControls from '../components/PollOltsControls';
import { freshestOpticalUpdatedAt, matchesOpticalRxFilter, type OpticalRxFilter } from '../lib/opticalHealth';
import { openReceiptForPrint } from '../lib/receiptPrint';
import UsageStats from './UsageStats';
import FairUseAlerts from './FairUseAlerts';

/** Server-side progress for a running expiry-protocol run. */
type RecheckJob = {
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

interface PUser {
  id: number;
  username: string;
  customer: string;
  account: string;
  profile: string;
  status: string;
  /** DB billing status before live MikroTik disable overwrite. */
  panelStatus?: string | null;
  subscriptionDue: string;
  price: number;
  email?: string | null;
  contact?: string | null;
  online?: boolean | number;
  sessionOnline?: boolean;
  mikrotikProfile?: string | null;
  nonpaymentSince?: string | null;
  expirationProfile?: string | null;
  downloadBps?: number;
  uploadBps?: number;
  /** Rolling last-24h byte usage (download / upload). */
  usage24hRx?: number;
  usage24hTx?: number;
  optical?: { rxDbm: number; rxHealth: string; source: 'olt' | 'tr069'; updatedAt?: string | null; stale?: boolean } | null;
}

const TABS = [
  { key: 'users', label: 'Users', icon: Users },
  { key: 'offline', label: 'Offline', icon: WifiOff },
  { key: 'active', label: 'Active Connections', icon: Activity },
  { key: 'profiles', label: 'Profiles', icon: Layers },
  { key: 'servers', label: 'Servers', icon: Server },
  { key: 'plans', label: 'Billing Plans', icon: ReceiptText },
  { key: 'usage', label: 'Usage', icon: PieChart },
  { key: 'fair-use', label: 'Fair Use', icon: ShieldAlert },
];

const PPPOE_TAB_KEYS = TABS.map((t) => t.key);

function userStatusLabel(u: PUser): string {
  const s = String(u.status || '').toLowerCase();
  if (u.sessionOnline || u.online === 1 || u.online === true) {
    if (s === 'expired' || s === 'non-payment') return s;
    return 'online';
  }
  if (s === 'disabled') return 'disabled';
  if (u.status === 'Active' || s === 'active') return 'offline';
  return u.status;
}

/** True when the account is disabled due to expiry / non-payment (not a manual-only disable). */
function isDisabledForNonPayment(u: PUser): boolean {
  const st = String(u.status || '').toLowerCase();
  const label = userStatusLabel(u);
  if (st !== 'disabled' && label !== 'disabled') return false;

  if (u.nonpaymentSince) return true;

  const panel = String(u.panelStatus || '').toLowerCase();
  if (panel === 'non-payment' || panel === 'nonpayment' || panel === 'expired') return true;

  const mt = String(u.mikrotikProfile || '').toLowerCase();
  const expire = String(u.expirationProfile || '').toLowerCase();
  if (/non[-_\s]?pay/.test(mt) || (expire && mt && mt === expire)) return true;

  const dueRaw = String(u.subscriptionDue || '').slice(0, 10);
  if (dueRaw) {
    const due = Date.parse(dueRaw);
    if (Number.isFinite(due) && due < Date.now()) return true;
  }
  return false;
}

function UserStatusCell({ u }: { u: PUser }) {
  const primary = userStatusLabel(u);
  const showNonPayment = isDisabledForNonPayment(u) && primary !== 'non-payment';
  return (
    <div className="flex flex-wrap items-center gap-1" title={showNonPayment ? 'Disabled after expiry / non-payment' : undefined}>
      <StatusBadge status={primary} />
      {showNonPayment && <StatusBadge status="non-payment" />}
    </div>
  );
}

/** MikroTik system profiles — hidden from Profiles / Billing Plans lists. */
function isSystemPppName(name: string | null | undefined): boolean {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return false;
  return n.includes('default') || /non[-_\s]?pay/.test(n);
}

const SYSTEM_EXPIRE_PROFILES = ['non-payments', 'default'];

export default function PPPoE({ service, title }: { service: 'pppoe' | 'ipoe'; title: string }) {
  const [urlParams, setUrlParams] = useSearchParams();
  const [tab, setTabState] = useState(() => {
    const initial = urlParams.get('tab') || '';
    return PPPOE_TAB_KEYS.includes(initial) ? initial : 'users';
  });
  const setTab = (next: string) => {
    setTabState(next);
    setUrlParams((prev) => {
      const p = new URLSearchParams(prev);
      if (next === 'users') p.delete('tab');
      else p.set('tab', next);
      return p;
    }, { replace: true });
  };
  const [currency, setCurrency] = useState('PHP');
  const [users, setUsers] = useState<PUser[]>([]);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [active, setActive] = useState<any[]>([]);
  const [servers, setServers] = useState<any[]>([]);
  const [plans, setPlans] = useState<any[]>([]);
  const urlSearch = urlParams.get('q') || '';
  const [search, setSearch] = useState(urlSearch);
  const [rxFilter, setRxFilter] = useState<OpticalRxFilter>('all');
  const [showAdd, setShowAdd] = useState(false);
  const [payFor, setPayFor] = useState<PUser | null>(null);
  const [resendFor, setResendFor] = useState<PUser | null>(null);
  const [resendBusy, setResendBusy] = useState(false);
  const [editFor, setEditFor] = useState<PUser | null>(null);
  const [toast, setToast] = useState('');
  const [fetching, setFetching] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [showBulkPlan, setShowBulkPlan] = useState(false);
  const [bulkPlan, setBulkPlan] = useState('');
  const [bulkPlanError, setBulkPlanError] = useState('');
  const [showBulkProfile, setShowBulkProfile] = useState(false);
  const [bulkMtProfile, setBulkMtProfile] = useState('');
  const [bulkProfileError, setBulkProfileError] = useState('');
  const [showBulkPay, setShowBulkPay] = useState(false);
  const [tabError, setTabError] = useState('');
  const [tabBusy, setTabBusy] = useState(false);
  const [profileEdit, setProfileEdit] = useState<any | null>(null);
  const [showProfileAdd, setShowProfileAdd] = useState(false);
  const [planEdit, setPlanEdit] = useState<any | null>(null);
  const [showPlanAdd, setShowPlanAdd] = useState(false);
  const [toggleFor, setToggleFor] = useState<PUser | null>(null);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [toggleResult, setToggleResult] = useState<{
    action: 'enabled' | 'disabled';
    username: string;
    customer?: string;
    detail: string;
  } | null>(null);
  const [recheckBusy, setRecheckBusy] = useState(false);
  const [recheckPreview, setRecheckPreview] = useState<{
    toExpire: any[];
    toDisable: any[];
    toRestore?: any[];
    graceHours: number;
    autodisableEnabled: boolean;
  } | null>(null);
  const [recheckResult, setRecheckResult] = useState<any | null>(null);
  const [recheckJob, setRecheckJob] = useState<RecheckJob | null>(null);
  const [activeTraffic, setActiveTraffic] = useState<{
    username: string;
    customer?: string;
    downloadBps: number;
    uploadBps: number;
  } | null>(null);
  const [infoSubscriberId, setInfoSubscriberId] = useState<number | null>(null);
  const { current } = useRouterDevice();

  const routerQ = current?.id ? `&routerId=${current.id}` : '';
  const routerParams = current?.id ? { routerId: current.id } : {};

  const loadUsers = (opts?: { silent?: boolean; traffic?: boolean }) => {
    // Users tab shows 24h usage (from DB), not live traffic. traffic=true is opt-in only.
    const includeTraffic = opts?.traffic === true;
    const q = `/pppoe/users?service=${service}${routerQ}&traffic=${includeTraffic ? 1 : 0}`;
    return api
      .get(q, { timeout: includeTraffic ? 25000 : 15000 })
      .then((r) => {
        const next = Array.isArray(r.data) ? r.data : [];
        const apply = () => {
          if (!opts?.silent) {
            setUsers(next);
            return;
          }
          // Silent polls: merge into existing rows; keep previous refs when nothing meaningful changed
          // so the table doesn't re-render every few seconds.
          setUsers((prev) => {
            if (!prev.length) return next;
            const nextById = new Map(next.map((u: PUser) => [u.id, u]));
            let changed = prev.length !== next.length;
            const merged = prev.map((old) => {
              const u = nextById.get(old.id);
              if (!u) {
                changed = true;
                return old;
              }
              nextById.delete(old.id);
              const same =
                old.username === u.username &&
                old.customer === u.customer &&
                old.account === u.account &&
                old.profile === u.profile &&
                old.mikrotikProfile === u.mikrotikProfile &&
                old.status === u.status &&
                old.subscriptionDue === u.subscriptionDue &&
                !!old.sessionOnline === !!u.sessionOnline &&
                Number(old.usage24hRx || 0) === Number(u.usage24hRx || 0) &&
                Number(old.usage24hTx || 0) === Number(u.usage24hTx || 0) &&
                (old.optical?.rxDbm ?? null) === (u.optical?.rxDbm ?? null) &&
                String(old.optical?.rxHealth || '') === String(u.optical?.rxHealth || '') &&
                String(old.optical?.source || '') === String(u.optical?.source || '') &&
                String(old.optical?.updatedAt || '') === String(u.optical?.updatedAt || '') &&
                !!old.optical?.stale === !!u.optical?.stale &&
                (!includeTraffic ||
                  (Number(old.downloadBps || 0) === Number(u.downloadBps || 0) &&
                    Number(old.uploadBps || 0) === Number(u.uploadBps || 0)));
              if (same) return old;
              changed = true;
              return {
                ...u,
                downloadBps: includeTraffic ? u.downloadBps : old.downloadBps,
                uploadBps: includeTraffic ? u.uploadBps : old.uploadBps,
              };
            });
            if (nextById.size) {
              changed = true;
              for (const u of nextById.values()) merged.push(u);
            }
            return changed ? merged : prev;
          });
        };
        if (opts?.silent) startTransition(apply);
        else apply();
      })
      .catch(() => {
        if (!opts?.silent) setUsers([]);
      });
  };

  const loadProfiles = () =>
    api
      .get('/pppoe/profiles', { params: routerParams })
      .then((r) => {
        const list = Array.isArray(r.data) ? r.data : r.data.profiles || [];
        // Never show billing plans on the Profiles tab (panel references only).
        setProfiles(
          (Array.isArray(list) ? list : []).filter((p: any) => String(p?.type || '') !== 'plan')
        );
      })
      .catch(() => setProfiles([]));

  const loadActive = (opts?: { silent?: boolean; traffic?: boolean }) => {
    if (!opts?.silent) {
      setTabBusy(true);
      setTabError('');
    }
    const includeTraffic = opts?.traffic ?? !opts?.silent;
    return api
      .get('/pppoe/active', {
        params: {
          service,
          ...routerParams,
          traffic: includeTraffic ? 1 : 0,
          // Silent live polls use fast counter-delta path (no 1s sleep on router).
          fast: opts?.silent ? 1 : 0,
        },
      })
      .then((r) => {
        const next: any[] = r.data.sessions || (Array.isArray(r.data) ? r.data : []);
        const apply = () => {
          if (!opts?.silent) {
            setActive(next);
            return;
          }
          setActive((prev) => {
            if (!prev.length) return next;
            const nextByName = new Map<string, any>(
              next.map((s: any) => [String(s.username || '').toLowerCase(), s])
            );
            let changed = prev.length !== next.length;
            const merged = prev.map((old: any) => {
              const key = String(old.username || '').toLowerCase();
              const s = nextByName.get(key);
              if (!s) {
                changed = true;
                return old;
              }
              nextByName.delete(key);
              const nextDl = includeTraffic && Object.prototype.hasOwnProperty.call(s, 'downloadBps')
                ? Number(s.downloadBps) || 0
                : old.downloadBps;
              const nextUl = includeTraffic && Object.prototype.hasOwnProperty.call(s, 'uploadBps')
                ? Number(s.uploadBps) || 0
                : old.uploadBps;
              const same =
                String(old.username) === String(s.username) &&
                String(old.customer || '') === String(s.customer || '') &&
                String(old.profile || '') === String(s.profile || '') &&
                String(old.address || '') === String(s.address || '') &&
                String(old.uptime || '') === String(s.uptime || '') &&
                String(old.caller || '') === String(s.caller || '') &&
                Number(old.downloadBps || 0) === Number(nextDl || 0) &&
                Number(old.uploadBps || 0) === Number(nextUl || 0) &&
                (old.optical?.rxDbm ?? null) === (s.optical?.rxDbm ?? null) &&
                String(old.optical?.updatedAt || '') === String(s.optical?.updatedAt || '') &&
                !!old.optical?.stale === !!s.optical?.stale;
              if (same) return old;
              changed = true;
              return {
                ...s,
                downloadBps: nextDl,
                uploadBps: nextUl,
              };
            });
            if (nextByName.size) {
              changed = true;
              for (const s of nextByName.values()) merged.push(s);
            }
            return changed ? merged : prev;
          });
        };
        apply();
        if (r.data.error) setTabError(r.data.error);
      })
      .catch((e) => {
        if (!opts?.silent) {
          setActive([]);
          setTabError(e?.response?.data?.error || 'Could not load active sessions');
        }
      })
      .finally(() => {
        if (!opts?.silent) setTabBusy(false);
      });
  };

  const loadServers = () => {
    setTabBusy(true);
    setTabError('');
    return api
      .get('/pppoe/servers', { params: routerParams })
      .then((r) => {
        setServers(r.data.servers || (Array.isArray(r.data) ? r.data : []));
        if (r.data.error) setTabError(r.data.error);
      })
      .catch((e) => {
        setServers([]);
        setTabError(e?.response?.data?.error || 'Could not load PPPoE servers');
      })
      .finally(() => setTabBusy(false));
  };

  const loadPlans = () =>
    api
      .get('/billing-plans')
      .then((r) => {
        const list = Array.isArray(r.data) ? r.data : [];
        setPlans(list);
        // Drop any billing-plan names that might still be sitting in profiles state.
        const planNames = new Set(list.map((p: any) => String(p?.name || '').trim()).filter(Boolean));
        setProfiles((prev) =>
          prev.filter(
            (p) => String(p?.type || '') !== 'plan' && !planNames.has(String(p?.name || '').trim())
          )
        );
      })
      .catch(() => setPlans([]));

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 6000);
  };

  const fetchFromMikrotik = async () => {
    if (!current) {
      showToast('Select a router in the top bar first.');
      return;
    }
    setFetching(true);
    try {
      const r = await api.post(`/pppoe/fetch-mikrotik?routerId=${current.id}`);
      showToast(`Fetched from ${r.data.router}: ${r.data.profilesImported} profiles, ${r.data.fetched} secrets (${r.data.created} new, ${r.data.updated} updated), ${r.data.active ?? 0} active.`);
      loadUsers();
      loadProfiles();
      loadPlans();
      if (tab === 'active') loadActive();
      if (tab === 'servers') loadServers();
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Fetch from MikroTik failed.');
    } finally {
      setFetching(false);
    }
  };

  const exportCsv = async () => {
    try {
      const r = await api.get(`/pppoe/users/export.csv?service=${service}${routerQ}`, { responseType: 'blob' });
      const url = URL.createObjectURL(r.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${service}-users-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      showToast('Export failed.');
    }
  };

  const importFileRef = useRef<HTMLInputElement>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importResult, setImportResult] = useState<{ created: number; failed: { row: number; username: string; error: string }[] } | null>(null);

  const openImportPicker = () => importFileRef.current?.click();

  const importCsvFile = async (file: File) => {
    if (!current) {
      showToast('Select a router in the top bar first — imported users are provisioned on it.');
      return;
    }
    setImportBusy(true);
    setImportResult(null);
    try {
      const text = await file.text();
      const parsed = parseCsvObjects(text);
      if (!parsed.length) {
        showToast('CSV has no data rows.');
        return;
      }
      const rows = parsed.map((r) => ({
        username: r.username,
        password: r.password || r.pass || '',
        customer_name: r.customer_name || r.customer || r.username,
        profile: r.profile,
        status: r.status || 'Active',
        subscription_due: r.subscription_due || r.subscriptionDue || '',
        price: r.price ? Number(r.price) : undefined,
        address: r.address || '',
        email: r.email || '',
        contact: r.contact || '',
        routerId: current.id,
        service,
      }));
      const r = await api.post('/pppoe/users/import-batch', { users: rows });
      setImportResult(r.data);
      if (r.data.created > 0) {
        showToast(`Imported ${r.data.created} user(s)${r.data.failed?.length ? `, ${r.data.failed.length} failed` : ''}.`);
        loadUsers();
      } else if (!r.data.failed?.length) {
        showToast('Nothing imported.');
      }
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Import failed.');
    } finally {
      setImportBusy(false);
    }
  };

  const openBillingRecheck = async () => {
    setRecheckBusy(true);
    setRecheckResult(null);
    try {
      const r = await api.get('/pppoe/billing-recheck', { params: { service }, timeout: 60000 });
      setRecheckPreview(r.data);
      const hasWork =
        !!(r.data.toExpire?.length || r.data.toDisable?.length || r.data.toRestore?.length);
      if (!hasWork) {
        showToast('No overdue, past-grace, or restore actions found.');
        setRecheckPreview(null);
      }
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Recheck failed.');
    } finally {
      setRecheckBusy(false);
    }
  };

  /**
   * The run happens server-side as a background job — one account can cost a
   * router round-trip, so a big batch used to outlive both the browser's own
   * timeout and Cloudflare's, leaving this button spinning with nothing to show
   * for it. Start the job, then poll it so the operator sees real progress.
   */
  const confirmBillingRecheck = async () => {
    setRecheckBusy(true);
    setRecheckJob(null);
    try {
      const start = await api.post('/pppoe/billing-recheck', { service });
      setRecheckJob(start.data?.job || null);

      const poll = async (): Promise<void> => {
        const r = await api.get('/pppoe/billing-recheck/job');
        const job: RecheckJob | null = r.data?.job || null;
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
        loadUsers();
      };
      await poll();
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Could not apply expiry protocols.');
      setRecheckBusy(false);
      loadUsers();
    }
  };

  const toggleEnabled = async () => {
    if (!toggleFor) return;
    const u = toggleFor;
    const disabling = u.status !== 'disabled';
    setToggleBusy(true);
    try {
      const r = await api.post(`/pppoe/users/${u.id}/toggle-enabled`);
      const action = (r.data.action || (r.data.status === 'disabled' ? 'disabled' : 'enabled')) as 'enabled' | 'disabled';
      setToggleFor(null);
      setToggleResult({
        action,
        username: u.username,
        customer: u.customer,
        detail: r.data.routerSynced
          ? disabling
            ? 'PPP secret disabled on MikroTik and any active session was disconnected. The user cannot dial in until enabled again.'
            : 'PPP secret enabled on MikroTik. The user can connect with their credentials again.'
          : `Recorded in the panel, but the router didn't confirm the change${r.data.routerError ? ` (${r.data.routerError})` : ''}. It will be applied automatically once the router is reachable again.`,
      });
      loadUsers();
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Toggle failed.');
    } finally {
      setToggleBusy(false);
    }
  };

  const resolvePayUrl = (data: { url?: string; path?: string; token?: string }) => {
    if (typeof data.url === 'string' && /^https?:\/\//i.test(data.url)) return data.url;
    const path = data.path || (data.token ? `/pay/${data.token}` : '');
    if (!path) return '';
    return `${window.location.origin}${path.startsWith('/') ? path : `/${path}`}`;
  };

  /** Open resend dialog — only expired / due within 10 days (enforced by API). */
  const openResendPayLink = (u: PUser) => {
    setResendFor(u);
  };

  const resendPayLink = async (channels: Array<'email' | 'sms'> | 'copy') => {
    if (!resendFor) return;
    setResendBusy(true);
    try {
      const r = await api.post(`/payment-links/for-user/${resendFor.id}`, {
        fallbackOrigin: window.location.origin,
        withinDays: 10,
        channels: channels === 'copy' ? [] : channels,
      });
      const full = resolvePayUrl(r.data);
      if (r.data.warning) showToast(r.data.warning);
      if (channels === 'copy') {
        if (!full || full.endsWith('/pay/') || full.endsWith('/undefined')) {
          showToast('Pay link was created but URL is empty.');
          return;
        }
        const ok = await copyTextOrPrompt(full, `Pay link for ${resendFor.username} — copy:`);
        showToast(ok ? `Pay link copied for ${resendFor.username}` : 'Pay link ready — copy from the dialog');
      } else {
        const sent = Array.isArray(r.data.notified) ? r.data.notified : [];
        showToast(
          sent.length
            ? `Payment link sent to ${resendFor.username} via ${sent.join(' + ')}`
            : `Link created for ${resendFor.username} (no email/SMS contact configured)`
        );
      }
      setResendFor(null);
    } catch (e: any) {
      showToast(e?.response?.data?.error || e?.response?.data?.message || 'Could not resend pay link');
    } finally {
      setResendBusy(false);
    }
  };

  useEffect(() => {
    api.get('/settings/app').then((r) => setCurrency(r.data?.currency || 'PHP')).catch(() => undefined);
  }, []);

  // Stable icon reference for the whole currency (regenerating per-row would remount it every render).
  const CurrencyPayIcon = useMemo(() => {
    const symbol = currencySymbol(currency);
    return function CurrencyPayIconInner({ size = 16 }: { size?: number }) {
      return (
        <span style={{ fontSize: size * 0.85, lineHeight: 1 }} className="font-bold" aria-hidden>
          {symbol}
        </span>
      );
    };
  }, [currency]);

  useEffect(() => {
    // Drop previous router’s rows immediately so the UI never mixes devices.
    setUsers([]);
    setActive([]);
    setServers([]);
    setProfiles([]);
    if (tab !== 'usage' && tab !== 'fair-use') setTab('users');
    setSearch(urlSearch);
    setSelected(new Set());
    setTabError('');
    loadUsers();
    loadProfiles();
    loadPlans();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [service, current?.id]);

  useEffect(() => {
    if (tab === 'active') loadActive();
    if (tab === 'servers') loadServers();
    if (tab === 'profiles') loadProfiles();
    if (tab === 'plans') {
      loadPlans();
      loadProfiles();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, current?.id]);

  // Live status on Users / Offline; live traffic only on Active Connections.
  // Pause completely when the browser tab is hidden. Busy flags use refs so the
  // poll loop isn't torn down/restarted on every toggle (that was causing bursts).
  const usersPollInFlight = useRef(false);
  const pausePollRef = useRef(false);
  pausePollRef.current = !!(toggleBusy || bulkBusy || fetching || toggleFor);

  useEffect(() => {
    if (!current?.id) return;
    if (tab !== 'users' && tab !== 'offline' && tab !== 'active') return;

    let cancelled = false;
    let timer: number | null = null;
    // Active needs frequent rates; Users/Offline only need occasional status.
    // On RPi/thin PC, /api/health poll hints stretch these to keep Cloudflare alive.
    const pollMsRef = { current: tab === 'active' ? 2000 : 12_000 };
    void import('../lib/appliance').then(async ({ pollHints, refreshApplianceHints }) => {
      await refreshApplianceHints();
      const h = pollHints();
      pollMsRef.current = tab === 'active' ? h.pppoeActive : h.pppoeUsers;
    });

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
      if (cancelled) return;
      if (document.visibilityState !== 'visible') return;
      const POLL_MS = pollMsRef.current;
      if (pausePollRef.current) {
        schedule(POLL_MS);
        return;
      }
      if (usersPollInFlight.current) {
        schedule(Math.min(1000, POLL_MS));
        return;
      }
      usersPollInFlight.current = true;
      const started = Date.now();
      try {
        if (tab === 'active') {
          await loadActive({ silent: true, traffic: true });
        } else {
          await loadUsers({ silent: true, traffic: false });
        }
      } finally {
        usersPollInFlight.current = false;
        if (!cancelled && document.visibilityState === 'visible') {
          const wait = Math.max(400, pollMsRef.current - (Date.now() - started));
          schedule(wait);
        }
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void tick();
      } else {
        clearTimer();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    // First silent poll after a short delay so the initial load isn't doubled.
    schedule(tab === 'active' ? 2000 : 4000);

    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, current?.id, service]);

  const searchLower = search.toLowerCase();
  const filtered = useMemo(
    () =>
      users.filter(
        (u) =>
          u.username.toLowerCase().includes(searchLower) ||
          (u.customer || '').toLowerCase().includes(searchLower) ||
          (u.account || '').includes(search)
      ),
    [users, search, searchLower]
  );
  const offline = useMemo(
    () =>
      filtered.filter(
        (u) => !(u.sessionOnline || u.online === 1 || u.online === true) || u.status === 'disabled'
      ),
    [filtered]
  );
  const searchedUsers = tab === 'offline' ? offline : filtered;
  const listUsers = useMemo(
    () => searchedUsers.filter((u) => matchesOpticalRxFilter(u.optical, rxFilter)),
    [searchedUsers, rxFilter]
  );
  const opticalCacheUpdatedAt = useMemo(() => freshestOpticalUpdatedAt(users), [users]);
  const allSelected = listUsers.length > 0 && listUsers.every((u) => selected.has(u.id));
  const someSelected = listUsers.some((u) => selected.has(u.id));

  const toggleSelect = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelected((prev) => {
        const next = new Set(prev);
        listUsers.forEach((u) => next.delete(u.id));
        return next;
      });
    } else {
      setSelected((prev) => {
        const next = new Set(prev);
        listUsers.forEach((u) => next.add(u.id));
        return next;
      });
    }
  };

  const bulkDisable = async () => {
    const ids = [...selected];
    if (!ids.length) return;
    if (!confirm(`Disable ${ids.length} selected user(s)?`)) return;
    setBulkBusy(true);
    try {
      const r = await api.post('/pppoe/users/bulk-disable', { ids });
      showToast(`Disabled ${r.data.count} user(s).`);
      setSelected(new Set());
      loadUsers();
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Bulk disable failed.');
    } finally {
      setBulkBusy(false);
    }
  };

  const selectedUsers = useMemo(
    () => users.filter((u) => selected.has(u.id)),
    [users, selected]
  );

  const openBulkPayment = () => {
    if (!selectedUsers.length) return;
    // Single selection: reuse the full per-user payment modal (receipt print, contact edit).
    if (selectedUsers.length === 1) {
      setPayFor(selectedUsers[0]);
      return;
    }
    setShowBulkPay(true);
  };

  const openBulkChangePlan = () => {
    if (!selected.size) return;
    const opts = plans.filter((p) => !isSystemPppName(p.name));
    setBulkPlan(opts[0]?.name || '');
    setBulkPlanError('');
    setShowBulkPlan(true);
  };

  const confirmBulkChangePlan = async () => {
    const ids = [...selected];
    if (!ids.length) return;
    if (!bulkPlan) {
      setBulkPlanError('Select a billing plan');
      return;
    }
    setBulkBusy(true);
    setBulkPlanError('');
    try {
      const r = await api.post('/pppoe/users/bulk-change-plan', { ids, plan: bulkPlan });
      const failed = Array.isArray(r.data.failed) ? r.data.failed.length : 0;
      showToast(
        `Plan → ${r.data.plan}: ${r.data.updated} updated` +
          (r.data.bounced ? `, ${r.data.bounced} session refresh (2s)` : '') +
          (failed ? `, ${failed} failed` : '')
      );
      setShowBulkPlan(false);
      setSelected(new Set());
      loadUsers();
    } catch (e: any) {
      setBulkPlanError(e?.response?.data?.error || 'Bulk plan change failed.');
    } finally {
      setBulkBusy(false);
    }
  };

  const openBulkChangeProfile = () => {
    if (!selected.size) return;
    const opts = [
      ...SYSTEM_EXPIRE_PROFILES,
      ...profiles.map((p) => String(p.name)).filter((n) => n && !isSystemPppName(n)),
    ];
    const unique = [...new Set(opts)];
    setBulkMtProfile(unique[0] || '');
    setBulkProfileError('');
    if (!profiles.length) loadProfiles();
    setShowBulkProfile(true);
  };

  const confirmBulkChangeProfile = async () => {
    const ids = [...selected];
    if (!ids.length) return;
    if (!bulkMtProfile) {
      setBulkProfileError('Select a MikroTik PPP profile');
      return;
    }
    setBulkBusy(true);
    setBulkProfileError('');
    try {
      const r = await api.post('/pppoe/users/bulk-change-profile', { ids, profile: bulkMtProfile });
      const failed = Array.isArray(r.data.failed) ? r.data.failed.length : 0;
      showToast(
        `MT profile → ${r.data.profile}: ${r.data.updated} updated` +
          (r.data.bounced ? `, ${r.data.bounced} session refresh (2s)` : '') +
          (failed ? `, ${failed} failed` : '')
      );
      setShowBulkProfile(false);
      setSelected(new Set());
      loadUsers();
    } catch (e: any) {
      setBulkProfileError(e?.response?.data?.error || 'Bulk profile change failed.');
    } finally {
      setBulkBusy(false);
    }
  };

  const bulkDelete = async () => {
    const ids = [...selected];
    if (!ids.length) return;
    if (!confirm(`Permanently delete ${ids.length} selected user(s)? This cannot be undone.`)) return;
    setBulkBusy(true);
    try {
      const r = await api.post('/pppoe/users/bulk-delete', { ids });
      showToast(`Deleted ${r.data.count} user(s).`);
      setSelected(new Set());
      loadUsers();
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Bulk delete failed.');
    } finally {
      setBulkBusy(false);
    }
  };

  const remove = async (id: number) => {
    if (!confirm('Delete this user?')) return;
    await api.delete(`/pppoe/users/${id}`);
    loadUsers();
  };

  const userTableColumns = useMemo(
    () => [
      {
        key: 'sel',
        label: (
          <input
            type="checkbox"
            className="w-4 h-4 accent-brand-500 rounded"
            checked={allSelected}
            ref={(el) => {
              if (el) el.indeterminate = someSelected && !allSelected;
            }}
            onChange={toggleSelectAll}
            aria-label="Select all users"
          />
        ),
        className: 'w-10',
        sortable: false,
      },
      { key: 'user', label: 'Username / Customer' },
      { key: 'optical', label: 'Optical RX' },
      { key: 'account', label: 'Account #' },
      { key: 'plan', label: 'Plan' },
      { key: 'mtProfile', label: 'Profile' },
      { key: 'status', label: 'Status' },
      {
        key: 'usage',
        label: (
          <span title="Rolling usage over the last 24 hours">
            Usage 24h <span className="text-emerald-600">↓</span>/<span className="text-sky-600">↑</span>
          </span>
        ),
      },
      { key: 'due', label: 'Subscription Due' },
      { key: 'actions', label: 'Actions', align: 'right' as const, sortable: false },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allSelected, someSelected]
  );

  const userTableRows = useMemo(
    () =>
      listUsers.map((u) => ({
        key: u.id,
        sortValues: {
          user: u.username,
          account: u.account,
          plan: u.profile,
          mtProfile: u.mikrotikProfile || '',
          status: isDisabledForNonPayment(u)
            ? `${userStatusLabel(u)} non-payment`
            : userStatusLabel(u),
          optical: u.optical?.rxDbm ?? null,
          usage: (Number(u.usage24hRx) || 0) + (Number(u.usage24hTx) || 0),
          due: u.subscriptionDue,
        },
        cells: [
          <input
            key="cb"
            type="checkbox"
            className="w-4 h-4 accent-brand-500 rounded"
            checked={selected.has(u.id)}
            onChange={() => toggleSelect(u.id)}
            aria-label={`Select ${u.username}`}
          />,
          <div key="u">
            <button
              type="button"
              className="font-semibold text-brand-700 hover:underline text-left"
              title="Open subscriber details"
              onClick={() => setInfoSubscriberId(u.id)}
            >
              {u.username}
            </button>
            <div className="text-xs text-slate-400">{u.customer}</div>
          </div>,
          <OpticalRxBadge key="rx" optical={u.optical} />,
          <span key="acc" className="text-slate-500">{u.account}</span>,
          <span key="plan" className="text-slate-600 font-medium" title="Billing plan (from comment / panel)">
            {u.profile || '—'}
          </span>,
          <span key="mtp" className="font-mono text-xs text-slate-700" title="MikroTik /ppp/secret profile">
            {u.mikrotikProfile || '—'}
          </span>,
          <UserStatusCell key="st" u={u} />,
          <UsagePair key="us" rxBytes={u.usage24hRx} txBytes={u.usage24hTx} />,
          <span key="due" className="text-slate-500">{u.subscriptionDue}</span>,
          <div key="a" className="flex items-center justify-end gap-1">
            <IconAction icon={Eye} title="Subscriber details" tone="brand" onClick={() => setInfoSubscriberId(u.id)} />
            <InlineOnuRebootButton subscriberId={u.id} subscriberName={u.customer || u.username} compact />
            <IconAction icon={Send} title="Resend pay link" tone="sky" onClick={() => openResendPayLink(u)} />
            <IconAction icon={CurrencyPayIcon} title="Process Payment" tone="emerald" onClick={() => setPayFor(u)} />
            <IconAction icon={Pencil} title="Edit user" tone="sky" onClick={() => setEditFor(u)} />
            <IconAction
              icon={KeyRound}
              title={u.status === 'disabled' ? 'Enable in MikroTik' : 'Disable in MikroTik'}
              tone={u.status === 'disabled' ? 'emerald' : 'rose'}
              onClick={() => setToggleFor(u)}
            />
            <IconAction icon={Trash2} title="Delete" tone="rose" onClick={() => remove(u.id)} />
          </div>,
        ],
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [listUsers, selected]
  );

  const usersByName = useMemo(() => {
    const map = new Map<string, PUser>();
    for (const u of users) map.set(String(u.username || '').toLowerCase(), u);
    return map;
  }, [users]);

  const activeTableColumns = useMemo(
    () => [
      { key: 'user', label: 'Username' },
      { key: 'optical', label: 'Optical RX' },
      { key: 'customer', label: 'Customer' },
      { key: 'profile', label: 'Profile' },
      { key: 'addr', label: 'Address' },
      {
        key: 'traffic',
        label: (
          <span>
            Traffic <span className="text-emerald-600">↓</span>/<span className="text-sky-600">↑</span>
          </span>
        ),
      },
      { key: 'uptime', label: 'Uptime' },
      { key: 'caller', label: 'Caller ID (MAC)' },
      { key: 'actions', label: 'Actions', align: 'right' as const, sortable: false },
    ],
    []
  );

  const activeSearch = search.trim().toLowerCase();
  const activeTableRows = useMemo(
    () =>
      active
        .filter((a) => {
          if (!activeSearch) return true;
          return (
            String(a.username || '').toLowerCase().includes(activeSearch) ||
            String(a.customer || '').toLowerCase().includes(activeSearch) ||
            String(a.address || '').toLowerCase().includes(activeSearch) ||
            String(a.caller || '').toLowerCase().includes(activeSearch) ||
            String(a.profile || '').toLowerCase().includes(activeSearch)
          );
        })
        .map((a, i) => {
          const down = Number(a.downloadBps) || 0;
          const up = Number(a.uploadBps) || 0;
          const isTrafficOpen = activeTraffic?.username === a.username;
          const matched = usersByName.get(String(a.username || '').toLowerCase());
          const subscriberId = Number(a.subscriberId || a.id || matched?.id || 0) || null;
          return {
            key: String(a.username || a.address || i),
            sortValues: {
              user: a.username,
              customer: a.customer,
              profile: a.profile,
              optical: a.optical?.rxDbm ?? matched?.optical?.rxDbm ?? null,
              addr: a.address,
              traffic: down + up,
              uptime: a.uptime,
              caller: a.caller,
            },
            cells: [
              <button
                type="button"
                key="u"
                className={`usage-user-btn text-left w-full ${isTrafficOpen ? 'is-selected' : ''}`}
                onClick={() =>
                  setActiveTraffic({
                    username: a.username,
                    customer: a.customer,
                    downloadBps: down,
                    uploadBps: up,
                  })
                }
              >
                <span className="usage-user-name font-semibold text-slate-800">{a.username}</span>
              </button>,
              <OpticalRxBadge key="rx" optical={a.optical || matched?.optical} />,
              subscriberId ? (
                <button
                  type="button"
                  key="cust"
                  className="text-left text-brand-700 hover:underline"
                  title="Open subscriber details"
                  onClick={() => setInfoSubscriberId(subscriberId)}
                >
                  {a.customer}
                </button>
              ) : (
                a.customer
              ),
              <span key="p" className="font-mono text-xs text-slate-700" title="MikroTik /ppp/secret profile">
                {a.profile || '—'}
              </span>,
              <span key="addr" className="font-mono text-xs">{a.address}</span>,
              <TrafficPair key="tr" downloadBps={down} uploadBps={up} />,
              a.uptime,
              <span key="c" className="font-mono text-sm text-sky-700">{a.caller}</span>,
              <div key="a" className="flex items-center justify-end gap-1">
                <IconAction
                  icon={Eye}
                  title={subscriberId ? 'Subscriber details' : 'No billing record for this session'}
                  tone="brand"
                  onClick={() => {
                    if (subscriberId) setInfoSubscriberId(subscriberId);
                  }}
                />
                {subscriberId ? (
                  <InlineOnuRebootButton
                    subscriberId={subscriberId}
                    subscriberName={a.customer || a.username}
                    compact
                  />
                ) : null}
              </div>,
            ],
          };
        }),
    [active, activeSearch, activeTraffic?.username, usersByName]
  );

  const deleteProfile = async (p: any) => {
    if (!confirm(`Delete profile "${p.name}"?`)) return;
    try {
      await api.delete(`/pppoe/profiles/${p.id}`, { params: routerParams });
      showToast(`Profile ${p.name} deleted.`);
      loadProfiles();
      loadPlans();
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Delete failed.');
    }
  };

  const deletePlan = async (p: any) => {
    if (!confirm(`Delete billing plan "${p.name}"?`)) return;
    try {
      await api.delete(`/billing-plans/${p.id}`);
      showToast(`Plan ${p.name} deleted.`);
      loadPlans();
      loadProfiles();
    } catch (e: any) {
      showToast(e?.response?.data?.error || 'Delete failed.');
    }
  };

  return (
    <Layout title={title}>
      <Card noPadding interactive className="overflow-hidden">
        <TabBar tabs={TABS} active={tab} onChange={setTab} className="px-2" />

        {tab === 'usage' && (
          <div className="p-4">
            <UsageStats embedded />
          </div>
        )}

        {tab === 'fair-use' && (
          <div className="p-4">
            <FairUseAlerts embedded />
          </div>
        )}

        {(tab === 'users' || tab === 'offline') && (
          <>
            <ActionBar
              meta={
                <>
                  Total Users <span className="font-semibold text-slate-800">{tab === 'offline' ? offline.length : users.length}</span>
                  {current ? <span className="text-xs text-slate-400"> · Router: {current.name}</span> : null}
                  {someSelected ? (
                    <span className="hidden md:inline text-brand-600 font-medium"> · {selected.size} selected</span>
                  ) : null}
                  <InfoButton title="PPPoE users" helpTopic="pppoe" label="About PPPoE users">
                    <p>Secrets, plans, and payments live here. Fetch from MikroTik pulls live secrets from the selected router.</p>
                  </InfoButton>
                </>
              }
              search={{
                value: search,
                onChange: setSearch,
                placeholder: `Search ${service.toUpperCase()} user…`,
              }}
              primary={{
                key: 'add',
                label: 'Add New User',
                shortLabel: 'Add',
                icon: Plus,
                onClick: () => setShowAdd(true),
              }}
              actions={[
                { key: 'refresh', label: 'Refresh', icon: RefreshCw, onClick: () => loadUsers(), title: 'Refresh users' },
                {
                  key: 'recheck',
                  label: 'Recheck expiry',
                  icon: ClipboardCheck,
                  onClick: openBillingRecheck,
                  disabled: recheckBusy,
                  loading: recheckBusy,
                  loadingLabel: 'Checking…',
                  title: 'Recheck overdue and past-grace accounts',
                  tone: 'amber',
                },
                {
                  key: 'fetch',
                  label: 'Fetch from MikroTik',
                  icon: DownloadCloud,
                  onClick: fetchFromMikrotik,
                  disabled: fetching,
                  loading: fetching,
                  loadingLabel: 'Fetching…',
                  title: 'Read /ppp/secret from the selected router',
                },
                { key: 'export', label: 'Export CSV', icon: FileDown, onClick: exportCsv, title: 'Export current users to CSV' },
                {
                  key: 'import',
                  label: 'Import CSV',
                  icon: FileUp,
                  onClick: openImportPicker,
                  disabled: importBusy,
                  loading: importBusy,
                  loadingLabel: 'Importing…',
                  title: 'Bulk-create users from a CSV file (needs username, password, profile columns)',
                },
              ]}
              bulk={
                someSelected
                  ? {
                      count: selected.size,
                      onClear: () => setSelected(new Set()),
                      actions: [
                        {
                          key: 'pay',
                          label: selectedUsers.length === 1 ? 'Process payment' : `Process payment (${selectedUsers.length})`,
                          icon: CurrencyPayIcon,
                          onClick: openBulkPayment,
                          disabled: bulkBusy,
                          title:
                            selectedUsers.length === 1
                              ? 'Process payment for the selected client'
                              : `Process payment for ${selectedUsers.length} selected clients`,
                          tone: 'emerald',
                        },
                        {
                          key: 'plan',
                          label: 'Change plan',
                          icon: ReceiptText,
                          onClick: openBulkChangePlan,
                          disabled: bulkBusy,
                          tone: 'sky',
                        },
                        {
                          key: 'profile',
                          label: 'Change profile',
                          icon: Layers,
                          onClick: openBulkChangeProfile,
                          disabled: bulkBusy,
                          tone: 'indigo',
                        },
                        {
                          key: 'disable',
                          label: 'Disable selected',
                          icon: KeyRound,
                          onClick: bulkDisable,
                          disabled: bulkBusy,
                          tone: 'amber',
                        },
                        {
                          key: 'delete',
                          label: 'Delete selected',
                          icon: Trash2,
                          onClick: bulkDelete,
                          disabled: bulkBusy,
                          destructive: true,
                        },
                      ],
                    }
                  : undefined
              }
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
              sheetTitle="User actions"
            />

            <div className="px-3 md:px-4 pt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <OpticalRxFilterBar value={rxFilter} onChange={setRxFilter} />
              <PollOltsControls
                cacheUpdatedAt={opticalCacheUpdatedAt}
                onPolled={() => loadUsers()}
                onMessage={showToast}
              />
            </div>

            <div className="p-4 pt-3">
              <div className="md:hidden space-y-2">
                {listUsers.length === 0 ? (
                  <p className="text-center text-slate-400 py-10 text-sm">No users found.</p>
                ) : (
                  listUsers.map((u) => (
                    <div key={u.id} className="rounded-xl border border-slate-100 bg-white px-3 py-2.5">
                      <div className="flex items-start gap-2 min-w-0">
                        <input
                          type="checkbox"
                          className="w-4 h-4 mt-1 accent-brand-500 rounded shrink-0"
                          checked={selected.has(u.id)}
                          onChange={() => toggleSelect(u.id)}
                          aria-label={`Select ${u.username}`}
                        />
                        <div className="min-w-0 flex-1">
                          <button
                            type="button"
                            className="font-semibold text-brand-700 hover:underline text-left truncate max-w-full"
                            title="Open subscriber details"
                            onClick={() => setInfoSubscriberId(u.id)}
                          >
                            {u.username}
                          </button>
                          <div className="text-xs text-slate-400 truncate">{u.customer || '—'}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <UserStatusCell u={u} />
                            <span className="text-[11px] text-slate-500 truncate">{u.profile || '—'}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <OpticalRxBadge optical={u.optical} showSource={false} />
                          <InlineOnuRebootButton subscriberId={u.id} subscriberName={u.customer || u.username} compact />
                        </div>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center justify-end gap-0.5">
                        <IconAction icon={Eye} title="Subscriber details" tone="brand" onClick={() => setInfoSubscriberId(u.id)} />
                        <IconAction icon={Send} title="Resend pay link" tone="sky" onClick={() => openResendPayLink(u)} />
                        <IconAction icon={CurrencyPayIcon} title="Process Payment" tone="emerald" onClick={() => setPayFor(u)} />
                        <IconAction icon={Pencil} title="Edit user" tone="sky" onClick={() => setEditFor(u)} />
                        <IconAction
                          icon={KeyRound}
                          title={u.status === 'disabled' ? 'Enable in MikroTik' : 'Disable in MikroTik'}
                          tone={u.status === 'disabled' ? 'emerald' : 'rose'}
                          onClick={() => setToggleFor(u)}
                        />
                        <IconAction icon={Trash2} title="Delete" tone="rose" onClick={() => remove(u.id)} />
                      </div>
                    </div>
                  ))
                )}
              </div>
              <div className="hidden md:block">
                <DataTable
                  columns={userTableColumns}
                  rows={userTableRows}
                  emptyMessage="No users found."
                />
              </div>
            </div>
          </>
        )}

        {tab === 'active' && (
          <>
            <ActionBar
              meta={
                <>
                  Active sessions <span className="font-semibold text-slate-800">{active.length}</span>
                  {current ? <span className="text-xs text-slate-400"> · from {current.name}</span> : null}
                </>
              }
              search={{ value: search, onChange: setSearch, placeholder: 'Search user / IP / MAC…' }}
              actions={[
                {
                  key: 'refresh',
                  label: 'Refresh',
                  icon: RefreshCw,
                  onClick: () => loadActive(),
                  disabled: !current,
                  loading: tabBusy,
                },
              ]}
              sheetTitle="Session actions"
            />
            <div className="p-4 pt-0 space-y-3">
              {!current && (
                <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Select a MikroTik router in the top bar to load live PPP active sessions.
                </div>
              )}
              {tabError && <div className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{tabError}</div>}
              <div className="md:hidden space-y-2">
                {activeTableRows.length === 0 ? (
                  <p className="text-center text-slate-400 py-10 text-sm">
                    {current ? 'No active PPP sessions on this router.' : 'Select a router to view active connections.'}
                  </p>
                ) : (
                  active
                    .filter((a) => {
                      if (!activeSearch) return true;
                      return (
                        String(a.username || '').toLowerCase().includes(activeSearch) ||
                        String(a.customer || '').toLowerCase().includes(activeSearch) ||
                        String(a.address || '').toLowerCase().includes(activeSearch) ||
                        String(a.caller || '').toLowerCase().includes(activeSearch) ||
                        String(a.profile || '').toLowerCase().includes(activeSearch)
                      );
                    })
                    .map((a, i) => {
                      const matched = usersByName.get(String(a.username || '').toLowerCase());
                      const subscriberId = Number(a.subscriberId || a.id || matched?.id || 0) || null;
                      return (
                        <div key={String(a.username || a.address || i)} className="rounded-xl border border-slate-100 bg-white px-3 py-2.5">
                          <div className="flex items-start gap-2 min-w-0">
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold text-slate-800 truncate">{a.username}</div>
                              <div className="text-xs text-slate-400 truncate">{a.customer || '—'}</div>
                              <div className="text-[11px] font-mono text-slate-500 truncate">{a.address || '—'}</div>
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0">
                              <OpticalRxBadge optical={a.optical || matched?.optical} showSource={false} />
                              {subscriberId ? (
                                <InlineOnuRebootButton
                                  subscriberId={subscriberId}
                                  subscriberName={a.customer || a.username}
                                  compact
                                />
                              ) : null}
                            </div>
                          </div>
                          {subscriberId ? (
                            <div className="mt-2 flex justify-end">
                              <IconAction icon={Eye} title="Subscriber details" tone="brand" onClick={() => setInfoSubscriberId(subscriberId)} />
                            </div>
                          ) : null}
                        </div>
                      );
                    })
                )}
              </div>
              <div className="hidden md:block">
                <DataTable
                  columns={activeTableColumns}
                  rows={activeTableRows}
                  emptyMessage={current ? 'No active PPP sessions on this router.' : 'Select a router to view active connections.'}
                />
              </div>
            </div>
          </>
        )}

        {tab === 'profiles' && (
          <>
            <ActionBar
              meta={
                <>
                  PPP Profiles{' '}
                  <span className="font-semibold text-slate-800">
                    {
                      profiles.filter(
                        (p) =>
                          String(p?.type || '') !== 'plan' &&
                          !plans.some((pl) => String(pl.name) === String(p.name))
                      ).length
                    }
                  </span>
                  <InfoButton title="PPP profiles" helpTopic="mikrotik-sync" label="About PPP profiles">
                    <p>This tab lists MikroTik /ppp/profile entries only. Billing plans stay under Billing Plans and point at these profiles.</p>
                  </InfoButton>
                </>
              }
              primary={{
                key: 'add-profile',
                label: 'Add Profile',
                shortLabel: 'Add',
                icon: Plus,
                onClick: () => { setProfileEdit(null); setShowProfileAdd(true); },
              }}
              actions={[
                {
                  key: 'refresh',
                  label: 'Refresh',
                  icon: RefreshCw,
                  onClick: loadProfiles,
                  disabled: tabBusy,
                  loading: tabBusy,
                },
              ]}
              sheetTitle="Profile actions"
            />
            <div className="p-4 pt-0">
              <DataTable
                columns={[
                  { key: 'name', label: 'Name' },
                  { key: 'rate', label: 'Rate Limit' },
                  { key: 'price', label: 'Price' },
                  { key: 'type', label: 'Type' },
                  { key: 'actions', label: 'Actions', align: 'right' },
                ]}
                rows={profiles
                  .filter(
                    (p) =>
                      String(p?.type || '') !== 'plan' &&
                      !plans.some((pl) => String(pl.name) === String(p.name))
                  )
                  .map((p) => ({
                  key: p.id || p.name,
                  cells: [
                    <span className="font-medium text-slate-800">{p.name}</span>,
                    <span className="font-mono text-xs">{p.rateLimit || '—'}</span>,
                    peso(p.price),
                    p.type || 'pppoe',
                    <div className="flex justify-end gap-1">
                      <IconAction icon={Pencil} title="Edit" tone="sky" onClick={() => { setShowProfileAdd(false); setProfileEdit(p); }} />
                      <IconAction icon={Trash2} title="Delete" tone="rose" onClick={() => deleteProfile(p)} />
                    </div>,
                  ],
                }))}
                emptyMessage="No profiles. Fetch from MikroTik or add one."
              />
            </div>
          </>
        )}

        {tab === 'servers' && (
          <>
            <ActionBar
              meta={
                <>
                  PPPoE Servers <span className="font-semibold text-slate-800">{servers.length}</span>
                  {current ? <span className="text-xs text-slate-400"> · from {current.name}</span> : null}
                </>
              }
              actions={[
                {
                  key: 'refresh',
                  label: 'Refresh',
                  icon: RefreshCw,
                  onClick: loadServers,
                  disabled: !current,
                  loading: tabBusy,
                },
              ]}
              sheetTitle="Server actions"
            />
            <div className="p-4 pt-0 space-y-3">
              {!current && (
                <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Select a MikroTik router to load configured PPPoE servers (/interface/pppoe-server/server).
                </div>
              )}
              {tabError && <div className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{tabError}</div>}
              <DataTable
                columns={[
                  { key: 'name', label: 'Service Name' },
                  { key: 'iface', label: 'Interface' },
                  { key: 'max', label: 'Max Sessions' },
                  { key: 'svc', label: 'Service' },
                  { key: 'auth', label: 'Authentication' },
                  { key: 'status', label: 'Status' },
                ]}
                rows={servers.map((s, i) => ({
                  key: s.id || i,
                  cells: [
                    <span className="font-medium text-slate-800">{s.name || '—'}</span>,
                    s.interface,
                    s.maxSessions || '—',
                    s.service,
                    <span className="font-mono text-xs">{s.authentication}</span>,
                    <StatusBadge status={s.status} />,
                  ],
                }))}
                emptyMessage={current ? 'No PPPoE servers configured on this router.' : 'Select a router to view PPPoE servers.'}
              />
            </div>
          </>
        )}

        {tab === 'plans' && (
          <>
            <ActionBar
              meta={
                <>
                  Billing Plans <span className="font-semibold text-slate-800">{plans.length}</span>
                  <InfoButton title="Billing plans" helpTopic="pppoe" label="About billing plans">
                    <p>Plan names live only in this panel and in the PPP secret comment. They point at an existing MikroTik /ppp/profile and are never created on the router.</p>
                  </InfoButton>
                </>
              }
              primary={{
                key: 'add-plan',
                label: 'Add New Plan',
                shortLabel: 'Add',
                icon: Plus,
                onClick: () => setShowPlanAdd(true),
              }}
              actions={[
                { key: 'refresh', label: 'Refresh', icon: RefreshCw, onClick: loadPlans },
              ]}
              sheetTitle="Plan actions"
            />
            <div className="p-4 pt-0">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-4">
                {plans.map((p) => (
                  <div key={p.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm hover:shadow-md transition-shadow">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-bold text-slate-900 text-lg">{p.name}</div>
                        <div className="text-xs text-slate-500 mt-1">
                          Profile{' '}
                          <span className="font-mono font-medium text-slate-700">{p.pppProfile || '—'}</span>
                        </div>
                      </div>
                      <div className="flex gap-1">
                        <IconAction icon={Pencil} title="Edit plan" tone="sky" onClick={() => setPlanEdit(p)} />
                        <IconAction icon={Trash2} title="Delete plan" tone="rose" onClick={() => deletePlan(p)} />
                      </div>
                    </div>
                    <div className="mt-4 text-2xl font-bold text-brand-600">{peso(p.price)}<span className="text-sm font-medium text-slate-400">/mo</span></div>
                  </div>
                ))}
              </div>
              {plans.length === 0 && <div className="text-sm text-slate-400 py-8 text-center">No billing plans yet. Click Add New Plan.</div>}
            </div>
          </>
        )}
      </Card>

      {showAdd && (
        <UserFormModal
          service={service}
          plans={plans}
          naps={undefined}
          editUser={null}
          routerId={current?.id}
          onClose={() => setShowAdd(false)}
          onSaved={() => {
            setShowAdd(false);
            showToast('User created.');
            loadUsers();
          }}
        />
      )}

      {editFor && (
        <UserFormModal
          service={service}
          plans={plans}
          naps={undefined}
          editUser={editFor}
          routerId={current?.id}
          onClose={() => setEditFor(null)}
          onSaved={() => {
            setEditFor(null);
            showToast('User details updated.');
            loadUsers();
          }}
        />
      )}

      {payFor && (
        <ProcessPaymentModal
          user={payFor}
          plans={plans}
          onClose={() => setPayFor(null)}
          onPaid={(msg) => {
            setPayFor(null);
            showToast(msg);
            loadUsers();
          }}
        />
      )}

      {showBulkPay && (
        <BulkProcessPaymentModal
          users={selectedUsers}
          plans={plans}
          onClose={() => setShowBulkPay(false)}
          onDone={(msg) => {
            setShowBulkPay(false);
            setSelected(new Set());
            showToast(msg);
            loadUsers();
          }}
        />
      )}

      {resendFor && (
        <Modal
          title="Resend payment link"
          subtitle={`${resendFor.customer || resendFor.username} · only expired or due within 10 days`}
          onClose={() => !resendBusy && setResendFor(null)}
          maxWidth="sm"
          footer={
            <button type="button" className="btn-secondary w-full sm:w-auto" disabled={resendBusy} onClick={() => setResendFor(null)}>
              Cancel
            </button>
          }
        >
          <div className="space-y-2">
            <button
              type="button"
              className="btn-secondary w-full justify-center"
              disabled={resendBusy}
              onClick={() => void resendPayLink(['email'])}
            >
              <Mail size={16} /> {resendBusy ? 'Sending…' : 'Send by email'}
            </button>
            <button
              type="button"
              className="btn-secondary w-full justify-center"
              disabled={resendBusy}
              onClick={() => void resendPayLink(['sms'])}
            >
              <MessageSquare size={16} /> {resendBusy ? 'Sending…' : 'Send by SMS'}
            </button>
            <button
              type="button"
              className="btn-primary w-full justify-center"
              disabled={resendBusy}
              onClick={() => void resendPayLink(['email', 'sms'])}
            >
              <Send size={16} /> {resendBusy ? 'Sending…' : 'Email + SMS'}
            </button>
            <button
              type="button"
              className="btn-secondary w-full justify-center border-dashed"
              disabled={resendBusy}
              onClick={() => void resendPayLink('copy')}
            >
              <Link2 size={16} /> Copy link only
            </button>
          </div>
        </Modal>
      )}

      {(showProfileAdd || profileEdit) && (
        <ProfileFormModal
          key={profileEdit ? `edit-${profileEdit.name}` : 'add-profile'}
          initial={profileEdit}
          mode={profileEdit ? 'edit' : 'add'}
          routerId={current?.id}
          onClose={() => {
            setShowProfileAdd(false);
            setProfileEdit(null);
          }}
          onSaved={() => {
            setShowProfileAdd(false);
            setProfileEdit(null);
            showToast(profileEdit ? 'Profile updated.' : 'Profile created.');
            loadProfiles();
            loadPlans();
          }}
        />
      )}

      {(showPlanAdd || planEdit) && (
        <PlanFormModal
          initial={planEdit}
          profiles={profiles}
          onClose={() => {
            setShowPlanAdd(false);
            setPlanEdit(null);
          }}
          onSaved={() => {
            setShowPlanAdd(false);
            setPlanEdit(null);
            showToast(planEdit ? 'Plan updated.' : 'Plan created.');
            // Reload plans first so Profiles tab filters out the new plan name.
            loadPlans().then(() => loadProfiles());
          }}
        />
      )}

      {showBulkPlan && (
        <Modal
          title="Change plan for selected users"
          subtitle={`${selected.size} user(s) selected`}
          onClose={() => !bulkBusy && setShowBulkPlan(false)}
          footer={
            <ModalFooter
              onCancel={() => setShowBulkPlan(false)}
              onConfirm={confirmBulkChangePlan}
              confirmLabel={bulkBusy ? 'Updating…' : 'Change plan & refresh'}
              busy={bulkBusy}
            />
          }
        >
          {bulkPlanError && (
            <div className="text-sm text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3 py-2 mb-4">{bulkPlanError}</div>
          )}
          <div className="space-y-4">
            <FormField
              label="New billing plan"
              required
              infoTitle="Bulk plan change"
              infoTopic="pppoe"
              info={<p>Updates the panel plan, PPP secret comment, and MikroTik profile for every selected user.</p>}
            >
              <select className="input" value={bulkPlan} onChange={(e) => setBulkPlan(e.target.value)} disabled={bulkBusy}>
                {plans.filter((p) => !isSystemPppName(p.name)).map((p) => (
                  <option key={p.id} value={p.name}>
                    {p.name}{p.price != null ? ` (${peso(p.price)})` : ''}
                  </option>
                ))}
              </select>
            </FormField>
            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2 leading-relaxed">
              After confirm, each secret is updated then disabled for <b>2 seconds</b> and enabled again so active sessions pick up the new plan.
            </div>
          </div>
        </Modal>
      )}

      {showBulkProfile && (
        <Modal
          title="Change MikroTik PPP profile"
          subtitle={`${selected.size} user(s) selected`}
          onClose={() => !bulkBusy && setShowBulkProfile(false)}
          footer={
            <ModalFooter
              onCancel={() => setShowBulkProfile(false)}
              onConfirm={confirmBulkChangeProfile}
              confirmLabel={bulkBusy ? 'Updating…' : 'Set profile & refresh'}
              busy={bulkBusy}
            />
          }
        >
          {bulkProfileError && (
            <div className="text-sm text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3 py-2 mb-4">{bulkProfileError}</div>
          )}
          <div className="space-y-4">
            <FormField
              label="MikroTik PPP profile"
              required
              infoTitle="Bulk profile change"
              infoTopic="pppoe"
              info={<p>Updates /ppp/secret profile only. Billing plan and comment are unchanged.</p>}
            >
              <select
                className="input"
                value={bulkMtProfile}
                onChange={(e) => setBulkMtProfile(e.target.value)}
                disabled={bulkBusy}
              >
                {SYSTEM_EXPIRE_PROFILES.map((name) => (
                  <option key={`sys-${name}`} value={name}>{name}</option>
                ))}
                {profiles
                  .filter((p) => !isSystemPppName(p.name))
                  .map((p) => (
                    <option key={p.id || p.name} value={p.name}>{p.name}</option>
                  ))}
              </select>
            </FormField>
            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2 leading-relaxed">
              After confirm, each secret’s profile is set on MikroTik, then disabled for <b>2 seconds</b> and enabled again so active sessions pick it up.
            </div>
          </div>
        </Modal>
      )}

      {toggleFor && (
        <Modal
          title={toggleFor.status === 'disabled' ? 'Enable user' : 'Disable user'}
          subtitle={`${toggleFor.username}${toggleFor.customer ? ` · ${toggleFor.customer}` : ''}`}
          onClose={() => !toggleBusy && setToggleFor(null)}
          footer={
            <>
              <button type="button" className="btn-secondary" onClick={() => setToggleFor(null)} disabled={toggleBusy}>
                Cancel
              </button>
              <button
                type="button"
                className={toggleFor.status === 'disabled' ? 'btn-primary' : 'btn-primary bg-rose-600 hover:bg-rose-700 from-rose-600 to-rose-700'}
                onClick={toggleEnabled}
                disabled={toggleBusy}
              >
                {toggleBusy ? (
                  <><Loader2 size={16} className="animate-spin" /> Working…</>
                ) : toggleFor.status === 'disabled' ? (
                  'Enable user'
                ) : (
                  'Disable user'
                )}
              </button>
            </>
          }
        >
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                toggleFor.status === 'disabled' ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'
              }`}
            >
              {toggleFor.status === 'disabled' ? <ShieldCheck size={22} /> : <ShieldOff size={22} />}
            </div>
            <div className="min-w-0 text-sm text-slate-600 leading-relaxed space-y-2">
              {toggleFor.status === 'disabled' ? (
                <>
                  <p>
                    Enable <span className="font-semibold text-slate-800">{toggleFor.username}</span> on MikroTik?
                  </p>
                  <ul className="list-disc pl-4 space-y-1 text-slate-500">
                    <li>PPP secret will be set to <b className="text-slate-700">enabled</b></li>
                    <li>The user will be able to dial in again with their credentials</li>
                    <li>Panel status will change to Active</li>
                  </ul>
                </>
              ) : (
                <>
                  <p>
                    Disable <span className="font-semibold text-slate-800">{toggleFor.username}</span> on MikroTik?
                  </p>
                  <ul className="list-disc pl-4 space-y-1 text-slate-500">
                    <li>PPP secret will be set to <b className="text-slate-700">disabled</b></li>
                    <li>Any active session will be disconnected immediately</li>
                    <li>The user cannot reconnect until enabled again</li>
                  </ul>
                </>
              )}
            </div>
          </div>
        </Modal>
      )}

      {toggleResult && (
        <Modal
          title={toggleResult.action === 'disabled' ? 'User disabled' : 'User enabled'}
          subtitle={`${toggleResult.username}${toggleResult.customer ? ` · ${toggleResult.customer}` : ''}`}
          onClose={() => setToggleResult(null)}
          footer={
            <button type="button" className="btn-primary" onClick={() => setToggleResult(null)}>
              OK
            </button>
          }
        >
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                toggleResult.action === 'disabled' ? 'bg-rose-50 text-rose-600' : 'bg-emerald-50 text-emerald-600'
              }`}
            >
              {toggleResult.action === 'disabled' ? <ShieldOff size={22} /> : <ShieldCheck size={22} />}
            </div>
            <p className="text-sm text-slate-600 leading-relaxed">{toggleResult.detail}</p>
          </div>
        </Modal>
      )}

      {recheckPreview && (
        <Modal
          title="Confirm expiry protocols"
          subtitle={`${service.toUpperCase()} · grace ${recheckPreview.graceHours}h from due date`}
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
                    : 'Each account may need a router round-trip — this keeps running on the server.'}
                </p>
              </div>
            )}
            <div className="flex items-center gap-1 text-sm text-slate-600">
              Expiry protocol rules
              <InfoButton title="Expiry recheck" helpTopic="expiry-recheck" label="About expiry recheck">
                <p>Grace is counted from each account’s due date. Within grace the PPP profile switches to non-payment (comment unchanged); past grace the secret is disabled; a later due-date extension restores the plan profile.</p>
                <p>MikroTik schedulers handle grace and disable offline. Recheck does not send expiry-reminder or non-payment SMS/email. Subscribers are notified from Notification settings and when an account is disabled after grace.</p>
              </InfoButton>
            </div>
            {!!recheckPreview.toRestore?.length && (
              <div>
                <div className="font-semibold text-emerald-800 mb-1">
                  Due extended → restore plan profile ({recheckPreview.toRestore.length})
                </div>
                <ul className="max-h-40 overflow-auto rounded-xl border border-emerald-100 bg-emerald-50/50 divide-y divide-emerald-100">
                  {recheckPreview.toRestore.map((u: any) => (
                    <li key={u.id} className="px-3 py-2 flex justify-between gap-2">
                      <span>
                        <b className="text-slate-800">{u.username}</b>
                        <span className="text-slate-500"> · {u.customer}</span>
                      </span>
                      <span className="text-xs text-emerald-700 whitespace-nowrap">
                        was {u.status} · due {u.due}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {!!recheckPreview.toExpire.length && (
              <div>
                <div className="font-semibold text-amber-800 mb-1">
                  Within grace → non-payment profile ({recheckPreview.toExpire.length})
                </div>
                <ul className="max-h-40 overflow-auto rounded-xl border border-amber-100 bg-amber-50/50 divide-y divide-amber-100">
                  {recheckPreview.toExpire.map((u: any) => (
                    <li key={u.id} className="px-3 py-2 flex justify-between gap-2">
                      <span>
                        <b className="text-slate-800">{u.username}</b>
                        <span className="text-slate-500"> · {u.customer}</span>
                      </span>
                      <span className="text-xs text-amber-700 whitespace-nowrap">
                        {u.hoursOverdue ?? u.daysOverdue}h overdue · due {u.due}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {!!recheckPreview.toDisable.length && (
              <div>
                <div className="font-semibold text-rose-800 mb-1">
                  Past grace → disable ({recheckPreview.toDisable.length})
                </div>
                <ul className="max-h-40 overflow-auto rounded-xl border border-rose-100 bg-rose-50/50 divide-y divide-rose-100">
                  {recheckPreview.toDisable.map((u: any) => (
                    <li key={u.id} className="px-3 py-2 flex justify-between gap-2">
                      <span>
                        <b className="text-slate-800">{u.username}</b>
                        <span className="text-slate-500"> · {u.customer}</span>
                      </span>
                      <span className="text-xs text-rose-700 whitespace-nowrap">
                        {u.hoursOverdue ?? '—'}h past due · due {u.due}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {!recheckPreview.toExpire.length && !recheckPreview.toDisable.length && !recheckPreview.toRestore?.length && (
              <p className="text-xs text-slate-500 inline-flex items-center gap-1">
                No profile changes needed.
                <InfoButton title="Expiry recheck" helpTopic="expiry-recheck" label="About empty recheck">
                  <p>Execute still refreshes MikroTik grace/disable schedules for active accounts.</p>
                </InfoButton>
              </p>
            )}
          </div>
        </Modal>
      )}

      {recheckResult && (
        <Modal
          title="Expiry protocols complete"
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
              Non-payment / expire: <b>{recheckResult.result?.markedNonPayment ?? 0}</b>
              {' · '}
              Restored: <b>{recheckResult.result?.restored ?? 0}</b>
              {' · '}
              Disabled: <b>{recheckResult.result?.disabled ?? 0}</b>
              {' · '}
              Schedules: <b>{recheckResult.result?.schedulesEnsured ?? 0}</b>
              {(recheckResult.result?.routerErrors ?? 0) > 0 && (
                <> · Router errors: <b className="text-rose-600">{recheckResult.result.routerErrors}</b></>
              )}
            </p>
            <p className="text-xs text-slate-400 inline-flex items-center gap-1">
              Router sync complete
              <InfoButton title="MikroTik sync" helpTopic="mikrotik-sync" label="About recheck router sync">
                <p>MikroTik secrets and grace/disable schedulers were synced where router API credentials are configured.</p>
              </InfoButton>
            </p>
          </div>
        </Modal>
      )}

      {importResult && (
        <Modal
          title="CSV import complete"
          subtitle={`${importResult.created} created${importResult.failed.length ? `, ${importResult.failed.length} failed` : ''}`}
          onClose={() => setImportResult(null)}
          footer={
            <button type="button" className="btn-primary" onClick={() => setImportResult(null)}>
              OK
            </button>
          }
        >
          {importResult.failed.length ? (
            <div className="text-sm text-slate-600 space-y-2 max-h-72 overflow-y-auto">
              <p className="text-xs text-slate-400">
                Rows are matched to the CSV, header row excluded (row 1 = first data row). Fix and re-import just these.
              </p>
              {importResult.failed.map((f, i) => (
                <div key={i} className="flex items-start gap-2 border-b border-slate-100 pb-1.5">
                  <span className="text-slate-400 w-10 shrink-0">#{f.row}</span>
                  <div>
                    <div className="font-medium text-slate-800">{f.username || '(no username)'}</div>
                    <div className="text-rose-600 text-xs">{f.error}</div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-slate-600">All rows imported successfully.</p>
          )}
        </Modal>
      )}

      <Toast message={toast} />

      <SubscriberInfoDrawer subscriberId={infoSubscriberId} onClose={() => setInfoSubscriberId(null)} />

      {activeTraffic && (
        <LiveTrafficDetailSheet
          open
          username={activeTraffic.username}
          customer={activeTraffic.customer}
          routerId={current?.id}
          seedDownloadBps={activeTraffic.downloadBps}
          seedUploadBps={activeTraffic.uploadBps}
          onClose={() => setActiveTraffic(null)}
        />
      )}
    </Layout>
  );
}

function ProfileFormModal({
  initial,
  mode,
  routerId,
  onClose,
  onSaved,
}: {
  initial: any | null;
  mode: 'add' | 'edit';
  routerId?: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = mode === 'edit';
  const [name, setName] = useState(initial?.name || '');
  const [rateLimit, setRateLimit] = useState(initial?.rateLimit || '');
  const [price, setPrice] = useState(String(initial?.price ?? 0));
  const [localAddress, setLocalAddress] = useState(initial?.localAddress || '');
  const [remoteAddress, setRemoteAddress] = useState(initial?.remoteAddress || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    if (!name.trim()) {
      setError('Name is required');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const payload = {
        name: name.trim(),
        rateLimit: rateLimit.trim(),
        price: Number(price) || 0,
        localAddress: localAddress.trim() || undefined,
        remoteAddress: remoteAddress.trim() || undefined,
        routerId,
        mikrotikId: initial?.mikrotikId,
      };
      if (isEdit) {
        const dbId = Number(initial?.id);
        const routeId = Number.isFinite(dbId) && dbId > 0 ? dbId : 0;
        await api.put(`/pppoe/profiles/${routeId}`, payload);
      } else await api.post('/pppoe/profiles', payload);
      onSaved();
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={isEdit ? 'Edit Profile' : 'Add Profile'}
      onClose={onClose}
      footer={<ModalFooter onCancel={onClose} onConfirm={save} confirmLabel={isEdit ? 'Save Changes' : 'Add Profile'} busy={busy} />}
    >
      {error && <div className="text-sm text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3 py-2 mb-4">{error}</div>}
      <div className="space-y-4">
        <FormField
          label="Profile Name"
          required
          infoTitle="MikroTik sync"
          infoTopic="mikrotik-sync"
          info={<p>Creates or updates /ppp/profile on the selected MikroTik when API credentials are set.</p>}
        >
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </FormField>
        <FormField label="Rate Limit" hint="e.g. 15M/15M or 10M/50M">
          <input className="input font-mono" value={rateLimit} onChange={(e) => setRateLimit(e.target.value)} placeholder="15M/15M" />
        </FormField>
        <FormField label="Local Address">
          <input className="input font-mono" value={localAddress} onChange={(e) => setLocalAddress(e.target.value)} />
        </FormField>
        <FormField label="Remote Address">
          <input className="input font-mono" value={remoteAddress} onChange={(e) => setRemoteAddress(e.target.value)} />
        </FormField>
        <FormField label="Panel Price (optional)">
          <input className="input" type="number" min={0} value={price} onChange={(e) => setPrice(e.target.value)} />
        </FormField>
      </div>
    </Modal>
  );
}

function PlanFormModal({
  initial,
  profiles,
  onClose,
  onSaved,
}: {
  initial: any | null;
  profiles: any[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = !!initial?.id;
  const profileOptions = (Array.isArray(profiles) ? profiles : []).filter((p) => !isSystemPppName(p.name));

  const matchProfileName = (() => {
    if (!profileOptions.length) return '';
    const linked = String(initial?.pppProfile || '').trim();
    if (linked && profileOptions.some((p) => p.name === linked)) return linked;
    const byName = profileOptions.find((p) => p.name === initial?.name);
    if (byName) return String(byName.name);
    return profileOptions[0]?.name || '';
  })();

  const [name, setName] = useState(initial?.name || '');
  const [profileName, setProfileName] = useState(matchProfileName);
  const [price, setPrice] = useState(String(initial?.price ?? ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const selectedProfile = profileOptions.find((p) => p.name === profileName);
  const rateLimit = String(selectedProfile?.rateLimit || '').trim();

  const save = async () => {
    if (!name.trim()) {
      setError('Plan name is required');
      return;
    }
    if (!profileName) {
      setError('Select a MikroTik PPP profile for this plan');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const payload = {
        name: name.trim(),
        pppProfile: profileName,
        rateLimit,
        price: Number(price) || 0,
      };
      if (isEdit) await api.put(`/billing-plans/${initial.id}`, payload);
      else await api.post('/billing-plans', payload);
      onSaved();
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={isEdit ? 'Edit Billing Plan' : 'Add New Plan'}
      onClose={onClose}
      footer={<ModalFooter onCancel={onClose} onConfirm={save} confirmLabel={isEdit ? 'Save Changes' : 'Create Plan'} busy={busy} />}
    >
      {error && <div className="text-sm text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3 py-2 mb-4">{error}</div>}
      <div className="space-y-4">
        <FormField
          label="Plan Name"
          required
          infoTitle="Billing plan name"
          infoTopic="pppoe"
          info={<p>Used only in this panel and in the PPP secret comment. The plan name is never created on the router.</p>}
        >
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. UNLI500" autoFocus />
        </FormField>
        <FormField
          label="MikroTik PPP Profile"
          required
          hint={!profileOptions.length ? 'No PPP profiles yet — fetch or add them on the Profiles tab first.' : undefined}
          info={
            profileOptions.length ? (
              <p>Must already exist under Profiles (MikroTik /ppp/profile). Saving this plan does not create or modify that profile.</p>
            ) : undefined
          }
          infoTitle="MikroTik PPP profile"
          infoTopic="mikrotik-sync"
        >
          <select
            className="input"
            value={profileName}
            onChange={(e) => setProfileName(e.target.value)}
            disabled={!profileOptions.length}
          >
            {!profileOptions.length && <option value="">No profiles available</option>}
            {profileOptions.map((p) => (
              <option key={p.id || p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Monthly Price" required>
          <input className="input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="999" />
        </FormField>
      </div>
    </Modal>
  );
}

type BulkPayRowResult = {
  id: number;
  username: string;
  customer?: string;
  ok: boolean;
  error?: string;
  total?: number;
  previousDue?: string;
  subscriptionDue?: string;
};

function BulkProcessPaymentModal({
  users,
  plans,
  onClose,
  onDone,
}: {
  users: PUser[];
  plans: any[];
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const planOptions = Array.isArray(plans) ? plans.filter((p) => !isSystemPppName(p.name)) : [];
  const [keepPlan, setKeepPlan] = useState(true);
  const [plan, setPlan] = useState(planOptions[0]?.name || '');
  const [months, setMonths] = useState(1);
  const [nonPaymentProfile, setNonPaymentProfile] = useState('non-payments');
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().slice(0, 10));
  const [discountDays, setDiscountDays] = useState(0);
  const [sendReceipt, setSendReceipt] = useState(true);
  const [sendSms, setSendSms] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentName, setCurrentName] = useState('');
  const [error, setError] = useState('');
  const [results, setResults] = useState<BulkPayRowResult[]>([]);

  const priceFor = (u: PUser) => {
    const name = keepPlan ? u.profile : plan;
    const fromPlan = planOptions.find((p) => p.name === name)?.price;
    return Number(fromPlan ?? u.price ?? 0) || 0;
  };
  const estimatedTotal = users.reduce((sum, u) => {
    const unit = priceFor(u);
    const discount = Math.round((unit / 30) * Math.max(0, discountDays) * 100) / 100;
    return sum + Math.max(0, unit * months - discount);
  }, 0);

  const payAll = async () => {
    if (!users.length) return;
    if (!keepPlan && !plan) {
      setError('Select a billing plan, or keep each client’s current plan.');
      return;
    }
    if (
      !confirm(
        `Record payment for ${users.length} client(s)?\n` +
          `${months} month(s)` +
          (keepPlan ? ', each keeps their current plan' : `, plan → ${plan}`) +
          `\nEstimated total: ${peso(estimatedTotal)}`
      )
    ) {
      return;
    }
    setRunning(true);
    setError('');
    const alreadyOk = new Map(results.filter((r) => r.ok).map((r) => [r.id, r]));
    const queue = users.filter((u) => !alreadyOk.has(u.id));
    const out: BulkPayRowResult[] = [...alreadyOk.values()];
    setResults([...out]);
    setProgress(users.length - queue.length);
    let okCount = out.length;
    let paidSum = out.reduce((s, r) => s + (Number(r.total) || 0), 0);

    for (let i = 0; i < queue.length; i++) {
      const u = queue[i];
      setCurrentName(u.customer || u.username);
      try {
        const r = await api.post(
          `/pppoe/users/${u.id}/payment`,
          {
            months,
            plan: keepPlan ? undefined : plan,
            expiration_profile: nonPaymentProfile,
            payment_date: paymentDate,
            discount_days: discountDays,
            send_receipt: sendReceipt,
            send_sms: sendSms,
          },
          { timeout: 120000 }
        );
        okCount++;
        paidSum += Number(r.data.total) || 0;
        out.push({
          id: u.id,
          username: u.username,
          customer: u.customer,
          ok: true,
          total: r.data.total,
          previousDue: r.data.previousDue,
          subscriptionDue: r.data.subscriptionDue,
        });
      } catch (e: any) {
        out.push({
          id: u.id,
          username: u.username,
          customer: u.customer,
          ok: false,
          error: e?.response?.data?.error || e?.message || 'Payment failed',
        });
      }
      setResults([...out]);
      setProgress(users.length - queue.length + i + 1);
    }

    setRunning(false);
    setCurrentName('');
    const failCount = out.filter((r) => !r.ok).length;
    if (okCount === 0) {
      setError(`No payments recorded. ${failCount} failed — see details below.`);
      return;
    }
    if (failCount === 0) {
      onDone(`Bulk payment: ${okCount} paid (${peso(paidSum)})`);
      return;
    }
    setError(`${okCount} paid (${peso(paidSum)}), ${failCount} failed — see details below, then click Done.`);
  };

  const finishMsg = () => {
    const okCount = results.filter((r) => r.ok).length;
    const failCount = results.filter((r) => !r.ok).length;
    const paidSum = results.reduce((s, r) => s + (r.ok ? Number(r.total) || 0 : 0), 0);
    return (
      `Bulk payment: ${okCount} paid` +
      (okCount ? ` (${peso(paidSum)})` : '') +
      (failCount ? `, ${failCount} failed` : '')
    );
  };

  const hasResults = results.length > 0;
  const hasSuccess = results.some((r) => r.ok);

  return (
    <Modal
      title="Process payment (selected)"
      subtitle={`${users.length} client${users.length === 1 ? '' : 's'} selected`}
      onClose={() => {
        if (running) return;
        if (hasSuccess) onDone(finishMsg());
        else onClose();
      }}
      maxWidth="lg"
      footer={
        <ModalFooter
          onCancel={() => {
            if (running) return;
            if (hasSuccess) onDone(finishMsg());
            else onClose();
          }}
          onConfirm={hasResults && hasSuccess && !results.some((r) => !r.ok) ? undefined : payAll}
          confirmLabel={
            running
              ? `Paying ${progress}/${users.length}…`
              : hasResults
                ? 'Retry failed'
                : `Process ${users.length} payment${users.length === 1 ? '' : 's'}`
          }
          busy={running}
          cancelLabel={hasSuccess ? 'Done' : 'Cancel'}
        />
      }
    >
      {error && (
        <div className="text-sm text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3 py-2 mb-4">{error}</div>
      )}

      <div className="space-y-4">
        <div className="rounded-xl border border-slate-200 max-h-40 overflow-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 sticky top-0">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Client</th>
                <th className="text-left px-3 py-2 font-medium">Plan</th>
                <th className="text-left px-3 py-2 font-medium">Due</th>
                <th className="text-left px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const row = results.find((r) => r.id === u.id);
                return (
                  <tr key={u.id} className="border-t border-slate-100">
                    <td className="px-3 py-1.5">
                      <div className="font-medium text-slate-800">{u.customer || u.username}</div>
                      <div className="text-slate-400">{u.username}</div>
                    </td>
                    <td className="px-3 py-1.5 text-slate-600">{keepPlan ? u.profile : plan || u.profile}</td>
                    <td className="px-3 py-1.5 text-slate-600">{(u.subscriptionDue || '').slice(0, 10)}</td>
                    <td className="px-3 py-1.5">
                      {!row && running && currentName === (u.customer || u.username) && (
                        <span className="text-brand-600">Paying…</span>
                      )}
                      {!row && !(running && currentName === (u.customer || u.username)) && (
                        <span className="text-slate-400">{u.status}</span>
                      )}
                      {row?.ok && (
                        <span className="text-emerald-700">
                          Paid {peso(row.total || 0)}
                          {row.subscriptionDue ? ` · due ${row.subscriptionDue}` : ''}
                        </span>
                      )}
                      {row && !row.ok && <span className="text-rose-600">{row.error}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {running && (
          <div className="space-y-1">
            <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full bg-emerald-500 transition-all"
                style={{ width: `${Math.round((progress / Math.max(1, users.length)) * 100)}%` }}
              />
            </div>
            <p className="text-xs text-slate-500">
              {progress}/{users.length}
              {currentName ? ` · ${currentName}` : ''}
            </p>
          </div>
        )}

        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            className="w-4 h-4 accent-brand-500"
            checked={keepPlan}
            disabled={running}
            onChange={(e) => setKeepPlan(e.target.checked)}
          />
          Keep each client’s current billing plan
        </label>

        {!keepPlan && (
          <FormField label="Billing Plan (applied to all)">
            <select className="input" value={plan} disabled={running} onChange={(e) => setPlan(e.target.value)}>
              {!planOptions.length && <option value="">No billing plans</option>}
              {planOptions.map((p) => (
                <option key={p.id} value={p.name}>
                  {p.name} ({peso(p.price)})
                </option>
              ))}
            </select>
          </FormField>
        )}

        <div>
          <span className="text-sm font-medium text-slate-700 mb-2 block">Months of Extension</span>
          <div className="flex flex-wrap items-center gap-2">
            {[1, 2, 3, 6, 12].map((m) => (
              <button
                key={m}
                type="button"
                disabled={running}
                onClick={() => setMonths(m)}
                className={`px-3 py-1.5 rounded-xl text-sm font-medium border transition-colors ${months === m ? 'bg-brand-500 text-white border-brand-500 shadow-glow-sm' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        <FormField label="Non-Payment Profile">
          <select
            className="input"
            value={nonPaymentProfile}
            disabled={running}
            onChange={(e) => setNonPaymentProfile(e.target.value)}
          >
            {SYSTEM_EXPIRE_PROFILES.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </FormField>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <FormField label="Payment Date">
            <input
              className="input"
              type="date"
              value={paymentDate}
              disabled={running}
              onChange={(e) => setPaymentDate(e.target.value)}
            />
          </FormField>
          <FormField label="Discount for Downtime (Days)">
            <input
              className="input"
              type="number"
              min={0}
              value={discountDays}
              disabled={running}
              onChange={(e) => setDiscountDays(Math.max(0, Number(e.target.value)))}
            />
          </FormField>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 text-sm text-slate-700">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="w-4 h-4 accent-brand-500"
              checked={sendReceipt}
              disabled={running}
              onChange={(e) => setSendReceipt(e.target.checked)}
            />
            Email receipt when the client has an email
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="w-4 h-4 accent-brand-500"
              checked={sendSms}
              disabled={running}
              onChange={(e) => setSendSms(e.target.checked)}
            />
            SMS when the client has a phone number
          </label>
        </div>

        <div className="rounded-xl bg-slate-50 border border-slate-100 px-4 py-3 flex justify-between text-sm">
          <span className="text-slate-500">Estimated total</span>
          <span className="font-bold text-slate-900">{peso(estimatedTotal)}</span>
        </div>
      </div>
    </Modal>
  );
}

function ProcessPaymentModal({ user, plans, onClose, onPaid }: { user: PUser; plans: any[]; onClose: () => void; onPaid: (msg: string) => void }) {
  const planOptions = Array.isArray(plans) ? plans.filter((p) => !isSystemPppName(p.name)) : [];
  const [plan, setPlan] = useState(user.profile || planOptions[0]?.name || '');
  const [months, setMonths] = useState(1);
  const [nonPaymentProfile, setNonPaymentProfile] = useState('non-payments');
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().slice(0, 10));
  const [discountDays, setDiscountDays] = useState(0);
  const [receiptEmail, setReceiptEmail] = useState(String(user.email || '').trim());
  const [smsPhone, setSmsPhone] = useState(String(user.contact || '').trim());
  const [sendReceipt, setSendReceipt] = useState(!!String(user.email || '').trim());
  const [sendSms, setSendSms] = useState(!!String(user.contact || '').trim());
  const [contactLoaded, setContactLoaded] = useState(false);
  const [openInvoiceBalance, setOpenInvoiceBalance] = useState(0);
  const [openInvoiceCount, setOpenInvoiceCount] = useState(0);
  const [creditAmount, setCreditAmount] = useState('');
  const [creditNote, setCreditNote] = useState('Already collected on a previous payment');
  const [crediting, setCrediting] = useState(false);
  const [collectOverride, setCollectOverride] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [receiptPreview, setReceiptPreview] = useState<any | null>(null);

  // Refresh contact fields from DB — list rows can be stale / blank after edits.
  useEffect(() => {
    let cancelled = false;
    void api
      .get(`/pppoe/users/${user.id}`)
      .then((r) => {
        if (cancelled) return;
        const row = r.data || {};
        const email = String(row.email || '').trim();
        const contact = String(row.contact || '').trim();
        setReceiptEmail(email);
        setSmsPhone(contact);
        setSendReceipt(!!email);
        setSendSms(!!contact);
        const balance = Number(row.openInvoiceBalance) || 0;
        setOpenInvoiceBalance(balance);
        setOpenInvoiceCount(Number(row.openInvoiceCount) || 0);
        setCreditAmount(balance > 0 ? balance.toFixed(2) : '');
        setContactLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setContactLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [user.id]);

  const planPrice = planOptions.find((p) => p.name === plan)?.price ?? user.price ?? 0;
  const subtotal = planPrice * months;
  const discount = Math.round((planPrice / 30) * Math.max(0, discountDays) * 100) / 100;
  const planTotal = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
  const adjustment =
    openInvoiceCount === 1 && openInvoiceBalance > planTotal + 0.009
      ? Math.round((openInvoiceBalance - planTotal) * 100) / 100
      : 0;
  const calculatedTotal = Math.round((planTotal + adjustment) * 100) / 100;
  const overrideRaw = collectOverride.trim();
  const overrideAmount = overrideRaw === '' ? NaN : Number(overrideRaw);
  const amountOverridden = Number.isFinite(overrideAmount) && overrideAmount > 0;
  const total = amountOverridden ? Math.round(overrideAmount * 100) / 100 : calculatedTotal;
  const emailOk = !!receiptEmail.trim();
  const phoneOk = !!smsPhone.trim();
  const willRefreshSession = /non.?pay|expired|disabled/i.test(String(user.status || ''));

  const pay = async () => {
    setSaving(true);
    setError('');
    try {
      if (sendReceipt && !emailOk) {
        setError('Enter an email address to send the receipt, or uncheck Send receipt to email.');
        setSaving(false);
        return;
      }
      if (sendSms && !phoneOk) {
        setError('Enter a phone number to send SMS, or uncheck Send SMS confirmation.');
        setSaving(false);
        return;
      }
      const r = await api.post(`/pppoe/users/${user.id}/payment`, {
        months,
        plan,
        expiration_profile: nonPaymentProfile,
        payment_date: paymentDate,
        discount_days: discountDays,
        amount: amountOverridden ? total : undefined,
        send_receipt: sendReceipt && emailOk,
        send_sms: sendSms && phoneOk,
        receipt_email: sendReceipt ? receiptEmail.trim() : undefined,
        sms_contact: sendSms ? smsPhone.trim() : undefined,
        save_contact: true,
      });
      const receipt = r.data.receipt;
      openReceiptForPrint(receipt, setReceiptPreview);
      const bounced = r.data.sessionRefresh?.bounced;
      onPaid(
        `Payment of ${peso(r.data.total)} recorded for ${user.username}. Due ${r.data.previousDue} \u2192 ${r.data.subscriptionDue}` +
          (bounced ? ' · MikroTik session refreshed (2s bounce)' : '') +
          (r.data.emailPending ? ' · receipt emailing (see Notifications for delivery status)' : '') +
          (r.data.smsPending ? ' · SMS sending (see Notifications for delivery status)' : '')
      );
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Payment failed');
    } finally {
      setSaving(false);
    }
  };

  const creditBalance = async () => {
    const amount = Number(creditAmount);
    if (!(amount > 0)) {
      setError('Enter the amount already paid that is still on the bill.');
      return;
    }
    setCrediting(true);
    setError('');
    try {
      const r = await api.post(`/pppoe/users/${user.id}/billing-correction`, {
        amount,
        note: creditNote.trim() || undefined,
      });
      const left = Number(r.data.balance) || 0;
      setOpenInvoiceBalance(left);
      setOpenInvoiceCount(Number(r.data.openInvoiceCount) || 0);
      setCreditAmount(left > 0 ? left.toFixed(2) : '');
      openReceiptForPrint(r.data.receipt, setReceiptPreview);
      onPaid(
        `Credited ${peso(r.data.total)} already paid for ${user.username}. Open balance is now ${peso(left)}. Due date unchanged.`
      );
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not credit this balance');
    } finally {
      setCrediting(false);
    }
  };

  return (
    <>
    <Modal
      title="Process Payment"
      subtitle={`For user: ${user.username}`}
      onClose={onClose}
      footer={
        <ModalFooter
          onCancel={onClose}
          onConfirm={pay}
          confirmLabel={willRefreshSession && saving ? 'Refreshing session…' : 'Process Payment & Print'}
          busy={saving}
        />
      }
    >
      {error && <div className="text-sm text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3 py-2 mb-4">{error}</div>}
      {willRefreshSession && (
        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2 mb-4">
          Account is <b>{user.status}</b>. After payment, MikroTik will disable the secret for 2 seconds then enable it again to refresh the active session.
        </div>
      )}

      <div className="space-y-4">
        <FormField label="Billing Plan">
          <select className="input" value={plan} onChange={(e) => setPlan(e.target.value)}>
            {!planOptions.length && <option value="">No billing plans</option>}
            {planOptions.map((p) => <option key={p.id} value={p.name}>{p.name} ({peso(p.price)})</option>)}
          </select>
        </FormField>

        <div>
          <span className="text-sm font-medium text-slate-700 mb-2 block">Months of Extension</span>
          <div className="flex flex-wrap items-center gap-2">
            {[1, 2, 3, 6, 12].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMonths(m)}
                className={`px-3 py-1.5 rounded-xl text-sm font-medium border transition-colors ${months === m ? 'bg-brand-500 text-white border-brand-500 shadow-glow-sm' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
              >
                {m}
              </button>
            ))}
          </div>
          <span className="text-xs text-slate-400 mt-1 inline-flex items-center gap-1">
            Whole months from the current due date
            <InfoButton title="Payment extension" helpTopic="pppoe" label="About months of extension">
              <p>Extends expiration by whole month(s) from the current due date.</p>
            </InfoButton>
          </span>
        </div>

        <FormField
          label="Non-Payment Profile"
          infoTitle="Non-payment profile"
          infoTopic="expiry-recheck"
          info={<p>MikroTik profile applied when the due date is reached (within grace).</p>}
        >
          <select className="input" value={nonPaymentProfile} onChange={(e) => setNonPaymentProfile(e.target.value)}>
            {SYSTEM_EXPIRE_PROFILES.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
        </FormField>

        <FormField label="Payment Date">
          <input className="input" type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />
        </FormField>

        <FormField label="Discount for Downtime (Days)">
          <input className="input" type="number" min={0} value={discountDays} onChange={(e) => setDiscountDays(Math.max(0, Number(e.target.value)))} />
        </FormField>

        {openInvoiceBalance > 0.009 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2">
            <div className="text-sm font-semibold text-amber-900 inline-flex items-center gap-1">
              Open balance {peso(openInvoiceBalance)}
              <InfoButton title="Open balance credit" helpTopic="pppoe" label="About open balance credit">
                <p>Use this when a previous payment posted only the plan price. Example: the subscriber paid ₱887 after a plan change and only ₱700 was credited, so ₱187 is still open. Crediting that amount marks it paid and does not extend the due date.</p>
              </InfoButton>
            </div>
            <FormField label="Amount already paid">
              <input
                className="input"
                type="number"
                min={0}
                step="0.01"
                value={creditAmount}
                onChange={(e) => setCreditAmount(e.target.value)}
              />
            </FormField>
            <FormField label="Correction note">
              <input className="input" value={creditNote} onChange={(e) => setCreditNote(e.target.value)} />
            </FormField>
            <button
              type="button"
              className="btn-secondary w-full"
              disabled={crediting || saving}
              onClick={() => void creditBalance()}
            >
              {crediting ? 'Crediting…' : `Credit ${peso(Number(creditAmount) || 0)} already paid`}
            </button>
          </div>
        )}

        <div className="border-t border-slate-100 pt-3 space-y-3">
          {!contactLoaded ? (
            <p className="text-xs text-slate-500">Loading account contact details…</p>
          ) : null}

          <div className="rounded-xl border border-slate-200 p-3 space-y-2">
            <label className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium text-slate-700">Send receipt to email</span>
              <input
                type="checkbox"
                className="w-4 h-4 accent-brand-500 cursor-pointer"
                checked={sendReceipt}
                onChange={(e) => setSendReceipt(e.target.checked)}
              />
            </label>
            <input
              className="input text-sm"
              type="email"
              placeholder="customer@email.com"
              value={receiptEmail}
              onChange={(e) => {
                const v = e.target.value;
                setReceiptEmail(v);
                if (v.trim()) setSendReceipt(true);
              }}
            />
            {!emailOk && sendReceipt && (
              <p className="text-[11px] text-amber-700">Enter an email address to enable sending.</p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 p-3 space-y-2">
            <label className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium text-slate-700">Send SMS confirmation</span>
              <input
                type="checkbox"
                className="w-4 h-4 accent-brand-500 cursor-pointer"
                checked={sendSms}
                onChange={(e) => setSendSms(e.target.checked)}
              />
            </label>
            <input
              className="input text-sm"
              type="tel"
              placeholder="09XXXXXXXXX"
              value={smsPhone}
              onChange={(e) => {
                const v = e.target.value;
                setSmsPhone(v);
                if (v.trim()) setSendSms(true);
              }}
            />
            {!phoneOk && sendSms && (
              <p className="text-[11px] text-amber-700">Enter a phone number to enable sending.</p>
            )}
          </div>
        </div>

        <div className="border-t border-slate-100 pt-3 text-sm space-y-1 rounded-xl bg-slate-50 p-4">
          <div className="flex justify-between text-slate-500"><span>Subtotal</span><span>{peso(subtotal)}</span></div>
          <div className="flex justify-between text-slate-500"><span>Discount</span><span>- {peso(discount)}</span></div>
          {adjustment > 0 && (
            <div className="flex justify-between text-amber-700">
              <span>Plan adjustment</span>
              <span>{peso(adjustment)}</span>
            </div>
          )}
          <div className="flex justify-between items-center pt-1">
            <span className="font-bold text-slate-800">Amount to collect</span>
            <span className="font-bold text-slate-900 text-lg">{peso(total)}</span>
          </div>
          <FormField label="Override next amount" hint="Leave blank to charge the calculated total. Type a different amount when this collection should not follow the plan math. This still extends the due date.">
            <input
              className="input"
              type="number"
              min={0}
              step="0.01"
              placeholder={calculatedTotal.toFixed(2)}
              value={collectOverride}
              onChange={(e) => setCollectOverride(e.target.value)}
            />
          </FormField>
        </div>
      </div>
    </Modal>
    {receiptPreview && (
      <ReceiptPrintModal receipt={receiptPreview} onClose={() => setReceiptPreview(null)} />
    )}
    </>
  );
}

function UserFormModal({
  service,
  plans,
  editUser,
  routerId,
  onClose,
  onSaved,
}: {
  service: string;
  plans: any[];
  naps?: any;
  editUser?: PUser | null;
  routerId?: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = !!editUser;
  const planOptions = Array.isArray(plans) ? plans.filter((p) => !isSystemPppName(p.name)) : [];
  const defaultPlan = planOptions.find((p) => p.name === 'UNLI500')?.name || planOptions[0]?.name || '';
  const defaultExpire = 'non-payments';
  const [form, setForm] = useState({
    username: '',
    password: '',
    profile: defaultPlan,
    subscription_due: '',
    expiration_profile: defaultExpire,
    customer_name: '',
    address: '',
    contact: '',
    email: '',
    nap_id: '',
    plc_port: '',
    acs_device_id: '',
    cpe_mac: '',
    lat: DEFAULT_PIN[0] as number | null,
    lng: DEFAULT_PIN[1] as number | null,
  });
  const [showPass, setShowPass] = useState(false);
  const [naps, setNaps] = useState<any[]>([]);
  const [showLoc, setShowLoc] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/naps').then((r) => setNaps(r.data));
    if (editUser) {
      api.get(`/pppoe/users/${editUser.id}`).then((r) => {
        const u = r.data;
        setForm({
          username: u.username || '',
          password: u.password || '',
          profile: u.profile || defaultPlan,
          subscription_due: (u.subscription_due || '').slice(0, 10),
          expiration_profile: u.expiration_profile || defaultExpire,
          customer_name: u.customer_name || '',
          address: u.address || '',
          contact: u.contact || '',
          email: u.email || '',
          nap_id: u.nap_id ? String(u.nap_id) : '',
          plc_port: u.plc_port || '',
          acs_device_id: u.acs_device_id || '',
          cpe_mac: u.cpe_mac || '',
          lat: u.lat ?? null,
          lng: u.lng ?? null,
        });
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const selectedNap = naps.find((n) => String(n.id) === String(form.nap_id));
  const topology = selectedNap
    ? `${selectedNap.oltName || 'OLT'} \u2192 ${selectedNap.name}${form.plc_port ? ` \u2192 Port ${form.plc_port}` : ''}`
    : '-';

  const save = async () => {
    if (!form.username.trim()) {
      setError('Username is required');
      return;
    }
    if (!form.profile.trim()) {
      setError('Select a billing plan');
      return;
    }
    if (!isEdit && !form.password.trim()) {
      setError('Password is required to create the MikroTik PPP secret');
      return;
    }
    if (!isEdit && !routerId) {
      setError('Select a router in the top bar before adding a user.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const payload = {
        ...form,
        nap_id: form.nap_id ? Number(form.nap_id) : null,
        service,
        routerId: routerId || undefined,
      };
      if (isEdit) {
        await api.put(`/pppoe/users/${editUser!.id}`, payload);
      } else {
        await api.post('/pppoe/users', payload);
      }
      onSaved();
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        title={isEdit ? 'Edit User' : 'Add New User'}
        onClose={onClose}
        wide
        footer={
          <ModalFooter onCancel={onClose} onConfirm={save} confirmLabel={isEdit ? 'Save Changes' : 'Create User'} busy={saving} />
        }
      >
        {error && <div className="text-sm text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3 py-2 mb-4">{error}</div>}

        <div className="space-y-4">
          <FormField label="Username" required>
            <input
              className={`input ${isEdit ? 'bg-slate-50 text-slate-500' : ''}`}
              value={form.username}
              onChange={(e) => set({ username: e.target.value })}
              readOnly={isEdit}
              autoFocus={!isEdit}
            />
          </FormField>

          <FormField label="Password">
            <div className="relative">
              <input
                className="input pr-10"
                type={showPass ? 'text' : 'password'}
                value={form.password}
                onChange={(e) => set({ password: e.target.value })}
              />
              <button type="button" onClick={() => setShowPass((v) => !v)} className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600">
                {showPass ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </FormField>

          <FormField label="Billing Plan" required>
            <select className="input" value={form.profile} onChange={(e) => set({ profile: e.target.value })}>
              {!planOptions.length && <option value="">No billing plans — add one under Billing Plans</option>}
              {planOptions.map((p) => (
                <option key={p.id} value={p.name}>
                  {p.name}{p.price != null ? ` (${peso(p.price)})` : ''}
                </option>
              ))}
            </select>
          </FormField>

          <div className="grid grid-cols-2 gap-3">
            <FormField label="Expiration Date">
              <input className="input" type="date" value={form.subscription_due} onChange={(e) => set({ subscription_due: e.target.value })} />
            </FormField>
            <FormField
              label="Expiration Profile"
              infoTitle="Expiration profile"
              infoTopic="expiry-recheck"
              info={<p>MikroTik profile used within grace. This is not a billing plan.</p>}
            >
              <select className="input" value={form.expiration_profile} onChange={(e) => set({ expiration_profile: e.target.value })}>
                {SYSTEM_EXPIRE_PROFILES.map((name) => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>
            </FormField>
          </div>

          <div className="pt-1 border-t border-slate-100" />
          <h4 className="font-semibold text-slate-800">Customer Information (Optional)</h4>

          <FormField label="Full Name">
            <input className="input" value={form.customer_name} onChange={(e) => set({ customer_name: e.target.value })} />
          </FormField>
          <FormField label="Full Address">
            <input className="input" value={form.address} onChange={(e) => set({ address: e.target.value })} />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField label="Contact Number">
              <input className="input" value={form.contact} onChange={(e) => set({ contact: e.target.value })} />
            </FormField>
            <FormField label="Email">
              <input className="input" type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} />
            </FormField>
          </div>

          <FormField label="NAP (Optional)">
            <select className="input" value={form.nap_id} onChange={(e) => set({ nap_id: e.target.value })}>
              <option value="">-- None --</option>
              {naps.map((n) => <option key={n.id} value={n.id}>{n.name}{n.oltName ? ` (${n.oltName})` : ''}</option>)}
            </select>
          </FormField>

          <div className="grid grid-cols-2 gap-3">
            <FormField label="PLC Port (Optional)">
              <input className="input" placeholder="e.g. 1, 2, 3…" value={form.plc_port} onChange={(e) => set({ plc_port: e.target.value })} />
            </FormField>
            <FormField label="Linked (Read-only)">
              <div className="input bg-slate-50 text-slate-500 truncate" title={topology}>Topology: {topology}</div>
            </FormField>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FormField label="GenieACS device ID (TR-069)" hint="From GenieACS UI, or leave blank for autolink.">
              <input
                className="input font-mono text-sm"
                placeholder="00259E-Huawei-HG8145V5-48575443…"
                value={form.acs_device_id}
                onChange={(e) => set({ acs_device_id: e.target.value })}
              />
            </FormField>
            <FormField
              label="CPE WAN/LAN MAC (optional)"
              infoTitle="CPE MAC autolink"
              infoTopic="tr069"
              info={<p>Helps autolink match the right Huawei unit.</p>}
            >
              <input
                className="input font-mono text-sm"
                placeholder="AA:BB:CC:11:22:33"
                value={form.cpe_mac}
                onChange={(e) => set({ cpe_mac: e.target.value })}
              />
            </FormField>
          </div>

          <div className="pt-1 border-t border-slate-100" />
          <div className="flex items-center justify-between">
            <h4 className="font-semibold text-slate-800">Map Location (Optional)</h4>
            <button type="button" onClick={() => setShowLoc(true)} className="btn-secondary text-xs py-1.5">
              <MapPin size={15} /> Edit Location
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <FormField label="Latitude">
              <div className="input bg-slate-50 text-slate-600 truncate">{form.lat != null ? Number(form.lat).toFixed(6) : '—'}</div>
            </FormField>
            <FormField label="Longitude">
              <div className="input bg-slate-50 text-slate-600 truncate">{form.lng != null ? Number(form.lng).toFixed(6) : '—'}</div>
            </FormField>
          </div>
          <button
            type="button"
            onClick={() => setShowLoc(true)}
            className="w-full h-20 rounded-xl border-2 border-dashed border-slate-200 text-slate-400 hover:bg-brand-50/50 hover:text-brand-600 hover:border-brand-300 flex items-center justify-center gap-2 text-sm transition-colors"
          >
            <MapPin size={18} /> {form.lat != null ? 'Open map to adjust the pin' : 'Open map to set a location'}
          </button>
        </div>
      </Modal>

      {showLoc && (
        <LocationEditor
          initial={{ lat: form.lat, lng: form.lng }}
          onDone={(c) => {
            set({ lat: c.lat, lng: c.lng });
            setShowLoc(false);
          }}
          onCancel={() => setShowLoc(false)}
        />
      )}
    </>
  );
}