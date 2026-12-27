import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import {
  LogOut, Search, Upload, CheckCircle2, Loader2, Palette, KeyRound, Wallet, ArrowLeft, Send,
  Download, Share, X, CloudOff, ArrowRightLeft, Ban, Printer, RefreshCw, Trash2,
} from 'lucide-react';
import { api, publicApi, peso } from '../api';
import { useAuth } from '../context/AuthContext';
import { useCompany } from '../context/CompanyContext';
import Logo from '../components/Logo';
import QrphLogo from '../components/QrphLogo';
import ReceiptPrintModal from '../components/ReceiptPrintModal';
import { InfoButton } from '../components/InfoButton';
import type { PaymentReceipt } from '../lib/receiptPrint';
import { MatrixRain } from '../components/portal/MatrixRain';
import { OrbitalNetwork } from '../components/themes/OrbitalNetwork';
import { usePortalInstall, type PortalThemeId } from '../lib/portalInstall';
import { compressImageFile } from '../lib/compressImage';
import { formatLocalDateTime } from '../lib/formatTime';
import { downloadCsv } from '../components/command/kit';
import {
  enqueue as enqueueOffline,
  listPending,
  flush as flushOfflineQueue,
  retryItem as retryOfflineItem,
  remove as removeOfflineItem,
  isNetworkFailure,
  newMerchantIdempotencyKey,
  type MerchantOfflineItem,
} from '../lib/merchantOfflineQueue';

function PortalBackdrop({ theme }: { theme: PortalThemeId }) {
  if (theme === 'orbital') {
    return (
      <>
        <OrbitalNetwork />
        <div className="portal-orbital-veil" aria-hidden="true" />
      </>
    );
  }
  return (
    <>
      <MatrixRain />
      <div className="portal-matrix-veil" aria-hidden="true" />
    </>
  );
}

function isMerchantPartnerRole(role?: string | null) {
  const r = String(role || '').trim().toLowerCase();
  return r === 'cashier' || r === 'merchant';
}

function todayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toastLooksLikeError(message: string) {
  return /fail|error|could not|cannot|invalid|denied|rejected|incorrect|required|not found|canceled|cancelled/i.test(
    message
  );
}

const MAX_PAY_MONTHS = 24;
const PAY_MONTH_OPTIONS = Array.from({ length: MAX_PAY_MONTHS }, (_, i) => i + 1);

function clampPayMonths(raw: number) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(MAX_PAY_MONTHS, n);
}

/** Same day-of-month rule as the server's addMonthsPreserveDay. */
function addMonthsPreserveDay(iso: string, months: number): string {
  const raw = String(iso || '').slice(0, 10);
  const [y, m, d] = raw.split('-').map(Number);
  if (!y || !m || !d) {
    const dt = new Date();
    dt.setUTCMonth(dt.getUTCMonth() + months);
    return dt.toISOString().slice(0, 10);
  }
  const targetMonth = m - 1 + months;
  const ny = y + Math.floor(targetMonth / 12);
  const nm = ((targetMonth % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export default function MerchantPortal() {
  const { user, loading, login, logout, refresh } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const { company } = useCompany();
  const [theme, setTheme] = useState<PortalThemeId>('matrix');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [toastTone, setToastTone] = useState<'ok' | 'error'>('ok');
  const [mustChange, setMustChange] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotMobile, setForgotMobile] = useState('');
  const [changeCurrent, setChangeCurrent] = useState('');
  const [changeNext, setChangeNext] = useState('');

  const [q, setQ] = useState('');
  const [hits, setHits] = useState<any[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchEmpty, setSearchEmpty] = useState(false);
  const [selected, setSelected] = useState<any | null>(null);
  const [months, setMonths] = useState(1);
  const [collectionType, setCollectionType] = useState<'cash' | 'online' | 'paymongo'>('cash');
  const [channel, setChannel] = useState<'gcash' | 'maya' | 'cash'>('cash');
  const [reference, setReference] = useState('');
  const [merchantId, setMerchantId] = useState('');
  const [merchants, setMerchants] = useState<any[]>([]);
  const [proof, setProof] = useState<string | null>(null);
  const [recent, setRecent] = useState<any[]>([]);
  const [collectBusy, setCollectBusy] = useState(false);
  const [paymongoEnabled, setPaymongoEnabled] = useState(false);
  const [paymongoBusy, setPaymongoBusy] = useState(false);
  const [openCollectibles, setOpenCollectibles] = useState<any[]>([]);
  const [depositSummary, setDepositSummary] = useState<any>(null);
  const [selectedCollectibleIds, setSelectedCollectibleIds] = useState<Set<number>>(new Set());
  const [depositNote, setDepositNote] = useState('');
  const [depositProof, setDepositProof] = useState<string | null>(null);
  const [depositBusy, setDepositBusy] = useState(false);
  const [myDeposits, setMyDeposits] = useState<any[]>([]);
  const [offlinePending, setOfflinePending] = useState(0);
  const [offlineItems, setOfflineItems] = useState<MerchantOfflineItem[]>([]);
  const [offlineBusyId, setOfflineBusyId] = useState<string | null>(null);
  const [summaryFrom, setSummaryFrom] = useState(todayIso);
  const [summaryTo, setSummaryTo] = useState(todayIso);
  const [shiftSummary, setShiftSummary] = useState<any>(null);
  const [summaryError, setSummaryError] = useState('');
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [depositsError, setDepositsError] = useState('');
  const [recentError, setRecentError] = useState('');
  const [remitBusyId, setRemitBusyId] = useState<number | null>(null);
  const [reassignId, setReassignId] = useState<number | null>(null);
  const [reassignQ, setReassignQ] = useState('');
  const [reassignHits, setReassignHits] = useState<any[]>([]);
  const [reassignBusy, setReassignBusy] = useState(false);
  const [cancelBusyId, setCancelBusyId] = useState<number | null>(null);
  /** In-app confirm — window.confirm is unreliable on iOS Safari / Home Screen PWAs. */
  const [actionConfirm, setActionConfirm] = useState<null | {
    title: string;
    body: string;
    confirmLabel: string;
    danger?: boolean;
    run: () => Promise<void>;
  }>(null);
  const [collectConfirm, setCollectConfirm] = useState(false);
  const [collectError, setCollectError] = useState('');
  const [collectIdempotencyKey, setCollectIdempotencyKey] = useState('');
  const [receiptPreview, setReceiptPreview] = useState<PaymentReceipt | null>(null);
  const [receiptBusyId, setReceiptBusyId] = useState<number | null>(null);

  const { showInstallButton, installed, iosHint, dismissIosHint, install } = usePortalInstall(theme, 'merchant');

  const show = (m: string, tone?: 'ok' | 'error') => {
    setToast(m);
    setToastTone(tone || (toastLooksLikeError(m) ? 'error' : 'ok'));
    setTimeout(() => setToast(''), 5000);
  };
  const showError = (m: string) => show(m, 'error');

  const signedIn = !!user && isMerchantPartnerRole(user.role);

  const merchantIdNum = Number(user?.id) || 0;

  const refreshOfflineCount = async () => {
    try {
      const pending = await listPending(merchantIdNum || null);
      setOfflineItems(pending);
      setOfflinePending(pending.length);
    } catch {
      setOfflineItems([]);
      setOfflinePending(0);
    }
  };

  const loadShiftSummary = async (from = summaryFrom, to = summaryTo) => {
    setSummaryBusy(true);
    setSummaryError('');
    try {
      const r = await api.get('/merchant/summary', { params: { from, to } });
      setShiftSummary(r.data);
    } catch (err: any) {
      setShiftSummary(null);
      setSummaryError(err?.response?.data?.error || 'Could not load the shift summary');
    } finally {
      setSummaryBusy(false);
    }
  };

  const loadCollectibles = async () => {
    try {
      const r = await api.get('/merchant/collectibles', { params: { status: 'open' } });
      setOpenCollectibles(r.data.collectibles || []);
      setDepositSummary(r.data.summary || null);
      setSelectedCollectibleIds(new Set());
    } catch {
      setOpenCollectibles([]);
    }
    try {
      const d = await api.get('/merchant/deposits', { params: { status: 'all' } });
      setMyDeposits(d.data.deposits || []);
      setDepositsError('');
    } catch (err: any) {
      setMyDeposits([]);
      setDepositsError(err?.response?.data?.error || 'Could not load remittance history');
    }
  };

  const tryFlushOffline = async () => {
    if (!signedIn || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    try {
      const result = await flushOfflineQueue(api, merchantIdNum || null);
      await refreshOfflineCount();
      if (result.synced > 0) {
        show(`Synced ${result.synced} offline payment(s)`);
        await loadCollectibles();
        await loadShiftSummary();
        const recentR = await api.get('/merchant/recent').catch(() => null);
        if (recentR?.data?.payments) {
          setRecent(recentR.data.payments);
          setRecentError('');
        }
      }
    } catch {
      /* keep queue */
    }
  };

  useEffect(() => {
    if (!signedIn) return;
    api
      .get('/merchant/me')
      .then((r) => {
        setTheme(r.data.theme === 'orbital' ? 'orbital' : 'matrix');
        setMustChange(!!r.data.mustChangePassword);
      })
      .catch(() => undefined);
    api.get('/merchant/payment-merchants').then((r) => setMerchants(r.data.merchants || [])).catch(() => setMerchants([]));
    api
      .get('/merchant/recent')
      .then((r) => {
        setRecent(r.data.payments || []);
        setRecentError('');
      })
      .catch((err) => {
        setRecent([]);
        setRecentError(err?.response?.data?.error || 'Could not load recent collections');
      });
    void loadShiftSummary();
    api
      .get('/merchant/paymongo/status')
      .then((r) => setPaymongoEnabled(!!r.data?.paymongo))
      .catch(() => setPaymongoEnabled(false));
    void loadCollectibles();
    void refreshOfflineCount();
    void tryFlushOffline();
  }, [signedIn]);

  useEffect(() => {
    const paid = searchParams.get('paid');
    const canceled = searchParams.get('canceled');
    const fromPm = searchParams.get('paymongo');
    const fromRemit = searchParams.get('remit');
    if (fromPm === '1') {
      if (paid === '1') {
        show('PayMongo payment received — subscriber will activate shortly. Online funds settle to the ISP (no remittance).');
        void loadCollectibles();
        api.get('/merchant/recent').then((r) => setRecent(r.data.payments || [])).catch(() => undefined);
      } else if (canceled === '1') {
        show('PayMongo checkout was canceled');
      }
    } else if (fromRemit === '1') {
      if (paid === '1') {
        show('Cash remittance paid via PayMongo — marked collected.');
        void loadCollectibles();
      } else if (canceled === '1') {
        const depositId = Number(searchParams.get('deposit') || 0);
        show('PayMongo remittance canceled — cash items returned to open queue.');
        if (depositId) {
          api
            .post(`/merchant/deposits/${depositId}/cancel-paymongo`)
            .then(() => loadCollectibles())
            .catch(() => loadCollectibles());
        } else {
          void loadCollectibles();
        }
      }
    } else {
      return;
    }
    searchParams.delete('paid');
    searchParams.delete('canceled');
    searchParams.delete('paymongo');
    searchParams.delete('remit');
    searchParams.delete('deposit');
    setSearchParams(searchParams, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    const onOnline = () => {
      void tryFlushOffline();
    };
    window.addEventListener('online', onOnline);
    const interval = window.setInterval(() => {
      void tryFlushOffline();
    }, 30000);
    return () => {
      window.removeEventListener('online', onOnline);
      window.clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn || q.trim().length < 2) {
      setHits([]);
      setSearchError('');
      setSearchEmpty(false);
      setSearchBusy(false);
      return;
    }
    const t = setTimeout(() => {
      setSearchBusy(true);
      setSearchError('');
      api
        .get('/merchant/subscribers', { params: { q: q.trim() } })
        .then((r) => {
          const rows = r.data.subscribers || [];
          setHits(rows);
          setSearchEmpty(rows.length === 0);
        })
        .catch((err) => {
          setHits([]);
          setSearchEmpty(false);
          setSearchError(err?.response?.data?.error || 'Could not search subscribers');
        })
        .finally(() => setSearchBusy(false));
    }, 250);
    return () => clearTimeout(t);
  }, [q, signedIn]);

  useEffect(() => {
    if (!signedIn || reassignId == null || reassignQ.trim().length < 2) {
      setReassignHits([]);
      return;
    }
    const t = setTimeout(() => {
      api
        .get('/merchant/subscribers', { params: { q: reassignQ.trim() } })
        .then((r) => setReassignHits(r.data.subscribers || []))
        .catch(() => setReassignHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [reassignQ, reassignId, signedIn]);

  const monthlyRate = Number(selected?.price) || 0;
  const amountPreview = useMemo(() => {
    const catalog = Math.round(monthlyRate * clampPayMonths(months) * 100) / 100;
    const openBalance = Number(selected?.openBalance) || 0;
    const openCount = Number(selected?.openInvoiceCount) || 0;
    if (openCount === 1 && openBalance > catalog + 0.009) return Math.round(openBalance * 100) / 100;
    return catalog;
  }, [monthlyRate, months, selected]);
  const duePreview = useMemo(() => {
    if (!selected) return { previous: '', next: '' };
    const previous =
      String(selected.subscriptionDue || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
    return { previous, next: addMonthsPreserveDay(previous, clampPayMonths(months)) };
  }, [selected, months]);

  const doLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const result = await login(email.trim(), password);
      if ('requiresTotp' in result && result.requiresTotp) {
        show('This merchant account has 2FA enabled — use the staff login page.');
        return;
      }
      await refresh();
      const me = await api.get('/merchant/me').catch(() => null);
      if (me?.data) {
        setTheme(me.data.theme === 'orbital' ? 'orbital' : 'matrix');
        setMustChange(!!me.data.mustChangePassword);
      }
    } catch (err: any) {
      showError(err?.response?.data?.error || 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  const doForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await publicApi.post('/public/merchant/forgot-password', {
        email: email.trim(),
        mobile: forgotMobile.trim(),
      });
      show(r.data.message || 'Check your email/SMS for a temporary password');
      setForgotOpen(false);
    } catch (err: any) {
      showError(err?.response?.data?.error || 'Reset failed');
    } finally {
      setBusy(false);
    }
  };

  const saveTheme = async (next: PortalThemeId) => {
    setTheme(next);
    try {
      await api.put('/merchant/theme', { theme: next });
    } catch {
      /* local theme still applies */
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/merchant/change-password', {
        currentPassword: changeCurrent,
        newPassword: changeNext,
      });
      setMustChange(false);
      setChangeCurrent('');
      setChangeNext('');
      show('Password updated');
    } catch (err: any) {
      showError(err?.response?.data?.error || 'Could not change password');
    } finally {
      setBusy(false);
    }
  };

  const collectMethodLabel = () => {
    if (collectionType === 'paymongo') return 'PayMongo';
    if (collectionType === 'online') return String(channel || 'gcash').toUpperCase();
    return 'Cash';
  };

  const requestCollectConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    if (collectionType === 'paymongo') {
      void startPaymongo();
      return;
    }
    setCollectIdempotencyKey(newMerchantIdempotencyKey());
    setCollectConfirm(true);
  };

  const refreshAfterCollect = async () => {
    try {
      const recentR = await api.get('/merchant/recent');
      setRecent(recentR.data.payments || []);
    } catch {
      /* payment already posted — never treat a refresh failure as a collect failure */
    }
    try {
      await loadCollectibles();
    } catch {
      /* ignore */
    }
  };

  const openMerchantReceipt = async (payment: { id?: number; transactionId?: number; receipt?: PaymentReceipt | null }) => {
    if (payment.receipt) {
      setReceiptPreview(payment.receipt);
      return;
    }
    const lookupId = Number(payment.id || payment.transactionId);
    if (!lookupId) {
      showError('Receipt is not available for this collection yet');
      return;
    }
    setReceiptBusyId(lookupId);
    try {
      const r = await api.get(`/merchant/receipts/${lookupId}`);
      if (!r.data?.receipt) throw new Error('Receipt not found');
      setReceiptPreview(r.data.receipt);
    } catch (err: any) {
      showError(err?.response?.data?.error || err?.message || 'Could not load receipt');
    } finally {
      setReceiptBusyId(null);
    }
  };

  const collect = async () => {
    if (!selected) return;
    setCollectBusy(true);
    setCollectError('');
    const idempotencyKey = collectIdempotencyKey || newMerchantIdempotencyKey();
    const payload = {
      userId: selected.id,
      months,
      amount: amountPreview,
      collectedAmount: amountPreview,
      collectionType: collectionType === 'online' ? 'online' : 'cash',
      channel: collectionType === 'cash' ? 'cash' : channel,
      reference,
      merchantId: collectionType === 'cash' && merchantId ? Number(merchantId) : null,
      proofImage: proof,
      idempotencyKey,
    };
    let posted: any = null;
    try {
      const r = await api.post('/merchant/collect', payload, {
        headers: { 'Idempotency-Key': idempotencyKey },
      });
      posted = r.data;
    } catch (err: any) {
      if (isNetworkFailure(err)) {
        await enqueueOffline({ type: 'collect', payload, merchantId: merchantIdNum || null });
        await refreshOfflineCount();
        show('Saved offline — will sync when online', 'ok');
        setCollectConfirm(false);
        setCollectError('');
        setSelected(null);
        setQ('');
        setHits([]);
        setReference('');
        setProof(null);
        setMonths(1);
      } else {
        setCollectError(err?.response?.data?.error || 'Payment failed');
        showError(err?.response?.data?.error || 'Payment failed');
      }
      setCollectBusy(false);
      return;
    }

    const nextDue = String(posted.subscriptionDue || posted.payment?.subscriptionDue || '').slice(0, 10);
    const prevDue = String(posted.previousDue || posted.payment?.previousDue || '').slice(0, 10);
    const postedMonths = Number(posted.months) || months;
    const postedName = selected.username;
    show(
      `Payment posted (${collectionType === 'online' ? 'online' : 'cash'}): ${peso(posted.amount)} · ${postedMonths} mo for ${postedName}. Next due ${nextDue || 'updated'}${prevDue ? ` (was ${prevDue})` : ''}.`
    );
    setCollectConfirm(false);
    setSelected(null);
    setQ('');
    setHits([]);
    setReference('');
    setProof(null);
    setMonths(1);
    setCollectBusy(false);
    if (posted.receipt || posted.payment?.receipt) {
      setReceiptPreview(posted.receipt || posted.payment.receipt);
    } else if (posted.linkId || posted.transactionId) {
      void openMerchantReceipt({ id: posted.linkId, transactionId: posted.transactionId });
    }
    await refreshAfterCollect();
    await loadShiftSummary();
  };

  const startPaymongo = async () => {
    if (!selected) return;
    setPaymongoBusy(true);
    try {
      const r = await api.post('/merchant/collect/paymongo', {
        userId: selected.id,
        months,
      });
      const url = r.data?.checkoutUrl;
      if (!url) throw new Error('No checkout URL returned');
      show(`Opening PayMongo for ${selected.username} · ${peso(r.data.amount)}…`);
      window.location.href = url;
    } catch (err: any) {
      showError(err?.response?.data?.error || err?.message || 'Could not start PayMongo');
      setPaymongoBusy(false);
    }
  };

  const confirmReassign = (payment: any, target: any) => {
    if (!payment?.id || !target?.id) return;
    if (Number(payment.pppoeUserId) === Number(target.id)) {
      showError('Select a different subscriber');
      return;
    }
    setActionConfirm({
      title: 'Change subscriber',
      body:
        `Move this payment (${peso(payment.amount)} · ${payment.months || 1} mo) from ${payment.username} to ${target.username}?\n\n` +
        `• ${target.username} gets the due date extension\n` +
        `• ${payment.username} due date is reversed`,
      confirmLabel: 'Change subscriber',
      run: async () => {
        setReassignBusy(true);
        try {
          const r = await api.post(`/merchant/payments/${payment.id}/reassign`, { userId: target.id });
          show(
            `Reassigned: ${r.data.from?.username} due → ${String(r.data.from?.subscriptionDue || '').slice(0, 10)}; ` +
              `${r.data.to?.username} due → ${String(r.data.to?.subscriptionDue || '').slice(0, 10)}`
          );
          setReassignId(null);
          setReassignQ('');
          setReassignHits([]);
          const recentR = await api.get('/merchant/recent');
          setRecent(recentR.data.payments || []);
        } catch (err: any) {
          showError(err?.response?.data?.error || 'Reassign failed');
        } finally {
          setReassignBusy(false);
        }
      },
    });
  };

  const confirmCancelCash = (payment: any) => {
    if (!payment?.id) return;
    const looksCash =
      payment.canCancel === true ||
      String(payment.collectionType || '').toLowerCase() === 'cash' ||
      String(payment.payChannel || '').toLowerCase() === 'cash' ||
      /^cash\b/i.test(String(payment.externalRef || ''));
    if (!looksCash) {
      showError(payment.cancelBlockedReason || 'Only cash payments can be cancelled');
      return;
    }
    const remittedNote =
      String(payment.collectibleStatus || '').toLowerCase() === 'collected'
        ? `\n• This was already remitted — staff will be notified to adjust books`
        : '';
    setActionConfirm({
      title: 'Cancel cash payment',
      body:
        `Cancel this cash payment for ${payment.username} (${peso(payment.amount)} · ${payment.months || 1} mo)?\n\n` +
        `• Due date will be reversed\n` +
        `• Subscriber will get an SMS if a phone is on file\n` +
        `• Remittance queue item will be removed` +
        remittedNote,
      confirmLabel: 'Cancel payment',
      danger: true,
      run: async () => {
        setCancelBusyId(payment.id);
        try {
          const r = await api.post(`/merchant/payments/${payment.id}/cancel`);
          const smsNote = r.data?.sms?.sent
            ? 'SMS sent'
            : `SMS not sent (${r.data?.sms?.detail || 'n/a'})`;
          show(
            `Cancelled ${r.data.username}: due ${String(r.data.previousDue || '').slice(0, 10)} → ${String(r.data.subscriptionDue || '').slice(0, 10)}` +
              (r.data.status ? ` · ${r.data.status}` : '') +
              `. ${smsNote}.`
          );
          if (reassignId === payment.id) {
            setReassignId(null);
            setReassignQ('');
            setReassignHits([]);
          }
          const recentR = await api.get('/merchant/recent');
          setRecent(recentR.data.payments || []);
          await loadCollectibles();
        } catch (err: any) {
          showError(err?.response?.data?.error || 'Cancel failed');
        } finally {
          setCancelBusyId(null);
        }
      },
    });
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-300 gap-2">
        <Loader2 className="animate-spin" size={18} /> Loading…
      </div>
    );
  }

  // Staff (Admin/etc.) already signed into the panel — do not bounce them away from /merchant
  // (that looked like the page was broken). Offer sign-out so they can use a merchant account.
  const staffBlockingMerchant = !!user && !isMerchantPartnerRole(user.role);

  return (
    <div className="subscriber-portal min-h-screen relative text-slate-100">
      <PortalBackdrop theme={theme} />
      <div className="relative z-10 max-w-3xl lg:max-w-5xl mx-auto px-3 sm:px-4 py-6 sm:py-8 space-y-5 pb-[max(2rem,env(safe-area-inset-bottom))]">
        <header className="portal-glass-strong rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Logo size="sm" variant="dark" showText={false} />
            <div className="min-w-0">
              <div className="font-bold text-lg truncate">{company?.name?.trim() || 'Merchant'}</div>
              <div className="text-xs text-slate-300/80 truncate">Merchant Portal</div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {showInstallButton && (
              <button
                type="button"
                className="portal-cta hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold min-h-11 px-3"
                onClick={() => void install()}
                title="Install Merchant to Home Screen"
              >
                <Download size={14} /> Install
              </button>
            )}
            {installed && (
              <span className="text-[11px] text-emerald-300/90 px-1">Installed</span>
            )}
            {signedIn ? (
              <>
                {offlinePending > 0 && (
                  <span
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-200 bg-amber-500/20 border border-amber-400/30 rounded-full px-2 py-0.5"
                    title="Pending offline payments"
                  >
                    <CloudOff size={12} />
                    {offlinePending} offline
                  </span>
                )}
                <button
                  type="button"
                  className="portal-cta inline-flex items-center gap-1.5 text-xs min-h-11 px-3"
                  onClick={() => void saveTheme(theme === 'matrix' ? 'orbital' : 'matrix')}
                  aria-label={theme === 'matrix' ? 'Switch to Orbital theme' : 'Switch to Matrix theme'}
                >
                  <Palette size={14} /> {theme === 'matrix' ? 'Switch to Orbital' : 'Switch to Matrix'}
                </button>
                <button
                  type="button"
                  className="portal-cta inline-flex items-center gap-1.5 text-xs min-h-11 px-3"
                  onClick={() => {
                    logout();
                    setSelected(null);
                  }}
                >
                  <LogOut size={14} /> Sign out
                </button>
              </>
            ) : (
              <Link to="/login" className="text-xs text-slate-300 hover:text-white inline-flex items-center gap-1">
                <ArrowLeft size={12} /> Staff panel
              </Link>
            )}
          </div>
        </header>

        {showInstallButton && (
          <button
            type="button"
            onClick={() => void install()}
            className="w-full flex items-center gap-3 rounded-2xl border border-orange-400/35 bg-orange-500/15 hover:bg-orange-500/25 px-4 py-3 text-left transition portal-glass-strong"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-orange-500 text-slate-950 shrink-0">
              <Download size={18} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-white text-sm">Install Merchant</span>
              <span className="block text-xs text-slate-300/80 mt-0.5">
                Add to Home Screen for faster collection — opens straight to this portal.
              </span>
            </span>
          </button>
        )}

        {toast &&
          createPortal(
            <div
              className={`portal-toast fixed left-3 right-3 top-[max(0.75rem,env(safe-area-inset-top))] z-[120] mx-auto max-w-lg rounded-xl px-4 py-3 text-sm border ${
                toastTone === 'error' ? 'portal-toast-error' : 'portal-toast-ok'
              }`}
              role="status"
            >
              {toast}
            </div>,
            document.body
          )}

        {staffBlockingMerchant && (
          <div className="portal-glass-strong rounded-2xl p-5 space-y-4">
            <div>
              <h1 className="text-xl font-bold">Merchant portal</h1>
              <p className="text-sm text-slate-300/80 mt-1">
                You are signed in as <span className="text-white font-medium">{user?.username}</span> (
                {user?.role}). Merchant partners use a separate email login created under Panel Roles.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="portal-cta inline-flex items-center gap-1.5 text-sm"
                onClick={() => {
                  logout();
                  setSelected(null);
                }}
              >
                <LogOut size={14} /> Sign out staff session
              </button>
              <Link to="/" className="portal-cta inline-flex items-center gap-1.5 text-sm opacity-80">
                <ArrowLeft size={14} /> Back to panel
              </Link>
            </div>
          </div>
        )}

        {!signedIn && !staffBlockingMerchant && (
          <div className="portal-glass-strong rounded-2xl p-5 space-y-4">
            <div>
              <h1 className="text-xl font-bold">Merchant sign-in</h1>
              <p className="text-sm text-slate-300/80 mt-1">Use the email and password provided by your admin.</p>
            </div>
            {!forgotOpen ? (
              <form className="space-y-3" onSubmit={doLogin}>
                <label className="block text-sm">
                  <span className="text-xs text-slate-400">Email</span>
                  <input
                    className="input mt-1 bg-black/30 border-white/10 text-white"
                    type="email"
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </label>
                <label className="block text-sm">
                  <span className="text-xs text-slate-400">Password</span>
                  <input
                    className="input mt-1 bg-black/30 border-white/10 text-white"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </label>
                <button type="submit" className="btn-primary w-full justify-center" disabled={busy}>
                  {busy ? <Loader2 className="animate-spin" size={16} /> : <Wallet size={16} />}
                  {busy ? 'Signing in…' : 'Sign in'}
                </button>
                <button type="button" className="text-xs text-sky-300 hover:underline" onClick={() => setForgotOpen(true)}>
                  Forgot password? Use email + mobile
                </button>
              </form>
            ) : (
              <form className="space-y-3" onSubmit={doForgot}>
                <p className="text-sm text-slate-300">
                  Enter the merchant email and the mobile number on file. A temporary password is sent by email and/or SMS.
                </p>
                <label className="block text-sm">
                  <span className="text-xs text-slate-400">Email</span>
                  <input
                    className="input mt-1 bg-black/30 border-white/10 text-white"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </label>
                <label className="block text-sm">
                  <span className="text-xs text-slate-400">Mobile number</span>
                  <input
                    className="input mt-1 bg-black/30 border-white/10 text-white"
                    value={forgotMobile}
                    onChange={(e) => setForgotMobile(e.target.value)}
                    required
                  />
                </label>
                <button type="submit" className="btn-primary w-full justify-center" disabled={busy}>
                  {busy ? 'Sending…' : 'Send temporary password'}
                </button>
                <button type="button" className="text-xs text-slate-300 hover:underline" onClick={() => setForgotOpen(false)}>
                  Back to sign-in
                </button>
              </form>
            )}
          </div>
        )}

        {signedIn && mustChange && (
          <form className="portal-glass-strong rounded-2xl p-5 space-y-3" onSubmit={changePassword}>
            <div className="flex items-center gap-2 font-semibold">
              <KeyRound size={18} /> Set a new password
            </div>
            <p className="text-xs text-amber-200/90">Your account still uses the initial mobile-number password. Change it before collecting payments.</p>
            <input
              className="input bg-black/30 border-white/10 text-white"
              type="password"
              placeholder="Current password"
              value={changeCurrent}
              onChange={(e) => setChangeCurrent(e.target.value)}
              required
            />
            <input
              className="input bg-black/30 border-white/10 text-white"
              type="password"
              placeholder="New password (min 6)"
              value={changeNext}
              onChange={(e) => setChangeNext(e.target.value)}
              required
              minLength={6}
            />
            <button type="submit" className="btn-primary" disabled={busy}>
              Save password
            </button>
          </form>
        )}

        {signedIn && !mustChange && (
          <>
            <div className="portal-glass-strong rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="font-semibold text-sm inline-flex items-center gap-1.5">
                    Shift collection summary
                    <InfoButton title="Shift summary" label="About shift summary">
                      <p>Cash and online totals for the selected date range, with a CSV export of every collection in that window.</p>
                    </InfoButton>
                  </div>
                </div>
                <button
                  type="button"
                  className="portal-cta text-xs px-3 min-h-11 inline-flex items-center gap-1.5"
                  disabled={!shiftSummary?.payments?.length}
                  onClick={() => {
                    const rows = (shiftSummary?.payments || []).map((p: any) => [
                      p.paidAt,
                      p.username,
                      p.customer,
                      Number(p.amount || 0).toFixed(2),
                      p.months,
                      p.collectionType,
                      p.payChannel,
                      p.externalRef,
                      p.orNumber,
                    ]);
                    downloadCsv(
                      `merchant-summary-${summaryFrom}-to-${summaryTo}.csv`,
                      ['paid_at', 'username', 'customer', 'amount', 'months', 'collection_type', 'channel', 'reference', 'or_number'],
                      rows
                    );
                  }}
                >
                  <Download size={14} /> CSV
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="block text-sm">
                  <span className="text-xs text-slate-400">From</span>
                  <input
                    type="date"
                    className="input mt-1 bg-black/30 border-white/10 text-white min-h-11"
                    value={summaryFrom}
                    onChange={(e) => setSummaryFrom(e.target.value)}
                  />
                </label>
                <label className="block text-sm">
                  <span className="text-xs text-slate-400">To</span>
                  <input
                    type="date"
                    className="input mt-1 bg-black/30 border-white/10 text-white min-h-11"
                    value={summaryTo}
                    onChange={(e) => setSummaryTo(e.target.value)}
                  />
                </label>
              </div>
              <button
                type="button"
                className="portal-cta text-xs px-3 min-h-11"
                disabled={summaryBusy}
                onClick={() => void loadShiftSummary(summaryFrom, summaryTo)}
              >
                {summaryBusy ? 'Loading…' : 'Apply range'}
              </button>
              {summaryError ? (
                <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-100 flex flex-col sm:flex-row gap-2">
                  <span className="flex-1">{summaryError}</span>
                  <button type="button" className="portal-cta text-xs min-h-11 px-3" onClick={() => void loadShiftSummary()}>
                    Retry
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
                  <div className="rounded-xl bg-black/25 px-3 py-2">
                    <div className="text-[11px] text-slate-400">Cash</div>
                    <div className="font-bold tabular-nums">{peso(shiftSummary?.cashTotal || 0)}</div>
                    <div className="text-[11px] text-slate-400">{shiftSummary?.cashCount || 0} txn</div>
                  </div>
                  <div className="rounded-xl bg-black/25 px-3 py-2">
                    <div className="text-[11px] text-slate-400">Online</div>
                    <div className="font-bold tabular-nums">{peso(shiftSummary?.onlineTotal || 0)}</div>
                    <div className="text-[11px] text-slate-400">{shiftSummary?.onlineCount || 0} txn</div>
                  </div>
                  <div className="rounded-xl bg-black/25 px-3 py-2">
                    <div className="text-[11px] text-slate-400">Total</div>
                    <div className="font-bold tabular-nums">{peso(shiftSummary?.total || 0)}</div>
                  </div>
                  <div className="rounded-xl bg-black/25 px-3 py-2">
                    <div className="text-[11px] text-slate-400">Transactions</div>
                    <div className="font-bold tabular-nums">{shiftSummary?.transactionCount || 0}</div>
                  </div>
                </div>
              )}
            </div>

            <div className="portal-glass-strong rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="font-semibold text-sm inline-flex items-center gap-1.5">
                  <CloudOff size={16} /> Offline queue
                  <InfoButton title="Offline queue" label="About the offline queue">
                    <p>Collections saved while offline stay on this merchant account only. Retry posts one item; Discard drops it without sending.</p>
                  </InfoButton>
                </div>
                {offlinePending > 0 && (
                  <button
                    type="button"
                    className="portal-cta text-xs px-3 min-h-11 inline-flex items-center gap-1.5"
                    onClick={() => void tryFlushOffline()}
                  >
                    <RefreshCw size={14} /> Sync all
                  </button>
                )}
              </div>
              {offlineItems.length === 0 ? (
                <div className="text-xs text-slate-400 py-1">No queued offline collections.</div>
              ) : (
                <ul className="space-y-2">
                  {offlineItems.map((item) => (
                    <li key={item.id} className="rounded-xl border border-white/10 bg-black/20 px-3 py-2.5">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold capitalize">{item.type}</div>
                          <div className="text-[11px] text-slate-400">
                            {formatLocalDateTime(item.createdAt)}
                            {item.payload?.amount != null ? ` · ${peso(Number(item.payload.amount) || 0)}` : ''}
                            {item.payload?.userId != null ? ` · subscriber #${item.payload.userId}` : ''}
                          </div>
                        </div>
                        <div className="grid grid-cols-2 sm:flex gap-1.5">
                          <button
                            type="button"
                            className="min-h-11 px-3 rounded-lg border border-sky-400/25 bg-sky-500/10 text-xs font-semibold text-sky-100"
                            disabled={offlineBusyId === item.id}
                            onClick={async () => {
                              setOfflineBusyId(item.id);
                              try {
                                const result = await retryOfflineItem(api, item.id, merchantIdNum || null);
                                await refreshOfflineCount();
                                if (result.synced) {
                                  show('Offline item synced');
                                  await loadCollectibles();
                                  await loadShiftSummary();
                                } else if (result.failed) {
                                  show('Could not sync this offline item yet', 'error');
                                }
                              } finally {
                                setOfflineBusyId(null);
                              }
                            }}
                          >
                            Retry
                          </button>
                          <button
                            type="button"
                            className="min-h-11 px-3 rounded-lg border border-rose-400/25 bg-rose-500/10 text-xs font-semibold text-rose-100 inline-flex items-center justify-center gap-1"
                            disabled={offlineBusyId === item.id}
                            onClick={() => {
                              setActionConfirm({
                                title: 'Discard offline item',
                                body: 'Remove this queued collection without posting it? This cannot be undone.',
                                confirmLabel: 'Discard',
                                danger: true,
                                run: async () => {
                                  await removeOfflineItem(item.id);
                                  await refreshOfflineCount();
                                  show('Offline item discarded');
                                },
                              });
                            }}
                          >
                            <Trash2 size={14} /> Discard
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="portal-glass-strong rounded-2xl p-5 space-y-4">
              <div>
                <h2 className="font-bold text-lg inline-flex items-center gap-2">
                  Collect payment
                  <InfoButton title="Collect payment" label="About merchant collections">
                    <p>Search a subscriber, then choose cash, online (GCash/Maya proof), or PayMongo. Online and PayMongo settle to the ISP immediately. Only cash is queued for remittance.</p>
                    <p>Logged as {user?.username}.</p>
                  </InfoButton>
                </h2>
              </div>

              <label className="block">
                <span className="text-xs text-slate-400">Search subscriber</span>
                <div className="relative mt-1">
                  <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    className="input pl-9 bg-black/30 border-white/10 text-white min-h-11"
                    value={q}
                    onChange={(e) => {
                      setQ(e.target.value);
                      setSelected(null);
                    }}
                    placeholder="Username, customer, account, mobile…"
                  />
                </div>
              </label>

              {!selected && searchBusy && (
                <div className="text-xs text-slate-400 inline-flex items-center gap-1.5">
                  <Loader2 className="animate-spin" size={12} /> Searching…
                </div>
              )}
              {!selected && searchError && (
                <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-100 flex flex-col sm:flex-row sm:items-center gap-2">
                  <span className="flex-1">{searchError}</span>
                  <button
                    type="button"
                    className="portal-cta text-xs min-h-11 px-3"
                    onClick={() => {
                      const next = q.trim();
                      setQ('');
                      setTimeout(() => setQ(next), 0);
                    }}
                  >
                    Retry
                  </button>
                </div>
              )}
              {!selected && !searchBusy && !searchError && searchEmpty && q.trim().length >= 2 && (
                <div className="text-xs text-slate-400 py-2">No subscribers match “{q.trim()}”.</div>
              )}
              {!selected && hits.length > 0 && (
                <ul className="rounded-xl border border-white/10 divide-y divide-white/5 max-h-56 overflow-auto bg-black/20">
                  {hits.map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        className="w-full text-left px-3 py-3 min-h-11 hover:bg-white/5"
                        onClick={() => {
                          setSelected(s);
                          setQ(s.username);
                          setHits([]);
                          setSearchEmpty(false);
                        }}
                      >
                        <div className="font-semibold">{s.username}</div>
                        <div className="text-xs text-slate-400">
                          {s.customer} · {s.account} · {s.status} · due {String(s.subscriptionDue || '—').slice(0, 10)}
                        </div>
                        <div className="text-xs text-amber-200/90 mt-0.5">
                          Open balance {peso(Number(s.openBalance) || 0)}
                          {Number(s.openInvoiceCount) > 0 ? ` · ${s.openInvoiceCount} invoice(s)` : ''}
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {selected && (
                <form className="space-y-3 border-t border-white/10 pt-4" onSubmit={requestCollectConfirm}>
                  <div className="rounded-xl bg-black/25 px-3 py-2 text-sm">
                    <div className="font-semibold">{selected.username}</div>
                    <div className="text-xs text-slate-400">
                      {selected.customer} · {selected.account} · {selected.profile} · {peso(selected.price)}/mo
                    </div>
                    <div className="text-xs text-amber-200/90 mt-1">
                      Open balance {peso(Number(selected.openBalance) || 0)}
                      {Number(selected.openInvoiceCount) > 0 ? ` · ${selected.openInvoiceCount} invoice(s)` : ''}
                    </div>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm block">
                      <span className="text-xs text-slate-400">Duration (months)</span>
                      <div className="mt-1 flex items-center gap-2">
                        <button
                          type="button"
                          className="h-11 w-11 shrink-0 rounded-xl bg-white/10 text-lg font-bold disabled:opacity-40"
                          aria-label="Fewer months"
                          disabled={months <= 1}
                          onClick={() => setMonths((n) => clampPayMonths(n - 1))}
                        >
                          −
                        </button>
                        <select
                          className="input relative z-10 bg-black/30 border-white/10 text-white"
                          aria-label="Months paid"
                          value={months}
                          onChange={(e) => setMonths(clampPayMonths(Number(e.target.value)))}
                        >
                          {PAY_MONTH_OPTIONS.map((n) => (
                            <option key={n} value={n} style={{ color: '#0f172a', background: '#fff' }}>
                              {n} {n === 1 ? 'month' : 'months'}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="h-11 w-11 shrink-0 rounded-xl bg-white/10 text-lg font-bold disabled:opacity-40"
                          aria-label="More months"
                          disabled={months >= MAX_PAY_MONTHS}
                          onClick={() => setMonths((n) => clampPayMonths(n + 1))}
                        >
                          +
                        </button>
                      </div>
                    </label>
                    <div className="rounded-xl bg-black/25 px-3 py-2 text-sm">
                      <div className="text-xs text-slate-400">
                        {peso(monthlyRate)} × {months} {months === 1 ? 'month' : 'months'}
                        {amountPreview > monthlyRate * clampPayMonths(months) + 0.009 && (
                          <span className="block text-amber-200">
                            Includes {peso(amountPreview - monthlyRate * clampPayMonths(months))} plan adjustment
                          </span>
                        )}
                      </div>
                      <div className="font-bold text-lg">{peso(amountPreview)} to collect</div>
                      <div className="text-xs text-emerald-200/90 mt-1">
                        Next due {duePreview.previous || 'today'} → {duePreview.next}
                      </div>
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-400 mb-1.5">Payment received as</div>
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          'cash',
                          'online',
                          ...(paymongoEnabled ? (['paymongo'] as const) : []),
                        ] as const
                      ).map((c) => (
                        <button
                          key={c}
                          type="button"
                          className={`px-3 py-2 min-h-11 rounded-lg text-xs font-semibold uppercase inline-flex items-center gap-1.5 ${
                            collectionType === c ? 'bg-emerald-500/30 ring-1 ring-emerald-300/50' : 'bg-white/5'
                          }`}
                          onClick={() => {
                            setCollectionType(c);
                            setChannel(c === 'cash' ? 'cash' : 'gcash');
                          }}
                        >
                          {c === 'paymongo' ? (
                            <>
                              <QrphLogo className="h-5 w-auto" />
                              PayMongo
                            </>
                          ) : (
                            c
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                  {collectionType === 'paymongo' && (
                    <div className="rounded-xl border border-sky-400/30 bg-sky-500/10 px-3 py-2.5 text-sm text-sky-100 space-y-2">
                      <p>
                        Opens a <b>unique PayMongo checkout</b> for <b>{selected.username}</b> (
                        {peso(amountPreview)} · {months} mo). Subscriber pays via QR Ph / GCash / Maya. Account
                        activates on success; SMS confirmation is sent. Funds settle online — <b>no remittance</b>.
                      </p>
                      <button
                        type="button"
                        className="w-full inline-flex items-center justify-center gap-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm px-4 py-3.5 shadow-lg shadow-sky-600/25 transition disabled:opacity-60"
                        disabled={paymongoBusy}
                        onClick={() => void startPaymongo()}
                      >
                        {paymongoBusy ? (
                          <Loader2 className="animate-spin" size={18} />
                        ) : (
                          <QrphLogo className="h-9 w-auto shrink-0" />
                        )}
                        {paymongoBusy ? 'Opening PayMongo…' : 'Pay Online'}
                      </button>
                    </div>
                  )}
                  {collectionType === 'online' && (
                    <div className="flex flex-wrap gap-2">
                      {(['gcash', 'maya'] as const).map((c) => (
                        <button
                          key={c}
                          type="button"
                          className={`px-3 py-2 min-h-11 rounded-lg text-xs font-semibold uppercase ${
                            channel === c ? 'bg-sky-500/30 ring-1 ring-sky-300/50' : 'bg-white/5'
                          }`}
                          onClick={() => setChannel(c)}
                        >
                          {c}
                        </button>
                      ))}
                    </div>
                  )}
                  {collectionType === 'cash' && merchants.length > 0 && (
                    <label className="block text-sm">
                      <span className="text-xs text-slate-400">Cash merchant</span>
                      <select
                        className="input mt-1 bg-black/30 border-white/10 text-white"
                        value={merchantId}
                        onChange={(e) => setMerchantId(e.target.value)}
                      >
                        <option value="">Optional…</option>
                        {merchants.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {collectionType !== 'paymongo' && (
                    <>
                      <label className="block text-sm">
                        <span className="text-xs text-slate-400">
                          {collectionType === 'cash' ? 'Note / receipt ref (optional)' : 'Reference number'}
                        </span>
                        <input
                          className="input mt-1 bg-black/30 border-white/10 text-white"
                          value={reference}
                          onChange={(e) => setReference(e.target.value)}
                          required={collectionType === 'online'}
                        />
                      </label>
                      <label className="block text-sm">
                        <span className="text-xs text-slate-400">
                          Subscriber payment proof {collectionType === 'cash' ? '(optional)' : '(required)'}
                        </span>
                        <input
                          type="file"
                          accept="image/*"
                          className="mt-1 block w-full text-xs"
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (!f) {
                              setProof(null);
                              return;
                            }
                            try {
                              setProof(await compressImageFile(f));
                            } catch {
                              showError('Could not read image');
                            }
                          }}
                        />
                        {proof && (
                          <div className="mt-2 text-xs text-emerald-300 inline-flex items-center gap-1">
                            <Upload size={12} /> Screenshot attached
                          </div>
                        )}
                      </label>
                      <button type="submit" className="btn-primary w-full justify-center" disabled={collectBusy}>
                        {collectBusy ? <Loader2 className="animate-spin" size={16} /> : <CheckCircle2 size={16} />}
                        {collectBusy ? 'Posting…' : `Post ${peso(amountPreview)} · ${months} mo`}
                      </button>
                    </>
                  )}
                </form>
              )}
            </div>

            <div className="portal-glass-strong rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="font-semibold text-sm inline-flex items-center gap-1.5">
                    Open cash remittances
                    <InfoButton title="Cash remittance" label="About cash remittance">
                      <p>Only cash collections appear here. Online / PayMongo subscriber payments settle to the ISP and are not queued. Select one or more, then remit with deposit proof or PayMongo.</p>
                    </InfoButton>
                  </div>
                  {depositSummary?.open && (
                    <p className="text-xs text-amber-200/90 mt-1">
                      Open: {depositSummary.open.count} · {peso(depositSummary.open.total)}
                      {depositSummary.submitted?.count
                        ? ` · Pending admin: ${depositSummary.submitted.count}`
                        : ''}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  className="portal-cta text-xs px-3 py-2 min-h-11 inline-flex items-center justify-center"
                  onClick={() => void loadCollectibles()}
                >
                  Refresh
                </button>
              </div>

              {openCollectibles.length === 0 ? (
                <div className="text-xs text-slate-400 py-3 text-center">No open cash remittances.</div>
              ) : (
                <>
                  <label className="flex items-center gap-2 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={
                        openCollectibles.length > 0 &&
                        openCollectibles.every((c) => selectedCollectibleIds.has(Number(c.id)))
                      }
                      onChange={() => {
                        const allSelected = openCollectibles.every((c) =>
                          selectedCollectibleIds.has(Number(c.id))
                        );
                        if (allSelected) setSelectedCollectibleIds(new Set());
                        else setSelectedCollectibleIds(new Set(openCollectibles.map((c) => Number(c.id))));
                      }}
                    />
                    Select all ({openCollectibles.length})
                  </label>
                  <ul className="divide-y divide-white/5 text-sm max-h-64 overflow-auto rounded-xl border border-white/10 bg-black/20">
                    {openCollectibles.map((c) => (
                      <li key={c.id}>
                        <label className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-white/5">
                          <input
                            type="checkbox"
                            checked={selectedCollectibleIds.has(Number(c.id))}
                            onChange={() => {
                              setSelectedCollectibleIds((prev) => {
                                const next = new Set(prev);
                                const id = Number(c.id);
                                if (next.has(id)) next.delete(id);
                                else next.add(id);
                                return next;
                              });
                            }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-medium truncate">{c.subscriberUsername}</div>
                            <div className="text-xs text-slate-400 truncate">
                              {c.customerName} · {String(c.collectionType || '').toUpperCase()}
                              {c.payChannel ? ` / ${String(c.payChannel).toUpperCase()}` : ''}
                              {c.externalRef ? ` · ${c.externalRef}` : ''}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="font-semibold">{peso(c.amount)}</div>
                            <div className="text-[11px] text-slate-400">
                              {formatLocalDateTime(c.createdAt)}
                            </div>
                          </div>
                        </label>
                      </li>
                    ))}
                  </ul>

                  <div className="space-y-2 border-t border-white/10 pt-3">
                    <div className="text-xs text-slate-300">
                      Selected: <b>{selectedCollectibleIds.size}</b>
                      {selectedCollectibleIds.size > 0
                        ? ` · ${peso(
                            openCollectibles
                              .filter((c) => selectedCollectibleIds.has(Number(c.id)))
                              .reduce((s, c) => s + (Number(c.amount) || 0), 0)
                          )}`
                        : ''}
                      {selectedCollectibleIds.size > 1 ? ' (bulk)' : selectedCollectibleIds.size === 1 ? ' (single)' : ''}
                    </div>
                    <label className="block text-sm">
                      <span className="text-xs text-slate-400">Deposit / remittance note (optional)</span>
                      <input
                        className="input mt-1 bg-black/30 border-white/10 text-white"
                        value={depositNote}
                        onChange={(e) => setDepositNote(e.target.value)}
                        placeholder="e.g. Bank deposit slip #123"
                      />
                    </label>
                    <label className="block text-sm">
                      <span className="text-xs text-slate-400">Deposit proof for admin (optional but recommended)</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="mt-1 block w-full text-xs"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          if (!f) {
                            setDepositProof(null);
                            return;
                          }
                          try {
                            setDepositProof(await compressImageFile(f));
                          } catch {
                            showError('Could not read deposit proof');
                          }
                        }}
                      />
                      {depositProof && (
                        <div className="mt-1 text-xs text-emerald-300 inline-flex items-center gap-1">
                          <Upload size={12} /> Deposit proof attached
                        </div>
                      )}
                    </label>
                    <button
                      type="button"
                      className="btn-primary w-full justify-center"
                      disabled={depositBusy || selectedCollectibleIds.size === 0}
                      onClick={async () => {
                        setDepositBusy(true);
                        const payload = {
                          collectibleIds: [...selectedCollectibleIds],
                          note: depositNote,
                          proofImage: depositProof,
                        };
                        try {
                          const r = await api.post('/merchant/deposits', payload);
                          show(
                            `Submitted ${r.data.deposit.itemCount} payment(s) · ${peso(r.data.deposit.amountTotal)} for admin acceptance`
                          );
                          setDepositNote('');
                          setDepositProof(null);
                          await loadCollectibles();
                        } catch (err: any) {
                          if (isNetworkFailure(err)) {
                            await enqueueOffline({ type: 'deposit', payload, merchantId: merchantIdNum || null });
                            await refreshOfflineCount();
                            show('Saved offline — will sync when online', 'ok');
                            setDepositNote('');
                            setDepositProof(null);
                            setSelectedCollectibleIds(new Set());
                          } else {
                            showError(err?.response?.data?.error || 'Submit failed');
                          }
                        } finally {
                          setDepositBusy(false);
                        }
                      }}
                    >
                      {depositBusy ? <Loader2 className="animate-spin" size={16} /> : <Send size={16} />}
                      {depositBusy
                        ? 'Submitting…'
                        : `Submit ${selectedCollectibleIds.size || ''} cash payment(s) to admin`}
                    </button>
                    {paymongoEnabled && (
                      <button
                        type="button"
                        className="w-full inline-flex items-center justify-center gap-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm px-4 py-3 shadow-lg shadow-sky-600/25 transition disabled:opacity-60"
                        disabled={depositBusy || selectedCollectibleIds.size === 0}
                        onClick={async () => {
                          setDepositBusy(true);
                          try {
                            const r = await api.post('/merchant/deposits/paymongo', {
                              collectibleIds: [...selectedCollectibleIds],
                              note: depositNote || undefined,
                            });
                            const url = r.data?.checkoutUrl;
                            if (!url) throw new Error('No checkout URL');
                            show('Opening PayMongo to remit cash collections…');
                            window.location.href = url;
                          } catch (err: any) {
                            showError(err?.response?.data?.error || err?.message || 'PayMongo remittance failed');
                            setDepositBusy(false);
                          }
                        }}
                      >
                        {depositBusy ? (
                          <Loader2 className="animate-spin" size={18} />
                        ) : (
                          <QrphLogo className="h-8 w-auto shrink-0" />
                        )}
                        {depositBusy
                          ? 'Opening PayMongo…'
                          : `Remit ${selectedCollectibleIds.size || ''} via PayMongo`}
                      </button>
                    )}
                  </div>
                </>
              )}

              <div className="border-t border-white/10 pt-3 space-y-2">
                <div className="text-xs font-semibold text-slate-300 inline-flex items-center gap-1.5">
                  Remittance history
                  <InfoButton title="Remittance history" label="About remittance history">
                    <p>Every remittance is listed here, including rejected deposits and the staff reason. Abandoned PayMongo checkouts can be resumed or cancelled so cash returns to the open queue.</p>
                  </InfoButton>
                </div>
                {depositsError ? (
                  <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-100 flex flex-col sm:flex-row gap-2">
                    <span className="flex-1">{depositsError}</span>
                    <button type="button" className="portal-cta text-xs min-h-11 px-3" onClick={() => void loadCollectibles()}>
                      Retry
                    </button>
                  </div>
                ) : myDeposits.length === 0 ? (
                  <div className="text-xs text-slate-400 py-2">No remittances yet.</div>
                ) : (
                  <ul className="space-y-2">
                    {myDeposits.map((d) => {
                      const awaiting = d.status === 'awaiting_payment';
                      const rejected = d.status === 'rejected';
                      return (
                        <li key={d.id} className="rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 space-y-2">
                          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1">
                            <div className="min-w-0">
                              <div className="text-sm font-semibold">
                                #{d.id} · {d.mode} · {d.itemCount} item(s)
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {formatLocalDateTime(d.createdAt)}
                                {d.payChannel === 'paymongo' || awaiting ? ' · PayMongo' : ' · admin'}
                                {' · '}
                                <span className="capitalize">{String(d.status || '').replace('_', ' ')}</span>
                              </div>
                              {rejected && (
                                <div className="text-xs text-rose-200 mt-1">
                                  Rejected{d.reviewNote ? `: ${d.reviewNote}` : ' — no reason recorded'}
                                </div>
                              )}
                            </div>
                            <div className="text-amber-200 font-semibold tabular-nums">{peso(d.amountTotal)}</div>
                          </div>
                          {awaiting && (
                            <div className="grid grid-cols-1 sm:flex sm:flex-wrap gap-1.5">
                              <button
                                type="button"
                                className="min-h-11 px-3 rounded-lg border border-sky-400/25 bg-sky-500/10 text-xs font-semibold text-sky-100"
                                disabled={remitBusyId === d.id}
                                onClick={async () => {
                                  setRemitBusyId(d.id);
                                  try {
                                    const r = await api.post(`/merchant/deposits/${d.id}/resume-paymongo`);
                                    const url = r.data?.checkoutUrl;
                                    if (!url) throw new Error('No checkout URL');
                                    window.location.href = url;
                                  } catch (err: any) {
                                    showError(err?.response?.data?.error || err?.message || 'Could not resume PayMongo');
                                    setRemitBusyId(null);
                                  }
                                }}
                              >
                                {remitBusyId === d.id ? 'Opening…' : 'Resume PayMongo'}
                              </button>
                              <button
                                type="button"
                                className="min-h-11 px-3 rounded-lg border border-rose-400/25 bg-rose-500/10 text-xs font-semibold text-rose-100"
                                disabled={remitBusyId === d.id}
                                onClick={() => {
                                  setActionConfirm({
                                    title: 'Cancel PayMongo remittance',
                                    body: `Cancel remittance #${d.id} (${peso(d.amountTotal)})? Cash items return to the open queue.`,
                                    confirmLabel: 'Cancel remittance',
                                    danger: true,
                                    run: async () => {
                                      setRemitBusyId(d.id);
                                      try {
                                        await api.post(`/merchant/deposits/${d.id}/cancel-paymongo`);
                                        show('PayMongo remittance canceled — cash items returned to open queue.');
                                        await loadCollectibles();
                                      } catch (err: any) {
                                        showError(err?.response?.data?.error || 'Could not cancel remittance');
                                      } finally {
                                        setRemitBusyId(null);
                                      }
                                    },
                                  });
                                }}
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>

            <div className="portal-glass rounded-2xl p-4">
              <div className="font-semibold text-sm mb-1 inline-flex items-center gap-1.5">
                Your recent activations
                <InfoButton title="Recent activations" label="About recent activations">
                  <p>Wrong subscriber? Use Change subscriber. Cash payments (including already remitted ones) can be cancelled — due reversed + SMS. QRPH / PayMongo cannot.</p>
                </InfoButton>
              </div>
              {recentError ? (
                <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-100 flex flex-col sm:flex-row gap-2">
                  <span className="flex-1">{recentError}</span>
                  <button
                    type="button"
                    className="portal-cta text-xs min-h-11 px-3"
                    onClick={() => {
                      api
                        .get('/merchant/recent')
                        .then((r) => {
                          setRecent(r.data.payments || []);
                          setRecentError('');
                        })
                        .catch((err) => setRecentError(err?.response?.data?.error || 'Could not load recent collections'));
                    }}
                  >
                    Retry
                  </button>
                </div>
              ) : recent.length === 0 ? (
                <div className="text-xs text-slate-400 py-3 text-center">No payments posted yet.</div>
              ) : (
                <ul className="divide-y divide-white/5 text-sm">
                  {recent.map((p) => {
                    const channel = String(p.payChannel || '').toLowerCase();
                    const isOnlineSettled = channel === 'paymongo' || channel === 'qrph';
                    const looksCash =
                      !isOnlineSettled &&
                      (p.canCancel === true ||
                        String(p.collectionType || '').toLowerCase() === 'cash' ||
                        channel === 'cash' ||
                        /^cash\b/i.test(String(p.externalRef || '')));
                    // Always offer Cancel for cash-like rows; API enforces final rules.
                    const canCancel = looksCash;
                    const busy = reassignBusy || cancelBusyId === p.id;
                    const channelLabel = [
                      String(p.payChannel || '').toUpperCase() || null,
                      p.collectionType && String(p.collectionType).toLowerCase() === 'cash' && channel !== 'cash'
                        ? 'cash remittance'
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ');
                    return (
                    <li key={p.id} className="py-3 space-y-2">
                      <div className="flex flex-col sm:flex-row sm:justify-between gap-2 sm:gap-3">
                        <div className="min-w-0">
                          <div className="font-medium break-words">{p.username}</div>
                          <div className="text-xs text-slate-400 break-words leading-snug">
                            {p.customer} · {channelLabel || '—'} · {p.externalRef || '—'}
                            {p.months ? ` · ${p.months}mo` : ''}
                          </div>
                        </div>
                        <div className="sm:text-right shrink-0">
                          <div className="font-semibold">{peso(p.amount)}</div>
                          <div className="text-[11px] text-slate-400">
                            {formatLocalDateTime(p.paidAt)}
                          </div>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:flex sm:flex-wrap sm:justify-end gap-1.5">
                        <button
                          type="button"
                          className="min-h-11 w-full sm:w-auto px-3 rounded-lg border border-emerald-400/25 bg-emerald-500/10 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/20 inline-flex items-center justify-center gap-1.5"
                          disabled={busy || receiptBusyId === p.id}
                          onClick={() => void openMerchantReceipt(p)}
                        >
                          {receiptBusyId === p.id ? (
                            <Loader2 className="animate-spin" size={14} />
                          ) : (
                            <Printer size={14} />
                          )}
                          Receipt{p.orNumber ? ` · ${p.orNumber}` : ''}
                        </button>
                        <button
                          type="button"
                          className="min-h-11 w-full sm:w-auto px-3 rounded-lg border border-white/10 bg-white/5 text-xs font-semibold text-sky-200 hover:bg-white/10 inline-flex items-center justify-center gap-1.5"
                          disabled={busy}
                          onClick={() => {
                            if (reassignId === p.id) {
                              setReassignId(null);
                              setReassignQ('');
                              setReassignHits([]);
                            } else {
                              setReassignId(p.id);
                              setReassignQ('');
                              setReassignHits([]);
                            }
                          }}
                        >
                          <ArrowRightLeft size={14} />
                          {reassignId === p.id ? 'Close' : 'Change subscriber'}
                        </button>
                        {canCancel && (
                          <button
                            type="button"
                            className="min-h-11 w-full sm:w-auto px-3 rounded-lg border border-rose-400/20 bg-rose-500/10 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 inline-flex items-center justify-center gap-1.5"
                            disabled={busy}
                            onClick={() => void confirmCancelCash(p)}
                          >
                            {cancelBusyId === p.id ? (
                              <Loader2 className="animate-spin" size={14} />
                            ) : (
                              <Ban size={14} />
                            )}
                            {cancelBusyId === p.id ? 'Cancelling…' : 'Cancel payment'}
                          </button>
                        )}
                      </div>
                      {reassignId === p.id && (
                        <div className="rounded-xl border border-white/10 bg-black/25 p-2.5 space-y-2">
                          <label className="block">
                            <span className="text-[11px] text-slate-400">Search new subscriber</span>
                            <div className="relative mt-1">
                              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                              <input
                                className="input pl-8 text-sm bg-black/30 border-white/10 text-white"
                                value={reassignQ}
                                onChange={(e) => setReassignQ(e.target.value)}
                                placeholder="Username, customer, account…"
                                autoFocus
                              />
                            </div>
                          </label>
                          {reassignHits.length > 0 && (
                            <ul className="rounded-lg border border-white/10 divide-y divide-white/5 max-h-40 overflow-auto">
                              {reassignHits
                                .filter((s) => Number(s.id) !== Number(p.pppoeUserId))
                                .map((s) => (
                                  <li key={s.id}>
                                    <button
                                      type="button"
                                      className="w-full text-left px-2.5 py-2 hover:bg-white/5 disabled:opacity-50"
                                      disabled={busy}
                                      onClick={() => void confirmReassign(p, s)}
                                    >
                                      <div className="font-medium text-sm">{s.username}</div>
                                      <div className="text-[11px] text-slate-400">
                                        {s.customer} · {s.account} · due{' '}
                                        {String(s.subscriptionDue || '—').slice(0, 10)}
                                      </div>
                                    </button>
                                  </li>
                                ))}
                            </ul>
                          )}
                          {reassignBusy && (
                            <div className="text-xs text-slate-400 inline-flex items-center gap-1">
                              <Loader2 className="animate-spin" size={12} /> Reassigning…
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
      {iosHint && <MerchantIosInstallHint onClose={dismissIosHint} />}
      {collectConfirm && selected && (
        <MerchantCollectConfirm
          subscriberName={selected.customer || selected.username}
          username={selected.username}
          months={months}
          method={collectMethodLabel()}
          amount={amountPreview}
          error={collectError}
          busy={collectBusy}
          onClose={() => {
            if (collectBusy) return;
            setCollectConfirm(false);
            setCollectError('');
          }}
          onConfirm={() => void collect()}
        />
      )}
      {receiptPreview && (
        <ReceiptPrintModal
          receipt={receiptPreview}
          onClose={() => setReceiptPreview(null)}
          appearance="portal"
        />
      )}
      {actionConfirm && (
        <MerchantActionConfirm
          title={actionConfirm.title}
          body={actionConfirm.body}
          confirmLabel={actionConfirm.confirmLabel}
          danger={actionConfirm.danger}
          busy={reassignBusy || cancelBusyId != null}
          onClose={() => {
            if (reassignBusy || cancelBusyId != null) return;
            setActionConfirm(null);
          }}
          onConfirm={async () => {
            const run = actionConfirm.run;
            try {
              await run();
            } finally {
              setActionConfirm(null);
            }
          }}
        />
      )}
    </div>
  );
}

function MerchantActionConfirm({
  title,
  body,
  confirmLabel,
  danger,
  busy,
  onClose,
  onConfirm,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  const [working, setWorking] = useState(false);
  const locked = busy || working;
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-0 sm:p-4">
      <button
        type="button"
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={onClose}
        aria-label="Close"
        disabled={locked}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="merchant-action-confirm-title"
        className="relative w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-5 sm:p-6 portal-glass-strong border border-white/10 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
      >
        <div className="flex items-start justify-between gap-3 mb-3">
          <h3 id="merchant-action-confirm-title" className="text-lg font-bold text-white">
            {title}
          </h3>
          <button
            type="button"
            className="p-2 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white disabled:opacity-50"
            onClick={onClose}
            disabled={locked}
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>
        <p className="text-sm text-slate-300/90 whitespace-pre-line leading-relaxed">{body}</p>
        <div className="mt-5 flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
          <button
            type="button"
            className="px-4 py-3 sm:py-2.5 rounded-xl text-sm font-semibold bg-white/10 hover:bg-white/15 text-white disabled:opacity-50 min-h-11"
            onClick={onClose}
            disabled={locked}
          >
            Keep
          </button>
          <button
            type="button"
            className={`px-4 py-3 sm:py-2.5 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50 min-h-11 ${
              danger
                ? 'bg-rose-600 hover:bg-rose-500 text-white'
                : 'bg-sky-600 hover:bg-sky-500 text-white'
            }`}
            disabled={locked}
            onClick={() => {
              void (async () => {
                setWorking(true);
                try {
                  await onConfirm();
                } finally {
                  setWorking(false);
                }
              })();
            }}
          >
            {locked ? <Loader2 className="animate-spin" size={16} /> : null}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

function MerchantIosInstallHint({ onClose }: { onClose: () => void }) {
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center p-0 sm:p-4">
      <button type="button" className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} aria-label="Close" />
      <div className="relative w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-5 sm:p-6 portal-glass-strong border border-white/10 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <h3 className="text-lg font-bold text-white">Install Merchant</h3>
            <p className="text-sm text-slate-300/80 mt-1">Add Merchant to your Home Screen.</p>
          </div>
          <button type="button" className="p-2 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <ol className="space-y-3 text-sm text-slate-300/90">
          <li className="flex gap-3">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-orange-500/20 text-orange-300 ring-1 ring-orange-400/30 font-semibold text-xs shrink-0">
              1
            </span>
            <span>
              Tap the <Share size={14} className="inline -mt-0.5 text-orange-300" /> <b className="text-white">Share</b> button in Safari.
            </span>
          </li>
          <li className="flex gap-3">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-orange-500/20 text-orange-300 ring-1 ring-orange-400/30 font-semibold text-xs shrink-0">
              2
            </span>
            <span>
              Scroll and tap <b className="text-white">Add to Home Screen</b>.
            </span>
          </li>
          <li className="flex gap-3">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-orange-500/20 text-orange-300 ring-1 ring-orange-400/30 font-semibold text-xs shrink-0">
              3
            </span>
            <span>
              Tap <b className="text-white">Add</b> — open Merchant anytime without the browser chrome.
            </span>
          </li>
        </ol>
        <button type="button" onClick={onClose} className="portal-cta mt-5 w-full rounded-xl font-semibold py-2.5 text-sm min-h-11">
          Got it
        </button>
      </div>
    </div>,
    document.body
  );
}

function MerchantCollectConfirm({
  subscriberName,
  username,
  months,
  method,
  amount,
  error,
  busy,
  onClose,
  onConfirm,
}: {
  subscriberName: string;
  username: string;
  months: number;
  method: string;
  amount: number;
  error?: string;
  busy?: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[110] flex items-end sm:items-center justify-center p-0 sm:p-4">
      <button
        type="button"
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={onClose}
        aria-label="Close"
        disabled={busy}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="merchant-collect-confirm-title"
        className="relative w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-5 sm:p-6 portal-glass-strong border border-white/10 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
      >
        <div className="flex items-start justify-between gap-3 mb-3">
          <h3 id="merchant-collect-confirm-title" className="text-lg font-bold text-white">
            Confirm collection
          </h3>
          <button
            type="button"
            className="p-2 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white disabled:opacity-50"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>
        <p className="text-sm text-slate-300/90 leading-relaxed mb-3">
          Check the subscriber and amount before posting. This writes an official receipt.
        </p>
        {error ? (
          <div className="portal-toast-error mb-3 rounded-xl border px-3 py-2.5 text-sm">{error}</div>
        ) : null}
        <dl className="rounded-xl border border-white/10 bg-black/25 divide-y divide-white/10 text-sm">
          <div className="flex items-start justify-between gap-3 px-3 py-2.5">
            <dt className="text-slate-400 shrink-0">Subscriber</dt>
            <dd className="text-white font-semibold text-right min-w-0 break-words">
              {subscriberName}
              <span className="block text-xs font-normal text-slate-400">{username}</span>
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2.5">
            <dt className="text-slate-400">Months</dt>
            <dd className="text-white font-semibold tabular-nums">{months}</dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2.5">
            <dt className="text-slate-400">Method</dt>
            <dd className="text-white font-semibold">{method}</dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2.5">
            <dt className="text-slate-400">Amount</dt>
            <dd className="text-emerald-200 font-bold tabular-nums text-base">{peso(amount)}</dd>
          </div>
        </dl>
        <div className="mt-5 flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
          <button
            type="button"
            className="px-4 py-3 sm:py-2.5 rounded-xl text-sm font-semibold bg-white/10 hover:bg-white/15 text-white disabled:opacity-50 min-h-[44px]"
            onClick={onClose}
            disabled={busy}
          >
            Go back
          </button>
          <button
            type="button"
            className="px-4 py-3 sm:py-2.5 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50 min-h-[44px]"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? <Loader2 className="animate-spin" size={16} /> : <CheckCircle2 size={16} />}
            {busy ? 'Posting…' : `Post ${peso(amount)}`}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
