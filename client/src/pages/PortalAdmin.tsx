import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Globe2, KeyRound, Pencil, Plus, Save, Settings2, Users, ExternalLink, Zap, Check, X,
  Binary, Satellite, Wallet, CalendarClock,
} from 'lucide-react';
import Layout from '../components/Layout';
import { ActionBar, Card, FormField, InfoButton, Modal, ModalFooter, PageHeader, StatusBadge, TabBar } from '../components/ui';
import { api, peso } from '../api';
import { formatLocalDateTime } from '../lib/formatTime';
import { subscribePortalLive } from '../lib/portalLive';
import { PortalPaymentsPanel } from '../components/portal/PortalPaymentsPanel';
import SubscriberInfoDrawer from '../components/SubscriberInfoDrawer';

type PortalThemeId = 'matrix' | 'orbital';

type PortalSettings = {
  title: string;
  subtitle: string;
  helpText: string;
  welcomeText: string;
  showBalance: boolean;
  showInvoices: boolean;
  showTickets: boolean;
  showCompany: boolean;
  sessionDays: number;
  /** Manual public portal link for SMS (no https://). Blank = auto-detect. */
  portalLink: string;
  /** Server-computed fallback when portalLink is blank */
  autoPortalLink?: string;
  /** Public /portal appearance */
  theme: PortalThemeId;
  /** PANORTH Android app (com.tsogs.panorth) — version check on subscriber phones */
  androidVersionCode?: number;
  androidVersionName?: string;
  androidApkUrl?: string;
  androidPublish?: {
    applicationId: string;
    versionCode: number;
    versionName: string;
    apkUrl: string | null;
  };
  selfOnuReboot?: boolean;
};

type PortalAccount = {
  id: number;
  username: string;
  customer_name?: string;
  account_number?: string;
  status?: string;
  contact?: string;
  email?: string;
  profile?: string;
  price?: number;
  portal_enabled: number;
  has_pin: number;
  portal_must_change_password?: number;
  portal_last_login_at?: string | null;
  portal_session_active?: number;
};

function formatPortalLoginAt(raw?: string | null) {
  if (!raw) return 'Never';
  return formatLocalDateTime(raw);
}

const PAGE_SIZE = 15;

function toastLooksLikeError(message: string) {
  return /fail|error|could not|cannot|invalid|denied|rejected/i.test(message);
}

const DEFAULT_SETTINGS: PortalSettings = {
  title: 'PANORTH',
  subtitle: 'Internet Solutions',
  helpText:
    'Sign in with your account number and password. First time: use your registered mobile number. You can keep it or set a new password. Forgot it? Request a temporary password by SMS.',
  welcomeText: '',
  showBalance: true,
  showInvoices: true,
  showTickets: true,
  showCompany: true,
  sessionDays: 7,
  portalLink: '',
  autoPortalLink: '',
  theme: 'matrix',
  androidVersionCode: 0,
  androidVersionName: '1.0',
  androidApkUrl: '',
  selfOnuReboot: false,
};

const PORTAL_THEMES: { key: PortalThemeId; label: string; hint: string; Icon: typeof Binary }[] = [
  { key: 'matrix', label: 'Matrix Glass', hint: 'Current portal look · orange glass + matrix rain', Icon: Binary },
  { key: 'orbital', label: 'Orbital Net', hint: 'Satellites & towers · optical signal routing', Icon: Satellite },
];

function PortalRequestsPanel() {
  const [addons, setAddons] = useState<any[]>([]);
  const [reconnects, setReconnects] = useState<any[]>([]);
  const [extensions, setExtensions] = useState<any[]>([]);
  const [referrals, setReferrals] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  /** Staff may grant fewer days than asked; keyed by request id. */
  const [grantDays, setGrantDays] = useState<Record<number, string>>({});

  const extensionCap = (e: { daysRequested?: number }) => {
    const asked = Math.max(1, Math.floor(Number(e.daysRequested) || 3));
    return Math.min(asked, 3);
  };

  const load = () => {
    void api.get('/portal-requests/addons').then((r) => setAddons(r.data.items || [])).catch(() => setAddons([]));
    void api
      .get('/portal-requests/reconnects')
      .then((r) => setReconnects(r.data.items || []))
      .catch(() => setReconnects([]));
    void api
      .get('/portal-requests/extensions')
      .then((r) => setExtensions(r.data.items || []))
      .catch(() => setExtensions([]));
    void api
      .get('/portal-requests/referrals')
      .then((r) => setReferrals(r.data.items || []))
      .catch(() => setReferrals([]));
  };

  useEffect(() => {
    load();
  }, []);

  const decideAddon = async (id: number, decision: 'accept' | 'reject') => {
    await api.post(`/portal-requests/addons/${id}/decide`, { decision });
    setMsg(`Add-on ${decision}ed`);
    load();
  };
  const decideReconnect = async (id: number, decision: 'accept' | 'reject') => {
    await api.post(`/portal-requests/reconnects/${id}/decide`, { decision });
    setMsg(`Reconnect ${decision}ed`);
    load();
  };
  const decideExtension = async (id: number, decision: 'accept' | 'reject', days?: number) => {
    try {
      const r = await api.post(`/portal-requests/extensions/${id}/decide`, {
        decision,
        ...(decision === 'accept' && days != null ? { days } : {}),
      });
      setMsg(
        decision === 'accept'
          ? `Extension granted — ${r.data?.grantedDays} day(s), new due ${r.data?.newDue}`
          : 'Extension rejected'
      );
    } catch (e: any) {
      setMsg(e?.response?.data?.error || 'Could not decide this extension');
    }
    load();
  };
  const setReferralStatus = async (id: number, status: 'contacted' | 'dismissed') => {
    try {
      await api.post(`/portal-requests/referrals/${id}/status`, { status });
      setMsg(status === 'dismissed' ? 'Referral dismissed' : 'Referral marked contacted');
    } catch (e: any) {
      setMsg(e?.response?.data?.error || 'Could not update this referral');
    }
    load();
  };

  return (
    <div className="space-y-4">
      {msg && (
        <div
          className={`text-sm rounded-lg px-3 py-2 border ${
            /fail|error|could not|cannot/i.test(msg)
              ? 'bg-rose-50 text-rose-800 border-rose-100'
              : 'bg-brand-50 text-brand-800 border-brand-100'
          }`}
        >
          {msg}
        </div>
      )}
      <Card title="Add-on requests" icon={Zap}>
        <ul className="divide-y divide-slate-100">
          {addons.map((a) => (
            <li key={a.id} className="py-2.5 flex flex-wrap items-center gap-2 justify-between">
              <div className="text-sm">
                <div className="font-medium text-slate-800">
                  {a.customerName || 'Subscriber'}{' '}
                  <span className="font-mono text-xs text-slate-400">{a.accountNumber}</span>
                </div>
                <div className="text-xs text-slate-500">
                  {a.addonName} · {peso(a.price)}
                </div>
              </div>
              <div className="flex gap-1">
                <button type="button" className="btn-primary text-xs" onClick={() => void decideAddon(a.id, 'accept')}>
                  <Check size={14} /> Accept
                </button>
                <button type="button" className="btn-secondary text-xs" onClick={() => void decideAddon(a.id, 'reject')}>
                  <X size={14} /> Reject
                </button>
              </div>
            </li>
          ))}
          {!addons.length && <li className="py-6 text-center text-slate-400 text-sm">No pending add-ons.</li>}
        </ul>
      </Card>
      <Card title="Reconnect requests" icon={KeyRound}>
        <ul className="divide-y divide-slate-100">
          {reconnects.map((r) => (
            <li key={r.id} className="py-2.5 flex flex-wrap items-center gap-2 justify-between">
              <div className="text-sm">
                <div className="font-medium text-slate-800">
                  {r.customerName || 'Subscriber'}{' '}
                  <span className="font-mono text-xs text-slate-400">{r.accountNumber}</span>
                </div>
                <div className="text-xs text-slate-500">
                  Status {r.accountStatus || '—'}
                  {r.reason ? ` · ${r.reason}` : ''}
                </div>
              </div>
              <div className="flex gap-1">
                <button
                  type="button"
                  className="btn-primary text-xs"
                  onClick={() => void decideReconnect(r.id, 'accept')}
                >
                  <Check size={14} /> Accept
                </button>
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  onClick={() => void decideReconnect(r.id, 'reject')}
                >
                  <X size={14} /> Reject
                </button>
              </div>
            </li>
          ))}
          {!reconnects.length && (
            <li className="py-6 text-center text-slate-400 text-sm">No pending reconnects.</li>
          )}
        </ul>
      </Card>
      <Card title="Service extension requests" icon={CalendarClock}>
        <ul className="divide-y divide-slate-100">
          {extensions.map((e) => {
            const cap = extensionCap(e);
            const raw = grantDays[e.id];
            const days = Math.min(cap, Math.max(1, Math.floor(Number(raw) || cap)));
            return (
              <li key={e.id} className="py-2.5 flex flex-wrap items-center gap-2 justify-between">
                <div className="text-sm">
                  <div className="font-medium text-slate-800">
                    {e.customerName || 'Subscriber'}{' '}
                    <span className="font-mono text-xs text-slate-400">{e.accountNumber}</span>
                  </div>
                  <div className="text-xs text-slate-500">
                    Asked for {e.daysRequested} day{e.daysRequested === 1 ? '' : 's'} · status{' '}
                    {e.accountStatus || '—'} · due {e.subscriptionDue || '—'}
                    {e.reason ? ` · ${e.reason}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <label className="flex items-center gap-1 text-xs text-slate-500">
                    Days
                    <input
                      type="number"
                      min={1}
                      max={cap}
                      className="input w-16 py-1 text-xs"
                      aria-label={`Days to grant for ${e.customerName || e.accountNumber || 'this request'}`}
                      value={raw ?? String(cap)}
                      onChange={(ev) => setGrantDays((prev) => ({ ...prev, [e.id]: ev.target.value }))}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn-primary text-xs"
                    onClick={() => void decideExtension(e.id, 'accept', days)}
                  >
                    <Check size={14} /> Accept
                  </button>
                  <button
                    type="button"
                    className="btn-secondary text-xs"
                    onClick={() => void decideExtension(e.id, 'reject')}
                  >
                    <X size={14} /> Reject
                  </button>
                </div>
              </li>
            );
          })}
          {!extensions.length && (
            <li className="py-6 text-center text-slate-400 text-sm">No pending extensions.</li>
          )}
        </ul>
        <p className="text-xs text-slate-400 pt-2 border-t border-slate-100 inline-flex items-center gap-1">
          Leftover extension requests
          <InfoButton title="Service extensions" helpTopic="portal-extensions" label="About service extensions">
            <p>New requests are approved automatically: 3 days each, up to 3 times until the subscriber pays. After the third, an unpaid account goes non-payment and is disabled.</p>
            <p>Only requests left over from before that rule appear here. Accept grants the days you enter (at most 3, and never more than they asked). The 3-use limit still applies.</p>
          </InfoButton>
        </p>
      </Card>
      <Card title="Referral leads" icon={Users}>
        <ul className="divide-y divide-slate-100">
          {referrals.map((r) => (
            <li key={r.id} className="py-2.5 flex flex-wrap items-center gap-2 justify-between text-sm">
              <div>
                <div className="font-medium text-slate-800">
                  {r.name} · {r.contact}
                </div>
                <div className="text-xs text-slate-500">
                  via {r.referrerName || '—'} ({r.referrerAccount || r.code})
                  {r.address ? ` · ${r.address}` : ''}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <StatusBadge status={r.status || 'pending'} />
                {r.status !== 'contacted' && r.status !== 'dismissed' && (
                  <button
                    type="button"
                    className="btn-secondary text-xs"
                    onClick={() => void setReferralStatus(r.id, 'contacted')}
                  >
                    Contacted
                  </button>
                )}
                {r.status !== 'dismissed' && (
                  <button
                    type="button"
                    className="btn-secondary text-xs"
                    onClick={() => void setReferralStatus(r.id, 'dismissed')}
                  >
                    Dismiss
                  </button>
                )}
              </div>
            </li>
          ))}
          {!referrals.length && <li className="py-6 text-center text-slate-400 text-sm">No referrals yet.</li>}
        </ul>
      </Card>
    </div>
  );
}

function PortalOutageAdminPanel() {
  const [notices, setNotices] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const [expiryDraft, setExpiryDraft] = useState<Record<number, string>>({});

  const load = () => {
    void api
      .get('/outage-notices')
      .then((r) => setNotices(r.data.notices || []))
      .catch(() => setNotices([]));
  };

  useEffect(() => {
    load();
  }, []);

  const resolve = async (id: number) => {
    setMsg('');
    try {
      await api.post(`/outage-notices/${id}/resolve`, {});
      setMsg('Notice resolved.');
      load();
    } catch (e: any) {
      setMsg(e?.response?.data?.error || 'Could not resolve this notice');
    }
  };

  const saveExpiry = async (id: number) => {
    setMsg('');
    try {
      const raw = expiryDraft[id];
      await api.put(`/outage-notices/${id}/expiry`, { expiresAt: raw ? new Date(raw).toISOString() : null });
      setMsg(raw ? 'Expiry saved.' : 'Expiry cleared.');
      load();
    } catch (e: any) {
      setMsg(e?.response?.data?.error || 'Could not save expiry');
    }
  };

  return (
    <Card
      title="Outage notices"
      icon={Globe2}
      className="mt-4"
      infoTitle="Outage notices"
      info={
        <p>Resolve a notice to hide it from subscriber portals. Set an expiry so it drops off automatically. Notices sent to selected subscribers stay limited to those accounts.</p>
      }
    >
      {msg && <p className="text-sm text-slate-600 mb-3">{msg}</p>}
      <ul className="divide-y divide-slate-100">
        {notices.map((n) => {
          const resolved = !!n.resolvedAt || n.status === 'resolved';
          return (
            <li key={n.id} className="py-3 flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
              <div className="min-w-0">
                <div className="font-medium text-slate-800 break-words">{n.title}</div>
                <div className="text-xs text-slate-500 mt-0.5">
                  {n.recipientCount || 0} recipient{(n.recipientCount || 0) === 1 ? '' : 's'}
                  {(n.clientIds || []).length ? ` · ${n.clientIds.length} selected subscriber${n.clientIds.length === 1 ? '' : 's'}` : ' · whole NAP'}
                  {n.expiresAt ? ` · expires ${formatLocalDateTime(n.expiresAt)}` : ''}
                  {resolved ? ' · resolved' : ''}
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-2 sm:items-center shrink-0">
                <input
                  type="datetime-local"
                  className="input text-sm min-h-[44px] w-full sm:w-52"
                  value={expiryDraft[n.id] ?? (n.expiresAt ? String(n.expiresAt).slice(0, 16) : '')}
                  onChange={(e) => setExpiryDraft((d) => ({ ...d, [n.id]: e.target.value }))}
                />
                <button
                  type="button"
                  className="btn-secondary !min-h-[44px] !py-2.5 w-full sm:w-auto"
                  onClick={() => void saveExpiry(n.id)}
                >
                  Save expiry
                </button>
                {!resolved && (
                  <button
                    type="button"
                    className="btn-primary !min-h-[44px] !py-2.5 w-full sm:w-auto"
                    onClick={() => void resolve(n.id)}
                  >
                    Resolve
                  </button>
                )}
              </div>
            </li>
          );
        })}
        {!notices.length && <li className="py-6 text-center text-slate-400 text-sm">No outage notices yet.</li>}
      </ul>
    </Card>
  );
}

export default function PortalAdmin() {
  const [tab, setTab] = useState<'accounts' | 'plans' | 'settings' | 'requests' | 'payments'>(() => {
    try {
      const t = new URLSearchParams(window.location.search).get('tab');
      if (t === 'plans' || t === 'settings' || t === 'accounts' || t === 'requests' || t === 'payments') return t;
    } catch {
      /* ignore */
    }
    return 'accounts';
  });
  const [accounts, setAccounts] = useState<PortalAccount[]>([]);
  const [planRequests, setPlanRequests] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [settings, setSettings] = useState<PortalSettings>(DEFAULT_SETTINGS);
  const [busySettings, setBusySettings] = useState(false);
  const [toast, setToast] = useState('');
  const [toastTone, setToastTone] = useState<'ok' | 'error'>('ok');
  const [accountPage, setAccountPage] = useState(1);
  const [planPage, setPlanPage] = useState(1);
  const [accountsError, setAccountsError] = useState('');
  const [plansError, setPlansError] = useState('');
  const [edit, setEdit] = useState<Partial<PortalAccount> & { password?: string } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [liveStatus, setLiveStatus] = useState<'connecting' | 'live' | 'retry'>('connecting');
  const [autoBusy, setAutoBusy] = useState(false);
  const [infoSubscriberId, setInfoSubscriberId] = useState<number | null>(null);

  const show = (m: string, tone?: 'ok' | 'error') => {
    setToast(m);
    setToastTone(tone || (toastLooksLikeError(m) ? 'error' : 'ok'));
    setTimeout(() => setToast(''), 4000);
  };

  const loadAccounts = () =>
    api
      .get('/client-portal/accounts')
      .then((r) => {
        setAccounts(r.data || []);
        setAccountsError('');
      })
      .catch((e) => {
        setAccounts([]);
        setAccountsError(e?.response?.data?.error || 'Could not load portal accounts');
      });

  const loadPlanRequests = () =>
    api
      .get('/client-portal/plan-changes', { params: { status: 'all' } })
      .then((r) => {
        setPlanRequests(r.data.requests || []);
        setPlansError('');
      })
      .catch((e) => {
        setPlanRequests([]);
        setPlansError(e?.response?.data?.error || 'Could not load plan-change requests');
      });

  const loadSettings = () =>
    api
      .get('/client-portal/settings')
      .then((r) => {
        const theme = r.data?.theme === 'orbital' ? 'orbital' : 'matrix';
        setSettings({ ...DEFAULT_SETTINGS, ...r.data, theme });
      })
      .catch(() => undefined);

  useEffect(() => {
    loadAccounts();
    loadSettings();
    loadPlanRequests();
  }, []);

  // Realtime: new/updated portal plan-change requests without refresh.
  useEffect(() => {
    const token = localStorage.getItem('mt_token') || '';
    const stop = subscribePortalLive({
      path: '/client-portal/events',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      onStatus: setLiveStatus,
      onEvent: (event, data) => {
        if (event === 'plan_change' || data?.type === 'plan_change') {
          loadPlanRequests();
          if (data?.action === 'created') {
            show(`New plan-change request${data?.payload?.toPlan ? `: → ${data.payload.toPlan}` : ''}`);
          }
        }
        if (event === 'ticket' || data?.type === 'ticket') {
          // Keep list fresh if staff is watching portal admin; Job Orders also benefits from toast.
          if (data?.action === 'created') {
            show(`New portal support ticket${data?.payload?.number ? ` ${data.payload.number}` : ''}`);
          }
        }
      },
    });
    return stop;
  }, []);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return accounts.filter((a) => {
      if (filter === 'enabled' && !a.portal_enabled) return false;
      if (filter === 'disabled' && a.portal_enabled) return false;
      if (!needle) return true;
      const hay = [a.username, a.customer_name, a.account_number, a.contact, a.email, a.status]
        .map((x) => String(x || '').toLowerCase())
        .join(' ');
      return hay.includes(needle);
    });
  }, [accounts, q, filter]);

  const enabledCount = accounts.filter((a) => a.portal_enabled).length;
  const accountPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pagedAccounts = filtered.slice((accountPage - 1) * PAGE_SIZE, accountPage * PAGE_SIZE);
  const planPages = Math.max(1, Math.ceil(planRequests.length / PAGE_SIZE));
  const pagedPlans = planRequests.slice((planPage - 1) * PAGE_SIZE, planPage * PAGE_SIZE);

  useEffect(() => {
    setAccountPage(1);
  }, [q, filter]);

  const saveSettings = async () => {
    setBusySettings(true);
    try {
      const r = await api.put('/client-portal/settings', settings);
      const theme = r.data?.theme === 'orbital' ? 'orbital' : 'matrix';
      setSettings({ ...DEFAULT_SETTINGS, ...r.data, theme });
      show('Portal page settings saved');
    } catch (e: any) {
      show(e?.response?.data?.error || 'Could not save settings');
    } finally {
      setBusySettings(false);
    }
  };

  const saveAccount = async () => {
    if (!edit?.id) return;
    const body: any = {
      customer_name: edit.customer_name,
      account_number: edit.account_number,
      contact: edit.contact,
      email: edit.email,
      portal_enabled: !!edit.portal_enabled,
    };
    if (edit.password && String(edit.password).trim()) body.password = String(edit.password).trim();
    try {
      await api.put(`/client-portal/accounts/${edit.id}`, body);
      setEdit(null);
      show('Portal account updated');
      loadAccounts();
    } catch (e: any) {
      show(e?.response?.data?.error || 'Could not update account');
    }
  };

  const createAccount = async (form: {
    pppoe_user_id: string;
    password: string;
    account_number: string;
    useDefaultPassword: boolean;
  }) => {
    const id = Number(form.pppoe_user_id);
    if (!id) {
      show('Select a subscriber');
      return;
    }
    try {
      await api.put(`/client-portal/accounts/${id}`, {
        portal_enabled: true,
        useDefaultPassword: form.useDefaultPassword,
        ...(form.useDefaultPassword ? {} : { password: form.password }),
        ...(form.account_number.trim() ? { account_number: form.account_number.trim() } : {}),
      });
      setCreateOpen(false);
      show(
        form.useDefaultPassword
          ? 'Portal access enabled — default password is their phone number'
          : 'Portal access enabled'
      );
      loadAccounts();
    } catch (e: any) {
      show(e?.response?.data?.error || 'Could not enable portal');
    }
  };

  const disable = async (id: number) => {
    if (!confirm('Disable portal access and clear password for this subscriber?')) return;
    try {
      await api.post('/client-portal/disable', { pppoe_user_id: id });
      show('Portal disabled');
      loadAccounts();
    } catch (e: any) {
      show(e?.response?.data?.error || 'Failed');
    }
  };

  const resetDefaultPassword = async (id: number) => {
    if (!confirm('Reset portal password to the subscriber’s phone number? They can keep it or set a new password on next login.')) {
      return;
    }
    try {
      await api.post(`/client-portal/accounts/${id}/reset-default-password`);
      show('Password reset to phone number');
      loadAccounts();
      setEdit(null);
    } catch (e: any) {
      show(e?.response?.data?.error || 'Could not reset password');
    }
  };

  const autoProvision = async () => {
    if (
      !confirm(
        'Auto-create portal logins for all subscribers with an account number and phone?\n\nUsername = account number\nDefault password = phone number (they can keep it or set a new one on first login)'
      )
    ) {
      return;
    }
    setAutoBusy(true);
    try {
      const r = await api.post('/client-portal/auto-provision');
      show(`Auto-created ${r.data?.created ?? 0} portal login(s)`);
      loadAccounts();
    } catch (e: any) {
      show(e?.response?.data?.error || 'Auto-create failed');
    } finally {
      setAutoBusy(false);
    }
  };

  const pendingPlans = planRequests.filter((r) => r.status === 'pending').length;

  const acceptPlan = async (id: number) => {
    if (!confirm('Accept this plan change? Prorated balance will replace open invoices.')) return;
    try {
      const r = await api.post(`/client-portal/plan-changes/${id}/accept`, {});
      show(`Plan updated · new balance ${peso(r.data?.proration?.proratedBalance || 0)}`);
      loadPlanRequests();
    } catch (e: any) {
      show(e?.response?.data?.error || 'Accept failed');
    }
  };

  const rejectPlan = async (id: number) => {
    const note = prompt('Reject reason (optional)') || '';
    try {
      await api.post(`/client-portal/plan-changes/${id}/reject`, { note });
      show('Plan change rejected');
      loadPlanRequests();
    } catch (e: any) {
      show(e?.response?.data?.error || 'Reject failed');
    }
  };

  return (
    <Layout title="Subscriber Portal">
      <PageHeader
        title="Subscriber Portal"
        icon={Globe2}
        infoTopic="portal-accounts"
        info={
          <p>Portal logins auto-use account number + phone. Subscribers set their own password after first login.</p>
        }
      />

      {toast && (
        <div
          className={`mb-4 text-sm rounded-lg px-3 py-2 border ${
            toastTone === 'error'
              ? 'bg-rose-50 text-rose-800 border-rose-100'
              : 'bg-brand-50 text-brand-800 border-brand-100'
          }`}
        >
          {toast}
        </div>
      )}

      <div className="mb-4 flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
        <TabBar
          className="min-w-0 flex-1"
          active={tab}
          onChange={setTab}
          tabs={[
            { key: 'accounts', label: 'Accounts', icon: Users, badge: `(${enabledCount}/${accounts.length})` },
            { key: 'plans', label: 'Plan changes', icon: Zap, badge: pendingPlans > 0 ? `(${pendingPlans})` : undefined },
            { key: 'requests', label: 'Requests', icon: Globe2 },
            { key: 'payments', label: 'Payments', icon: Wallet },
            { key: 'settings', label: 'Portal page', icon: Settings2 },
          ]}
        />
        <div className="flex items-center gap-2 shrink-0 md:pb-1.5">
          <a
            href="/portal"
            target="_blank"
            rel="noreferrer"
            className="btn-secondary"
          >
            <ExternalLink size={16} /> Open /portal
          </a>
          <span
            className={`text-[11px] font-medium px-2 py-1 rounded-full ring-1 ${
              liveStatus === 'live'
                ? 'text-emerald-700 bg-emerald-50 ring-emerald-200'
                : liveStatus === 'retry'
                  ? 'text-amber-700 bg-amber-50 ring-amber-200'
                  : 'text-slate-500 bg-slate-50 ring-slate-200'
            }`}
            title="Live updates from subscriber portal"
          >
            {liveStatus === 'live' ? '● Live' : liveStatus === 'retry' ? '○ Reconnecting…' : '○ Connecting…'}
          </span>
        </div>
      </div>

      {tab === 'accounts' && (
        <Card title="Portal accounts" icon={KeyRound} noPadding>
          <ActionBar
            search={{
              value: q,
              onChange: setQ,
              placeholder: 'Search name, account, contact…',
              className: 'w-56',
            }}
            filters={
              <select className="input w-full md:w-36" value={filter} onChange={(e) => setFilter(e.target.value as any)}>
                <option value="all">All</option>
                <option value="enabled">Portal on</option>
                <option value="disabled">Portal off</option>
              </select>
            }
            primary={{
              key: 'enable',
              label: 'Enable access',
              shortLabel: 'Enable',
              icon: Plus,
              onClick: () => setCreateOpen(true),
            }}
            actions={[
              {
                key: 'auto',
                label: autoBusy ? 'Creating…' : 'Auto-create all',
                icon: KeyRound,
                onClick: () => void autoProvision(),
                disabled: autoBusy,
                loading: autoBusy,
                loadingLabel: 'Creating…',
              },
            ]}
            meta={
              <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                Default login
                <InfoButton title="Portal login" helpTopic="portal-accounts" label="About portal login">
                  <p>Default login is account number + phone. After first login they can keep it or set a new password. Manage contacts in PPPoE.</p>
                </InfoButton>
                <Link to="/pppoe" className="text-brand-600 hover:underline">PPPoE</Link>
              </span>
            }
            sheetTitle="Portal account actions"
          />

          {accountsError && (
            <div className="mx-5 mt-3 text-sm rounded-lg px-3 py-2 bg-rose-50 text-rose-800 border border-rose-100 flex flex-col sm:flex-row gap-2">
              <span className="flex-1">{accountsError}</span>
              <button type="button" className="btn-secondary min-h-[44px]" onClick={() => loadAccounts()}>
                Retry
              </button>
            </div>
          )}

          <div className="lg:hidden p-4 space-y-3">
            {pagedAccounts.map((a) => (
              <div key={a.id} className="rounded-xl border border-slate-200 p-3 space-y-2">
                <button
                  type="button"
                  className="font-medium text-brand-700 text-left min-h-[44px]"
                  onClick={() => setInfoSubscriberId(a.id)}
                >
                  {a.customer_name || a.username}
                </button>
                <div className="text-xs text-slate-400 font-mono">{a.username}</div>
                <div className="text-xs text-slate-600">
                  {a.account_number || '—'} · {a.contact || '—'}
                </div>
                <div className="flex flex-wrap gap-2 items-center">
                  <StatusBadge status={a.status || '—'} />
                  <span className="text-xs text-slate-500">
                    {a.portal_enabled ? `Portal on${a.has_pin ? '' : ' (no password)'}` : 'Portal off'}
                  </span>
                </div>
                <div className="text-xs text-slate-500">{formatPortalLoginAt(a.portal_last_login_at)}</div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="btn-ghost min-h-[44px] min-w-[44px]"
                    title="Edit"
                    onClick={() => setEdit({ ...a, password: '' })}
                  >
                    <Pencil size={16} />
                  </button>
                  {!!a.portal_enabled && (
                    <button type="button" className="btn-ghost text-rose-600 min-h-[44px]" onClick={() => disable(a.id)}>
                      Disable
                    </button>
                  )}
                </div>
              </div>
            ))}
            {!pagedAccounts.length && !accountsError && (
              <p className="py-8 text-center text-slate-400 text-sm">
                No subscribers match. Enable access for a PPPoE user to create a portal login.
              </p>
            )}
          </div>

          <div className="hidden lg:block overflow-x-auto p-5 pt-3">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-400 bg-slate-50 border-b border-slate-100">
                  <th className="px-3 py-2.5">Subscriber</th>
                  <th className="px-3 py-2.5">Account #</th>
                  <th className="px-3 py-2.5">Contact</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Portal</th>
                  <th className="px-3 py-2.5">Login</th>
                  <th className="px-3 py-2.5">Last logged in</th>
                  <th className="px-3 py-2.5 w-28" />
                </tr>
              </thead>
              <tbody>
                {pagedAccounts.map((a) => (
                  <tr key={a.id} className="border-b border-slate-50">
                    <td className="px-3 py-2.5">
                      <button
                        type="button"
                        className="font-medium text-brand-700 hover:underline text-left"
                        title="Open subscriber details"
                        onClick={() => setInfoSubscriberId(a.id)}
                      >
                        {a.customer_name || a.username}
                      </button>
                      <div className="text-xs text-slate-400 font-mono">{a.username}</div>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs">{a.account_number || '—'}</td>
                    <td className="px-3 py-2.5 text-slate-600">
                      <div>{a.contact || '—'}</div>
                      {a.email && <div className="text-xs text-slate-400">{a.email}</div>}
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusBadge status={a.status || '—'} />
                    </td>
                    <td className="px-3 py-2.5">
                      {a.portal_enabled ? (
                        <div className="space-y-1">
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded">
                            On{a.has_pin ? '' : ' (no password)'}
                          </span>
                          {!!a.portal_must_change_password && (
                            <div className="text-[11px] text-amber-700">Must change password</div>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">Off</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      {a.portal_enabled ? (
                        a.portal_session_active ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded">
                            Logged in
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 bg-slate-100 px-2 py-0.5 rounded">
                            Offline
                          </span>
                        )
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                      {formatPortalLoginAt(a.portal_last_login_at)}
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-1">
                      <button
                        type="button"
                        className="btn-ghost"
                        title="Edit"
                        onClick={() => setEdit({ ...a, password: '' })}
                      >
                        <Pencil size={14} />
                      </button>
                      {!!a.portal_enabled && (
                        <button type="button" className="btn-ghost text-rose-600" onClick={() => disable(a.id)}>
                          Disable
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {!pagedAccounts.length && (
                  <tr>
                    <td colSpan={8} className="px-3 py-10 text-center text-slate-400">
                      {accountsError
                        ? 'Could not load portal accounts.'
                        : 'No subscribers match. Enable access for a PPPoE user to create a portal login.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {filtered.length > PAGE_SIZE && (
            <div className="flex items-center justify-between gap-2 px-4 pb-4">
              <button
                type="button"
                className="btn-secondary !min-h-[44px]"
                disabled={accountPage <= 1}
                onClick={() => setAccountPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </button>
              <span className="text-xs text-slate-500">
                Page {accountPage} of {accountPages}
              </span>
              <button
                type="button"
                className="btn-secondary !min-h-[44px]"
                disabled={accountPage >= accountPages}
                onClick={() => setAccountPage((p) => Math.min(accountPages, p + 1))}
              >
                Next
              </button>
            </div>
          )}
        </Card>
      )}

      {tab === 'plans' && (
        <Card
          title="Plan change requests"
          icon={Zap}
          infoTitle="Plan-change proration"
          infoTopic="portal-proration"
          info={
            <p>Subscribers request plan changes from /portal. Accepting applies the new plan and replaces open invoices with a 30-day proration (consumed days × old rate + remaining days × new rate).</p>
          }
        >
          {plansError && (
            <div className="mb-3 text-sm rounded-lg px-3 py-2 bg-rose-50 text-rose-800 border border-rose-100 flex flex-col sm:flex-row gap-2">
              <span className="flex-1">{plansError}</span>
              <button type="button" className="btn-secondary min-h-[44px]" onClick={() => loadPlanRequests()}>
                Retry
              </button>
            </div>
          )}
          <div className="lg:hidden space-y-3">
            {pagedPlans.map((r) => (
              <div key={r.id} className="rounded-xl border border-slate-200 p-3 space-y-2">
                <div className="font-medium text-slate-800">{r.customer_name || r.username || '—'}</div>
                <div className="text-xs text-slate-400 font-mono">{r.account_number || r.username}</div>
                <div className="text-sm">
                  {r.from_plan || '—'} → {r.to_plan}
                </div>
                <div className="text-xs text-slate-500">
                  {peso(r.prorated_balance)} · {formatLocalDateTime(r.created_at)}
                </div>
                <StatusBadge status={r.status} />
                {r.status === 'pending' && (
                  <div className="flex gap-2">
                    <button type="button" className="btn-primary min-h-[44px] text-xs" onClick={() => acceptPlan(r.id)}>
                      <Check size={14} /> Accept
                    </button>
                    <button type="button" className="btn-ghost text-rose-600 min-h-[44px]" onClick={() => rejectPlan(r.id)}>
                      <X size={14} /> Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
            {!pagedPlans.length && !plansError && (
              <p className="py-8 text-center text-slate-400 text-sm">No plan-change requests yet.</p>
            )}
          </div>
          <div className="hidden lg:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-400 bg-slate-50 border-b border-slate-100">
                  <th className="px-3 py-2.5">Subscriber</th>
                  <th className="px-3 py-2.5">Change</th>
                  <th className="px-3 py-2.5">Proration</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 w-36" />
                </tr>
              </thead>
              <tbody>
                {pagedPlans.map((r) => (
                  <tr key={r.id} className="border-b border-slate-50">
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-800">{r.customer_name || r.username || '—'}</div>
                      <div className="text-xs text-slate-400 font-mono">{r.account_number || r.username}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-800">
                        {r.from_plan || '—'} → {r.to_plan}
                      </div>
                      <div className="text-xs text-slate-500">
                        {peso(r.from_price)} → {peso(r.to_price)} · due {r.subscription_due || '—'}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-slate-600">
                      <div className="font-semibold text-slate-800">{peso(r.prorated_balance)}</div>
                      <div className="text-xs">
                        {r.consumed_days}d @ old + {r.remaining_days}d @ new
                      </div>
                    </td>
                    <td className="px-3 py-2.5 capitalize">
                      <StatusBadge status={r.status} />
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {formatLocalDateTime(r.created_at)}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-1">
                      {r.status === 'pending' && (
                        <>
                          <button type="button" className="btn-primary !px-2 !py-1 text-xs" onClick={() => acceptPlan(r.id)}>
                            <Check size={14} /> Accept
                          </button>
                          <button type="button" className="btn-ghost text-rose-600" onClick={() => rejectPlan(r.id)}>
                            <X size={14} />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {!pagedPlans.length && (
                  <tr>
                    <td colSpan={5} className="px-3 py-10 text-center text-slate-400">
                      {plansError ? 'Could not load plan-change requests.' : 'No plan-change requests yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {planRequests.length > PAGE_SIZE && (
            <div className="flex items-center justify-between gap-2 pt-3">
              <button
                type="button"
                className="btn-secondary !min-h-[44px]"
                disabled={planPage <= 1}
                onClick={() => setPlanPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </button>
              <span className="text-xs text-slate-500">
                Page {planPage} of {planPages}
              </span>
              <button
                type="button"
                className="btn-secondary !min-h-[44px]"
                disabled={planPage >= planPages}
                onClick={() => setPlanPage((p) => Math.min(planPages, p + 1))}
              >
                Next
              </button>
            </div>
          )}
        </Card>
      )}

      {tab === 'requests' && <PortalRequestsPanel />}

      {tab === 'payments' && <PortalPaymentsPanel onToast={show} />}

      {tab === 'settings' && (
        <Card
          title="Portal page settings"
          icon={Settings2}
          infoTopic="portal-accounts"
          info={
            <p>These appear on the public subscriber login at /portal. Company name and pay numbers still come from Company settings.</p>
          }
        >
          <div className="grid md:grid-cols-2 gap-4">
            <FormField
              label="Portal link"
              hint="Leave blank to auto-detect."
              info="Used in SMS / notifications as {portal_url}. Leave blank to auto-detect from Public URL / Cloudflare. Prefer without https://"
              infoTopic="portal-accounts"
            >
              <input
                className="input font-mono text-sm"
                value={settings.portalLink}
                onChange={(e) => setSettings({ ...settings, portalLink: e.target.value })}
                placeholder={settings.autoPortalLink || 'billing.example.com/portal'}
              />
              <p className="text-xs text-slate-400 mt-1">
                Effective link:{' '}
                <code className="text-slate-600">
                  {settings.portalLink?.trim() || settings.autoPortalLink || 'portal'}
                </code>
                {!settings.portalLink?.trim() && settings.autoPortalLink ? ' (auto)' : ''}
              </p>
            </FormField>
            <FormField label="Login title">
              <input
                className="input"
                value={settings.title}
                onChange={(e) => setSettings({ ...settings, title: e.target.value })}
              />
            </FormField>
            <FormField label="Subtitle" hint="Defaults to product name if blank">
              <input
                className="input"
                value={settings.subtitle}
                onChange={(e) => setSettings({ ...settings, subtitle: e.target.value })}
                placeholder="Optional"
              />
            </FormField>
            <FormField label="Help text under sign-in">
              <input
                className="input"
                value={settings.helpText}
                onChange={(e) => setSettings({ ...settings, helpText: e.target.value })}
              />
            </FormField>
            <FormField label="Session length (days)" hint="1–90">
              <input
                type="number"
                min={1}
                max={90}
                className="input"
                value={settings.sessionDays}
                onChange={(e) => setSettings({ ...settings, sessionDays: Number(e.target.value) || 7 })}
              />
            </FormField>
            <FormField label="Welcome note (after login)">
              <textarea
                className="input min-h-[80px]"
                value={settings.welcomeText}
                onChange={(e) => setSettings({ ...settings, welcomeText: e.target.value })}
                placeholder="Optional message shown on the dashboard"
              />
            </FormField>
            <div className="space-y-2">
              <div className="text-sm font-medium text-slate-700">Dashboard sections</div>
              {(
                [
                  ['showBalance', 'Balance due'],
                  ['showInvoices', 'Statement of account'],
                  ['showTickets', 'Support tickets'],
                  ['showCompany', 'Company / payment contacts'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={!!settings[key]}
                    onChange={(e) => setSettings({ ...settings, [key]: e.target.checked })}
                  />
                  {label}
                </label>
              ))}
              <label className="flex items-start gap-2 text-sm text-slate-700 pt-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={!!settings.selfOnuReboot}
                  onChange={(e) => setSettings({ ...settings, selfOnuReboot: e.target.checked })}
                />
                <span className="inline-flex items-center gap-1 flex-wrap">
                  Allow subscriber self-service ONU reboot
                  <InfoButton title="Self-service ONU reboot" helpTopic="onu-reboot" label="About self-service ONU reboot">
                    <p>Off by default. When enabled, subscribers can reboot their own ONU from /portal after confirming. Billing-disabled, suspended, and inactive lines stay blocked, and the same 60-second cooldown as staff reboots applies.</p>
                  </InfoButton>
                </span>
              </label>
            </div>
            <div className="md:col-span-2 rounded-xl border border-slate-200 bg-slate-50/80 p-4 space-y-3">
              <div className="text-sm font-semibold text-slate-800 inline-flex items-center gap-1">
                PANORTH Android app
                <InfoButton title="PANORTH Android app" helpTopic="portal-accounts" label="About PANORTH Android updates">
                  <p>Subscribers who install the native PANORTH APK (com.tsogs.panorth) are prompted to update when the published build number is higher than what they have. Installing the new APK replaces the app in place — no uninstall required. Set version code to 0 to disable update prompts.</p>
                </InfoButton>
              </div>
              <div className="grid sm:grid-cols-3 gap-3">
                <FormField
                  label="Published version code"
                  hint="0 disables prompts"
                  info="Must exceed installed APK build. Set to 0 to disable update prompts."
                  infoTopic="portal-accounts"
                >
                  <input
                    type="number"
                    min={0}
                    className="input font-mono"
                    value={settings.androidVersionCode ?? 0}
                    onChange={(e) =>
                      setSettings({ ...settings, androidVersionCode: Math.max(0, Number(e.target.value) || 0) })
                    }
                  />
                </FormField>
                <FormField label="Version name">
                  <input
                    className="input font-mono text-sm"
                    value={settings.androidVersionName ?? '1.0'}
                    onChange={(e) => setSettings({ ...settings, androidVersionName: e.target.value })}
                  />
                </FormField>
                <FormField label="APK download URL" hint="HTTPS .apk link">
                  <input
                    className="input font-mono text-sm"
                    value={settings.androidApkUrl ?? ''}
                    onChange={(e) => setSettings({ ...settings, androidApkUrl: e.target.value })}
                    placeholder="https://…/panorth-debug.apk"
                  />
                </FormField>
              </div>
              {settings.androidPublish?.apkUrl || settings.androidPublish?.versionCode ? (
                <p className="text-xs text-slate-500">
                  Effective for phones: build{' '}
                  <code className="text-slate-700">{settings.androidPublish?.versionCode ?? 0}</code>
                  {settings.androidPublish?.apkUrl ? (
                    <>
                      {' '}
                      ·{' '}
                      <a
                        className="text-brand-600 hover:underline"
                        href={settings.androidPublish.apkUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        APK link
                      </a>
                    </>
                  ) : (
                    ' · no APK URL (set URL or PORTAL_ANDROID_APK_URL on server)'
                  )}
                </p>
              ) : null}
            </div>
            <div className="md:col-span-2 space-y-2">
              <div className="text-sm font-medium text-slate-700 inline-flex items-center gap-1">
                Portal theme
                <InfoButton title="Portal theme" helpTopic="portal-accounts" label="About portal theme">
                  <p>Changes the look of the public subscriber portal at /portal.</p>
                </InfoButton>
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                {PORTAL_THEMES.map(({ key, label, hint, Icon }) => {
                  const active = settings.theme === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSettings({ ...settings, theme: key })}
                      className={`flex items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition ${
                        active
                          ? 'border-brand-500 bg-brand-50/40 ring-1 ring-brand-400/40'
                          : 'border-slate-200 bg-slate-50/60 hover:border-slate-300 hover:bg-white'
                      }`}
                    >
                      <span
                        className={`mt-0.5 flex h-9 w-9 items-center justify-center rounded-lg shrink-0 ${
                          active ? 'bg-brand-500 text-white' : 'bg-white text-slate-500 border border-slate-200'
                        }`}
                      >
                        <Icon size={18} />
                      </span>
                      <span className="min-w-0">
                        <span className={`block text-sm font-semibold ${active ? 'text-brand-700' : 'text-slate-800'}`}>
                          {label}
                        </span>
                        <span className="block text-xs text-slate-500 mt-0.5 leading-relaxed">{hint}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="mt-4 flex justify-end">
            <button type="button" className="btn-primary" disabled={busySettings} onClick={saveSettings}>
              <Save size={16} /> {busySettings ? 'Saving…' : 'Save settings'}
            </button>
          </div>
        </Card>
      )}

      {tab === 'settings' && <PortalOutageAdminPanel />}

      {edit && (
        <Modal
          title="Edit portal account"
          onClose={() => setEdit(null)}
          footer={<ModalFooter onCancel={() => setEdit(null)} onConfirm={saveAccount} confirmLabel="Save" />}
        >
          <div className="space-y-3">
            <p className="text-sm text-slate-500">
              PPPoE user: <span className="font-mono text-slate-700">{edit.username}</span>
            </p>
            <FormField label="Customer name">
              <input
                className="input"
                value={edit.customer_name || ''}
                onChange={(e) => setEdit({ ...edit, customer_name: e.target.value })}
              />
            </FormField>
            <FormField label="Account number" hint="Sign-in username">
              <input
                className="input"
                value={edit.account_number || ''}
                onChange={(e) => setEdit({ ...edit, account_number: e.target.value })}
              />
            </FormField>
            <FormField label="Contact">
              <input
                className="input"
                value={edit.contact || ''}
                onChange={(e) => setEdit({ ...edit, contact: e.target.value })}
              />
            </FormField>
            <FormField label="Email">
              <input
                className="input"
                type="email"
                value={edit.email || ''}
                onChange={(e) => setEdit({ ...edit, email: e.target.value })}
              />
            </FormField>
            <FormField
              label="New password"
              hint="Leave blank to keep current."
            >
              <input
                className="input"
                type="password"
                value={edit.password || ''}
                onChange={(e) => setEdit({ ...edit, password: e.target.value })}
                placeholder={edit.has_pin ? '••••••••' : 'Set a password'}
                autoComplete="new-password"
              />
            </FormField>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={!!edit.portal_enabled}
                onChange={(e) => setEdit({ ...edit, portal_enabled: e.target.checked ? 1 : 0 })}
              />
              Portal access enabled
            </label>
            {!!edit.portal_enabled && (
              <button
                type="button"
                className="btn-secondary w-full"
                onClick={() => edit.id && void resetDefaultPassword(edit.id)}
              >
                Reset password to phone number
              </button>
            )}
            {!!edit.portal_must_change_password && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">
                Subscriber will confirm or change their password on next portal login.
              </p>
            )}
          </div>
        </Modal>
      )}

      {createOpen && (
        <EnablePortalModal
          accounts={accounts}
          onClose={() => setCreateOpen(false)}
          onSave={createAccount}
        />
      )}
      <SubscriberInfoDrawer subscriberId={infoSubscriberId} onClose={() => setInfoSubscriberId(null)} />
    </Layout>
  );
}

function EnablePortalModal({
  accounts,
  onClose,
  onSave,
}: {
  accounts: PortalAccount[];
  onClose: () => void;
  onSave: (form: {
    pppoe_user_id: string;
    password: string;
    account_number: string;
    useDefaultPassword: boolean;
  }) => Promise<void>;
}) {
  const [pppoe_user_id, setId] = useState('');
  const [password, setPassword] = useState('');
  const [account_number, setAccount] = useState('');
  const [useDefaultPassword, setUseDefault] = useState(true);
  const [busy, setBusy] = useState(false);
  const [phonePreview, setPhonePreview] = useState('');

  const candidates = accounts.filter((a) => !a.portal_enabled);

  useEffect(() => {
    const row = accounts.find((a) => String(a.id) === pppoe_user_id);
    if (row) {
      setAccount(row.account_number || '');
      setPhonePreview(String(row.contact || '').trim());
    }
  }, [pppoe_user_id, accounts]);

  const save = async () => {
    setBusy(true);
    try {
      await onSave({ pppoe_user_id, password, account_number, useDefaultPassword });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Enable portal access"
      onClose={onClose}
      footer={<ModalFooter onCancel={onClose} onConfirm={save} busy={busy} confirmLabel="Enable" />}
    >
      <div className="space-y-3">
        <div className="flex items-center gap-1 text-sm text-slate-600">
          Default login: account number + phone
          <InfoButton title="Enable portal access" helpTopic="portal-accounts" label="About enabling portal access">
            <p>Default login is account number + phone number. After first sign-in at /portal they can keep that password or choose a new one.</p>
          </InfoButton>
        </div>
        <FormField label="Subscriber" required>
          <select className="input" value={pppoe_user_id} onChange={(e) => setId(e.target.value)}>
            <option value="">Select…</option>
            {(candidates.length ? candidates : accounts).map((s) => (
              <option key={s.id} value={s.id}>
                {s.customer_name || s.username}
                {s.portal_enabled ? ' (already on)' : ''} — {s.account_number || s.username}
                {s.contact ? ` · ${s.contact}` : ' · no phone'}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Account number" hint="Username for /portal">
          <input className="input" value={account_number} onChange={(e) => setAccount(e.target.value)} />
        </FormField>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={useDefaultPassword}
            onChange={(e) => setUseDefault(e.target.checked)}
          />
          Use phone number as default password
        </label>
        {useDefaultPassword ? (
          <p className="text-xs text-slate-600 bg-slate-50 border border-slate-100 rounded-lg px-3 py-2">
            Default password:{' '}
            <span className="font-mono font-semibold text-slate-800">{phonePreview || '(add phone/contact first)'}</span>
          </p>
        ) : (
          <FormField label="Custom password" required hint="At least 6 characters">
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
            />
          </FormField>
        )}
      </div>
    </Modal>
  );
}
