import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { db } from './db.js';
import {
  updatePppSecret,
  setPppSecretEnabled,
  removePppActiveByName,
  buildPppSecretComment,
  ensurePppProfile,
  ensureNonPaymentCaptiveProfile,
  withRouter,
  scheduleExpiryOnRouter,
  cancelExpiryScheduleOnRouter,
  DEFAULT_LANDING_ADDRESS,
} from './mikrotik.js';
import { getSettings as getNotifySettings, resolveNonPaymentProfile } from './notify.js';
import { notifyStaff, subscriberLabel } from './staffNotifications.js';
import { pushPortalActivity } from './portalExtras.js';
import { getPaymentMerchant, listPaymentMerchants } from './paymentMerchants.js';
import { createCashierCollectible } from './cashierCollectibles.js';
import { allocateOfficialReceiptNumber } from './officialReceipt.js';

export const PAYMENT_CHANNEL_LABELS = {
  counter: 'Counter',
  'official-receipt': 'Official Receipt',
  invoice: 'Invoice',
  'pay-link': 'Pay Link',
  paymongo: 'PayMongo',
  merchant: 'Merchant',
} as const;

export type PaymentChannel = keyof typeof PAYMENT_CHANNEL_LABELS;

export function paymentChannelLabel(channel: string | null | undefined): string {
  const key = String(channel || '') as PaymentChannel;
  return PAYMENT_CHANNEL_LABELS[key] || (channel ? String(channel) : 'Counter');
}

/** Map a free-form source string onto the ledger channel operators reconcile against. */
export function inferPaymentChannel(source?: string | null, explicit?: string | null): PaymentChannel {
  const raw = String(explicit || '').toLowerCase().trim();
  if (raw in PAYMENT_CHANNEL_LABELS) return raw as PaymentChannel;
  const s = String(source || '').toLowerCase();
  if (s.startsWith('cashier')) return 'merchant';
  if (s.includes('paymongo')) return 'paymongo';
  if (s === 'pay-link' || s === 'paylink' || s === 'payment-link') return 'pay-link';
  if (s === 'invoice' || s.startsWith('invoice')) return 'invoice';
  if (s === 'official-receipt' || s === 'or' || s === 'isp') return 'official-receipt';
  return 'counter';
}

/** Blank months stay at 1. An explicit 0 is a partial payment / balance credit. */
function resolvePostedMonths(raw: unknown): number {
  if (raw === 0 || raw === '0') return 0;
  return normalizePayMonths(raw);
}

const SESSION_REFRESH_MS = 2000;
/** Cap how long any single request will wait on a router call before responding anyway. */
const ROUTER_CALL_BUDGET_MS = 8000;

/**
 * Race a promise against a timeout, resolving to `fallback` if it doesn't
 * settle in time. The original promise is never cancelled — it keeps running
 * and its eventual result/error is still observable to whoever awaits it
 * separately (e.g. for background logging) — this just stops it from
 * blocking the caller indefinitely.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    promise.then(
      (v) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(v);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      }
    );
  });
}

function needsSessionRefresh(status?: string | null): boolean {
  const s = String(status || '').toLowerCase();
  return s === 'non-payment' || s === 'nonpayment' || s === 'expired' || s === 'disabled';
}

// Errors that mean "this router will never sync until an admin fixes the
// config" — not worth queuing for retry, unlike a plain unreachable/timeout.
const ROUTER_SYNC_PERMANENT_ERRORS = new Set(['no router', 'router-not-configured']);

/**
 * Remember that a user's MikroTik state (payment restore, non-payment
 * expire, disable...) couldn't be pushed because the router was slow or
 * unreachable, so the background poller (see startRouterSyncScheduler) can
 * retry once it's back. Upserts on (router_id, pppoe_user_id) — multiple
 * failures for the same user just bump the retry time rather than stacking
 * up duplicate entries, since the poller always re-derives the *current*
 * desired state from pppoe_users rather than replaying a stored action.
 */
export function enqueueRouterSync(routerId: number | null | undefined, pppoeUserId: number, reason: string): void {
  if (!routerId) return;
  if (ROUTER_SYNC_PERMANENT_ERRORS.has(reason)) return;
  db.prepare(
    `INSERT INTO router_sync_queue (router_id, pppoe_user_id, reason, next_attempt_at)
     VALUES (?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(router_id, pppoe_user_id) DO UPDATE SET reason = excluded.reason, next_attempt_at = CURRENT_TIMESTAMP`
  ).run(routerId, pppoeUserId, reason);
}

/** Clear a pending retry once a user's MikroTik state is confirmed in sync (any path, not just the poller). */
export function resolveRouterSync(routerId: number | null | undefined, pppoeUserId: number): void {
  if (!routerId) return;
  db.prepare('DELETE FROM router_sync_queue WHERE router_id = ? AND pppoe_user_id = ?').run(routerId, pppoeUserId);
}

/** Map a user's current billing status to the MikroTik action that should reflect it. */
function deriveRouterActionForUser(user: any): 'restore' | 'expire' | 'disable' | null {
  const status = String(user?.status || '').toLowerCase();
  if (status === 'active') return 'restore';
  if (status === 'non-payment' || status === 'nonpayment') return 'expire';
  if (status === 'disabled' || status === 'expired') return 'disable';
  return null;
}

/**
 * Retry every queued sync whose router is now configured and due for
 * another attempt. Re-reads each user's current status rather than
 * replaying whatever originally failed, so it always converges on the
 * latest intent even if several changes queued up while offline.
 */
export async function processRouterSyncQueue(): Promise<{ attempted: number; succeeded: number }> {
  const due = db
    .prepare(`SELECT * FROM router_sync_queue WHERE next_attempt_at <= CURRENT_TIMESTAMP ORDER BY id`)
    .all() as any[];
  let succeeded = 0;
  for (const job of due) {
    const user = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(job.pppoe_user_id) as any;
    if (!user) {
      db.prepare('DELETE FROM router_sync_queue WHERE id = ?').run(job.id);
      continue;
    }
    const router = db.prepare('SELECT * FROM routers WHERE id = ?').get(job.router_id) as any;
    if (!router?.host || !router?.api_user) continue; // still not configured — leave queued

    const action = deriveRouterActionForUser(user);
    if (!action) {
      db.prepare('DELETE FROM router_sync_queue WHERE id = ?').run(job.id);
      continue;
    }

    const result = await syncUserToRouter(user, action);
    if (result.ok) {
      succeeded++;
      db.prepare('DELETE FROM router_sync_queue WHERE id = ?').run(job.id);
      db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
        'info',
        'mikrotik',
        `Router sync caught up for ${user.username} (router back online) — applied ${action}`
      );
    } else {
      const attempts = (job.attempts || 0) + 1;
      const backoffMin = Math.min(30, 2 ** attempts); // 2, 4, 8, 16, 30, 30...
      db.prepare(
        `UPDATE router_sync_queue SET attempts = ?, last_error = ?, last_attempt_at = CURRENT_TIMESTAMP,
         next_attempt_at = datetime('now', ?) WHERE id = ?`
      ).run(attempts, result.error || 'unknown error', `+${backoffMin} minutes`, job.id);
    }
  }
  return { attempted: due.length, succeeded };
}

let routerSyncPollerStarted = false;
/** Poll for pending router syncs and retry the ones that are due. */
export function startRouterSyncScheduler(intervalMs = 3 * 60 * 1000) {
  if (routerSyncPollerStarted) return;
  routerSyncPollerStarted = true;
  processRouterSyncQueue().catch(() => undefined);
  setInterval(() => processRouterSyncQueue().catch(() => undefined), intervalMs);
}

/**
 * Briefly disable then re-enable the PPP secret so MikroTik drops and refreshes
 * any active session (picks up restored plan after non-payment / expiry).
 */
export async function bouncePppSessionForRefresh(
  router: any,
  username: string,
  waitMs = SESSION_REFRESH_MS
): Promise<{ bounced: boolean; waitMs: number; error?: string }> {
  try {
    await setPppSecretEnabled(router, username, false);
    try {
      await removePppActiveByName(router, username);
    } catch {
      /* best-effort session drop */
    }
    await new Promise((r) => setTimeout(r, Math.max(0, waitMs)));
    await setPppSecretEnabled(router, username, true);
    return { bounced: true, waitMs };
  } catch (e: any) {
    try {
      await setPppSecretEnabled(router, username, true);
    } catch {
      /* leave best-effort re-enable */
    }
    return { bounced: false, waitMs, error: e?.message || String(e) };
  }
}

/** Normalize a base URL (trim, no trailing slash, ensure scheme). */
export function normalizeBaseUrl(raw?: string | null): string | undefined {
  let s = String(raw || '').trim().replace(/\/$/, '');
  if (!s) return undefined;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (!u.hostname) return undefined;
    return `${u.protocol}//${u.host}`;
  } catch {
    return undefined;
  }
}

/** True for localhost / RFC1918 hosts — not reachable by subscribers on the internet. */
export function isPrivateBaseUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local')) return true;
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    return false;
  } catch {
    return true;
  }
}

function ipv4Score(ip: string): number {
  // Prefer typical LAN ranges used on Proxmox LXCs; deprioritize Docker/CGNAT-ish ranges.
  if (/^192\.168\./.test(ip)) return 100;
  if (/^10\./.test(ip)) return 90;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) {
    if (/^172\.17\./.test(ip)) return 10; // docker0
    return 70;
  }
  return 20;
}

/** Best non-loopback IPv4 on this host (LXC/VM LAN address). */
export function detectLanIpv4(): string | null {
  const ifaces = os.networkInterfaces();
  let best: { ip: string; score: number } | null = null;
  for (const list of Object.values(ifaces)) {
    for (const iface of list || []) {
      const fam = String(iface.family);
      if ((fam !== 'IPv4' && fam !== '4') || iface.internal) continue;
      const ip = iface.address;
      if (!ip || ip.startsWith('127.')) continue;
      const score = ipv4Score(ip);
      if (!best || score > best.score) best = { ip, score };
    }
  }
  return best?.ip || null;
}

/** Suggested pay-portal base using this host's LAN IP (http://x.x.x.x). */
export function detectLanBaseUrl(port?: number | null): string | undefined {
  const ip = detectLanIpv4();
  if (!ip) return undefined;
  const p = Number(port);
  if (p && p > 0 && p !== 80) return `http://${ip}:${p}`;
  return `http://${ip}`;
}

/**
 * Public base URL for subscriber pay links (SMS/email/share).
 * Prefer configured public URL over LAN panel origin.
 */
export function resolvePublicBaseUrl(preferred?: string | null): {
  baseUrl?: string;
  source: 'public_base_url' | 'env' | 'cloudflare' | 'ngrok' | 'lan' | 'preferred' | 'none';
  warning?: string;
} {
  const app = db
    .prepare(
      `SELECT public_base_url, ngrok_url, ngrok_status,
              cf_tunnel_url, cf_tunnel_status, cf_tunnel_hostname
       FROM app_settings WHERE id = 1`
    )
    .get() as {
    public_base_url?: string;
    ngrok_url?: string;
    ngrok_status?: string;
    cf_tunnel_url?: string;
    cf_tunnel_status?: string;
    cf_tunnel_hostname?: string;
  } | undefined;

  const cfUrl =
    app?.cf_tunnel_status === 'running'
      ? normalizeBaseUrl(app?.cf_tunnel_url) ||
        (app?.cf_tunnel_hostname
          ? normalizeBaseUrl(`https://${String(app.cf_tunnel_hostname).replace(/^https?:\/\//i, '')}`)
          : undefined)
      : undefined;

  const lanUrl = detectLanBaseUrl();

  const ordered: {
    url?: string;
    source: 'public_base_url' | 'env' | 'cloudflare' | 'ngrok' | 'lan' | 'preferred';
  }[] = [
    { url: normalizeBaseUrl(app?.public_base_url), source: 'public_base_url' },
    { url: normalizeBaseUrl(process.env.PUBLIC_BASE_URL), source: 'env' },
    { url: cfUrl, source: 'cloudflare' },
    {
      url: app?.ngrok_status === 'running' ? normalizeBaseUrl(app?.ngrok_url) : undefined,
      source: 'ngrok',
    },
    { url: normalizeBaseUrl(preferred), source: 'preferred' },
    { url: lanUrl, source: 'lan' },
  ];

  const publicHit = ordered.find((c) => c.url && !isPrivateBaseUrl(c.url!));
  if (publicHit?.url) return { baseUrl: publicHit.url, source: publicHit.source };

  const anyHit = ordered.find((c) => c.url);
  if (anyHit?.url) {
    return {
      baseUrl: anyHit.url,
      source: anyHit.source,
      warning:
        anyHit.source === 'lan' || isPrivateBaseUrl(anyHit.url)
          ? 'Pay links use this panel’s LAN IP (reachable on your local network / VPN). For internet subscribers, set Cloudflare Tunnel or a public hostname.'
          : 'Pay links use a local/private address. Set a public URL (domain, Cloudflare Tunnel, or ngrok) so subscribers can open them from anywhere.',
    };
  }
  return {
    baseUrl: undefined,
    source: 'none',
    warning: 'No public pay portal URL configured. Set one under Payment Links or System Settings.',
  };
}

/** Persist LAN IP as the configured pay-portal base (clears broken placeholder public URLs). */
export function applyLanPayBaseUrl(opts?: { port?: number | null; clearCloudflare?: boolean }): {
  baseUrl: string;
  ip: string;
} {
  const base = detectLanBaseUrl(opts?.port);
  const ip = detectLanIpv4();
  if (!base || !ip) throw new Error('Could not detect a LAN IPv4 address on this host.');

  db.prepare('UPDATE app_settings SET public_base_url = ? WHERE id = 1').run(base);

  if (opts?.clearCloudflare !== false) {
    // Stop preferring a failed / placeholder Cloudflare hostname for copied links
    db.prepare(
      `UPDATE app_settings SET
         cf_tunnel_status = CASE WHEN cf_tunnel_status = 'running' THEN cf_tunnel_status ELSE 'stopped' END,
         cf_tunnel_url = CASE WHEN cf_tunnel_status = 'running' THEN cf_tunnel_url ELSE NULL END
       WHERE id = 1`
    ).run();
  }

  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (fs.existsSync(envPath)) {
      let text = fs.readFileSync(envPath, 'utf8');
      if (/^PUBLIC_BASE_URL=/m.test(text)) {
        text = text.replace(/^PUBLIC_BASE_URL=.*$/m, `PUBLIC_BASE_URL=${base}`);
      } else {
        text = `${text.replace(/\s*$/, '')}\nPUBLIC_BASE_URL=${base}\n`;
      }
      fs.writeFileSync(envPath, text);
    }
  } catch {
    /* best-effort .env sync */
  }

  return { baseUrl: base, ip };
}

export function absolutePayUrl(pathOrToken: string, preferred?: string | null): string {
  const path = pathOrToken.startsWith('/pay/')
    ? pathOrToken
    : pathOrToken.startsWith('/')
      ? pathOrToken
      : `/pay/${pathOrToken}`;
  const { baseUrl } = resolvePublicBaseUrl(preferred);
  return baseUrl ? `${baseUrl}${path}` : path;
}

export function addMonthsPreserveDay(iso: string, months: number): string {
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

function commentFromUser(u: any): string {
  return buildPppSecretComment({
    plan: u.profile,
    dueDate: u.subscription_due,
    expireProfile: u.expiration_profile || 'non-payments',
    accountNumber: u.account_number,
    customer: {
      fullName: u.customer_name,
      address: u.address,
      contactNumber: u.contact,
      email: u.email,
      napId: u.nap_id,
      status: u.status,
      plcPort: u.plc_port,
      latitude: u.lat,
      longitude: u.lng,
    },
  });
}

/** Billing plan row + linked MikroTik PPP profile (must already exist on the router). */
export function getBillingPlan(planName: string): {
  name: string;
  price: number;
  rateLimit: string;
  pppProfile: string;
} | null {
  const plan = String(planName || '').trim();
  if (!plan) return null;
  // Prefer type=plan (panel billing). Fall back to legacy rows without type.
  const row = db
    .prepare(
      `SELECT name, price, rate_limit, ppp_profile FROM profiles
       WHERE name = ?
       ORDER BY CASE WHEN coalesce(type, '') = 'plan' THEN 0 ELSE 1 END
       LIMIT 1`
    )
    .get(plan) as { name: string; price: number; rate_limit?: string; ppp_profile?: string } | undefined;
  if (!row) return null;
  return {
    name: row.name,
    price: Number(row.price) || 0,
    rateLimit: String(row.rate_limit || '').trim(),
    // Linked MikroTik profile only — never fall back to the plan name (do not invent profiles).
    pppProfile: String(row.ppp_profile || '').trim(),
  };
}

/** MikroTik /ppp/secret profile name for a billing plan (never creates profiles). */
export function mikrotikProfileForPlan(planName: string): string {
  return getBillingPlan(planName)?.pppProfile || '';
}

/** Months a merchant or pay link may apply in one payment. */
export const MAX_PAY_MONTHS = 24;

/** Whole months in 1..MAX_PAY_MONTHS. Blank or invalid input stays at 1. */
export function normalizePayMonths(raw: unknown): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(MAX_PAY_MONTHS, n);
}

/**
 * Rate posted to the subscriber account. The billing plan price wins so the
 * merchant preview, the payment link, and the account transaction match.
 */
/** Safe subscriber fields for merchant collect / reassign responses. Never include PPPoE or portal secrets. */
export function publicSubscriberSummary(user: any) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    customer_name: user.customer_name ?? null,
    account_number: user.account_number ?? null,
    profile: user.profile ?? null,
    status: user.status ?? null,
    subscription_due: user.subscription_due ?? null,
    price: user.price ?? null,
    online: user.online ?? null,
  };
}

export function subscriptionMonthlyRate(user: { profile?: string | null; price?: number | null }): number {
  const plan = user.profile ? getBillingPlan(String(user.profile)) : null;
  const planPrice = Number(plan?.price) || 0;
  if (planPrice > 0) return planPrice;
  return Number(user.price) || 0;
}

/**
 * Change a user's billing plan: update DB, rewrite PPP secret comment + profile
 * on MikroTik, then briefly disable/enable so the active session picks up the plan.
 */
export async function changePppoeUserPlan(
  userId: number,
  planName: string,
  opts?: { bounce?: boolean }
): Promise<{
  ok: boolean;
  id: number;
  username: string;
  previousPlan: string;
  plan: string;
  sync: { ok: boolean; error?: string };
  sessionRefresh: { bounced: boolean; waitMs: number; error?: string } | null;
  error?: string;
}> {
  const plan = String(planName || '').trim();
  const user = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(userId) as any;
  if (!user) {
    return {
      ok: false,
      id: userId,
      username: '',
      previousPlan: '',
      plan,
      sync: { ok: false, error: 'not-found' },
      sessionRefresh: null,
      error: 'User not found',
    };
  }

  const previousPlan = String(user.profile || '');
  const prof = getBillingPlan(plan);
  if (!prof) {
    return {
      ok: false,
      id: userId,
      username: user.username,
      previousPlan,
      plan,
      sync: { ok: false, error: 'plan-not-found' },
      sessionRefresh: null,
      error: `Billing plan "${plan}" not found`,
    };
  }
  if (!String(prof.pppProfile || '').trim()) {
    return {
      ok: false,
      id: userId,
      username: user.username,
      previousPlan,
      plan,
      sync: { ok: false, error: 'plan-missing-profile' },
      sessionRefresh: null,
      error: `Billing plan "${plan}" has no MikroTik PPP profile linked`,
    };
  }

  const price = prof.price;
  db.prepare('UPDATE pppoe_users SET profile = ?, price = ? WHERE id = ?').run(plan, price, userId);
  const updated = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(userId) as any;

  let sync: { ok: boolean; error?: string } = { ok: false, error: 'no router' };
  let sessionRefresh: { bounced: boolean; waitMs: number; error?: string } | null = null;

  if (updated?.router_id) {
    const router = db.prepare('SELECT * FROM routers WHERE id = ?').get(updated.router_id) as any;
    if (router?.host && router?.api_user) {
      try {
        // Use the plan's linked MikroTik profile only — never create profiles here.
        await updatePppSecret(router, updated.username, {
          password: updated.password || '',
          profile: prof.pppProfile,
          comment: commentFromUser({ ...updated, profile: plan }),
          disabled: false,
        });
        const isDisabled = String(updated.status || '').toLowerCase() === 'disabled';
        if (isDisabled) {
          await setPppSecretEnabled(router, updated.username, false);
          sync = { ok: true };
        } else {
          await setPppSecretEnabled(router, updated.username, true);
          sync = { ok: true };
          if (opts?.bounce !== false) {
            sessionRefresh = await bouncePppSessionForRefresh(router, updated.username, SESSION_REFRESH_MS);
          }
        }
      } catch (e: any) {
        sync = { ok: false, error: e?.message || String(e) };
      }
    }
  }

  db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
    sync.ok ? 'info' : 'warning',
    'billing',
    `Plan change for ${updated.username}: ${previousPlan || '—'} → ${plan} (MT profile ${prof.pppProfile})` +
      (sessionRefresh?.bounced ? ' (2s session bounce)' : sync.error ? ` (router: ${sync.error})` : '')
  );
  if (sync.ok) {
    resolveRouterSync(updated.router_id, userId);
  } else {
    enqueueRouterSync(updated.router_id, userId, sync.error || 'Plan change sync failed');
  }

  return {
    ok: true,
    id: userId,
    username: updated.username,
    previousPlan,
    plan,
    sync,
    sessionRefresh,
    error: undefined,
  };
}

export async function bulkChangePppoeUserPlans(
  ids: number[],
  planName: string
): Promise<{
  ok: boolean;
  plan: string;
  updated: number;
  bounced: number;
  failed: { id: number; username?: string; error: string }[];
  results: Awaited<ReturnType<typeof changePppoeUserPlan>>[];
}> {
  const plan = String(planName || '').trim();
  const uniqueIds = [...new Set(ids.filter((id) => Number.isFinite(id) && id > 0))];

  // Phase 1: update DB + MikroTik comment/profile (no bounce yet)
  const phase1: Awaited<ReturnType<typeof changePppoeUserPlan>>[] = [];
  for (const id of uniqueIds) {
    phase1.push(await changePppoeUserPlan(id, plan, { bounce: false }));
  }

  // Phase 2: bounce all enabled secrets in parallel (~2s total)
  const bounceJobs = phase1
    .filter((r) => r.ok && r.sync.ok)
    .map(async (r) => {
      const user = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(r.id) as any;
      if (!user?.router_id) return { ...r, sessionRefresh: null as typeof r.sessionRefresh };
      if (String(user.status || '').toLowerCase() === 'disabled') {
        return { ...r, sessionRefresh: null as typeof r.sessionRefresh };
      }
      const router = db.prepare('SELECT * FROM routers WHERE id = ?').get(user.router_id) as any;
      if (!router?.host || !router?.api_user) return { ...r, sessionRefresh: null as typeof r.sessionRefresh };
      const sessionRefresh = await bouncePppSessionForRefresh(router, user.username, SESSION_REFRESH_MS);
      return { ...r, sessionRefresh };
    });

  const results = phase1.map((r) => ({ ...r }));
  const bouncedResults = await Promise.all(bounceJobs);
  for (const br of bouncedResults) {
    const idx = results.findIndex((r) => r.id === br.id);
    if (idx >= 0) results[idx] = br;
  }

  const failed = results
    .filter((r) => {
      if (r.error) return true;
      if (!r.sync?.ok && r.sync?.error && r.sync.error !== 'no router') return true;
      return false;
    })
    .map((r) => ({
      id: r.id,
      username: r.username,
      error: r.error || r.sync?.error || 'failed',
    }));

  return {
    ok: failed.length === 0,
    plan,
    updated: results.filter((r) => !r.error).length,
    bounced: results.filter((r) => r.sessionRefresh?.bounced).length,
    failed,
    results,
  };
}

/**
 * Change only the MikroTik /ppp/secret profile for selected users.
 * Does not change billing plan, comment, or panel DB profile.
 */
export async function bulkChangePppoeMikrotikProfiles(
  ids: number[],
  profileName: string
): Promise<{
  ok: boolean;
  profile: string;
  updated: number;
  bounced: number;
  failed: { id: number; username?: string; error: string }[];
}> {
  const profile = String(profileName || '').trim();
  if (!profile) {
    return { ok: false, profile: '', updated: 0, bounced: 0, failed: [{ id: 0, error: 'Profile required' }] };
  }

  const uniqueIds = [...new Set(ids.filter((id) => Number.isFinite(id) && id > 0))];
  type Row = {
    id: number;
    username: string;
    ok: boolean;
    error?: string;
    bounceable: boolean;
    router: any | null;
  };

  const rows: Row[] = [];
  for (const id of uniqueIds) {
    const user = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(id) as any;
    if (!user) {
      rows.push({ id, username: '', ok: false, error: 'User not found', bounceable: false, router: null });
      continue;
    }
    if (!user.router_id) {
      rows.push({
        id,
        username: user.username,
        ok: false,
        error: 'No router assigned',
        bounceable: false,
        router: null,
      });
      continue;
    }
    const router = db.prepare('SELECT * FROM routers WHERE id = ?').get(user.router_id) as any;
    if (!router?.host || !router?.api_user) {
      rows.push({
        id,
        username: user.username,
        ok: false,
        error: 'Router API not configured',
        bounceable: false,
        router: null,
      });
      continue;
    }
    try {
      await updatePppSecret(router, user.username, { profile });
      const isDisabled = String(user.status || '').toLowerCase() === 'disabled';
      rows.push({
        id,
        username: user.username,
        ok: true,
        bounceable: !isDisabled,
        router,
      });
      db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
        'info',
        'mikrotik',
        `MT profile set for ${user.username} → ${profile}`
      );
    } catch (e: any) {
      rows.push({
        id,
        username: user.username,
        ok: false,
        error: e?.message || String(e),
        bounceable: false,
        router: null,
      });
    }
  }

  const bounceJobs = rows
    .filter((r) => r.ok && r.bounceable && r.router)
    .map(async (r) => {
      const sessionRefresh = await bouncePppSessionForRefresh(r.router, r.username, SESSION_REFRESH_MS);
      return { id: r.id, bounced: sessionRefresh.bounced };
    });
  const bounceResults = await Promise.all(bounceJobs);
  const bouncedIds = new Set(bounceResults.filter((b) => b.bounced).map((b) => b.id));

  const failed = rows
    .filter((r) => !r.ok)
    .map((r) => ({ id: r.id, username: r.username, error: r.error || 'failed' }));

  return {
    ok: failed.length === 0,
    profile,
    updated: rows.filter((r) => r.ok).length,
    bounced: bouncedIds.size,
    failed,
  };
}

/**
 * Provision RouterOS-side scheduler entries so grace/expiry take effect on the
 * router itself even if this panel is offline or unreachable when they're due.
 * Best-effort — a failure here never blocks the payment that was just recorded;
 * the server-side poller (notify.ts executeBillingEnforcement) remains the
 * fallback enforcement path whenever this can't reach the router right now.
 *
 * Call after create/update/payment/recheck so every active account has a
 * deterministic grace→non-payments then disable schedule on MikroTik.
 */
export async function scheduleRouterExpiry(user: any, expirationProfile?: string | null): Promise<void> {
  if (!user?.router_id || !user?.username || !user?.subscription_due) return;
  const router = db.prepare('SELECT * FROM routers WHERE id = ?').get(user.router_id) as any;
  if (!router?.host || !router?.api_user) return;
  try {
    const graceHours = Math.max(1, Number(getNotifySettings().autodisable_hours) || 24);
    const dueDayUtc = Date.parse(`${String(user.subscription_due).slice(0, 10)}T00:00:00Z`);
    if (!Number.isFinite(dueDayUtc)) return;
    // Account remains valid through the due date; overdue clock starts at next midnight UTC
    // (must match hoursPastDue()'s convention in notify.ts, or the router and the panel would disagree).
    const graceAt = new Date(dueDayUtc + 24 * 3600000);
    const disableAt = new Date(graceAt.getTime() + graceHours * 3600000);
    const nonPaymentProfile = resolveNonPaymentProfile(expirationProfile, user.expiration_profile);
    await scheduleExpiryOnRouter(router, { username: user.username, graceAt, disableAt, nonPaymentProfile });
  } catch {
    /* best-effort */
  }
}

/** Best-effort removal of any pending router-side grace/disable schedule for a user. */
export async function cancelRouterExpirySchedule(user: any): Promise<void> {
  if (!user?.router_id || !user?.username) return;
  const router = db.prepare('SELECT * FROM routers WHERE id = ?').get(user.router_id) as any;
  if (!router?.host || !router?.api_user) return;
  try {
    await cancelExpiryScheduleOnRouter(router, user.username);
  } catch {
    /* best-effort */
  }
}

export async function syncUserToRouter(
  user: any,
  action: 'restore' | 'expire' | 'disable' | 'enable'
): Promise<{ ok: boolean; error?: string }> {
  if (!user?.router_id) return { ok: false, error: 'no router' };
  const router = db.prepare('SELECT * FROM routers WHERE id = ?').get(user.router_id) as any;
  if (!router?.host || !router?.api_user) return { ok: false, error: 'router-not-configured' };
  try {
    if (action === 'expire') {
      // Within grace: switch PPP profile to non-payment, then drop the active
      // session so the CPE redials and gets the non-payment IP pool (web-proxy
      // captive / error.html). Do NOT rewrite the secret comment — it keeps the
      // original plan/due for payment restore.
      const expire = resolveNonPaymentProfile(user.expiration_profile);
      try {
        await withRouter(
          router,
          (api) =>
            ensureNonPaymentCaptiveProfile(api, {
              profileName: expire,
              nonPayCidr: '172.15.10.0/24',
              landingAddress: DEFAULT_LANDING_ADDRESS,
              rateLimit: '2M/2M',
            }),
          { timeoutSec: 15 }
        );
      } catch {
        try {
          await ensurePppProfile(router, expire);
        } catch {
          /* profile may already exist */
        }
      }
      await updatePppSecret(router, user.username, {
        profile: expire,
        disabled: false,
      });
      await setPppSecretEnabled(router, user.username, true);
      try {
        await removePppActiveByName(router, user.username);
      } catch {
        /* best-effort — client may already be offline */
      }
    } else if (action === 'disable') {
      // Past grace: disable only. Leave comment and profile untouched so payment
      // still reads the original plan/due from the preserved comment.
      await setPppSecretEnabled(router, user.username, false);
      try {
        await removePppActiveByName(router, user.username);
      } catch {
        /* best-effort */
      }
    } else if (action === 'enable' || action === 'restore') {
      const mtProfile = mikrotikProfileForPlan(user.profile);
      if (!mtProfile) {
        return {
          ok: false,
          error: `Billing plan "${user.profile}" has no linked MikroTik PPP profile — set it under Billing Plans`,
        };
      }
      // Apply existing profile only — never create /ppp/profile on the router.
      await updatePppSecret(router, user.username, {
        password: user.password || '',
        profile: mtProfile,
        comment: commentFromUser({ ...user, status: 'Active' }),
        disabled: false,
      });
      await setPppSecretEnabled(router, user.username, true);
      // Drop active so reconnect picks the paid plan IP pool again (leaves 172.x captive pool).
      try {
        await removePppActiveByName(router, user.username);
      } catch {
        /* best-effort */
      }
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
}

/**
 * Push panel subscriber billing state to MikroTik after a payment cancel/reassign reverse.
 * Always rewrites the PPP secret comment (due/status) — unlike expire-for-grace.
 */
async function syncReversedSubscriberToRouter(user: any): Promise<{ ok: boolean; error?: string }> {
  if (!user?.router_id) return { ok: false, error: 'no router' };
  const router = db.prepare('SELECT * FROM routers WHERE id = ?').get(user.router_id) as any;
  if (!router?.host || !router?.api_user) return { ok: false, error: 'router-not-configured' };
  const st = String(user.status || '')
    .toLowerCase()
    .replace(/\s+/g, '-');
  try {
    if (st === 'disabled') {
      await updatePppSecret(router, user.username, {
        comment: commentFromUser(user),
      });
      await setPppSecretEnabled(router, user.username, false);
      try {
        await removePppActiveByName(router, user.username);
      } catch {
        /* best-effort */
      }
      return { ok: true };
    }
    if (st === 'non-payment' || st === 'nonpayment' || st === 'expired') {
      const expire = resolveNonPaymentProfile(user.expiration_profile);
      try {
        await ensurePppProfile(router, expire);
      } catch {
        /* profile may already exist */
      }
      await updatePppSecret(router, user.username, {
        profile: expire,
        comment: commentFromUser(user),
        disabled: false,
      });
      await setPppSecretEnabled(router, user.username, true);
      try {
        await removePppActiveByName(router, user.username);
      } catch {
        /* best-effort */
      }
      return { ok: true };
    }
    return syncUserToRouter(user, 'restore');
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
}

/**
 * Everything that has to happen on the router once a payment has been written
 * to the DB: drop the stale grace/disable one-shots, push the restored profile,
 * re-arm expiry for the new due date and bounce a captive session.
 *
 * Shared by every payment channel (panel, cashier portal, operations desk) so
 * none of them can extend a subscription without actually restoring service.
 *
 * @param user    the row as it was BEFORE the payment (for schedule cancellation)
 * @param updated the row AFTER subscription_due / profile / status were written
 */
export async function restoreServiceAfterPayment(
  user: any,
  updated: any,
  opts: { previousStatus: string; expirationProfile: string; refreshSession?: boolean }
): Promise<{
  sync: { ok: boolean; error?: string };
  sessionRefresh: { bounced: boolean; waitMs: number; error?: string } | null;
}> {
  const previousStatus = opts.previousStatus;
  const expirationProfile = opts.expirationProfile;
  const refreshSession =
    opts.refreshSession !== undefined ? opts.refreshSession : needsSessionRefresh(previousStatus);

  // Drop any pending grace/disable one-shots from the previous due date before
  // restoring the plan profile — then provision a fresh schedule for the new due.
  // Await cancel so a stale router scheduler cannot race the restore and flip
  // the secret back to non-payments after payment.
  await cancelRouterExpirySchedule(user).catch(() => undefined);

  // The payment itself is already committed by the caller at this point.
  // A slow/unreachable router must never hold up the HTTP response for it —
  // that previously took up to ~35s (two sequential router-call timeouts),
  // long enough to trip an intermediary proxy's own timeout (nginx, Cloudflare
  // Tunnel, ngrok...), which then shows the admin "payment failed" even though
  // the subscription was already extended. Bound the wait instead; the router
  // call keeps running in the background regardless, and its outcome (if it
  // arrives after we've already responded) is logged for later review.
  let respondedAlready = false;
  const syncPromise = syncUserToRouter(updated, 'restore');
  syncPromise
    .then((r) => {
      if (r.ok) {
        resolveRouterSync(updated.router_id, updated.id);
      } else {
        enqueueRouterSync(updated.router_id, updated.id, r.error || 'Payment restore failed');
      }
      if (respondedAlready && !r.ok) {
        db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
          'warning',
          'mikrotik',
          `Payment for ${updated.username}: MikroTik restore sync finished after the response had already returned (router was slow) — ${r.error || 'failed'}. Queued for automatic retry once the router is reachable.`
        );
      }
    })
    .catch((e: any) => {
      enqueueRouterSync(updated.router_id, updated.id, e?.message || String(e));
      if (respondedAlready) {
        db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
          'warning',
          'mikrotik',
          `Payment for ${updated.username}: MikroTik restore sync threw after the response had already returned — ${e?.message || e}. Queued for automatic retry once the router is reachable.`
        );
      }
    });
  const sync = await withTimeout(syncPromise, ROUTER_CALL_BUDGET_MS, {
    ok: false,
    error: 'Router is slow to respond — continuing in the background. Check Logs shortly, or use Recheck Expiry.',
  });
  respondedAlready = true;

  // Cancels any pending grace/disable schedule from before this payment and
  // provisions a fresh one for the new due date — this is what makes "pay
  // before it fires" work, and covers grace/expiry even if the panel is
  // offline when they're due. Not awaited: best-effort, and a slow/unreachable
  // router here shouldn't add latency on top of the sync call above.
  scheduleRouterExpiry(updated, expirationProfile).catch(() => undefined);

  let sessionRefresh: { bounced: boolean; waitMs: number; error?: string } | null = null;
  if (refreshSession && sync.ok && updated?.router_id) {
    const router = db.prepare('SELECT * FROM routers WHERE id = ?').get(updated.router_id) as any;
    if (router?.host && router?.api_user) {
      sessionRefresh = await bouncePppSessionForRefresh(router, updated.username, SESSION_REFRESH_MS);
      db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
        sessionRefresh.bounced ? 'info' : 'warning',
        'mikrotik',
        sessionRefresh.bounced
          ? `Session refresh bounce for ${updated.username} after payment (was ${previousStatus}, ${SESSION_REFRESH_MS}ms)`
          : `Session refresh bounce failed for ${updated.username}: ${sessionRefresh.error || 'unknown'}`
      );
    }
  }

  return { sync, sessionRefresh };
}

type PaymentPostOptions = {
  months?: number;
  plan?: string;
  expiration_profile?: string;
  payment_date?: string;
  discount_days?: number;
  external_ref?: string;
  source?: string;
  /** Ledger source: counter, official-receipt, invoice, pay-link, paymongo, merchant. */
  channel?: string;
  method?: string | null;
  note?: string | null;
  cashierUserId?: number | null;
  cashierUsername?: string | null;
  /**
   * Cash actually collected (pay-link amount, including a mid-cycle
   * plan-change proration). When set, this is the receipt total and the
   * amount applied to open invoices — not the catalog plan price.
   */
  amount?: number | null;
  /** Allocate the next BIR official receipt number and mirror isp_payments. */
  issueOfficialReceipt?: boolean;
  paymentLinkId?: number | null;
  /** Settle this invoice before older open invoices. */
  invoiceId?: number | null;
  /** Credit already collected. Does not move the due date. */
  correction?: boolean;
};

/**
 * The one ledger write for a subscriber payment: due date, sales row, AR,
 * and (when this is an official receipt) the BIR number. Router restore
 * stays with the caller so a slow MikroTik cannot roll the money back.
 */
function writePaymentLedger(userId: number, opts: PaymentPostOptions = {}) {
  const user = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(userId) as any;
  if (!user) throw new Error('User not found');

  const channel = inferPaymentChannel(opts.source, opts.channel);
  const months = resolvePostedMonths(opts.months);
  const correction = !!opts.correction;
  const previousStatus = String(user.status || '');
  const previousDue: string = (user.subscription_due || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const newDue = months > 0 ? addMonthsPreserveDay(previousDue, months) : previousDue;
  const plan = opts.plan || user.profile || '';
  const planMeta = plan ? getBillingPlan(plan) : null;
  const strictPlan = months > 0 && channel !== 'official-receipt' && channel !== 'invoice';
  if (strictPlan) {
    if (!planMeta) throw new Error(`Billing plan "${plan}" not found`);
    if (!planMeta.pppProfile) {
      throw new Error(
        `Billing plan "${plan}" has no linked MikroTik PPP profile. Edit the plan and select an existing profile.`
      );
    }
  }

  const unit = planMeta
    ? subscriptionMonthlyRate({ profile: plan, price: user.price })
    : Number(user.price) || 0;
  const discountDays = months > 0 ? Math.max(0, Math.floor(Number(opts.discount_days) || 0)) : 0;
  const discount = months > 0 ? Math.round((unit / 30) * discountDays * 100) / 100 : 0;
  const catalogSubtotal = months > 0 ? unit * months : 0;
  const planTotal = Math.max(0, roundMoney(catalogSubtotal - discount));
  const explicit = opts.amount != null && opts.amount !== ('' as any) ? Number(opts.amount) : NaN;
  let total: number;
  if (correction) {
    if (!Number.isFinite(explicit) || explicit <= 0) throw new Error('Enter the amount already paid');
    total = roundMoney(explicit);
  } else if (Number.isFinite(explicit) && explicit > 0) {
    // A pay link already shows the prorated total (for example ₱817). Post that,
    // not the catalog plan (₱700), or the difference stays on the next cycle.
    total = roundMoney(explicit);
  } else if (months === 0) {
    throw new Error('Enter the amount collected');
  } else {
    // With no explicit amount, one open invoice above the plan charge is that
    // same proration and has to be covered in full.
    total = chargeCoveringOpenBill(userId, planTotal);
  }
  if (!(total > 0)) throw new Error('Enter the amount collected');

  const subtotal = correction ? 0 : months === 0 ? total : catalogSubtotal;
  const adjustment = correction ? total : months === 0 ? 0 : roundMoney(total - planTotal);
  const expirationProfile = opts.expiration_profile || user.expiration_profile || 'non-payments';
  const paymentDate = opts.payment_date
    ? new Date(`${String(opts.payment_date).slice(0, 10)}T00:00:00Z`).toISOString()
    : new Date().toISOString();
  const issueOr = !!opts.issueOfficialReceipt || channel === 'official-receipt';
  const method = opts.method ? String(opts.method) : null;

  const posted = db.transaction(() => {
    const orNumber = issueOr ? allocateOfficialReceiptNumber() : null;
    if (months > 0) {
      if (planMeta?.pppProfile) {
        db.prepare(
          `UPDATE pppoe_users SET subscription_due = ?, profile = ?, price = ?, expiration_profile = ?,
             status = 'Active', online = 1, nonpayment_since = NULL, reminder_sent = NULL WHERE id = ?`
        ).run(newDue, plan, unit, expirationProfile, userId);
      } else {
        db.prepare(
          `UPDATE pppoe_users SET subscription_due = ?, expiration_profile = ?,
             status = 'Active', online = 1, nonpayment_since = NULL, reminder_sent = NULL WHERE id = ?`
        ).run(newDue, expirationProfile, userId);
      }
    }

    const updated = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(userId) as any;
    const company = db.prepare('SELECT * FROM company WHERE id = 1').get() as any;
    const transactionAt = new Date().toISOString();
    let invoiceNumber: string | null = null;
    if (opts.invoiceId) {
      const inv = db.prepare('SELECT number FROM invoices WHERE id = ?').get(Number(opts.invoiceId)) as
        | { number?: string }
        | undefined;
      invoiceNumber = inv?.number || null;
    }
    const receipt = {
      company: company?.name || 'ISP Billing',
      companyAddress: company?.address || null,
      companyPhone: company?.phone || null,
      companyEmail: company?.email || null,
      account: updated.account_number,
      customer: updated.customer_name || updated.username,
      plan: plan || updated.profile || '',
      months,
      paymentDate: paymentDate.slice(0, 10),
      transactionAt,
      previousDue,
      newDue,
      previousStatus,
      subtotal,
      discount,
      discountDays,
      adjustment,
      total,
      channel,
      channelLabel: paymentChannelLabel(channel),
      method,
      source: opts.source || channel,
      orNumber,
      official: !!orNumber,
      externalRef: opts.external_ref || null,
      note: opts.note || null,
      paymentLinkId: opts.paymentLinkId != null ? Number(opts.paymentLinkId) : null,
      invoiceId: opts.invoiceId != null ? Number(opts.invoiceId) : null,
      invoiceNumber,
      partial: months === 0 && !correction,
      correction: correction ? true : undefined,
      cashier: opts.cashierUsername || null,
      transactionId: null as number | null,
    };

    const txInfo = db
      .prepare(
        `INSERT INTO transactions (
           pppoe_user_id, customer_name, amount, type, created_at, receipt_json,
           cashier_user_id, cashier_username, channel, method, external_ref, or_number,
           payment_link_id, invoice_id
         ) VALUES (?, ?, ?, 'payment', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        userId,
        user.customer_name || user.username,
        total,
        paymentDate,
        JSON.stringify(receipt),
        opts.cashierUserId != null ? Number(opts.cashierUserId) : null,
        opts.cashierUsername ? String(opts.cashierUsername) : null,
        channel,
        method,
        opts.external_ref || null,
        orNumber,
        opts.paymentLinkId != null ? Number(opts.paymentLinkId) : null,
        opts.invoiceId != null ? Number(opts.invoiceId) : null
      );
    const transactionId = Number(txInfo.lastInsertRowid);
    receipt.transactionId = transactionId;
    db.prepare('UPDATE transactions SET receipt_json = ? WHERE id = ?').run(JSON.stringify(receipt), transactionId);

    const settled = settleOpenInvoicesForUser(userId, total, {
      method: method || opts.source || channel,
      note: orNumber ? `OR ${orNumber}` : opts.note || `Payment ${transactionId}`,
      transactionId,
      preferInvoiceId: opts.invoiceId != null ? Number(opts.invoiceId) : null,
    });

    let ispPaymentId: number | null = null;
    if (orNumber) {
      const isp = db
        .prepare(
          `INSERT INTO isp_payments
             (pppoe_user_id, customer_name, amount, method, cashier_username, or_number, note, extend_months, transaction_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          userId,
          user.customer_name || user.username,
          total,
          method || 'cash',
          opts.cashierUsername || null,
          orNumber,
          opts.note || null,
          months,
          transactionId
        );
      ispPaymentId = Number(isp.lastInsertRowid);
    }

    const cashierNote = opts.cashierUsername ? ` cashier=${opts.cashierUsername}` : '';
    const profileNote = planMeta?.pppProfile ? ` (MT profile ${planMeta.pppProfile})` : '';
    db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
      'info',
      'billing',
      `Payment for ${user.username}: ${plan || 'n/a'}${profileNote} +${months}mo, due ${previousDue} → ${newDue}, total ${total} [${paymentChannelLabel(channel)}]${opts.source ? ` (${opts.source})` : ''}${opts.external_ref ? ` ref=${opts.external_ref}` : ''}${orNumber ? ` ${orNumber}` : ''}${cashierNote}`
    );

    return {
      transactionId,
      receipt,
      settled,
      updated,
      ispPaymentId,
      orNumber,
      newDue,
      total,
      months,
      plan,
      previousDue,
      previousStatus,
      subtotal,
      discount,
      adjustment,
      channel,
      expirationProfile,
    };
  })();

  return posted;
}

export async function recordPppoePayment(userId: number, opts: PaymentPostOptions = {}) {
  const before = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(userId) as any;
  if (!before) throw new Error('User not found');
  const written = writePaymentLedger(userId, opts);

  let sync: { ok: boolean; error?: string } = { ok: true };
  let sessionRefresh: { bounced: boolean; waitMs: number; error?: string } | null = null;
  if (written.months > 0) {
    const restored = await restoreServiceAfterPayment(before, written.updated, {
      previousStatus: written.previousStatus,
      expirationProfile: written.expirationProfile,
      refreshSession: needsSessionRefresh(written.previousStatus),
    });
    sync = restored.sync;
    sessionRefresh = restored.sessionRefresh;
  }

  return {
    ok: true,
    months: written.months,
    plan: written.plan,
    previousDue: written.previousDue,
    previousStatus: written.previousStatus,
    subscriptionDue: written.newDue,
    subtotal: written.subtotal,
    discount: written.discount,
    adjustment: written.adjustment,
    total: written.total,
    amount: written.total,
    transactionId: written.transactionId,
    invoicesSettled: written.settled,
    sync,
    sessionRefresh,
    receipt: written.receipt,
    user: written.updated,
    channel: written.channel,
    channelLabel: paymentChannelLabel(written.channel),
    orNumber: written.orNumber,
    ispPaymentId: written.ispPaymentId,
  };
}

/**
 * Apply cash that was already collected but not credited (a plan-change
 * payment that posted only the catalog price). Settles open invoices and
 * records the missing amount. Does not move the due date or the plan price.
 */
export function creditAlreadyPaid(
  userId: number,
  opts: { amount?: number | null; note?: string | null } = {}
) {
  const user = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(userId) as any;
  if (!user) throw new Error('User not found');
  const open = openInvoiceSummaryForUser(userId);
  if (open.balance <= 0.009) throw new Error('This subscriber has no open balance to credit');
  const requested = opts.amount == null || opts.amount === ('' as any) ? open.balance : Number(opts.amount);
  if (!Number.isFinite(requested) || requested <= 0) throw new Error('Enter the amount already paid');
  const amount = roundMoney(requested);
  if (amount > open.balance + 0.009) {
    throw new Error(`Credit cannot exceed the open balance of ${open.balance.toFixed(2)}`);
  }
  const note = String(opts.note || '').trim() || 'Already collected on a previous payment';
  const due = String(user.subscription_due || '').slice(0, 10);
  const written = writePaymentLedger(userId, {
    months: 0,
    amount,
    note,
    correction: true,
    channel: 'counter',
    source: 'correction',
    method: 'correction',
  });
  const after = openInvoiceSummaryForUser(userId);
  return {
    ok: true,
    total: amount,
    amount,
    balance: after.balance,
    openInvoiceCount: after.count,
    invoicesSettled: written.settled,
    subscriptionDue: due,
    receipt: written.receipt,
    transactionId: written.transactionId,
  };
}

/** Fill a stored or legacy receipt so every channel prints the same shape. */
function presentReceipt(tx: any, stored: any) {
  const user = tx?.pppoe_user_id
    ? (db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(tx.pppoe_user_id) as any)
    : null;
  const company = db.prepare('SELECT * FROM company WHERE id = 1').get() as any;
  const snap = stored && typeof stored === 'object' ? stored : {};
  const createdAt = String(snap.transactionAt || tx?.created_at || new Date().toISOString());
  const amount = Number(tx?.amount) || Number(snap.total) || 0;
  const channel = inferPaymentChannel(snap.source, snap.channel || tx?.channel);
  const orNumber = snap.orNumber || snap.or || tx?.or_number || null;
  const months = snap.months != null ? Number(snap.months) : snap.partial ? 0 : String(tx?.type) === 'reversal' ? 0 : 1;
  const base = {
    company: snap.company || company?.name || 'ISP Billing',
    companyAddress: snap.companyAddress ?? company?.address ?? null,
    companyPhone: snap.companyPhone ?? company?.phone ?? null,
    companyEmail: snap.companyEmail ?? company?.email ?? null,
    account: snap.account || user?.account_number || null,
    customer: snap.customer || tx?.customer_name || user?.customer_name || user?.username || 'Customer',
    plan: snap.plan || user?.profile || '',
    months,
    paymentDate: snap.paymentDate || createdAt.slice(0, 10),
    transactionAt: snap.transactionAt || createdAt,
    previousDue: snap.previousDue ?? null,
    newDue: snap.newDue || user?.subscription_due || '',
    previousStatus: snap.previousStatus ?? null,
    subtotal: snap.subtotal != null ? Number(snap.subtotal) : amount,
    discount: Number(snap.discount) || 0,
    discountDays: Number(snap.discountDays) || 0,
    adjustment: Number(snap.adjustment) || 0,
    total: snap.total != null ? Number(snap.total) : amount,
    channel,
    channelLabel: snap.channelLabel || paymentChannelLabel(channel),
    method: snap.method || tx?.method || null,
    source: snap.source || tx?.channel || channel,
    orNumber,
    official: !!(snap.official || orNumber),
    externalRef: snap.externalRef || tx?.external_ref || null,
    note: snap.note || null,
    transactionId: snap.transactionId || tx?.id || null,
    paymentLinkId: snap.paymentLinkId || snap.fromPaymentLinkId || tx?.payment_link_id || null,
    invoiceId: snap.invoiceId || tx?.invoice_id || null,
    invoiceNumber: snap.invoiceNumber || snap.invoice || null,
    partial: snap.partial != null ? !!snap.partial : months === 0 && !snap.correction,
    correction: snap.correction || undefined,
    reversal: snap.reversal || String(tx?.type) === 'reversal' || undefined,
    reversedAt: snap.reversedAt || tx?.reversed_at || null,
    reversedBy: snap.reversedBy || tx?.reversed_by || null,
    reverseReason: snap.reverseReason || tx?.reverse_reason || null,
    cashier: snap.cashier || tx?.cashier_username || null,
  };
  return { ...snap, ...base };
}

/** Load a stored receipt snapshot, or rebuild a best-effort receipt for older transactions. */
export function getTransactionReceipt(txId: number) {
  const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(txId) as any;
  if (!tx) return null;
  let stored: any = null;
  if (tx.receipt_json) {
    try {
      stored = JSON.parse(tx.receipt_json);
    } catch {
      stored = null;
    }
  }
  return presentReceipt(tx, stored);
}

function unapplySettledInvoices(opts: { transactionId: number; orNumber?: string | null; pppoeUserId?: number | null }) {
  const notePay = `Payment ${opts.transactionId}`;
  const noteOr = opts.orNumber ? `OR ${opts.orNumber}` : null;
  const rows = db
    .prepare(
      `SELECT DISTINCT ip.id, ip.invoice_id, ip.amount
       FROM invoice_payments ip
       LEFT JOIN invoices i ON i.id = ip.invoice_id
       WHERE ip.transaction_id = ?
          OR ip.note = ?
          OR (? IS NOT NULL AND i.pppoe_user_id = ? AND ip.note = ?)
       ORDER BY ip.id DESC`
    )
    .all(opts.transactionId, notePay, noteOr, Number(opts.pppoeUserId) || 0, noteOr) as {
    id: number;
    invoice_id: number;
    amount: number;
  }[];
  let restored = 0;
  for (const r of rows) {
    const back = roundMoney(Number(r.amount) || 0);
    if (back <= 0) continue;
    db.prepare('UPDATE invoices SET amount_paid = MAX(0, amount_paid - ?) WHERE id = ?').run(back, r.invoice_id);
    db.prepare('DELETE FROM invoice_payments WHERE id = ?').run(r.id);
    refreshInvoiceStatus(r.invoice_id);
    restored = roundMoney(restored + back);
  }
  return restored;
}

function rollBackPaidMonths(user: any, receipt: any, months: number) {
  const currentDue = String(user.subscription_due || '').slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  if (months <= 0) {
    return {
      restoredDue: currentDue,
      restoredStatus: String(user.status || 'Active'),
      dueRolledBack: false,
      user,
    };
  }
  const previousDue = receipt?.previousDue ? String(receipt.previousDue).slice(0, 10) : null;
  const expectedNewDue = receipt?.newDue ? String(receipt.newDue).slice(0, 10) : null;
  let restoredDue: string;
  if (previousDue && expectedNewDue && currentDue === expectedNewDue) restoredDue = previousDue;
  else if (previousDue && expectedNewDue && currentDue > expectedNewDue) restoredDue = addMonthsPreserveDay(currentDue, -months);
  else if (previousDue && currentDue && currentDue === previousDue) restoredDue = previousDue;
  else if (currentDue) restoredDue = addMonthsPreserveDay(currentDue, -months);
  else if (previousDue) restoredDue = previousDue;
  else throw new Error('Could not determine the original due date to reverse');

  const receiptPrevStatus = String(receipt?.previousStatus || '')
    .toLowerCase()
    .replace(/\s+/g, '-');
  let restoredStatus = 'Active';
  let restoredOnline = 1;
  let restoredNonpaymentSince: string | null = null;
  if (restoredDue < today) {
    if (receiptPrevStatus === 'disabled') {
      restoredStatus = 'Disabled';
      restoredOnline = 0;
    } else if (receiptPrevStatus === 'expired') {
      restoredStatus = 'Expired';
      restoredOnline = 0;
      restoredNonpaymentSince = new Date().toISOString();
    } else {
      restoredStatus = 'non-payment';
      restoredOnline = 1;
      restoredNonpaymentSince = new Date().toISOString();
    }
  }
  db.prepare(
    `UPDATE pppoe_users SET subscription_due = ?, status = ?, online = ?, nonpayment_since = ?, reminder_sent = NULL WHERE id = ?`
  ).run(restoredDue, restoredStatus, restoredOnline, restoredNonpaymentSince, user.id);
  const updated = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(user.id) as any;
  return { restoredDue, restoredStatus, dueRolledBack: restoredDue !== currentDue, user: updated };
}

/**
 * Mark a posted payment reversed and write an offsetting ledger row.
 * The original amount stays so the sales history is still auditable;
 * invoice balances and any months the payment bought are given back.
 */
export function reversePostedPaymentBooks(
  transactionId: number,
  opts: { reason: string; reversedBy?: string | null; cashierUserId?: number | null }
) {
  const reason = String(opts.reason || '').trim();
  if (!reason) throw new Error('A reason is required to reverse a payment');
  const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(transactionId) as any;
  if (!tx) throw new Error('Transaction not found');
  if (tx.reversed_at) throw new Error('This payment was already reversed');
  if (String(tx.type || '') !== 'payment') throw new Error('Only posted payments can be reversed');
  if (!(Number(tx.amount) > 0)) throw new Error('This payment has no amount to reverse');

  let receipt: any = {};
  try {
    receipt = tx.receipt_json ? JSON.parse(String(tx.receipt_json)) : {};
  } catch {
    receipt = {};
  }
  const months = Math.max(0, Math.floor(Number(receipt.months) || 0));
  const orNumber = receipt.orNumber || receipt.or || tx.or_number || null;
  const channel = inferPaymentChannel(receipt.source, receipt.channel || tx.channel);
  const user = tx.pppoe_user_id
    ? (db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(tx.pppoe_user_id) as any)
    : null;

  const out = db.transaction(() => {
    const rolled = user ? rollBackPaidMonths(user, receipt, months) : {
      restoredDue: null as string | null,
      restoredStatus: null as string | null,
      dueRolledBack: false,
      user: null,
    };
    const unapplied = unapplySettledInvoices({
      transactionId,
      orNumber,
      pppoeUserId: tx.pppoe_user_id,
    });
    const now = new Date().toISOString();
    const patched = {
      ...(receipt && typeof receipt === 'object' ? receipt : {}),
      reversedAt: now,
      reversedBy: opts.reversedBy || null,
      reverseReason: reason,
    };
    db.prepare(
      `UPDATE transactions SET reversed_at = ?, reversed_by = ?, reverse_reason = ?, receipt_json = ? WHERE id = ?`
    ).run(now, opts.reversedBy || null, reason, JSON.stringify(patched), transactionId);

    const reversalReceipt = presentReceipt(
      {
        ...tx,
        amount: -Math.abs(Number(tx.amount) || 0),
        type: 'reversal',
        created_at: now,
        channel,
      },
      {
        ...patched,
        reversal: true,
        reversesTransactionId: transactionId,
        total: -Math.abs(Number(tx.amount) || 0),
        subtotal: 0,
        discount: 0,
        adjustment: 0,
        note: reason,
        transactionAt: now,
        previousDue: rolled.user ? String(user?.subscription_due || '').slice(0, 10) : patched.previousDue,
        newDue: rolled.restoredDue,
        months,
        orNumber,
        channel,
        channelLabel: paymentChannelLabel(channel),
        official: !!orNumber,
      }
    );
    const rev = db
      .prepare(
        `INSERT INTO transactions (
           pppoe_user_id, customer_name, amount, type, created_at, receipt_json,
           cashier_user_id, cashier_username, channel, method, external_ref, or_number,
           payment_link_id, invoice_id, reverses_transaction_id
         ) VALUES (?, ?, ?, 'reversal', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        tx.pppoe_user_id,
        tx.customer_name,
        -Math.abs(Number(tx.amount) || 0),
        now,
        JSON.stringify(reversalReceipt),
        opts.cashierUserId != null ? Number(opts.cashierUserId) : tx.cashier_user_id,
        opts.reversedBy || tx.cashier_username || null,
        channel,
        tx.method || receipt.method || null,
        tx.external_ref || null,
        orNumber,
        tx.payment_link_id || receipt.paymentLinkId || null,
        tx.invoice_id || receipt.invoiceId || null,
        transactionId
      );
    const reversalTransactionId = Number(rev.lastInsertRowid);
    reversalReceipt.transactionId = reversalTransactionId;
    db.prepare('UPDATE transactions SET receipt_json = ? WHERE id = ?').run(
      JSON.stringify(reversalReceipt),
      reversalTransactionId
    );

    const linkId = Number(tx.payment_link_id || receipt.paymentLinkId || receipt.fromPaymentLinkId) || 0;
    if (linkId) {
      db.prepare(
        `UPDATE payment_links SET status = 'reversed', reviewed_at = datetime('now'), review_note = ?
         WHERE id = ? AND status = 'paid'`
      ).run(reason, linkId);
    }
    try {
      db.prepare(
        `UPDATE isp_payments SET reversed_at = datetime('now'), reverse_reason = ?
         WHERE reversed_at IS NULL AND (transaction_id = ? OR (? IS NOT NULL AND or_number = ?))`
      ).run(reason, transactionId, orNumber, orNumber);
    } catch {
      /* Operations desk creates isp_payments; a ledger-only database has no OR rows. */
    }

    db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
      'warning',
      'billing',
      `Reversed ${paymentChannelLabel(channel)} payment #${transactionId} for ${tx.customer_name || tx.pppoe_user_id} (${reason})${months > 0 ? `; rolled back ${months} month(s) to ${rolled.restoredDue}` : ''}`
    );

    return {
      ok: true,
      transactionId,
      reversalTransactionId,
      amount: Number(tx.amount) || 0,
      months,
      channel,
      channelLabel: paymentChannelLabel(channel),
      orNumber,
      subscriptionDue: rolled.restoredDue,
      status: rolled.restoredStatus,
      dueRolledBack: rolled.dueRolledBack,
      user: rolled.user,
      receipt: reversalReceipt,
      invoicesUnapplied: unapplied,
    };
  })();
  return out;
}

/** Reverse a ledger payment and, when months were added, push the restored subscriber to the router. */
export async function reversePostedPayment(
  transactionId: number,
  opts: { reason: string; reversedBy?: string | null; cashierUserId?: number | null }
) {
  const books = reversePostedPaymentBooks(transactionId, opts);
  const routerSync =
    books.dueRolledBack && books.user ? await pushReversedSubscriber(books.user) : { ok: true as boolean, error: undefined as string | undefined };
  return { ...books, routerSync };
}

/** Best-effort router update after a reversal. Safe to fire without awaiting. */
export async function pushReversedSubscriber(user: any): Promise<{ ok: boolean; error?: string }> {
  if (!user) return { ok: true };
  scheduleRouterExpiry(user, user.expiration_profile).catch(() => undefined);
  const routerSync = await withTimeout(syncReversedSubscriberToRouter(user), ROUTER_CALL_BUDGET_MS, {
    ok: false,
    error: 'Router is slow — continuing in the background',
  });
  if (!routerSync.ok) {
    try {
      enqueueRouterSync(user.router_id, user.id, routerSync.error || 'Payment reversal sync failed');
    } catch {
      /* ignore */
    }
  }
  return routerSync;
}

/** Invoice Record Pay — same poster as the counter, with this invoice settled first. */
export async function recordInvoicePayment(
  invoiceId: number,
  opts: { amount?: number | null; method?: string | null; note?: string | null; months?: number | null; extendMonths?: number | null } = {}
) {
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) as any;
  if (!inv) throw new Error('Invoice not found');
  if (inv.status === 'void') throw new Error('Invoice is void');
  const balance = Math.max(0, roundMoney((Number(inv.amount) || 0) - (Number(inv.amount_paid) || 0)));
  const raw = opts.amount;
  const amount = raw == null || raw === ('' as any) ? balance : Number(raw);
  if (!(amount > 0)) throw new Error('Invalid amount');
  const monthsRaw = opts.extendMonths != null && opts.extendMonths !== ('' as any) ? opts.extendMonths : opts.months;
  const months = monthsRaw == null || monthsRaw === ('' as any) ? 0 : Number(monthsRaw);

  if (inv.pppoe_user_id) {
    const payment = await recordPppoePayment(Number(inv.pppoe_user_id), {
      months,
      amount,
      channel: 'invoice',
      // Money actually received, so it takes a number from the BIR series.
      issueOfficialReceipt: true,
      method: opts.method || 'cash',
      note: opts.note || `Invoice ${inv.number}`,
      invoiceId,
      source: 'invoice',
      external_ref: inv.number,
    });
    return {
      ...payment,
      invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId),
    };
  }

  const company = db.prepare('SELECT * FROM company WHERE id = 1').get() as any;
  const now = new Date().toISOString();
  const posted = db.transaction(() => {
    const pay = Math.min(amount, balance > 0 ? balance : amount);
    const receipt = presentReceipt(
      { amount, type: 'payment', created_at: now, customer_name: inv.customer_name, channel: 'invoice' },
      {
        company: company?.name || 'ISP Billing',
        companyAddress: company?.address || null,
        companyPhone: company?.phone || null,
        companyEmail: company?.email || null,
        account: inv.account_number,
        customer: inv.customer_name || 'Customer',
        plan: '',
        months: 0,
        paymentDate: now.slice(0, 10),
        transactionAt: now,
        subtotal: amount,
        discount: 0,
        discountDays: 0,
        adjustment: 0,
        total: amount,
        channel: 'invoice',
        channelLabel: paymentChannelLabel('invoice'),
        method: opts.method || 'cash',
        source: 'invoice',
        invoiceId,
        invoiceNumber: inv.number,
        partial: true,
        note: opts.note || `Invoice ${inv.number}`,
        official: false,
      }
    );
    const txInfo = db
      .prepare(
        `INSERT INTO transactions (
           pppoe_user_id, customer_name, amount, type, created_at, receipt_json, channel, method, external_ref, invoice_id
         ) VALUES (NULL, ?, ?, 'payment', ?, ?, 'invoice', ?, ?, ?)`
      )
      .run(
        inv.customer_name,
        amount,
        now,
        JSON.stringify(receipt),
        opts.method || 'cash',
        inv.number,
        invoiceId
      );
    const transactionId = Number(txInfo.lastInsertRowid);
    receipt.transactionId = transactionId;
    db.prepare('UPDATE transactions SET receipt_json = ? WHERE id = ?').run(JSON.stringify(receipt), transactionId);
    if (pay > 0) {
      db.prepare(
        `INSERT INTO invoice_payments (invoice_id, amount, method, transaction_id, note) VALUES (?, ?, ?, ?, ?)`
      ).run(invoiceId, pay, opts.method || 'cash', transactionId, opts.note || `Payment ${transactionId}`);
      db.prepare('UPDATE invoices SET amount_paid = amount_paid + ? WHERE id = ?').run(pay, invoiceId);
      refreshInvoiceStatus(invoiceId);
    }
    return { transactionId, receipt, total: amount, amount };
  })();
  return {
    ok: true,
    ...posted,
    months: 0,
    channel: 'invoice',
    channelLabel: paymentChannelLabel('invoice'),
    sync: { ok: true },
    sessionRefresh: null,
    invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId),
  };
}

function randomToken(): string {
  return crypto.randomBytes(18).toString('base64url');
}

/** Open AR total for a subscriber (unpaid / partial / overdue invoices). */
export function openInvoiceBalanceForUser(pppoeUserId: number): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(amount - amount_paid), 0) AS bal FROM invoices
       WHERE pppoe_user_id = ? AND status IN ('unpaid','partial','overdue')`
    )
    .get(pppoeUserId) as { bal: number };
  return Math.max(0, Number(row?.bal) || 0);
}

function roundMoney(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** Open invoice count plus remaining balance. */
export function openInvoiceSummaryForUser(pppoeUserId: number): { balance: number; count: number } {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(amount - amount_paid), 0) AS bal, COUNT(*) AS n
       FROM invoices
       WHERE pppoe_user_id = ? AND status IN ('unpaid','partial','overdue')`
    )
    .get(pppoeUserId) as { bal: number; n: number };
  return {
    balance: Math.max(0, roundMoney(row?.bal)),
    count: Number(row?.n) || 0,
  };
}

/**
 * Catalog plan charge, raised to a single open invoice when that invoice is
 * higher. That invoice is the mid-cycle plan-change bill: paying only the
 * old plan price (₱700 of an ₱817 bill) left the ₱117 on the next cycle.
 * Several open invoices are separate arrears and are not folded into one payment.
 */
export function chargeCoveringOpenBill(pppoeUserId: number, planTotal: number): number {
  const due = Math.max(0, roundMoney(planTotal));
  const open = openInvoiceSummaryForUser(pppoeUserId);
  if (open.count === 1 && open.balance > due + 0.009) return open.balance;
  return due;
}

/** Catalog plan × months, raised when one open prorated invoice is higher. */
function amountForPlanPayment(pppoeUserId: number, monthsRaw: unknown): { months: number; amount: number } {
  const payer = db.prepare('SELECT profile, price FROM pppoe_users WHERE id = ?').get(pppoeUserId) as
    | { profile?: string | null; price?: number | null }
    | undefined;
  if (!payer) throw new Error('User not found');
  const months = normalizePayMonths(monthsRaw);
  const planTotal = roundMoney(subscriptionMonthlyRate(payer) * months);
  return { months, amount: chargeCoveringOpenBill(pppoeUserId, planTotal) };
}

/**
 * Recompute an invoice's status from what has been paid against it.
 * Lives here (not in ispOps) so every payment channel settles AR the same way.
 */
export function refreshInvoiceStatus(id: number) {
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as any;
  if (!inv || inv.status === 'void') return;
  const paid = Number(inv.amount_paid) || 0;
  const amount = Number(inv.amount) || 0;
  let status = 'unpaid';
  if (paid <= 0) status = 'unpaid';
  else if (paid + 0.001 >= amount) status = 'paid';
  else status = 'partial';
  const today = new Date().toISOString().slice(0, 10);
  if (status !== 'paid' && inv.due_date && inv.due_date < today) status = 'overdue';
  const paidAt = status === 'paid' ? inv.paid_at || new Date().toISOString() : null;
  db.prepare('UPDATE invoices SET status = ?, paid_at = ? WHERE id = ?').run(status, paidAt, id);
}

/**
 * Apply a received amount across a subscriber's open invoices, oldest first.
 *
 * Every payment channel calls this so a collection — at the counter, in the
 * panel, or through a gateway — actually clears AR instead of leaving the
 * invoice overdue and the subscriber in the dunning run. Writes only
 * invoice_payments / invoices; the caller owns the `transactions` row.
 */
export function settleOpenInvoicesForUser(
  pppoeUserId: number | null | undefined,
  amount: number,
  opts: {
    method?: string | null;
    note?: string | null;
    transactionId?: number | null;
    /** Pay this invoice before older ones (invoice Record Pay). */
    preferInvoiceId?: number | null;
  } = {}
): { applied: number; invoices: number } {
  const userId = Number(pppoeUserId) || 0;
  let left = Math.round((Number(amount) || 0) * 100) / 100;
  if (!userId || left <= 0) return { applied: 0, invoices: 0 };

  const open = db
    .prepare(
      `SELECT id, amount, amount_paid FROM invoices
       WHERE pppoe_user_id = ? AND status IN ('unpaid','partial','overdue')
       ORDER BY COALESCE(due_date, period_start, created_at), id`
    )
    .all(userId) as { id: number; amount: number; amount_paid: number }[];
  if (opts.preferInvoiceId) {
    const prefer = Number(opts.preferInvoiceId);
    open.sort((a, b) => (a.id === prefer ? -1 : b.id === prefer ? 1 : 0));
  }
  if (!open.length) return { applied: 0, invoices: 0 };

  let applied = 0;
  let touched = 0;
  const ins = db.prepare(
    `INSERT INTO invoice_payments (invoice_id, amount, method, transaction_id, note) VALUES (?, ?, ?, ?, ?)`
  );
  const bump = db.prepare('UPDATE invoices SET amount_paid = amount_paid + ? WHERE id = ?');
  const tx = db.transaction(() => {
    for (const inv of open) {
      if (left <= 0) break;
      const balance = Math.round(((Number(inv.amount) || 0) - (Number(inv.amount_paid) || 0)) * 100) / 100;
      if (balance <= 0) continue;
      const pay = Math.min(balance, left);
      ins.run(inv.id, pay, opts.method || 'cash', opts.transactionId ?? null, opts.note ?? null);
      bump.run(pay, inv.id);
      refreshInvoiceStatus(inv.id);
      left = Math.round((left - pay) * 100) / 100;
      applied = Math.round((applied + pay) * 100) / 100;
      touched += 1;
    }
  });
  tx();
  return { applied, invoices: touched };
}

/** Keep pending pay links aligned with current amount due (e.g. after prorated plan change). */
export function syncPendingPaymentLinkAmount(pppoeUserId: number, amount: number): boolean {
  const due = Math.max(0, Number(amount) || 0);
  if (due <= 0) return false;
  const row = db
    .prepare(
      `SELECT id, amount FROM payment_links
       WHERE pppoe_user_id = ? AND status = 'pending' AND datetime(expires_at) > datetime('now')
       ORDER BY id DESC LIMIT 1`
    )
    .get(pppoeUserId) as { id: number; amount: number } | undefined;
  if (!row) return false;
  if (Math.abs(Number(row.amount) - due) < 0.009) return false;
  db.prepare('UPDATE payment_links SET amount = ? WHERE id = ?').run(due, row.id);
  return true;
}

export function createPaymentLink(opts: {
  pppoeUserId: number;
  months?: number;
  amount?: number | null;
  ttlHours?: number;
  baseUrl?: string;
  /** admin = panel create; portal = subscriber initiated; system = reminders; cashier = cashier portal */
  createdBy?: 'admin' | 'portal' | 'system' | 'cashier';
  cashierUserId?: number | null;
  cashierUsername?: string | null;
}) {
  const user = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(opts.pppoeUserId) as any;
  if (!user) throw new Error('User not found');
  const months = normalizePayMonths(opts.months);
  const unit = subscriptionMonthlyRate(user);
  const computed = Math.round(unit * months * 100) / 100;
  const explicit = opts.amount != null ? Number(opts.amount) : NaN;
  const amount = Number.isFinite(explicit) && explicit > 0 ? Math.round(explicit * 100) / 100 : computed;
  const token = randomToken();
  // Default validity: 15 days (360 hours)
  const ttl = Math.max(1, Math.floor(Number(opts.ttlHours) || 15 * 24));
  const expiresAt = new Date(Date.now() + ttl * 3600000).toISOString();
  const createdBy =
    opts.createdBy === 'portal' ||
    opts.createdBy === 'system' ||
    opts.createdBy === 'admin' ||
    opts.createdBy === 'cashier'
      ? opts.createdBy
      : 'admin';
  const cashierUserId = opts.cashierUserId != null ? Number(opts.cashierUserId) : null;
  const cashierUsername = opts.cashierUsername ? String(opts.cashierUsername) : null;

  const info = db.prepare(
    `INSERT INTO payment_links (pppoe_user_id, token, amount, months, status, expires_at, created_by, cashier_user_id, cashier_username)
     VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)`
  ).run(opts.pppoeUserId, token, amount, months, expiresAt, createdBy, cashierUserId, cashierUsername);

  const id = Number(info.lastInsertRowid);
  const path = `/pay/${token}`;
  const resolved = resolvePublicBaseUrl(opts.baseUrl);
  const url = resolved.baseUrl ? `${resolved.baseUrl}${path}` : path;

  // Staff inbox: only subscriber-initiated creates (exclude admin/system).
  if (createdBy === 'portal') {
    try {
      const who = subscriberLabel(opts.pppoeUserId);
      notifyStaff({
        type: 'payment_link_created',
        title: 'Payment link created',
        body: `${who} opened a ₱${Number(amount || 0).toLocaleString('en-PH', { maximumFractionDigits: 2 })} payment link`,
        entityType: 'payment_link',
        entityId: id,
        pppoeUserId: opts.pppoeUserId,
        status: 'pending',
        payload: { amount, months, account: user.account_number || null },
      });
    } catch {
      /* never block pay-link create on notify failure */
    }
  }

  return {
    id,
    token,
    path,
    url,
    baseUrl: resolved.baseUrl || null,
    source: resolved.source,
    warning: resolved.warning || null,
    amount,
    months,
    expiresAt,
    createdBy,
    username: user.username,
    customer: user.customer_name,
    account: user.account_number,
  };
}

export function getPaymentLinkPublic(token: string) {
  const link = db
    .prepare(
      `SELECT pl.*, u.username, u.customer_name, u.account_number, u.profile, u.subscription_due, u.contact, u.email, u.price
       FROM payment_links pl JOIN pppoe_users u ON u.id = pl.pppoe_user_id WHERE pl.token = ?`
    )
    .get(token) as any;
  if (!link) return null;
  const company = db
    .prepare(
      `SELECT name, logo, address, phone, email, payment_qr, gcash_qr, maya_qr, gcash_number, maya_number, payment_instructions
       FROM company WHERE id = 1`
    )
    .get() as any;
  const expired = link.status === 'pending' && link.expires_at && Date.parse(link.expires_at) < Date.now();
  if (expired && link.status === 'pending') {
    db.prepare("UPDATE payment_links SET status = 'expired' WHERE id = ?").run(link.id);
    link.status = 'expired';
  }
  return {
    token: link.token,
    status: link.status,
    amount: link.amount,
    months: link.months,
    expiresAt: link.expires_at,
    paidAt: link.paid_at,
    externalRef: link.external_ref,
    payChannel: link.pay_channel || null,
    merchantId: link.merchant_id != null ? Number(link.merchant_id) : null,
    submittedAt: link.submitted_at || null,
    customer: link.customer_name || link.username,
    account: link.account_number,
    username: link.username,
    plan: link.profile,
    due: link.subscription_due,
    merchants: listPaymentMerchants({ activeOnly: true }).map((m) => ({
      id: m.id,
      name: m.name,
      photo: m.photo,
      address: m.address,
      notes: m.notes,
    })),
    company: {
      name: company?.name || 'ISP Billing',
      logo: company?.logo || null,
      address: company?.address || null,
      phone: company?.phone || null,
      email: company?.email || null,
      paymentQr: company?.payment_qr || null,
      gcashQr: company?.gcash_qr || company?.payment_qr || null,
      mayaQr: company?.maya_qr || company?.payment_qr || null,
      gcashNumber: company?.gcash_number || null,
      mayaNumber: company?.maya_number || null,
      paymentInstructions: company?.payment_instructions || null,
    },
  };
}

/** Subscriber submits GCash/Maya/Cash proof — awaits admin review (does not restore yet). */
export function submitPaymentProof(
  token: string,
  opts: {
    channel: string;
    reference: string;
    proofImage?: string | null;
    merchantId?: number | null;
  }
) {
  const link = db.prepare('SELECT * FROM payment_links WHERE token = ?').get(token) as any;
  if (!link) throw new Error('Payment link not found');
  if (link.status === 'paid') throw new Error('This link is already paid');
  if (link.status === 'expired') throw new Error('Payment link expired');
  if (
    link.status !== 'submitted' &&
    link.status !== 'rejected' &&
    link.expires_at &&
    Date.parse(link.expires_at) < Date.now()
  ) {
    throw new Error('Payment link expired');
  }

  const channel = String(opts.channel || '').toLowerCase().trim();
  if (channel !== 'gcash' && channel !== 'maya' && channel !== 'cash') {
    throw new Error('Select GCash, Maya, or Cash as the payment channel');
  }
  // Honor admin toggles for manual GCash / Maya / Cash on the public pay page.
  try {
    const flags = db
      .prepare('SELECT pay_manual_gcash, pay_manual_maya, pay_manual_cash FROM app_settings WHERE id = 1')
      .get() as { pay_manual_gcash?: number; pay_manual_maya?: number; pay_manual_cash?: number } | undefined;
    if (flags) {
      if (channel === 'gcash' && flags.pay_manual_gcash != null && Number(flags.pay_manual_gcash) !== 1) {
        throw new Error('Manual GCash proof is disabled. Pay online with PayMongo or choose Cash.');
      }
      if (channel === 'maya' && flags.pay_manual_maya != null && Number(flags.pay_manual_maya) !== 1) {
        throw new Error('Manual Maya proof is disabled. Pay online with PayMongo or choose Cash.');
      }
      if (channel === 'cash' && flags.pay_manual_cash != null && Number(flags.pay_manual_cash) !== 1) {
        throw new Error('Cash payment is disabled on this portal.');
      }
    }
  } catch (e: any) {
    if (String(e?.message || '').includes('disabled')) throw e;
    /* columns may not exist yet on very old DBs */
  }

  let merchantId: number | null = null;
  let merchantName: string | null = null;
  if (channel === 'cash') {
    const mid = Number(opts.merchantId);
    if (!mid || !Number.isFinite(mid)) throw new Error('Select the merchant where you paid cash');
    const merchant = getPaymentMerchant(mid);
    if (!merchant || !merchant.active) throw new Error('Selected merchant is not available');
    merchantId = merchant.id;
    merchantName = merchant.name;
  }

  let reference = String(opts.reference || '').trim();
  if (channel === 'cash') {
    if (!reference || reference.length < 2) {
      reference = `Cash @ ${merchantName}`;
    }
  } else if (!reference || reference.length < 4) {
    throw new Error('Enter the transaction / reference number from your receipt');
  }

  let proofPath: string | null = link.proof_image || null;
  const raw = opts.proofImage;
  if (raw && typeof raw === 'string' && raw.startsWith('data:image/')) {
    const m = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!m) throw new Error('Invalid screenshot format');
    const mime = m[1].toLowerCase();
    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 6 * 1024 * 1024) throw new Error('Screenshot must be 6MB or smaller');
    const dir = path.resolve(process.cwd(), 'data', 'pay-proofs');
    fs.mkdirSync(dir, { recursive: true });
    const file = `${String(token).slice(0, 24)}-${Date.now()}.${ext}`;
    const full = path.join(dir, file);
    fs.writeFileSync(full, buf);
    proofPath = `pay-proofs/${file}`;
  }

  db.prepare(
    `UPDATE payment_links SET
       status = 'submitted',
       pay_channel = ?,
       external_ref = ?,
       proof_image = ?,
       merchant_id = ?,
       submitted_at = datetime('now')
     WHERE id = ?`
  ).run(channel, reference, proofPath, merchantId, link.id);

  // Subscriber payment proof — notify staff regardless of who created the link.
  try {
    const who = subscriberLabel(link.pppoe_user_id);
    const amt = Number(link.amount) || 0;
    const channelLabel =
      channel === 'cash' ? `CASH${merchantName ? ` @ ${merchantName}` : ''}` : channel.toUpperCase();
    notifyStaff({
      type: 'payment_submitted',
      title: 'Payment received',
      body: `${who} submitted ${channelLabel} proof for ₱${amt.toLocaleString('en-PH', { maximumFractionDigits: 2 })} (ref ${reference})`,
      entityType: 'payment_link',
      entityId: Number(link.id),
      pppoeUserId: Number(link.pppoe_user_id) || null,
      status: 'submitted',
      payload: {
        channel,
        reference,
        amount: amt,
        merchantId,
        merchantName,
        createdBy: link.created_by || 'admin',
      },
    });
  } catch {
    /* ignore */
  }

  return {
    ok: true,
    status: 'submitted',
    channel,
    reference,
    merchantId,
    merchantName,
    message: 'Payment proof submitted. Your ISP will review and restore your service shortly.',
  };
}

export async function markPaymentLinkPaid(
  token: string,
  externalRef?: string,
  opts?: { channel?: PaymentChannel | string }
) {
  const link = db.prepare('SELECT * FROM payment_links WHERE token = ?').get(token) as any;
  if (!link) throw new Error('Payment link not found');
  if (link.status === 'paid' || link.status === 'reversed') {
    return { ok: true, alreadyPaid: true, link };
  }
  // Allow approving submitted/rejected proofs even if the original link expiry passed
  if (link.status !== 'submitted' && link.status !== 'rejected') {
    if (link.status === 'expired' || (link.expires_at && Date.parse(link.expires_at) < Date.now())) {
      throw new Error('Payment link expired');
    }
  }
  const previousStatus = String(link.status || 'pending');
  // Claim the link before posting so concurrent approvals cannot double-write the ledger.
  const claimed = db
    .prepare(
      `UPDATE payment_links SET status = 'paid', paid_at = datetime('now'),
         external_ref = COALESCE(?, external_ref),
         reviewed_at = datetime('now')
       WHERE id = ? AND status NOT IN ('paid', 'reversed')`
    )
    .run(externalRef || null, link.id);
  if (!claimed.changes) {
    const current = db.prepare('SELECT * FROM payment_links WHERE id = ?').get(link.id);
    return { ok: true, alreadyPaid: true, link: current || link };
  }
  const linkChannel = String(link.pay_channel || '').toLowerCase();
  const channel: PaymentChannel = opts?.channel
    ? inferPaymentChannel(undefined, opts.channel)
    : linkChannel === 'paymongo' || linkChannel === 'qrph'
      ? 'paymongo'
      : 'pay-link';
  const collected = Number(link.amount);
  try {
    const result = await recordPppoePayment(link.pppoe_user_id, {
      months: link.months || 1,
      amount: Number.isFinite(collected) && collected > 0 ? collected : undefined,
      channel,
      // Money actually received, so it takes a number from the BIR series.
      issueOfficialReceipt: true,
      source: channel,
      method: link.pay_channel || channel,
      external_ref: externalRef || link.external_ref || undefined,
      paymentLinkId: Number(link.id),
      cashierUserId: link.cashier_user_id != null ? Number(link.cashier_user_id) : null,
      cashierUsername: link.cashier_username || null,
    });
    try {
      const amt = Number(link.amount) || Number((result as any)?.amount) || 0;
      pushPortalActivity({
        pppoeUserId: Number(link.pppoe_user_id),
        type: 'payment',
        title: 'Payment approved',
        body: `₱${amt.toLocaleString('en-PH', { maximumFractionDigits: 2 })} was posted to your account.`,
        entityType: 'payment_link',
        entityId: Number(link.id),
        payload: { transactionId: (result as any)?.transactionId || (result as any)?.id || null },
      });
    } catch {
      /* ignore */
    }
    const paidLink = db.prepare('SELECT * FROM payment_links WHERE id = ?').get(link.id) || {
      ...link,
      status: 'paid',
    };
    return { ok: true, alreadyPaid: false, payment: result, link: paidLink };
  } catch (err) {
    db.prepare(
      `UPDATE payment_links SET status = ?, paid_at = NULL, reviewed_at = NULL WHERE id = ? AND status = 'paid'`
    ).run(previousStatus, link.id);
    throw err;
  }
}

export function rejectPaymentProof(id: number, note?: string) {
  const link = db.prepare('SELECT * FROM payment_links WHERE id = ?').get(id) as any;
  if (!link) throw new Error('Payment link not found');
  if (link.status === 'paid') throw new Error('Already paid');
  db.prepare(
    `UPDATE payment_links SET status = 'rejected', reviewed_at = datetime('now'), review_note = ? WHERE id = ?`
  ).run(note || null, id);
  try {
    pushPortalActivity({
      pppoeUserId: Number(link.pppoe_user_id),
      type: 'payment',
      title: 'Payment rejected',
      body: note || 'Your payment proof was not accepted. Please resubmit with a clearer receipt.',
      entityType: 'payment_link',
      entityId: Number(link.id),
    });
  } catch {
    /* ignore */
  }
  return { ok: true, status: 'rejected' };
}

export function listPaymentLinks(
  limit = 100,
  opts?: {
    status?: string;
    excludeStatus?: string;
    excludeStatuses?: string[];
    payChannel?: string;
  }
) {
  const resolved = resolvePublicBaseUrl();
  const where: string[] = [];
  const params: any[] = [];
  if (opts?.status) {
    where.push('pl.status = ?');
    params.push(opts.status);
  }
  if (opts?.excludeStatus) {
    where.push('pl.status != ?');
    params.push(opts.excludeStatus);
  }
  if (opts?.excludeStatuses?.length) {
    where.push(`pl.status NOT IN (${opts.excludeStatuses.map(() => '?').join(',')})`);
    params.push(...opts.excludeStatuses);
  }
  if (opts?.payChannel) {
    where.push('lower(COALESCE(pl.pay_channel, \'\')) = ?');
    params.push(String(opts.payChannel).toLowerCase());
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  // For approval (submitted) always first, then pending, rejected, expired, paid, cancelled; newest id within each.
  const rows = db
    .prepare(
      `SELECT pl.id, pl.token, pl.amount, pl.months, pl.status, pl.expires_at AS expiresAt, pl.paid_at AS paidAt,
              pl.created_at AS createdAt, pl.external_ref AS externalRef,
              pl.pay_channel AS payChannel, pl.proof_image AS proofImage, pl.submitted_at AS submittedAt,
              pl.reviewed_at AS reviewedAt, pl.review_note AS reviewNote,
              pl.merchant_id AS merchantId,
              COALESCE(NULLIF(pl.created_by, ''), 'admin') AS createdBy,
              pl.cashier_user_id AS cashierUserId,
              pl.cashier_username AS cashierUsername,
              u.username, u.customer_name AS customer, u.account_number AS account,
              m.name AS merchantName
       FROM payment_links pl
       JOIN pppoe_users u ON u.id = pl.pppoe_user_id
       LEFT JOIN payment_merchants m ON m.id = pl.merchant_id
       ${whereSql}
       ORDER BY
         CASE pl.status
           WHEN 'submitted' THEN 0
           WHEN 'pending' THEN 1
           WHEN 'rejected' THEN 2
           WHEN 'expired' THEN 3
           WHEN 'paid' THEN 4
           WHEN 'cancelled' THEN 5
           ELSE 6
         END,
         COALESCE(pl.reviewed_at, pl.paid_at, pl.submitted_at, pl.created_at) DESC,
         pl.id DESC
       LIMIT ?`
    )
    .all(...params, limit) as any[];
  return rows.map((r) => {
    const path = `/pay/${r.token}`;
    return {
      ...r,
      path,
      url: resolved.baseUrl ? `${resolved.baseUrl}${path}` : path,
      baseUrl: resolved.baseUrl || null,
      proofUrl: r.proofImage ? `/api/payment-links/${r.id}/proof` : null,
    };
  });
}

/** Ensure a fresh pending pay link exists for reminder messages or portal self-serve. */
export function ensureFreshPayLink(
  userId: number,
  baseUrl?: string,
  opts?: { createdBy?: 'admin' | 'portal' | 'system'; months?: number; amount?: number | null }
) {
  const existing = db
    .prepare(
      `SELECT * FROM payment_links WHERE pppoe_user_id = ? AND status = 'pending' AND datetime(expires_at) > datetime('now')
       ORDER BY id DESC LIMIT 1`
    )
    .get(userId) as any;
  if (existing) {
    const desired =
      opts?.amount != null && Number(opts.amount) > 0
        ? Number(opts.amount)
        : openInvoiceBalanceForUser(userId);
    if (desired > 0 && Math.abs(Number(existing.amount) - desired) > 0.009) {
      db.prepare('UPDATE payment_links SET amount = ? WHERE id = ?').run(desired, existing.id);
      existing.amount = desired;
    }
    const path = `/pay/${existing.token}`;
    const resolved = resolvePublicBaseUrl(baseUrl);
    return {
      token: existing.token,
      path,
      url: resolved.baseUrl ? `${resolved.baseUrl}${path}` : path,
      baseUrl: resolved.baseUrl || null,
      source: resolved.source,
      warning: resolved.warning || null,
      amount: Number(existing.amount) || desired,
      months: existing.months,
      createdBy: existing.created_by || 'admin',
    };
  }
  return createPaymentLink({
    pppoeUserId: userId,
    months: opts?.months ?? 1,
    amount: opts?.amount,
    baseUrl,
    ttlHours: 15 * 24,
    createdBy: opts?.createdBy ?? 'admin',
  });
}

/** Create or refresh a pay link for resend (always 15-day validity). */
export function resendPaymentLink(opts: {
  pppoeUserId: number;
  months?: number;
  baseUrl?: string;
}) {
  return createPaymentLink({
    pppoeUserId: opts.pppoeUserId,
    months: opts.months ?? 1,
    baseUrl: opts.baseUrl,
    ttlHours: 15 * 24,
  });
}

/** Calendar days until subscription_due (negative = already expired). */
export function daysUntilSubscriptionDue(due: string | null | undefined): number | null {
  if (!due) return null;
  const day = String(due).slice(0, 10);
  const dueMs = Date.parse(`${day}T00:00:00`);
  if (!Number.isFinite(dueMs)) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((dueMs - today.getTime()) / 86_400_000);
}

/**
 * Pay-link resend is only for accounts expired or due within `withinDays` (default 10).
 * Overdue / non-payment / expired statuses qualify even if due date is missing.
 * Plain "disabled" alone does not qualify unless the due date is within the window (or past).
 */
export function isPayLinkResendEligible(
  user: { subscription_due?: string | null; status?: string | null },
  withinDays = 10
): boolean {
  const d = daysUntilSubscriptionDue(user.subscription_due);
  if (d != null && d <= withinDays) return true;
  const st = String(user.status || '')
    .toLowerCase()
    .trim();
  return ['non-payment', 'expired', 'overdue'].includes(st);
}

/** Subscribers eligible for bulk pay-link resend (expired or ≤ withinDays). */
export function listPayLinkResendCandidates(withinDays = 10) {
  const rows = db
    .prepare(
      `SELECT id, username, customer_name AS customer, email, contact, service, status,
              subscription_due AS subscriptionDue, account_number AS account
       FROM pppoe_users
       ORDER BY subscription_due ASC, customer_name ASC`
    )
    .all() as any[];
  return rows
    .filter((u) => isPayLinkResendEligible({ subscription_due: u.subscriptionDue, status: u.status }, withinDays))
    .map((u) => {
      const days = daysUntilSubscriptionDue(u.subscriptionDue);
      return {
        ...u,
        daysUntilDue: days,
        expired:
          days != null
            ? days < 0
            : ['non-payment', 'expired', 'overdue'].includes(String(u.status || '').toLowerCase()),
      };
    });
}

function ensureMerchantCollectIdempotencyTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS merchant_collect_idempotency (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cashier_user_id INTEGER NOT NULL,
      idempotency_key TEXT NOT NULL,
      payment_link_id INTEGER,
      transaction_id INTEGER,
      response_json TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (cashier_user_id, idempotency_key)
    );
  `);
}

export function normalizeIdempotencyKey(raw: unknown): string | null {
  const key = String(raw || '').trim();
  if (!key) return null;
  if (key.length > 128) throw new Error('Idempotency key is too long');
  return key;
}

function lookupMerchantCollectReplay(cashierUserId: number, key: string) {
  ensureMerchantCollectIdempotencyTable();
  const row = db
    .prepare(
      `SELECT status, response_json AS responseJson
       FROM merchant_collect_idempotency
       WHERE cashier_user_id = ? AND idempotency_key = ?`
    )
    .get(cashierUserId, key) as { status: string; responseJson: string | null } | undefined;
  if (!row) return null;
  if (row.status === 'completed' && row.responseJson) {
    try {
      const parsed = JSON.parse(row.responseJson);
      return { ...parsed, replayed: true };
    } catch {
      return null;
    }
  }
  throw new Error('This payment is already being posted. Wait a moment and try again.');
}

function reserveMerchantCollectKey(cashierUserId: number, key: string) {
  ensureMerchantCollectIdempotencyTable();
  try {
    db.prepare(
      `INSERT INTO merchant_collect_idempotency (cashier_user_id, idempotency_key, status)
       VALUES (?, ?, 'pending')`
    ).run(cashierUserId, key);
  } catch (err: any) {
    if (String(err?.message || '').includes('UNIQUE')) {
      const replay = lookupMerchantCollectReplay(cashierUserId, key);
      if (replay) return replay;
    }
    throw err;
  }
  return null;
}

function completeMerchantCollectKey(
  cashierUserId: number,
  key: string,
  result: { linkId?: number; payment?: { transactionId?: number; id?: number } }
) {
  ensureMerchantCollectIdempotencyTable();
  const txId = Number(result?.payment?.transactionId || result?.payment?.id) || null;
  db.prepare(
    `UPDATE merchant_collect_idempotency
     SET status = 'completed', payment_link_id = ?, transaction_id = ?, response_json = ?
     WHERE cashier_user_id = ? AND idempotency_key = ?`
  ).run(result.linkId || null, txId, JSON.stringify(result), cashierUserId, key);
}

function releaseMerchantCollectKey(cashierUserId: number, key: string) {
  ensureMerchantCollectIdempotencyTable();
  db.prepare(
    `DELETE FROM merchant_collect_idempotency
     WHERE cashier_user_id = ? AND idempotency_key = ? AND status = 'pending'`
  ).run(cashierUserId, key);
}

/** Reject a GCash/Maya reference that already settled a non-cancelled payment. */
export function findDuplicateEwalletReference(reference: string, channel: string) {
  const ref = String(reference || '').trim();
  const ch = String(channel || '').toLowerCase();
  if (!ref || (ch !== 'gcash' && ch !== 'maya')) return null;
  const link = db
    .prepare(
      `SELECT id, status FROM payment_links
       WHERE lower(trim(COALESCE(external_ref, ''))) = lower(?)
         AND status NOT IN ('cancelled', 'reversed')
         AND lower(COALESCE(pay_channel, '')) IN ('gcash', 'maya')
       LIMIT 1`
    )
    .get(ref) as { id: number; status: string } | undefined;
  if (link) return link;
  const tx = db
    .prepare(
      `SELECT id FROM transactions
       WHERE lower(trim(COALESCE(external_ref, ''))) = lower(?)
         AND reversed_at IS NULL
         AND lower(COALESCE(method, '')) IN ('gcash', 'maya')
       LIMIT 1`
    )
    .get(ref) as { id: number } | undefined;
  return tx || null;
}

/**
 * Cashier portal: collect payment for a subscriber, store proof, activate/extend
 * the account immediately, and attribute the payment to the cashier user.
 */
export async function cashierCollectPayment(opts: {
  pppoeUserId: number;
  months?: number;
  amount?: number | null;
  /** How the subscriber paid the cashier: cash or online */
  collectionType?: 'cash' | 'online';
  channel?: string;
  reference?: string;
  proofImage?: string | null;
  merchantId?: number | null;
  cashier: { id: number; username: string };
  idempotencyKey?: string | null;
}) {
  const idempotencyKey = normalizeIdempotencyKey(opts.idempotencyKey);
  if (idempotencyKey) {
    const replay = lookupMerchantCollectReplay(opts.cashier.id, idempotencyKey);
    if (replay) return replay;
    const raced = reserveMerchantCollectKey(opts.cashier.id, idempotencyKey);
    if (raced) return raced;
  }
  try {
    const result = await cashierCollectPaymentInner(opts);
    if (idempotencyKey) completeMerchantCollectKey(opts.cashier.id, idempotencyKey, result);
    return result;
  } catch (err) {
    if (idempotencyKey) releaseMerchantCollectKey(opts.cashier.id, idempotencyKey);
    throw err;
  }
}

async function cashierCollectPaymentInner(opts: {
  pppoeUserId: number;
  months?: number;
  amount?: number | null;
  collectionType?: 'cash' | 'online';
  channel?: string;
  reference?: string;
  proofImage?: string | null;
  merchantId?: number | null;
  cashier: { id: number; username: string };
}) {
  const collectionType = String(opts.collectionType || opts.channel || '').toLowerCase() === 'online'
    ? 'online'
    : String(opts.collectionType || '').toLowerCase() === 'cash'
      ? 'cash'
      : String(opts.channel || '').toLowerCase() === 'cash'
        ? 'cash'
        : 'online';

  let channel = String(opts.channel || '').toLowerCase().trim();
  if (collectionType === 'cash') {
    channel = channel === 'gcash' || channel === 'maya' ? channel : 'cash';
  } else {
    if (channel !== 'gcash' && channel !== 'maya') {
      // Online collection — require an e-wallet channel if not set
      channel = channel === 'cash' ? 'gcash' : (channel || 'gcash');
    }
    if (channel !== 'gcash' && channel !== 'maya' && channel !== 'cash') {
      throw new Error('Select GCash or Maya for online collection');
    }
  }

  let merchantId: number | null = null;
  let merchantName: string | null = null;
  if (channel === 'cash') {
    const mid = Number(opts.merchantId);
    if (mid && Number.isFinite(mid)) {
      const merchant = getPaymentMerchant(mid);
      if (!merchant || !merchant.active) throw new Error('Selected merchant is not available');
      merchantId = merchant.id;
      merchantName = merchant.name;
    }
  }

  let reference = String(opts.reference || '').trim();
  if (channel === 'cash') {
    if (!reference || reference.length < 2) {
      reference = merchantName
        ? `Cash @ ${merchantName} (cashier ${opts.cashier.username})`
        : `Cash (cashier ${opts.cashier.username})`;
    }
  } else if (!reference || reference.length < 4) {
    throw new Error('Enter the transaction / reference number from the receipt');
  }

  if (channel === 'gcash' || channel === 'maya') {
    const duplicate = findDuplicateEwalletReference(reference, channel);
    if (duplicate) {
      throw new Error('This GCash/Maya reference number was already used on another payment');
    }
  }

  const priced = amountForPlanPayment(opts.pppoeUserId, opts.months);
  let amount = priced.amount;
  if (opts.amount != null && Number.isFinite(Number(opts.amount))) {
    const requested = Math.round(Number(opts.amount) * 100) / 100;
    if (requested <= 0) throw new Error('Collected amount must be greater than zero');
    if (Math.abs(requested - priced.amount) > 0.009) {
      throw new Error(
        `Collected amount ₱${requested.toFixed(2)} does not match the current due ₱${priced.amount.toFixed(2)}. Review the subscriber and collect again.`
      );
    }
    amount = requested;
  }
  const link = createPaymentLink({
    pppoeUserId: opts.pppoeUserId,
    months: priced.months,
    amount,
    createdBy: 'cashier',
    cashierUserId: opts.cashier.id,
    cashierUsername: opts.cashier.username,
  });

  let proofPath: string | null = null;
  const raw = opts.proofImage;
  if (raw && typeof raw === 'string' && raw.startsWith('data:image/')) {
    const m = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!m) throw new Error('Invalid screenshot format');
    const mime = m[1].toLowerCase();
    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 6 * 1024 * 1024) throw new Error('Screenshot must be 6MB or smaller');
    const dir = path.resolve(process.cwd(), 'data', 'pay-proofs');
    fs.mkdirSync(dir, { recursive: true });
    const file = `cashier-${String(link.token).slice(0, 20)}-${Date.now()}.${ext}`;
    fs.writeFileSync(path.join(dir, file), buf);
    proofPath = `pay-proofs/${file}`;
  } else if (collectionType === 'online') {
    throw new Error('Upload a payment proof screenshot for online collections');
  }

  db.prepare(
    `UPDATE payment_links SET
       pay_channel = ?,
       external_ref = ?,
       proof_image = ?,
       merchant_id = ?,
       submitted_at = datetime('now'),
       cashier_user_id = ?,
       cashier_username = ?
     WHERE id = ?`
  ).run(channel, reference, proofPath, merchantId, opts.cashier.id, opts.cashier.username, link.id);

  const payment = await recordPppoePayment(opts.pppoeUserId, {
    months: link.months || 1,
    amount,
    channel: 'merchant',
    // Money actually received, so it takes a number from the BIR series.
    issueOfficialReceipt: true,
    method: channel,
    source: `cashier:${opts.cashier.username}`,
    external_ref: reference,
    paymentLinkId: link.id,
    cashierUserId: opts.cashier.id,
    cashierUsername: opts.cashier.username,
  });

  db.prepare(
    `UPDATE payment_links SET status = 'paid', paid_at = datetime('now'),
       reviewed_at = datetime('now'),
       cashier_user_id = ?, cashier_username = ?
     WHERE id = ?`
  ).run(opts.cashier.id, opts.cashier.username, link.id);

  try {
    const amt = Number(link.amount) || Number((payment as any)?.amount) || 0;
    pushPortalActivity({
      pppoeUserId: Number(opts.pppoeUserId),
      type: 'payment',
      title: 'Payment posted by merchant',
      body: `₱${amt.toLocaleString('en-PH', { maximumFractionDigits: 2 })} was posted by merchant ${opts.cashier.username}.`,
      entityType: 'payment_link',
      entityId: Number(link.id),
      payload: {
        transactionId: (payment as any)?.transactionId || (payment as any)?.id || null,
        cashier: opts.cashier.username,
      },
    });
  } catch {
    /* ignore */
  }

  const subscriber = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(opts.pppoeUserId) as any;
  const txId = Number((payment as any)?.transactionId || (payment as any)?.id) || null;
  // Cash only — online collections settle to the ISP and skip the remittance queue.
  const collectibleId =
    collectionType === 'cash'
      ? createCashierCollectible({
          cashierUserId: opts.cashier.id,
          cashierUsername: opts.cashier.username,
          paymentLinkId: link.id,
          transactionId: txId,
          pppoeUserId: opts.pppoeUserId,
          amount: Number(link.amount) || Number((payment as any)?.amount) || 0,
          months: link.months || 1,
          collectionType: 'cash',
          payChannel: channel,
          externalRef: reference,
          subscriberUsername: subscriber?.username || null,
          customerName: subscriber?.customer_name || null,
          accountNumber: subscriber?.account_number || null,
        })
      : null;

  // Subscriber SMS confirmation (same template as PayMongo / admin payments).
  try {
    const contact = String(subscriber?.contact || (payment as any)?.user?.contact || '').trim();
    const total = Number(link.amount) || Number((payment as any)?.total ?? (payment as any)?.amount) || 0;
    const smsUser = (payment as any)?.user || subscriber;
    if (smsUser && contact) {
      const { sendPaymentConfirmationSms } = await import('./notify.js');
      sendPaymentConfirmationSms({ ...smsUser, contact }, total).catch(() => undefined);
    }
  } catch {
    /* never block collect on SMS failure */
  }

  const receipt = (payment as any)?.receipt || (txId ? getTransactionReceipt(txId) : null);
  return {
    ok: true,
    linkId: link.id,
    token: link.token,
    amount: link.amount,
    months: link.months,
    previousDue: (payment as any)?.previousDue || null,
    subscriptionDue: (payment as any)?.subscriptionDue || null,
    channel,
    collectionType,
    reference,
    merchantName,
    cashier: opts.cashier.username,
    collectibleId,
    transactionId: txId,
    orNumber: receipt?.orNumber || (payment as any)?.orNumber || null,
    receipt,
    payment: payment
      ? { ...(payment as any), user: publicSubscriberSummary((payment as any).user || subscriber) }
      : payment,
  };
}

/**
 * Merchant portal: start a PayMongo hosted checkout unique to the selected subscriber.
 * Activation + SMS happen on the PayMongo webhook. No remittance queue (funds settle online).
 */
export async function cashierStartPaymongoCheckout(opts: {
  pppoeUserId: number;
  months?: number;
  amount?: number | null;
  cashier: { id: number; username: string };
  successUrl: string;
  cancelUrl: string;
}) {
  const { getPublicPayOptions, createPaymongoCheckout } = await import('./paymongo.js');
  const optsPub = getPublicPayOptions();
  if (!optsPub.paymongo) throw new Error('PayMongo is not enabled on this panel');

  const priced = amountForPlanPayment(opts.pppoeUserId, opts.months);
  const link = createPaymentLink({
    pppoeUserId: opts.pppoeUserId,
    months: priced.months,
    amount: priced.amount,
    createdBy: 'cashier',
    cashierUserId: opts.cashier.id,
    cashierUsername: opts.cashier.username,
  });

  db.prepare(
    `UPDATE payment_links SET
       pay_channel = 'paymongo',
       cashier_user_id = ?,
       cashier_username = ?
     WHERE id = ?`
  ).run(opts.cashier.id, opts.cashier.username, link.id);

  const checkout = await createPaymongoCheckout({
    token: link.token,
    successUrl: opts.successUrl,
    cancelUrl: opts.cancelUrl,
  });

  return {
    ok: true,
    linkId: link.id,
    token: link.token,
    amount: link.amount,
    months: link.months,
    checkoutUrl: checkout.checkoutUrl,
    checkoutId: checkout.checkoutId,
    cashier: opts.cashier.username,
  };
}

/**
 * Cash collections remitted by merchants — may store pay_channel as cash/gcash/maya
 * (how the subscriber handed money to the merchant). Prefer collectible.collection_type.
 */
export function isMerchantCashCancellable(link: any): {
  ok: boolean;
  reason?: string;
  collectible?: any;
} {
  if (!link) return { ok: false, reason: 'Payment not found' };
  if (String(link.status) !== 'paid') return { ok: false, reason: 'Only processed payments can be cancelled' };

  const channel = String(link.pay_channel || '').toLowerCase();
  if (channel === 'paymongo' || channel === 'qrph') {
    return { ok: false, reason: 'PayMongo / QRPH payments settle online and cannot be cancelled here' };
  }

  const collectible = db
    .prepare('SELECT * FROM cashier_collectibles WHERE payment_link_id = ? ORDER BY id DESC LIMIT 1')
    .get(Number(link.id)) as any;

  if (collectible) {
    const ctype = String(collectible.collection_type || '').toLowerCase();
    if (ctype === 'online') {
      return { ok: false, reason: 'Online collections cannot be cancelled from the merchant portal', collectible };
    }
    const st = String(collectible.status || '').toLowerCase();
    if (st === 'cancelled') {
      return { ok: false, reason: 'This payment was already cancelled', collectible };
    }
    // open | submitted | rejected | collected — cancellable (collected notifies staff of remittance reverse)
    return { ok: true, collectible };
  }

  // Legacy / no collectible row: allow when clearly cash.
  if (channel === 'cash') return { ok: true };
  const ref = String(link.external_ref || '');
  if (/^cash\b/i.test(ref)) return { ok: true };
  // Older cashier cash posts sometimes left pay_channel null.
  if (link.cashier_user_id != null && !channel) return { ok: true };

  return { ok: false, reason: 'Only cash payments can be cancelled from the merchant portal' };
}

function findCashierPaymentTransaction(link: any): { id: number; receipt: any } | null {
  // Prefer the collectible bridge — most reliable for merchant cash posts.
  const collectible = db
    .prepare(
      `SELECT transaction_id AS transactionId FROM cashier_collectibles
       WHERE payment_link_id = ? AND transaction_id IS NOT NULL
       ORDER BY id DESC LIMIT 1`
    )
    .get(Number(link.id)) as { transactionId?: number } | undefined;
  if (collectible?.transactionId) {
    const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(Number(collectible.transactionId)) as any;
    if (tx) {
      const receipt = getTransactionReceipt(Number(tx.id)) || {};
      return { id: Number(tx.id), receipt };
    }
  }

  const cashierId = link.cashier_user_id != null ? Number(link.cashier_user_id) : null;
  const userId = Number(link.pppoe_user_id);
  const linkMonths = Math.max(1, Math.floor(Number(link.months) || 1));
  const linkAmount = Number(link.amount) || 0;
  const paidAt = Date.parse(String(link.paid_at || link.created_at || '')) || 0;
  const linkId = Number(link.id);

  const rows = db
    .prepare(
      `SELECT id, receipt_json, amount, created_at, type, reversed_at FROM transactions
       WHERE pppoe_user_id = ?
         AND type IN ('payment', 'payment_cancelled')
         AND (? IS NULL OR cashier_user_id = ? OR cashier_user_id IS NULL)
       ORDER BY id DESC LIMIT 40`
    )
    .all(userId, cashierId, cashierId) as any[];

  let fallback: { id: number; receipt: any } | null = null;

  for (const row of rows) {
    let receipt: any = null;
    try {
      receipt = row.receipt_json ? JSON.parse(String(row.receipt_json)) : null;
    } catch {
      receipt = null;
    }
    if (row.reversed_at) continue;
    if (receipt?.reassignedToUserId) continue;
    if (receipt?.cancelledAt || receipt?.reversedAt) continue;
    if (receipt?.fromPaymentLinkId != null && Number(receipt.fromPaymentLinkId) === linkId) {
      return { id: Number(row.id), receipt: receipt || getTransactionReceipt(Number(row.id)) };
    }
    const months = Math.max(1, Math.floor(Number(receipt?.months) || 1));
    if (months !== linkMonths) continue;
    const rowAmount = Number(row.amount) || Number(receipt?.originalAmount) || Number(receipt?.total) || 0;
    if (linkAmount > 0 && rowAmount > 0 && Math.abs(rowAmount - linkAmount) > 0.05) continue;
    if (paidAt) {
      const txAt = Date.parse(String(row.created_at || '')) || 0;
      // Allow wider window for older records (±2h) vs strict 1-minute floor.
      if (txAt && Math.abs(txAt - paidAt) > 2 * 60 * 60 * 1000) continue;
    }
    const hit = { id: Number(row.id), receipt: receipt || getTransactionReceipt(Number(row.id)) };
    if (!fallback) fallback = hit;
    // Prefer rows that still look like an active payment.
    if (String(row.type) === 'payment') return hit;
  }
  return fallback;
}

/**
 * Merchant: move a processed payment from one subscriber to another.
 * Old subscriber due date is reversed; new subscriber gets the extension.
 */
export async function reassignCashierPayment(opts: {
  paymentLinkId: number;
  newPppoeUserId: number;
  cashier: { id: number; username: string };
}) {
  const link = db.prepare('SELECT * FROM payment_links WHERE id = ?').get(opts.paymentLinkId) as any;
  if (!link) throw new Error('Payment not found');
  if (Number(link.cashier_user_id) !== Number(opts.cashier.id)) {
    throw new Error('You can only reassign payments you processed');
  }
  if (String(link.status) !== 'paid') throw new Error('Only processed payments can be reassigned');

  const oldUserId = Number(link.pppoe_user_id);
  const newUserId = Number(opts.newPppoeUserId);
  if (!newUserId || !Number.isFinite(newUserId)) throw new Error('Select the new subscriber');
  if (oldUserId === newUserId) throw new Error('Select a different subscriber');

  const oldUser = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(oldUserId) as any;
  if (!oldUser) throw new Error('Original subscriber not found');
  const newUser = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(newUserId) as any;
  if (!newUser) throw new Error('New subscriber not found');

  const found = findCashierPaymentTransaction(link);
  const receipt = found?.receipt || {};

  const months = Math.max(1, Math.floor(Number(receipt.months) || Number(link.months) || 1));
  const previousDue = receipt.previousDue ? String(receipt.previousDue).slice(0, 10) : null;
  const expectedNewDue = receipt.newDue ? String(receipt.newDue).slice(0, 10) : null;
  const currentDue = String(oldUser.subscription_due || '').slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);

  let restoredDue: string;
  if (previousDue && expectedNewDue && currentDue === expectedNewDue) {
    restoredDue = previousDue;
  } else if (previousDue && expectedNewDue && currentDue > expectedNewDue) {
    // Later payments stacked on top — peel off this payment's months.
    restoredDue = addMonthsPreserveDay(currentDue, -months);
  } else if (previousDue && currentDue && currentDue === previousDue) {
    throw new Error('Original subscriber due date already looks reversed — contact admin');
  } else if (currentDue) {
    restoredDue = addMonthsPreserveDay(currentDue, -months);
  } else if (previousDue) {
    restoredDue = previousDue;
  } else {
    throw new Error('Could not determine the original due date to reverse');
  }

  const receiptPrevStatus = String(receipt.previousStatus || '')
    .toLowerCase()
    .replace(/\s+/g, '-');
  let restoredStatus = 'Active';
  let restoredOnline = 1;
  let restoredNonpaymentSince: string | null = null;
  if (restoredDue < today) {
    if (receiptPrevStatus === 'disabled') {
      restoredStatus = 'Disabled';
      restoredOnline = 0;
    } else if (receiptPrevStatus === 'expired') {
      restoredStatus = 'Expired';
      restoredOnline = 0;
      restoredNonpaymentSince = new Date().toISOString();
    } else {
      restoredStatus = 'non-payment';
      restoredOnline = 1;
      restoredNonpaymentSince = new Date().toISOString();
    }
  }

  db.prepare(
    `UPDATE pppoe_users SET
       subscription_due = ?,
       status = ?,
       online = ?,
       nonpayment_since = ?,
       reminder_sent = NULL
     WHERE id = ?`
  ).run(restoredDue, restoredStatus, restoredOnline, restoredNonpaymentSince, oldUserId);
  const oldUpdated = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(oldUserId) as any;

  const reverseReceipt = {
    type: 'payment_reassign_out',
    months,
    previousDue: currentDue,
    newDue: restoredDue,
    restoredStatus,
    fromPaymentLinkId: Number(link.id),
    fromTransactionId: found?.id || null,
    reassignedToUserId: newUserId,
    reassignedToUsername: newUser.username,
    cashier: opts.cashier.username,
    at: new Date().toISOString(),
  };
  db.prepare(
    `INSERT INTO transactions
       (pppoe_user_id, customer_name, amount, type, created_at, receipt_json, cashier_user_id, cashier_username)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    oldUserId,
    oldUser.customer_name || oldUser.username,
    0,
    'payment_reassign_out',
    new Date().toISOString(),
    JSON.stringify(reverseReceipt),
    opts.cashier.id,
    opts.cashier.username
  );

  if (found?.id) {
    try {
      const patched = {
        ...(typeof receipt === 'object' && receipt ? receipt : {}),
        reassignedToUserId: newUserId,
        reassignedToUsername: newUser.username,
        reassignedAt: new Date().toISOString(),
        reassignedBy: opts.cashier.username,
      };
      db.prepare('UPDATE transactions SET receipt_json = ? WHERE id = ?').run(
        JSON.stringify(patched),
        found.id
      );
    } catch {
      /* ignore */
    }
  }

  db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
    'info',
    'billing',
    `Merchant ${opts.cashier.username} reassigned payment link #${link.id}: ${oldUser.username} due ${currentDue} → ${restoredDue} (${restoredStatus}); applying +${months}mo to ${newUser.username}`
  );

  // Refresh router schedule / PPP comment+profile for the old subscriber.
  scheduleRouterExpiry(oldUpdated, oldUpdated.expiration_profile).catch(() => undefined);
  await withTimeout(syncReversedSubscriberToRouter(oldUpdated), ROUTER_CALL_BUDGET_MS, {
    ok: false,
    error: 'Router is slow — continuing in the background',
  });

  const reassignedAmount = Number(link.amount);
  const payment = await recordPppoePayment(newUserId, {
    months,
    amount: Number.isFinite(reassignedAmount) && reassignedAmount > 0 ? reassignedAmount : undefined,
    channel: 'merchant',
    method: link.pay_channel || 'cash',
    source: `cashier-reassign:${opts.cashier.username}:link:${link.id}`,
    external_ref: link.external_ref || undefined,
    paymentLinkId: link.id,
    cashierUserId: opts.cashier.id,
    cashierUsername: opts.cashier.username,
  });

  db.prepare('UPDATE payment_links SET pppoe_user_id = ? WHERE id = ?').run(newUserId, link.id);
  try {
    db.prepare(
      `UPDATE cashier_collectibles SET
         pppoe_user_id = ?,
         subscriber_username = ?,
         customer_name = ?,
         account_number = ?,
         transaction_id = COALESCE(?, transaction_id)
       WHERE payment_link_id = ?`
    ).run(
      newUserId,
      newUser.username || null,
      newUser.customer_name || null,
      newUser.account_number || null,
      Number((payment as any)?.transactionId) || null,
      link.id
    );
  } catch {
    /* ignore if no collectible */
  }

  // SMS confirmation for the new subscriber (same as a fresh payment).
  try {
    const contact = String((payment as any)?.user?.contact || newUser.contact || '').trim();
    const total = Number(link.amount) || Number((payment as any)?.total ?? (payment as any)?.amount) || 0;
    const smsUser = (payment as any)?.user || newUser;
    if (smsUser && contact) {
      const { sendPaymentConfirmationSms } = await import('./notify.js');
      sendPaymentConfirmationSms({ ...smsUser, contact }, total).catch(() => undefined);
    }
  } catch {
    /* never block on SMS */
  }

  return {
    ok: true,
    paymentLinkId: link.id,
    months,
    amount: Number(link.amount) || Number((payment as any)?.amount) || 0,
    from: {
      userId: oldUserId,
      username: oldUser.username,
      previousDue: currentDue,
      subscriptionDue: restoredDue,
    },
    to: {
      userId: newUserId,
      username: newUser.username,
      previousDue: (payment as any)?.previousDue,
      subscriptionDue: (payment as any)?.subscriptionDue,
    },
    payment: payment
      ? { ...(payment as any), user: publicSubscriberSummary((payment as any).user || newUser) }
      : payment,
  };
}


/**
 * Merchant: cancel a processed cash payment.
 * Fetches linked payment_link / transaction / collectible / subscriber data and reverses:
 * due+status on PPPoE, payment transaction → payment_cancelled, remittance collectible,
 * payment link → cancelled, portal activity, staff notify, MikroTik sync, SMS.
 */
export async function cancelCashierCashPayment(opts: {
  paymentLinkId: number;
  cashier: { id: number; username: string };
  reason?: string | null;
}) {
  const link = db.prepare('SELECT * FROM payment_links WHERE id = ?').get(opts.paymentLinkId) as any;
  if (!link) throw new Error('Payment not found');
  if (Number(link.cashier_user_id) !== Number(opts.cashier.id)) {
    throw new Error('You can only cancel payments you processed');
  }

  const cashCheck = isMerchantCashCancellable(link);
  if (!cashCheck.ok) {
    throw new Error(cashCheck.reason || 'Only cash payments can be cancelled from the merchant portal');
  }
  const collectible = cashCheck.collectible || null;

  const userId = Number(link.pppoe_user_id);
  const user = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(userId) as any;
  if (!user) throw new Error('Subscriber not found');

  const found = findCashierPaymentTransaction(link);
  const receipt = found?.receipt || {};
  if (receipt?.cancelledAt || receipt?.reversedAt) {
    throw new Error('This payment was already cancelled');
  }
  if (found?.id) {
    const txRow = db.prepare('SELECT type, reversed_at AS reversedAt FROM transactions WHERE id = ?').get(found.id) as
      | { type?: string; reversedAt?: string | null }
      | undefined;
    if (txRow?.reversedAt || String(txRow?.type || '') === 'payment_cancelled') {
      throw new Error('This payment was already cancelled');
    }
  }

  if (!found?.id) {
    const prior = db
      .prepare(
        `SELECT id, reversed_at AS reversedAt, type FROM transactions
         WHERE payment_link_id = ? AND type = 'payment'
         ORDER BY id DESC LIMIT 1`
      )
      .get(Number(link.id)) as { reversedAt?: string | null; type?: string } | undefined;
    if (prior?.reversedAt || String(prior?.type || '') === 'payment_cancelled') {
      throw new Error('This payment was already cancelled');
    }
  }

  const reason = opts.reason ? String(opts.reason).trim().slice(0, 240) : null;
  const currentDue = String(user.subscription_due || '').slice(0, 10);
  let restoredDue = currentDue;
  let restoredStatus = String(user.status || 'Active');
  let updated = user;
  let amount = Number(link.amount) || Number(receipt.originalAmount) || Number(receipt.total) || 0;
  let months = Math.max(0, Math.floor(Number(receipt.months) || Number(link.months) || 1));

  if (found?.id) {
    const books = reversePostedPaymentBooks(found.id, {
      reason: reason || `Cancelled by merchant ${opts.cashier.username}`,
      reversedBy: opts.cashier.username,
      cashierUserId: opts.cashier.id,
    });
    restoredDue = String(books.subscriptionDue || currentDue);
    restoredStatus = String(books.status || restoredStatus);
    updated = books.user || user;
    amount = Number(books.amount) || amount;
    months = Number(books.months) || months;
  } else {
    const previousDue = receipt.previousDue ? String(receipt.previousDue).slice(0, 10) : null;
    const expectedNewDue = receipt.newDue ? String(receipt.newDue).slice(0, 10) : null;
    const today = new Date().toISOString().slice(0, 10);
    if (previousDue && expectedNewDue && currentDue === expectedNewDue) restoredDue = previousDue;
    else if (previousDue && expectedNewDue && currentDue > expectedNewDue) restoredDue = addMonthsPreserveDay(currentDue, -months);
    else if (previousDue && currentDue && currentDue === previousDue) restoredDue = previousDue;
    else if (currentDue) restoredDue = addMonthsPreserveDay(currentDue, -months);
    else if (previousDue) restoredDue = previousDue;
    else throw new Error('Could not determine the original due date to reverse');

    const receiptPrevStatus = String(receipt.previousStatus || '')
      .toLowerCase()
      .replace(/\s+/g, '-');
    let restoredOnline = 1;
    let restoredNonpaymentSince: string | null = null;
    if (restoredDue < today) {
      if (receiptPrevStatus === 'disabled') {
        restoredStatus = 'Disabled';
        restoredOnline = 0;
      } else if (receiptPrevStatus === 'expired') {
        restoredStatus = 'Expired';
        restoredOnline = 0;
        restoredNonpaymentSince = new Date().toISOString();
      } else {
        restoredStatus = 'non-payment';
        restoredOnline = 1;
        restoredNonpaymentSince = new Date().toISOString();
      }
    }
    db.prepare(
      `UPDATE pppoe_users SET subscription_due = ?, status = ?, online = ?, nonpayment_since = ?, reminder_sent = NULL WHERE id = ?`
    ).run(restoredDue, restoredStatus, restoredOnline, restoredNonpaymentSince, userId);
    updated = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(userId) as any;
    const cancelReceipt = {
      ...(typeof receipt === 'object' && receipt ? receipt : {}),
      type: 'payment_cancelled',
      months,
      previousDue: currentDue,
      newDue: restoredDue,
      restoredStatus,
      originalAmount: amount,
      fromPaymentLinkId: Number(link.id),
      cancelledAt: new Date().toISOString(),
      cancelledBy: opts.cashier.username,
      cancelReason: reason,
      channel: 'merchant',
      channelLabel: paymentChannelLabel('merchant'),
    };
    db.prepare(
      `INSERT INTO transactions
         (pppoe_user_id, customer_name, amount, type, created_at, receipt_json, cashier_user_id, cashier_username, channel)
       VALUES (?, ?, ?, 'reversal', ?, ?, ?, ?, 'merchant')`
    ).run(
      userId,
      user.customer_name || user.username,
      -Math.abs(amount),
      new Date().toISOString(),
      JSON.stringify(cancelReceipt),
      opts.cashier.id,
      opts.cashier.username
    );
  }

  db.prepare(
    `UPDATE payment_links SET
       status = 'cancelled',
       reviewed_at = datetime('now'),
       review_note = ?
     WHERE id = ?`
  ).run(reason || `Cancelled by merchant ${opts.cashier.username}`, link.id);

  // Reverse remittance queue item (cash only) — detach from pending deposit if needed.
  const collectibleWasCollected =
    collectible?.id && String(collectible.status || '').toLowerCase() === 'collected';
  if (collectible?.id) {
    const st = String(collectible.status || '').toLowerCase();
    if (st === 'open' || st === 'rejected' || st === 'submitted' || st === 'collected') {
      const depositId = collectible.deposit_id != null ? Number(collectible.deposit_id) : null;
      db.prepare(
        `UPDATE cashier_collectibles SET
           status = 'cancelled',
           deposit_id = NULL,
           collected_at = datetime('now')
         WHERE id = ?`
      ).run(collectible.id);
      if (st === 'submitted' && depositId) {
        try {
          const remaining = db
            .prepare(
              `SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total
               FROM cashier_collectibles
               WHERE deposit_id = ? AND status = 'submitted'`
            )
            .get(depositId) as { c: number; total: number };
          const deposit = db.prepare('SELECT * FROM cashier_deposits WHERE id = ?').get(depositId) as any;
          if (deposit && (deposit.status === 'pending' || deposit.status === 'awaiting_payment')) {
            if (!remaining?.c) {
              db.prepare(
                `UPDATE cashier_deposits SET
                   status = 'cancelled',
                   amount_total = 0,
                   item_count = 0,
                   reviewed_at = datetime('now'),
                   review_note = COALESCE(review_note, ?)
                 WHERE id = ?`
              ).run(`Item cancelled by merchant ${opts.cashier.username}`, depositId);
            } else {
              db.prepare(
                `UPDATE cashier_deposits SET amount_total = ?, item_count = ? WHERE id = ?`
              ).run(Number(remaining.total) || 0, Number(remaining.c) || 0, depositId);
            }
          }
        } catch {
          /* best-effort deposit recalculation */
        }
      }
    }
  }

  try {
    pushPortalActivity({
      pppoeUserId: userId,
      type: 'payment_cancelled',
      title: 'Payment cancelled by merchant',
      body: `₱${amount.toLocaleString('en-PH', { maximumFractionDigits: 2 })} cash payment was cancelled by merchant ${opts.cashier.username}. Due restored to ${restoredDue}.`,
      entityType: 'payment_link',
      entityId: Number(link.id),
      payload: {
        transactionId: found?.id || null,
        cashier: opts.cashier.username,
        previousDue: currentDue,
        subscriptionDue: restoredDue,
        status: restoredStatus,
        wasRemitted: !!collectibleWasCollected,
      },
    });
  } catch {
    /* ignore */
  }

  try {
    notifyStaff({
      type: 'payment_submitted',
      title: collectibleWasCollected
        ? 'Merchant cancelled remitted cash payment'
        : 'Merchant cash payment cancelled',
      body: collectibleWasCollected
        ? `${subscriberLabel(userId)} — ₱${amount.toLocaleString('en-PH', { maximumFractionDigits: 2 })} cancelled by ${opts.cashier.username} AFTER remittance was accepted; due → ${restoredDue}. Adjust remittance books if needed.`
        : `${subscriberLabel(userId)} — ₱${amount.toLocaleString('en-PH', { maximumFractionDigits: 2 })} cancelled by ${opts.cashier.username}; due → ${restoredDue}`,
      entityType: 'payment_link',
      entityId: Number(link.id),
      pppoeUserId: userId,
      status: 'cancelled',
      payload: {
        cashierUserId: opts.cashier.id,
        cashierUsername: opts.cashier.username,
        amount,
        subscriptionDue: restoredDue,
        wasRemitted: !!collectibleWasCollected,
      },
    });
  } catch {
    /* ignore */
  }

  db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
    'info',
    'billing',
    `Merchant ${opts.cashier.username} cancelled cash payment link #${link.id} for ${user.username}: due ${currentDue} → ${restoredDue}, status → ${restoredStatus}${reason ? ` (${reason})` : ''}`
  );

  // Rewrite MikroTik PPP comment/profile to match restored panel state (awaited, best-effort).
  scheduleRouterExpiry(updated, updated.expiration_profile).catch(() => undefined);
  const routerSync = await withTimeout(syncReversedSubscriberToRouter(updated), ROUTER_CALL_BUDGET_MS, {
    ok: false,
    error: 'Router is slow — continuing in the background',
  });
  if (!routerSync.ok) {
    db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
      'warning',
      'mikrotik',
      `Cancel payment for ${updated.username}: router sync ${routerSync.error || 'failed'}`
    );
    try {
      enqueueRouterSync(updated.router_id, updated.id, routerSync.error || 'Cancel reverse sync failed');
    } catch {
      /* ignore */
    }
  }

  let sms: { sent: boolean; detail: string } = { sent: false, detail: 'skipped' };
  try {
    const contact = String(updated.contact || user.contact || '').trim();
    if (contact) {
      const { sendPaymentCancelledSms } = await import('./notify.js');
      sms = await sendPaymentCancelledSms({ ...updated, contact }, amount);
    } else {
      sms = { sent: false, detail: 'no phone number on file' };
    }
  } catch (e: any) {
    sms = { sent: false, detail: e?.message || 'SMS failed' };
  }

  return {
    ok: true,
    paymentLinkId: link.id,
    months,
    amount,
    username: user.username,
    previousDue: currentDue,
    subscriptionDue: restoredDue,
    status: restoredStatus,
    sms,
    routerSync,
  };
}
