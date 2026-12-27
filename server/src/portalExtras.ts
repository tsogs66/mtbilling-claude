/**
 * Subscriber-portal extras: activity feed, NAP-targeted outage notices,
 * contact OTP, plan cancel, grace/reconnect, add-ons, ticket threads,
 * payment history/receipts, reminders, usage snapshot, referrals, tech visits.
 */
import { Router, type Request, type Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { db } from './db.js';
import { attachOpenBalances, fillTemplate, notifyClientChannels, subscribersOnNaps } from './notify.js';
import { notifyStaff, subscriberLabel } from './staffNotifications.js';
import { closePortalSse, publishPortalEvent } from './portalEvents.js';
import { getSubscriberUsageDetail } from './usage.js';
import {
  EXTENSION_DAYS,
  EXTENSION_MAX_USES,
  extensionsExhausted,
  extensionsUsed,
} from './extensions.js';
import { getAcsDevice, publicAcsConfig, setAcsWifiCredentials } from './genieacs.js';
import {
  currentSsid,
  ensureWifiTable,
  lastWifiChangeAt,
  recentWifiChanges,
  recordWifiChange,
  validateWifiInput,
  WIFI_MAX_CHANGES_PER_HOUR,
} from './portalWifi.js';
import {
  portalSelfOnuRebootEnabled,
  subscriberLineBlocksSelfReboot,
  subscriberPortalOpticalHealth,
} from './portalConnection.js';
import {
  rebootSubscriberOnu,
  SubscriberNetworkError,
} from './subscriberNetwork.js';

function columnExists(table: string, col: string): boolean {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    return rows.some((r) => r.name === col);
  } catch {
    return false;
  }
}

/** How far ahead of the due date the extension request opens. */
const EXTENSION_WINDOW_DAYS = 7;

function daysUntil(due?: string | null): number | null {
  if (!due) return null;
  const t = Date.parse(`${String(due).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  const today = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  return Math.round((t - today) / 86400000);
}

function addDaysIso(due: string | null | undefined, days: number): string {
  // An already-expired account extends from today, not from its stale due date,
  // otherwise "3 days" on a line that lapsed a fortnight ago grants nothing.
  const todayIso = new Date().toISOString().slice(0, 10);
  const baseIso = due && String(due).slice(0, 10) > todayIso ? String(due).slice(0, 10) : todayIso;
  const t = Date.parse(`${baseIso}T00:00:00Z`);
  return new Date(t + days * 86400000).toISOString().slice(0, 10);
}

/**
 * A line counts as lapsed when billing has cut it off. `disabled` / `suspended`
 * only count when billing did it (nonpayment_since set): an extension must not
 * switch a line back on that staff turned off for some other reason.
 */
function isLapsedForExtension(sess: any): boolean {
  const st = String(sess?.status || '').toLowerCase();
  if (st.includes('non') || st === 'expired') return true;
  if (st === 'disabled' || st === 'suspended') return !!sess?.nonpayment_since;
  return false;
}

/** Staff disabled the line for a reason other than billing — self-service must not turn it back on. */
function staffDisabledForNonBilling(sess: any): boolean {
  const st = String(sess?.status || '').toLowerCase();
  if (st !== 'disabled' && st !== 'suspended') return false;
  return !sess?.nonpayment_since;
}

/** Eligible when the line has lapsed, or the due date is within the window. */
function extensionEligibility(sess: any): {
  eligible: boolean;
  daysUntilDue: number | null;
  due: string | null;
  reasonCode: 'lapsed' | 'due-soon' | 'not-yet' | 'staff-disabled';
} {
  if (staffDisabledForNonBilling(sess)) {
    return {
      eligible: false,
      daysUntilDue: daysUntil(sess?.subscription_due),
      due: sess?.subscription_due || null,
      reasonCode: 'staff-disabled',
    };
  }
  const lapsed = isLapsedForExtension(sess);
  const d = daysUntil(sess?.subscription_due);
  const dueSoon = d != null && d <= EXTENSION_WINDOW_DAYS;
  return {
    eligible: lapsed || dueSoon,
    daysUntilDue: d,
    due: sess?.subscription_due || null,
    reasonCode: lapsed ? 'lapsed' : dueSoon ? 'due-soon' : 'not-yet',
  };
}

type ExtensionGrant =
  | { ok: true; requestId: number; grantedDays: number; previousDue: string | null; newDue: string; used: number }
  | { ok: false; reason: 'exhausted' | 'no-subscriber' };

/** Staff may grant fewer days than the policy default, never more. */
function clampExtensionDays(raw: number | null | undefined): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1) return EXTENSION_DAYS;
  return Math.min(EXTENSION_DAYS, n);
}

/**
 * The only place a due date is extended. Count check and write share one
 * transaction (better-sqlite3 is synchronous, so two requests cannot both pass
 * the check), which is what keeps the cap at EXTENSION_MAX_USES. If the
 * counter cannot be read this throws and nothing is granted.
 *
 * `days` is optional. Omit it for the automatic 3-day grant. A smaller value
 * is how staff approve a leftover request for fewer days than asked.
 */
export function grantExtension(
  userId: number,
  opts: { requestId?: number | null; reason?: string | null; note: string; days?: number | null }
): ExtensionGrant {
  return db.transaction((): ExtensionGrant => {
    const user = db.prepare('SELECT subscription_due FROM pppoe_users WHERE id = ?').get(userId) as any;
    if (!user) return { ok: false, reason: 'no-subscriber' };
    const used = extensionsUsed(userId);
    if (used >= EXTENSION_MAX_USES) return { ok: false, reason: 'exhausted' };

    const previousDue: string | null = user.subscription_due || null;
    const grantedDays = clampExtensionDays(opts.days);
    const newDue = addDaysIso(previousDue, grantedDays);
    // Clearing nonpayment_since matters: the overdue clock in notify.ts reads
    // it, so leaving it set would re-disable the line the extension just
    // restored.
    db.prepare(
      `UPDATE pppoe_users
       SET subscription_due = ?, status = 'Active', nonpayment_since = NULL, reminder_sent = NULL
       WHERE id = ?`
    ).run(newDue, userId);

    let requestId = opts.requestId ?? null;
    if (requestId != null) {
      db.prepare(
        `UPDATE portal_extension_requests
         SET status = 'accepted', review_note = ?, granted_days = ?, previous_due = ?, new_due = ?,
             reviewed_at = datetime('now')
         WHERE id = ?`
      ).run(opts.note, grantedDays, previousDue, newDue, requestId);
    } else {
      const info = db
        .prepare(
          `INSERT INTO portal_extension_requests
             (pppoe_user_id, days_requested, granted_days, previous_due, new_due, reason, status, review_note, reviewed_at)
           VALUES (?, ?, ?, ?, ?, ?, 'accepted', ?, datetime('now'))`
        )
        .run(userId, grantedDays, grantedDays, previousDue, newDue, opts.reason || null, opts.note);
      requestId = Number(info.lastInsertRowid);
    }
    return { ok: true, requestId, grantedDays, previousDue, newDue, used: used + 1 };
  })();
}

/**
 * Put the line back on its normal profile and re-arm the router-side
 * grace/disable schedule against the NEW due date. Best-effort: the DB is
 * already the source of truth, and a router that is unreachable right now gets
 * picked up by the sync queue.
 */
async function syncRouterAfterExtension(userId: number): Promise<void> {
  const updated = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(userId) as any;
  if (!updated) return;
  // Imported lazily: billing.ts already imports pushPortalActivity from this
  // module, and a static import back would make the cycle load-order
  // sensitive for no benefit.
  const billing = await import('./billing.js');
  try {
    await billing.syncUserToRouter(updated, 'restore');
    await billing.scheduleRouterExpiry(updated);
  } catch {
    try {
      billing.enqueueRouterSync(updated.router_id, userId, 'portal-extension-granted');
    } catch {
      /* best-effort */
    }
  }
}

/**
 * Every extension is spent and the subscriber still has not paid: non-payment
 * and disabled, with no further grace. Idempotent, so it is safe to call from
 * the request path and from the overdue scheduler.
 */
export async function disableAfterExtensionsExhausted(userId: number, why: string): Promise<boolean> {
  const user = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(userId) as any;
  if (!user) return false;
  const st = String(user.status || '').toLowerCase();
  if (st === 'disabled') {
    if (!user.nonpayment_since) return false;
    return true;
  }
  db.prepare(
    `UPDATE pppoe_users
     SET nonpayment_since = COALESCE(nonpayment_since, ?), status = 'disabled', online = 0
     WHERE id = ?`
  ).run(new Date().toISOString(), userId);
  const full = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(userId) as any;
  const billing = await import('./billing.js');
  try {
    const sync = await billing.syncUserToRouter(full, 'disable');
    if (sync.ok) billing.resolveRouterSync(full.router_id, userId);
    else billing.enqueueRouterSync(full.router_id, userId, sync.error || 'Disable after extensions failed');
  } catch (e: any) {
    billing.enqueueRouterSync(full.router_id, userId, e?.message || 'Disable after extensions failed');
  }
  await billing.cancelRouterExpirySchedule(full).catch(() => undefined);
  db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
    'warning',
    'billing',
    `Disabled ${user.username}: all ${EXTENSION_MAX_USES} extensions used and the balance is still unpaid (${why})`
  );
  pushPortalActivity({
    pppoeUserId: userId,
    type: 'extension_request',
    title: 'Service disabled',
    body: `All ${EXTENSION_MAX_USES} extensions were used. Pay your balance to restore your connection.`,
    entityType: 'portal_extension_request',
  });
  return true;
}

function portalUserFromToken(token: string): any | null {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT s.token, s.expires_at, u.id AS uid, u.username, u.customer_name, u.account_number,
              u.status, u.subscription_due, u.profile, u.price, u.contact, u.email, u.address,
              u.portal_must_change_password, u.portal_enabled, u.nap_id, u.nonpayment_since, u.online, u.router_id
       FROM client_portal_sessions s
       JOIN pppoe_users u ON u.id = s.pppoe_user_id
       WHERE s.token = ? AND u.portal_enabled = 1`
    )
    .get(token) as any;
  if (!row) return null;
  if (row.expires_at && Date.parse(row.expires_at) < Date.now()) {
    db.prepare('DELETE FROM client_portal_sessions WHERE token = ?').run(token);
    closePortalSse({ token });
    return null;
  }
  return row;
}

/** True when this transaction belongs to the subscriber directly, via invoice, or via pay link. */
export function subscriberOwnsTransaction(pppoeUserId: number, txId: number): boolean {
  const tx = db
    .prepare(
      `SELECT id, pppoe_user_id AS pppoeUserId, invoice_id AS invoiceId, payment_link_id AS paymentLinkId
       FROM transactions WHERE id = ?`
    )
    .get(txId) as
    | { id: number; pppoeUserId?: number | null; invoiceId?: number | null; paymentLinkId?: number | null }
    | undefined;
  if (!tx) return false;
  if (Number(tx.pppoeUserId) === Number(pppoeUserId)) return true;
  if (tx.invoiceId) {
    const inv = db.prepare('SELECT pppoe_user_id AS uid FROM invoices WHERE id = ?').get(tx.invoiceId) as
      | { uid?: number | null }
      | undefined;
    if (inv && Number(inv.uid) === Number(pppoeUserId)) return true;
  }
  if (tx.paymentLinkId) {
    const link = db
      .prepare('SELECT pppoe_user_id AS uid FROM payment_links WHERE id = ?')
      .get(tx.paymentLinkId) as { uid?: number | null } | undefined;
    if (link && Number(link.uid) === Number(pppoeUserId)) return true;
  }
  const viaInvoicePay = db
    .prepare(
      `SELECT 1 AS ok FROM invoice_payments ip
       JOIN invoices i ON i.id = ip.invoice_id
       WHERE ip.transaction_id = ? AND i.pppoe_user_id = ?
       LIMIT 1`
    )
    .get(txId, pppoeUserId) as { ok: number } | undefined;
  return !!viaInvoicePay;
}

function parseIdList(raw: unknown): number[] {
  if (Array.isArray(raw)) return raw.map(Number).filter((n) => n > 0);
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? parsed.map(Number).filter((n) => n > 0) : [];
  } catch {
    return [];
  }
}

function parseExpiry(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  const text = String(raw).trim();
  if (!text) return null;
  const t = Date.parse(text);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().slice(0, 19).replace('T', ' ');
}

function noticeVisibleToSubscriber(
  row: { napIds?: unknown; clientIds?: unknown; nap_ids?: unknown; client_ids?: unknown },
  subscriberId: number,
  napId: number | null
): boolean {
  const clientIds = parseIdList(row.clientIds ?? row.client_ids);
  if (clientIds.length) return clientIds.includes(subscriberId);
  const napIds = parseIdList(row.napIds ?? row.nap_ids);
  if (!napIds.length) return true;
  if (napId == null) return false;
  return napIds.includes(napId);
}

function requirePortal(req: Request, res: Response): any | null {
  const token = String(
    req.headers['x-portal-token'] || (req.body as any)?.token || req.query.token || ''
  );
  const sess = portalUserFromToken(token);
  if (!sess) {
    res.status(401).json({ error: 'Session expired' });
    return null;
  }
  if (Number(sess.portal_must_change_password) === 1) {
    res.status(403).json({ error: 'Password change required', mustChangePassword: true });
    return null;
  }
  return sess;
}

/** Persist an in-portal activity item for a subscriber. */
export function pushPortalActivity(opts: {
  pppoeUserId: number;
  type: string;
  title: string;
  body?: string | null;
  entityType?: string | null;
  entityId?: number | null;
  payload?: Record<string, unknown> | null;
}) {
  try {
    const info = db
      .prepare(
        `INSERT INTO portal_activity
           (pppoe_user_id, type, title, body, entity_type, entity_id, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        opts.pppoeUserId,
        opts.type,
        opts.title,
        opts.body || null,
        opts.entityType || null,
        opts.entityId ?? null,
        opts.payload ? JSON.stringify(opts.payload) : null
      );
    publishPortalEvent({
      type: 'portal_activity',
      action: 'created',
      entityType: opts.entityType || 'portal_activity',
      entityId: Number(info.lastInsertRowid),
      pppoeUserId: opts.pppoeUserId,
      status: null,
      title: opts.title,
      body: opts.body || null,
      payload: { activityType: opts.type, ...(opts.payload || {}) },
    });
  } catch (e) {
    console.warn('[portalExtras] pushPortalActivity failed', e);
  }
}

export function initPortalExtras() {
  ensureWifiTable();
  db.exec(`
    CREATE TABLE IF NOT EXISTS portal_activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pppoe_user_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT,
      entity_type TEXT,
      entity_id INTEGER,
      payload TEXT,
      read_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_portal_activity_user
      ON portal_activity(pppoe_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS portal_otp_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pppoe_user_id INTEGER NOT NULL,
      purpose TEXT NOT NULL,
      channel TEXT NOT NULL,
      target TEXT NOT NULL,
      code TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS portal_reminder_prefs (
      pppoe_user_id INTEGER PRIMARY KEY,
      due_reminder_enabled INTEGER NOT NULL DEFAULT 1,
      due_reminder_days INTEGER NOT NULL DEFAULT 3,
      sms_enabled INTEGER NOT NULL DEFAULT 1,
      email_enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS network_outage_notices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      nap_ids TEXT NOT NULL,
      client_ids TEXT,
      channels TEXT NOT NULL DEFAULT '["sms"]',
      status TEXT NOT NULL DEFAULT 'draft',
      recipient_count INTEGER DEFAULT 0,
      created_by TEXT,
      sent_at TEXT,
      expires_at TEXT,
      resolved_at TEXT,
      resolved_by TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS job_order_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_order_id INTEGER NOT NULL,
      author_role TEXT NOT NULL,
      author_name TEXT,
      body TEXT NOT NULL,
      attachment_path TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_jo_messages_job
      ON job_order_messages(job_order_id, id);

    CREATE TABLE IF NOT EXISTS portal_addon_catalog (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      price REAL NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS portal_addon_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pppoe_user_id INTEGER NOT NULL,
      addon_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      note TEXT,
      review_note TEXT,
      reviewed_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS portal_reconnect_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pppoe_user_id INTEGER NOT NULL,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      review_note TEXT,
      reviewed_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    /* Distinct from a reconnect request: a reconnect restores a cut-off line
       while the balance stands, an extension moves the due date itself. Open to
       subscribers who are already expired AND to those merely approaching the
       due date, which is why eligibility cannot reuse the reconnect rule. */
    CREATE TABLE IF NOT EXISTS portal_extension_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pppoe_user_id INTEGER NOT NULL,
      days_requested INTEGER NOT NULL DEFAULT 3,
      granted_days INTEGER,
      previous_due TEXT,
      new_due TEXT,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      review_note TEXT,
      reviewed_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS portal_referrals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      referrer_pppoe_user_id INTEGER NOT NULL,
      code TEXT UNIQUE NOT NULL,
      referred_name TEXT,
      referred_contact TEXT,
      referred_address TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      note TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  for (const [col, type] of [
    ['referral_code', 'TEXT'],
  ] as [string, string][]) {
    if (!columnExists('pppoe_users', col)) {
      try {
        db.exec(`ALTER TABLE pppoe_users ADD COLUMN ${col} ${type}`);
      } catch {
        /* ignore */
      }
    }
  }

  const defaults = [
    ['mesh-node', 'Mesh / extender', 'Extra Wi‑Fi mesh node or extender install.', 0],
    ['boost-7d', '7-day speed boost', 'Temporary higher speed profile for 7 days.', 150],
  ] as const;
  const ins = db.prepare(
    `INSERT OR IGNORE INTO portal_addon_catalog (code, name, description, price, active)
     VALUES (?, ?, ?, ?, 1)`
  );
  for (const [code, name, description, price] of defaults) {
    ins.run(code, name, description, price);
  }
  if (!columnExists('portal_otp_codes', 'failed_attempts')) {
    try {
      db.exec('ALTER TABLE portal_otp_codes ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0');
    } catch {
      /* ignore */
    }
  }
  for (const [col, type] of [
    ['client_ids', 'TEXT'],
    ['expires_at', 'TEXT'],
    ['resolved_at', 'TEXT'],
    ['resolved_by', 'TEXT'],
  ] as [string, string][]) {
    if (!columnExists('network_outage_notices', col)) {
      try {
        db.exec(`ALTER TABLE network_outage_notices ADD COLUMN ${col} ${type}`);
      } catch {
        /* ignore */
      }
    }
  }
  // Remove Static IP from the subscriber add-on request catalog.
  try {
    db.prepare(`UPDATE portal_addon_catalog SET active = 0 WHERE code = 'static-ip'`).run();
  } catch {
    /* ignore */
  }
}

function savePortalAttachment(dataUrl: string | undefined | null, prefix: string): string | null {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return null;
  const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!m) throw new Error('Invalid image format');
  const mime = m[1].toLowerCase();
  const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 6 * 1024 * 1024) throw new Error('Image must be 6MB or smaller');
  const dir = path.resolve(process.cwd(), 'data', 'portal-attachments');
  fs.mkdirSync(dir, { recursive: true });
  const file = `${prefix}-${Date.now()}.${ext}`;
  fs.writeFileSync(path.join(dir, file), buf);
  return `portal-attachments/${file}`;
}

function ensureReferralCode(uid: number): string {
  const row = db.prepare('SELECT referral_code FROM pppoe_users WHERE id = ?').get(uid) as
    | { referral_code?: string }
    | undefined;
  if (row?.referral_code) return row.referral_code;
  const code = `PR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  try {
    db.prepare('UPDATE pppoe_users SET referral_code = ? WHERE id = ?').run(code, uid);
  } catch {
    /* column may be missing on very old DBs */
  }
  return code;
}

function otpRateOk(uid: number, purpose: string): boolean {
  const recent = db
    .prepare(
      `SELECT COUNT(*) AS c FROM portal_otp_codes
       WHERE pppoe_user_id = ? AND purpose = ?
         AND datetime(created_at) > datetime('now', '-10 minutes')`
    )
    .get(uid, purpose) as { c: number };
  return Number(recent?.c || 0) < 3;
}

/** Register extra portal + staff routes onto existing routers. */
export function registerPortalExtraRoutes(publicPortalRouter: Router, ispOpsRouter: Router) {
  // Serve ticket / portal image attachments by stored relative path.
  publicPortalRouter.get('/public/portal/attachment', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const rel = String(req.query.path || '').replace(/^\/+/, '');
    if (!rel.startsWith('portal-attachments/') || rel.includes('..')) {
      return res.status(400).json({ error: 'Invalid path' });
    }
    const full = path.resolve(process.cwd(), 'data', rel);
    const root = path.resolve(process.cwd(), 'data', 'portal-attachments');
    if (!full.startsWith(root) || !fs.existsSync(full)) {
      return res.status(404).json({ error: 'Not found' });
    }
    const owned = db
      .prepare(
        `SELECT m.id
         FROM job_order_messages m
         JOIN job_orders j ON j.id = m.job_order_id
         WHERE m.attachment_path = ? AND j.pppoe_user_id = ?
         LIMIT 1`
      )
      .get(rel, sess.uid) as { id: number } | undefined;
    if (!owned) return res.status(403).json({ error: 'Forbidden' });
    res.sendFile(full);
  });

  // ── Activity feed ─────────────────────────────────────────────────────────
  publicPortalRouter.get('/public/portal/activity', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const rows = db
      .prepare(
        `SELECT id, type, title, body, entity_type AS entityType, entity_id AS entityId,
                read_at AS readAt, created_at AS createdAt, payload
         FROM portal_activity
         WHERE pppoe_user_id = ?
         ORDER BY id DESC LIMIT 40`
      )
      .all(sess.uid)
      .map((r: any) => {
        let payload = null;
        try {
          payload = r.payload ? JSON.parse(r.payload) : null;
        } catch {
          payload = null;
        }
        return { ...r, payload };
      });
    const unread = (rows as any[]).filter((r) => !r.readAt).length;
    res.json({ items: rows, unread });
  });

  publicPortalRouter.post('/public/portal/activity/read', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Boolean) : [];
    if (ids.length) {
      const stmt = db.prepare(
        `UPDATE portal_activity SET read_at = datetime('now')
         WHERE pppoe_user_id = ? AND id = ? AND read_at IS NULL`
      );
      const tx = db.transaction(() => {
        for (const id of ids) stmt.run(sess.uid, id);
      });
      tx();
    } else {
      db.prepare(
        `UPDATE portal_activity SET read_at = datetime('now')
         WHERE pppoe_user_id = ? AND read_at IS NULL`
      ).run(sess.uid);
    }
    res.json({ ok: true });
  });

  // ── Connection / usage snapshot ───────────────────────────────────────────
  publicPortalRouter.get('/public/portal/connection', async (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    try {
      // liveFast:false — the portal asks once per page load, so there is no
      // previous poll to diff against and fast mode would report 0/0 on a line
      // that is actively passing traffic.
      const detail = await getSubscriberUsageDetail(sess.username, {
        days: 7,
        hours: 6,
        liveFast: false,
      });
      const nap = sess.nap_id
        ? (db.prepare(`SELECT id, name, code, status FROM naps WHERE id = ?`).get(sess.nap_id) as any)
        : null;
      const online = Boolean(detail?.live?.online ?? sess.online);
      const optical = subscriberPortalOpticalHealth(sess.uid, { sessionOnline: online });
      res.json({
        online,
        address: detail?.live?.address || null,
        uptime: detail?.live?.uptime || null,
        downloadBps: detail?.live?.downloadBps || 0,
        uploadBps: detail?.live?.uploadBps || 0,
        nap: nap ? { id: nap.id, name: nap.name, code: nap.code || null, status: nap.status || null } : null,
        history: (detail?.history || []).slice(-7),
        optical,
        onuOnline: optical.onuOnline,
        sessionOnline: online,
        selfOnuReboot: portalSelfOnuRebootEnabled(),
        cached: true,
      });
    } catch (e: any) {
      const optical = subscriberPortalOpticalHealth(sess.uid, { sessionOnline: Boolean(sess.online) });
      res.json({
        online: Boolean(sess.online),
        address: null,
        uptime: null,
        downloadBps: 0,
        uploadBps: 0,
        nap: null,
        history: [],
        optical,
        onuOnline: optical.onuOnline,
        sessionOnline: Boolean(sess.online),
        selfOnuReboot: portalSelfOnuRebootEnabled(),
        cached: true,
        note: e?.message || 'Usage unavailable',
      });
    }
  });

  publicPortalRouter.get('/public/portal/tickets', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const open = db
      .prepare(
        `SELECT id, number, type, status, description, assigned_to AS assignedTo,
                scheduled_at AS scheduledAt, created_at AS createdAt
         FROM job_orders
         WHERE pppoe_user_id = ? AND status NOT IN ('completed','cancelled')
         ORDER BY id DESC LIMIT 20`
      )
      .all(sess.uid);
    const closed = db
      .prepare(
        `SELECT id, number, type, status, description, assigned_to AS assignedTo,
                scheduled_at AS scheduledAt, created_at AS createdAt, updated_at AS updatedAt
         FROM job_orders
         WHERE pppoe_user_id = ? AND status IN ('completed','cancelled')
         ORDER BY id DESC LIMIT 20`
      )
      .all(sess.uid);
    res.json({ open, closed });
  });

  publicPortalRouter.get('/public/portal/onu-reboot', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const enabled = portalSelfOnuRebootEnabled();
    const blocked = subscriberLineBlocksSelfReboot(sess.status);
    res.json({
      enabled,
      allowed: enabled && !blocked,
      blockedReason: !enabled
        ? 'Self-service ONU reboot is turned off.'
        : blocked
          ? 'This line is disabled, suspended, or inactive, so ONU reboot is unavailable.'
          : null,
    });
  });

  publicPortalRouter.post('/public/portal/onu-reboot', (req, res) => {
    void (async () => {
      const sess = requirePortal(req, res);
      if (!sess) return;
      if (!portalSelfOnuRebootEnabled()) {
        return res.status(403).json({ error: 'Self-service ONU reboot is turned off.', code: 'reboot-disabled' });
      }
      if (!Number(sess.uid)) {
        return res.status(403).json({ error: 'You can only reboot your own ONU.', code: 'forbidden' });
      }
      if (subscriberLineBlocksSelfReboot(sess.status)) {
        return res.status(403).json({
          error: 'This line is disabled, suspended, or inactive, so ONU reboot is unavailable.',
          code: 'line-blocked',
        });
      }
      try {
        const result = await rebootSubscriberOnu({
          subscriberId: Number(sess.uid),
          via: 'auto',
          username: sess.username || sess.customer_name || 'subscriber',
          selfService: true,
        });
        pushPortalActivity({
          pppoeUserId: sess.uid,
          type: 'onu_reboot',
          title: 'ONU reboot requested',
          body: result.message,
        });
        res.json(result);
      } catch (e: unknown) {
        if (e instanceof SubscriberNetworkError) {
          return res.status(e.status).json({
            error: e.message,
            code: e.code,
            retryAfterSec: e.retryAfterSec ?? null,
          });
        }
        res.status(502).json({ error: e instanceof Error ? e.message : 'ONU reboot failed' });
      }
    })().catch(() => {
      if (!res.headersSent) res.status(500).json({ error: 'ONU reboot failed' });
    });
  });

  // ── Reminder prefs ────────────────────────────────────────────────────────
  publicPortalRouter.get('/public/portal/reminders', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const row =
      (db
        .prepare(
          `SELECT due_reminder_enabled AS dueReminderEnabled, due_reminder_days AS dueReminderDays,
                  sms_enabled AS smsEnabled, email_enabled AS emailEnabled
           FROM portal_reminder_prefs WHERE pppoe_user_id = ?`
        )
        .get(sess.uid) as any) || {
        dueReminderEnabled: 1,
        dueReminderDays: 3,
        smsEnabled: 1,
        emailEnabled: 1,
      };
    res.json({
      prefs: {
        dueReminderEnabled: Number(row.dueReminderEnabled) === 1,
        dueReminderDays: Number(row.dueReminderDays) || 3,
        smsEnabled: Number(row.smsEnabled) === 1,
        emailEnabled: Number(row.emailEnabled) === 1,
      },
    });
  });

  publicPortalRouter.put('/public/portal/reminders', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const days = Math.max(1, Math.min(14, Number(req.body?.dueReminderDays) || 3));
    db.prepare(
      `INSERT INTO portal_reminder_prefs
         (pppoe_user_id, due_reminder_enabled, due_reminder_days, sms_enabled, email_enabled, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(pppoe_user_id) DO UPDATE SET
         due_reminder_enabled = excluded.due_reminder_enabled,
         due_reminder_days = excluded.due_reminder_days,
         sms_enabled = excluded.sms_enabled,
         email_enabled = excluded.email_enabled,
         updated_at = datetime('now')`
    ).run(
      sess.uid,
      req.body?.dueReminderEnabled === false ? 0 : 1,
      days,
      req.body?.smsEnabled === false ? 0 : 1,
      req.body?.emailEnabled === false ? 0 : 1
    );
    res.json({ ok: true });
  });

  // ── Contact OTP update ────────────────────────────────────────────────────
  publicPortalRouter.post('/public/portal/contact/request-otp', async (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const channel = String(req.body?.channel || 'sms') === 'email' ? 'email' : 'sms';
    const target = String(req.body?.target || '').trim();
    if (!target) return res.status(400).json({ error: 'Enter the new phone or email' });
    if (channel === 'sms' && target.replace(/\D/g, '').length < 10) {
      return res.status(400).json({ error: 'Enter a valid phone number' });
    }
    if (channel === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      return res.status(400).json({ error: 'Enter a valid email' });
    }
    if (!otpRateOk(sess.uid, 'contact_update')) {
      return res.status(429).json({ error: 'Too many codes requested. Try again in a few minutes.' });
    }
    const code = String(crypto.randomInt(100000, 1000000));
    const expires = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const inserted = db
      .prepare(
        `INSERT INTO portal_otp_codes (pppoe_user_id, purpose, channel, target, code, expires_at, failed_attempts)
         VALUES (?, 'contact_update', ?, ?, ?, ?, 0)`
      )
      .run(sess.uid, channel, target, code, expires);

    const client = (db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(sess.uid) || {}) as Record<
      string,
      unknown
    >;
    const msg = `Your PANORTH verification code is ${code}. Valid for 15 minutes.`;
    let results: string[] = [];
    try {
      if (channel === 'sms') {
        results = await notifyClientChannels(
          { ...client, contact: target },
          ['sms'],
          'Verification code',
          msg,
          'portal_otp'
        );
      } else {
        results = await notifyClientChannels(
          { ...client, email: target },
          ['email'],
          'Verification code',
          msg,
          'portal_otp'
        );
      }
    } catch (e: any) {
      db.prepare('DELETE FROM portal_otp_codes WHERE id = ?').run(inserted.lastInsertRowid);
      return res.status(502).json({
        error: e?.message || 'Could not send the verification code. Try again later.',
        sent: false,
      });
    }
    const delivered = results.some((r) => r === `${channel}:sent`);
    if (!delivered) {
      db.prepare('DELETE FROM portal_otp_codes WHERE id = ?').run(inserted.lastInsertRowid);
      const simulated = results.some((r) => r.endsWith(':simulated'));
      return res.status(simulated ? 503 : 502).json({
        error: simulated
          ? `${channel === 'sms' ? 'SMS' : 'Email'} is not configured on this panel. Contact your ISP to update your details.`
          : 'Could not send the verification code. Try again later.',
        sent: false,
      });
    }
    res.json({ ok: true, expiresAt: expires, sent: true });
  });

  publicPortalRouter.post('/public/portal/contact/verify', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const code = String(req.body?.code || '').trim();
    if (!code) return res.status(400).json({ error: 'Enter the verification code' });
    const row = db
      .prepare(
        `SELECT * FROM portal_otp_codes
         WHERE pppoe_user_id = ? AND purpose = 'contact_update' AND consumed_at IS NULL
         ORDER BY id DESC LIMIT 1`
      )
      .get(sess.uid) as any;
    if (!row) return res.status(400).json({ error: 'No verification pending' });
    if (Date.parse(row.expires_at) < Date.now()) {
      return res.status(400).json({ error: 'Code expired — request a new one' });
    }
    const attempts = Number(row.failed_attempts || 0);
    if (attempts >= 5) {
      db.prepare(`UPDATE portal_otp_codes SET consumed_at = datetime('now') WHERE id = ?`).run(row.id);
      return res.status(429).json({ error: 'Too many incorrect codes. Request a new one.' });
    }
    if (String(row.code) !== code) {
      const nextAttempts = attempts + 1;
      db.prepare(`UPDATE portal_otp_codes SET failed_attempts = ? WHERE id = ?`).run(nextAttempts, row.id);
      if (nextAttempts >= 5) {
        db.prepare(`UPDATE portal_otp_codes SET consumed_at = datetime('now') WHERE id = ?`).run(row.id);
        return res.status(429).json({ error: 'Too many incorrect codes. Request a new one.' });
      }
      return res.status(400).json({ error: 'Incorrect code' });
    }

    if (row.channel === 'sms') {
      db.prepare('UPDATE pppoe_users SET contact = ? WHERE id = ?').run(row.target, sess.uid);
    } else {
      db.prepare('UPDATE pppoe_users SET email = ? WHERE id = ?').run(row.target, sess.uid);
    }
    db.prepare(`UPDATE portal_otp_codes SET consumed_at = datetime('now') WHERE id = ?`).run(row.id);
    pushPortalActivity({
      pppoeUserId: sess.uid,
      type: 'contact_updated',
      title: 'Contact updated',
      body: row.channel === 'sms' ? `Phone updated to ${row.target}` : `Email updated to ${row.target}`,
    });
    res.json({
      ok: true,
      customer: {
        contact: row.channel === 'sms' ? row.target : sess.contact,
        email: row.channel === 'email' ? row.target : sess.email,
      },
    });
  });

  // ── Cancel plan change ────────────────────────────────────────────────────
  publicPortalRouter.post('/public/portal/plan-change/cancel', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const pending = db
      .prepare(
        `SELECT id, to_plan FROM plan_change_requests
         WHERE pppoe_user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`
      )
      .get(sess.uid) as any;
    if (!pending) return res.status(404).json({ error: 'No pending plan change' });
    db.prepare(
      `UPDATE plan_change_requests
       SET status = 'cancelled', review_note = 'Cancelled by subscriber', reviewed_at = datetime('now')
       WHERE id = ?`
    ).run(pending.id);
    pushPortalActivity({
      pppoeUserId: sess.uid,
      type: 'plan_change',
      title: 'Plan change cancelled',
      body: `You cancelled the request to switch to ${pending.to_plan}.`,
      entityType: 'plan_change_request',
      entityId: pending.id,
    });
    notifyStaff({
      type: 'plan_change',
      title: 'Plan change cancelled',
      body: `${subscriberLabel(sess.uid)} cancelled request → ${pending.to_plan}`,
      entityType: 'plan_change_request',
      entityId: pending.id,
      pppoeUserId: sess.uid,
      status: 'cancelled',
    });
    res.json({ ok: true });
  });

  // ── Payment history + receipt ─────────────────────────────────────────────
  publicPortalRouter.get('/public/portal/payments', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const payments = db
      .prepare(
        `SELECT ip.id, ip.amount, ip.method, ip.note, ip.created_at AS paidAt, ip.transaction_id AS transactionId,
                i.number AS invoiceNumber, i.id AS invoiceId
         FROM invoice_payments ip
         JOIN invoices i ON i.id = ip.invoice_id
         WHERE i.pppoe_user_id = ?
         ORDER BY ip.id DESC LIMIT 40`
      )
      .all(sess.uid) as any[];
    const txPayments = db
      .prepare(
        `SELECT t.id AS transactionId, t.amount, t.type, t.created_at AS paidAt, t.receipt_json AS receiptJson,
                t.or_number AS orNumber, t.method, t.channel, t.invoice_id AS invoiceId, t.reversed_at AS reversedAt
         FROM transactions t
         WHERE t.pppoe_user_id = ?
            OR t.id IN (
              SELECT ip.transaction_id FROM invoice_payments ip
              JOIN invoices i ON i.id = ip.invoice_id
              WHERE i.pppoe_user_id = ? AND ip.transaction_id IS NOT NULL
            )
            OR t.invoice_id IN (SELECT id FROM invoices WHERE pppoe_user_id = ?)
         ORDER BY t.id DESC LIMIT 40`
      )
      .all(sess.uid, sess.uid, sess.uid) as any[];
    const proofs = db
      .prepare(
        `SELECT id, amount, months, status, pay_channel AS payChannel, submitted_at AS submittedAt,
                created_at AS createdAt, reviewed_at AS reviewedAt, review_note AS reviewNote,
                external_ref AS externalRef
         FROM payment_links
         WHERE pppoe_user_id = ? AND status IN ('pending', 'submitted', 'rejected')
         ORDER BY id DESC LIMIT 20`
      )
      .all(sess.uid) as any[];

    const invoiceByTx = new Map<number, { invoiceNumber: string; invoiceId: number }>();
    for (const p of payments) {
      const txId = Number(p.transactionId);
      if (txId) invoiceByTx.set(txId, { invoiceNumber: p.invoiceNumber, invoiceId: p.invoiceId });
    }
    const seenTx = new Set<number>();
    const items: any[] = [];
    for (const t of txPayments) {
      const txId = Number(t.transactionId);
      if (!txId || seenTx.has(txId)) continue;
      seenTx.add(txId);
      const inv = invoiceByTx.get(txId);
      items.push({
        key: `tx-${txId}`,
        kind: 'payment',
        amount: t.amount,
        method: t.method || t.channel || t.type || 'payment',
        paidAt: t.paidAt,
        transactionId: txId,
        invoiceNumber: inv?.invoiceNumber || null,
        invoiceId: inv?.invoiceId || t.invoiceId || null,
        orNumber: t.orNumber || null,
        status: t.reversedAt ? 'reversed' : 'paid',
        canReceipt: !t.reversedAt,
      });
    }
    for (const p of payments) {
      const txId = Number(p.transactionId) || 0;
      if (txId && seenTx.has(txId)) continue;
      items.push({
        key: `ip-${p.id}`,
        kind: 'payment',
        amount: p.amount,
        method: p.method || 'payment',
        paidAt: p.paidAt,
        transactionId: txId || null,
        invoiceNumber: p.invoiceNumber,
        invoiceId: p.invoiceId,
        orNumber: null,
        status: 'paid',
        canReceipt: !!txId,
      });
    }
    for (const proof of proofs) {
      items.push({
        key: `proof-${proof.id}`,
        kind: 'proof',
        amount: proof.amount,
        method: proof.payChannel || 'manual',
        paidAt: proof.submittedAt || proof.createdAt,
        transactionId: null,
        invoiceNumber: null,
        status: proof.status,
        reviewNote: proof.reviewNote || null,
        rejectionReason: proof.status === 'rejected' ? proof.reviewNote || null : null,
        externalRef: proof.externalRef || null,
        canReceipt: false,
      });
    }
    items.sort((a, b) => Date.parse(b.paidAt || 0) - Date.parse(a.paidAt || 0));
    res.json({ invoicePayments: payments, transactions: txPayments, proofs, items });
  });

  publicPortalRouter.get('/public/portal/receipts/:txId', async (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const txId = Number(req.params.txId);
    if (!txId) return res.status(400).json({ error: 'Invalid receipt' });
    if (!subscriberOwnsTransaction(Number(sess.uid), txId)) {
      return res.status(404).json({ error: 'Receipt not found' });
    }
    const { getTransactionReceipt } = await import('./billing.js');
    const receipt = getTransactionReceipt(txId);
    if (!receipt) return res.status(404).json({ error: 'Receipt not found' });
    res.json({ receipt, transactionId: txId, orNumber: receipt.orNumber || null });
  });

  // ── Add-ons / promos ──────────────────────────────────────────────────────
  publicPortalRouter.get('/public/portal/addons', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const catalog = db
      .prepare(
        `SELECT id, code, name, description, price FROM portal_addon_catalog WHERE active = 1 ORDER BY price, name`
      )
      .all();
    const pending = db
      .prepare(
        `SELECT r.id, r.status, r.note, r.created_at AS createdAt, a.name, a.price
         FROM portal_addon_requests r
         JOIN portal_addon_catalog a ON a.id = r.addon_id
         WHERE r.pppoe_user_id = ? AND r.status = 'pending'
         ORDER BY r.id DESC`
      )
      .all(sess.uid);
    res.json({ catalog, pending });
  });

  publicPortalRouter.post('/public/portal/addons/request', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const addonId = Number(req.body?.addonId);
    const addon = db
      .prepare(`SELECT * FROM portal_addon_catalog WHERE id = ? AND active = 1`)
      .get(addonId) as any;
    if (!addon) return res.status(404).json({ error: 'Add-on not found' });
    const exists = db
      .prepare(
        `SELECT id FROM portal_addon_requests
         WHERE pppoe_user_id = ? AND addon_id = ? AND status = 'pending'`
      )
      .get(sess.uid, addonId);
    if (exists) return res.status(409).json({ error: 'You already requested this add-on' });
    const note = String(req.body?.note || '').trim() || null;
    const info = db
      .prepare(
        `INSERT INTO portal_addon_requests (pppoe_user_id, addon_id, status, note)
         VALUES (?, ?, 'pending', ?)`
      )
      .run(sess.uid, addonId, note);
    notifyStaff({
      type: 'ticket',
      title: 'Add-on request',
      body: `${subscriberLabel(sess.uid)} requested ${addon.name}`,
      entityType: 'portal_addon_request',
      entityId: Number(info.lastInsertRowid),
      pppoeUserId: sess.uid,
      status: 'pending',
      payload: { addon: addon.name, price: addon.price },
    });
    pushPortalActivity({
      pppoeUserId: sess.uid,
      type: 'addon_request',
      title: 'Add-on requested',
      body: `${addon.name} — pending ISP review`,
      entityType: 'portal_addon_request',
      entityId: Number(info.lastInsertRowid),
    });
    res.status(201).json({ ok: true, id: Number(info.lastInsertRowid) });
  });

  // ── Grace / reconnect ─────────────────────────────────────────────────────
  publicPortalRouter.post('/public/portal/reconnect-request', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const st = String(sess.status || '').toLowerCase();
    const eligible =
      st.includes('non') || st === 'disabled' || st === 'expired' || st === 'suspended';
    if (!eligible) {
      return res.status(400).json({ error: 'Reconnect is only for suspended / overdue accounts' });
    }
    const pending = db
      .prepare(
        `SELECT id FROM portal_reconnect_requests
         WHERE pppoe_user_id = ? AND status = 'pending'`
      )
      .get(sess.uid);
    if (pending) return res.status(409).json({ error: 'You already have a pending reconnect request' });
    const reason = String(req.body?.reason || '').trim() || null;
    const info = db
      .prepare(
        `INSERT INTO portal_reconnect_requests (pppoe_user_id, reason, status)
         VALUES (?, ?, 'pending')`
      )
      .run(sess.uid, reason);
    notifyStaff({
      type: 'ticket',
      title: 'Temporary reconnect request',
      body: `${subscriberLabel(sess.uid)} asked for temporary reconnect${reason ? `: ${reason}` : ''}`,
      entityType: 'portal_reconnect_request',
      entityId: Number(info.lastInsertRowid),
      pppoeUserId: sess.uid,
      status: 'pending',
    });
    pushPortalActivity({
      pppoeUserId: sess.uid,
      type: 'reconnect_request',
      title: 'Reconnect requested',
      body: 'Your ISP will review a temporary reconnect.',
      entityType: 'portal_reconnect_request',
      entityId: Number(info.lastInsertRowid),
    });
    res.status(201).json({ ok: true, id: Number(info.lastInsertRowid) });
  });

  publicPortalRouter.get('/public/portal/reconnect-request', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const row = db
      .prepare(
        `SELECT id, reason, status, review_note AS reviewNote, created_at AS createdAt
         FROM portal_reconnect_requests
         WHERE pppoe_user_id = ?
         ORDER BY id DESC LIMIT 1`
      )
      .get(sess.uid);
    res.json({ request: row || null });
  });

  // ── Service extension ─────────────────────────────────────────────────────
  // Automatic: a request is approved on the spot for EXTENSION_DAYS, at most
  // EXTENSION_MAX_USES times between payments. See extensions.ts for the rule.
  const extensionState = (uid: number) => {
    let used = EXTENSION_MAX_USES;
    try {
      used = extensionsUsed(uid);
    } catch {
      /* unreadable counter: report nothing left rather than offer a grant */
    }
    return {
      days: EXTENSION_DAYS,
      maxUses: EXTENSION_MAX_USES,
      used: Math.min(used, EXTENSION_MAX_USES),
      remaining: Math.max(0, EXTENSION_MAX_USES - used),
    };
  };

  publicPortalRouter.get('/public/portal/extension-request', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const el = extensionEligibility(sess);
    const state = extensionState(sess.uid);
    const row = db
      .prepare(
        `SELECT id, days_requested AS daysRequested, granted_days AS grantedDays,
                previous_due AS previousDue, new_due AS newDue, reason, status,
                review_note AS reviewNote, created_at AS createdAt
         FROM portal_extension_requests
         WHERE pppoe_user_id = ?
         ORDER BY id DESC LIMIT 1`
      )
      .get(sess.uid);
    res.json({
      request: row || null,
      ...el,
      eligible: el.eligible && state.remaining > 0,
      ...state,
    });
  });

  publicPortalRouter.post('/public/portal/extension-request', (req, res) => {
    void (async () => {
      const sess = requirePortal(req, res);
      if (!sess) return;
      const el = extensionEligibility(sess);
      const overdue = el.daysUntilDue != null && el.daysUntilDue < 0;

      let exhausted = true;
      try {
        exhausted = extensionsExhausted(sess.uid);
      } catch {
        /* unreadable counter: treated as exhausted, nothing is granted */
      }
      if (exhausted) {
        // Fail safe: a spent allowance on a line that is already past due must
        // end up disabled, even if the overdue scheduler has not run yet.
        let disabled = false;
        if (overdue || isLapsedForExtension(sess)) {
          disabled = await disableAfterExtensionsExhausted(sess.uid, 'extension requested with none left');
        }
        return res.status(409).json({
          error: disabled
            ? `All ${EXTENSION_MAX_USES} extensions have been used. Your service is disabled until the balance is paid.`
            : `All ${EXTENSION_MAX_USES} extensions have been used. Please pay your balance.`,
          ...extensionState(sess.uid),
          disabled,
        });
      }
      if (el.reasonCode === 'staff-disabled') {
        return res.status(403).json({
          error: 'This line was disabled by your ISP. Contact support to restore service.',
        });
      }
      if (!el.eligible) {
        return res.status(400).json({
          error: `Extensions open ${EXTENSION_WINDOW_DAYS} days before your due date, or any time after it has passed`,
        });
      }

      // A request left pending from the manual-review days is superseded by
      // this one; leaving it would let staff grant a second extension later.
      db.prepare(
        `UPDATE portal_extension_requests
         SET status = 'rejected', review_note = 'Replaced by an automatic extension', reviewed_at = datetime('now')
         WHERE pppoe_user_id = ? AND status = 'pending'`
      ).run(sess.uid);

      const reason = String(req.body?.reason || '').trim() || null;
      let grant: ExtensionGrant;
      try {
        grant = grantExtension(sess.uid, { reason, note: 'Approved automatically' });
      } catch (e: any) {
        return res.status(500).json({ error: 'Could not apply the extension. Nothing was changed.' });
      }
      if (!grant.ok) {
        return res.status(409).json({ error: `All ${EXTENSION_MAX_USES} extensions have been used.`, ...extensionState(sess.uid) });
      }

      const left = EXTENSION_MAX_USES - grant.used;
      notifyStaff({
        type: 'ticket',
        title: 'Service extended automatically',
        body: `${subscriberLabel(sess.uid)} got ${EXTENSION_DAYS} more days (${grant.used} of ${EXTENSION_MAX_USES} used), new due ${grant.newDue}${reason ? `: ${reason}` : ''}`,
        entityType: 'portal_extension_request',
        entityId: grant.requestId,
        pppoeUserId: sess.uid,
        status: 'accepted',
      });
      pushPortalActivity({
        pppoeUserId: sess.uid,
        type: 'extension_request',
        title: 'Extension approved',
        body: `${EXTENSION_DAYS} days added, new due date ${grant.newDue}. ${
          left > 0 ? `${left} extension${left === 1 ? '' : 's'} left.` : 'That was your last extension. Pay before the new due date to keep your service.'
        }`,
        entityType: 'portal_extension_request',
        entityId: grant.requestId,
      });
      await syncRouterAfterExtension(sess.uid).catch(() => undefined);
      res.status(201).json({
        ok: true,
        id: grant.requestId,
        grantedDays: grant.grantedDays,
        previousDue: grant.previousDue,
        newDue: grant.newDue,
        ...extensionState(sess.uid),
      });
    })().catch((e: any) => {
      if (!res.headersSent) res.status(500).json({ error: e?.message || 'Could not apply extension' });
    });
  });

  // ── Wi-Fi name and password (TR-069) ──────────────────────────────────────
  // Pushes through the same ACS path the Operations Desk uses. The credentials
  // are never stored here or logged: staff read the saved Wi-Fi password from
  // the device record on the CPE / TR-069 page.
  const wifiDeviceFor = (uid: number): string | null => {
    const row = db.prepare('SELECT acs_device_id FROM pppoe_users WHERE id = ?').get(uid) as any;
    const id = String(row?.acs_device_id || '').trim();
    return id || null;
  };

  publicPortalRouter.get('/public/portal/wifi', (req, res) => {
    void (async () => {
      const sess = requirePortal(req, res);
      if (!sess) return;
      const base = { maxPerHour: WIFI_MAX_CHANGES_PER_HOUR, lastChangedAt: lastWifiChangeAt(sess.uid) };
      let enabled = false;
      try {
        enabled = !!publicAcsConfig().enabled;
      } catch {
        /* treated as unavailable */
      }
      const deviceId = wifiDeviceFor(sess.uid);
      if (!enabled || !deviceId) {
        return res.json({ ...base, available: false, reason: !enabled ? 'acs-disabled' : 'not-linked', ssid: null });
      }
      let ssid: string | null = null;
      try {
        ssid = currentSsid(await getAcsDevice(deviceId));
      } catch {
        /* the device may be offline; changing is still possible, it just queues */
      }
      res.json({ ...base, available: true, ssid });
    })().catch(() => {
      if (!res.headersSent) res.status(500).json({ error: 'Could not load Wi-Fi settings' });
    });
  });

  publicPortalRouter.post('/public/portal/wifi', (req, res) => {
    void (async () => {
      const sess = requirePortal(req, res);
      if (!sess) return;
      const input = validateWifiInput(req.body);
      if (!input.ok) return res.status(400).json({ error: input.error });

      let enabled = false;
      try {
        enabled = !!publicAcsConfig().enabled;
      } catch {
        /* treated as unavailable */
      }
      const deviceId = wifiDeviceFor(sess.uid);
      if (!enabled || !deviceId) {
        return res.status(409).json({ error: 'Wi-Fi changes are not available for your account yet. Please contact your ISP.' });
      }
      if (recentWifiChanges(sess.uid) >= WIFI_MAX_CHANGES_PER_HOUR) {
        return res.status(429).json({ error: 'You have changed your Wi-Fi several times in the last hour. Please try again later.' });
      }

      try {
        await setAcsWifiCredentials(deviceId, { ssid: input.ssid, password: input.password });
      } catch (e: any) {
        const msg = String(e?.message || '');
        console.warn('[portal wifi] push failed for', sess.uid, msg.slice(0, 160));
        return res.status(502).json({ error: 'We could not reach your router right now. Please try again in a few minutes.' });
      }
      recordWifiChange(sess.uid, !!input.ssid, !!input.password);
      db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
        'info',
        'portal',
        `${sess.username} changed ${[input.ssid ? 'Wi-Fi name' : '', input.password ? 'Wi-Fi password' : ''].filter(Boolean).join(' and ')} from the portal`
      );
      pushPortalActivity({
        pppoeUserId: sess.uid,
        type: 'wifi_change',
        title: 'Wi-Fi updated',
        body: `${[input.ssid ? 'Name' : '', input.password ? 'Password' : ''].filter(Boolean).join(' and ')} change sent to your router.`,
      });
      res.json({ ok: true, ssid: input.ssid ?? null, passwordChanged: !!input.password });
    })().catch(() => {
      if (!res.headersSent) res.status(500).json({ error: 'Could not change Wi-Fi settings' });
    });
  });

  // ── Ticket thread ─────────────────────────────────────────────────────────
  publicPortalRouter.get('/public/portal/tickets/:id/messages', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const id = Number(req.params.id);
    const job = db.prepare('SELECT * FROM job_orders WHERE id = ?').get(id) as any;
    if (!job || Number(job.pppoe_user_id) !== Number(sess.uid)) {
      return res.status(404).json({ error: 'Ticket not found' });
    }
    const messages = db
      .prepare(
        `SELECT id, author_role AS authorRole, author_name AS authorName, body,
                attachment_path AS attachmentPath, created_at AS createdAt
         FROM job_order_messages WHERE job_order_id = ? ORDER BY id ASC`
      )
      .all(id);
    res.json({
      job: {
        id: job.id,
        number: job.number,
        type: job.type,
        status: job.status,
        description: job.description,
        scheduledAt: job.scheduled_at,
        assignedTo: job.assigned_to,
        createdAt: job.created_at,
      },
      messages,
    });
  });

  publicPortalRouter.post('/public/portal/tickets/:id/messages', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const id = Number(req.params.id);
    const job = db.prepare('SELECT * FROM job_orders WHERE id = ?').get(id) as any;
    if (!job || Number(job.pppoe_user_id) !== Number(sess.uid)) {
      return res.status(404).json({ error: 'Ticket not found' });
    }
    if (['completed', 'cancelled'].includes(String(job.status))) {
      return res.status(400).json({ error: 'This ticket is closed' });
    }
    const body = String(req.body?.body || '').trim();
    if (!body) return res.status(400).json({ error: 'Enter a message' });
    let attachment: string | null = null;
    try {
      attachment = savePortalAttachment(req.body?.attachment, `jo-${id}`);
    } catch (e: any) {
      return res.status(400).json({ error: e?.message || 'Invalid attachment' });
    }
    const info = db
      .prepare(
        `INSERT INTO job_order_messages (job_order_id, author_role, author_name, body, attachment_path)
         VALUES (?, 'subscriber', ?, ?, ?)`
      )
      .run(id, sess.customer_name || sess.username, body, attachment);
    notifyStaff({
      type: 'ticket',
      title: 'Ticket reply',
      body: `${subscriberLabel(sess.uid)} replied on ${job.number}`,
      entityType: 'job_order',
      entityId: id,
      pppoeUserId: sess.uid,
      status: job.status,
    });
    publishPortalEvent({
      type: 'ticket',
      action: 'updated',
      pppoeUserId: sess.uid,
      entityType: 'job_order',
      entityId: id,
      title: `Update on ${job.number}`,
      body: body.slice(0, 180),
    });
    res.status(201).json({
      id: Number(info.lastInsertRowid),
      authorRole: 'subscriber',
      authorName: sess.customer_name || sess.username,
      body,
      attachmentPath: attachment,
      createdAt: new Date().toISOString(),
    });
  });

  publicPortalRouter.post('/public/portal/tickets/:id/close', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const id = Number(req.params.id);
    const job = db.prepare('SELECT * FROM job_orders WHERE id = ?').get(id) as any;
    if (!job || Number(job.pppoe_user_id) !== Number(sess.uid)) {
      return res.status(404).json({ error: 'Ticket not found' });
    }
    if (['completed', 'cancelled'].includes(String(job.status))) {
      return res.json({ ok: true });
    }
    db.prepare(
      `UPDATE job_orders SET status = 'cancelled', updated_at = datetime('now'),
       notes = COALESCE(notes,'') || ' [Closed by subscriber]'
       WHERE id = ?`
    ).run(id);
    pushPortalActivity({
      pppoeUserId: sess.uid,
      type: 'ticket',
      title: 'Ticket closed',
      body: `${job.number} closed by you`,
      entityType: 'job_order',
      entityId: id,
    });
    res.json({ ok: true });
  });

  // ── Tech visit (from scheduled job orders) ────────────────────────────────
  publicPortalRouter.get('/public/portal/visits', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const visits = db
      .prepare(
        `SELECT id, number, type, status, assigned_to AS assignedTo, scheduled_at AS scheduledAt,
                description, created_at AS createdAt
         FROM job_orders
         WHERE pppoe_user_id = ?
           AND status NOT IN ('completed','cancelled')
           AND scheduled_at IS NOT NULL
         ORDER BY scheduled_at ASC LIMIT 10`
      )
      .all(sess.uid);
    res.json({ visits });
  });

  // ── Referrals ─────────────────────────────────────────────────────────────
  publicPortalRouter.get('/public/portal/referral', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const code = ensureReferralCode(sess.uid);
    const leads = db
      .prepare(
        `SELECT id, referred_name AS name, referred_contact AS contact, status, created_at AS createdAt
         FROM portal_referrals WHERE referrer_pppoe_user_id = ? ORDER BY id DESC LIMIT 20`
      )
      .all(sess.uid);
    res.json({ code, leads });
  });

  publicPortalRouter.post('/public/portal/referral', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const code = ensureReferralCode(sess.uid);
    const name = String(req.body?.name || '').trim();
    const contact = String(req.body?.contact || '').trim();
    const address = String(req.body?.address || '').trim() || null;
    if (!name || !contact) return res.status(400).json({ error: 'Name and contact are required' });
    const info = db
      .prepare(
        `INSERT INTO portal_referrals
           (referrer_pppoe_user_id, code, referred_name, referred_contact, referred_address, status)
         VALUES (?, ?, ?, ?, ?, 'pending')`
      )
      .run(sess.uid, code, name, contact, address);
    notifyStaff({
      type: 'ticket',
      title: 'Referral lead',
      body: `${subscriberLabel(sess.uid)} referred ${name} (${contact})`,
      entityType: 'portal_referral',
      entityId: Number(info.lastInsertRowid),
      pppoeUserId: sess.uid,
      status: 'pending',
      payload: { name, contact, address, code },
    });
    pushPortalActivity({
      pppoeUserId: sess.uid,
      type: 'referral',
      title: 'Referral submitted',
      body: `${name} — our team will follow up`,
      entityType: 'portal_referral',
      entityId: Number(info.lastInsertRowid),
    });
    res.status(201).json({ ok: true, id: Number(info.lastInsertRowid), code });
  });

  // ── Active outage notices for this subscriber ─────────────────────────────
  publicPortalRouter.get('/public/portal/outage-notices', (req, res) => {
    const sess = requirePortal(req, res);
    if (!sess) return;
    const napId = sess.nap_id != null ? Number(sess.nap_id) : null;
    const rows = db
      .prepare(
        `SELECT id, title, body, nap_ids AS napIds, client_ids AS clientIds,
                sent_at AS sentAt, created_at AS createdAt, expires_at AS expiresAt,
                resolved_at AS resolvedAt, status
         FROM network_outage_notices
         WHERE status = 'sent'
           AND resolved_at IS NULL
           AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))
         ORDER BY id DESC LIMIT 30`
      )
      .all() as any[];
    const client = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(sess.uid) as any;
    if (client) attachOpenBalances([client]);
    const notices = rows
      .filter((r) => noticeVisibleToSubscriber(r, Number(sess.uid), napId))
      .map((r) =>
        client
          ? { ...r, title: fillTemplate(r.title, client), body: fillTemplate(r.body, client) }
          : r
      );
    res.json({ notices, napId });
  });

  // ── Staff: NAP-targeted outage notifications ──────────────────────────────
  ispOpsRouter.get('/outage-notices', (_req, res) => {
    const rows = db
      .prepare(
        `SELECT id, title, body, nap_ids AS napIds, client_ids AS clientIds, channels, status,
                recipient_count AS recipientCount, created_by AS createdBy, sent_at AS sentAt,
                created_at AS createdAt, expires_at AS expiresAt, resolved_at AS resolvedAt,
                resolved_by AS resolvedBy
         FROM network_outage_notices ORDER BY id DESC LIMIT 50`
      )
      .all()
      .map((r: any) => {
        const napIds = parseIdList(r.napIds);
        const clientIds = parseIdList(r.clientIds);
        let channels: string[] = [];
        try {
          channels = JSON.parse(r.channels || '[]');
        } catch {
          channels = ['sms'];
        }
        const sample = subscribersOnNaps(napIds)[0];
        if (sample) attachOpenBalances([sample]);
        return {
          ...r,
          napIds,
          clientIds,
          channels,
          title: sample ? fillTemplate(String(r.title || ''), sample) : r.title,
          body: sample ? fillTemplate(String(r.body || ''), sample) : r.body,
        };
      });
    res.json({ notices: rows });
  });

  ispOpsRouter.get('/outage-notices/naps', (_req, res) => {
    const naps = db
      .prepare(
        `SELECT n.id, n.name, n.code, n.status, n.ports,
                (SELECT COUNT(*) FROM pppoe_users u WHERE u.nap_id = n.id) AS subscriberCount
         FROM naps n
         WHERE COALESCE(n.kind, 'nap') = 'nap'
         ORDER BY n.name COLLATE NOCASE`
      )
      .all();
    res.json({ naps });
  });

  ispOpsRouter.post('/outage-notices/send', async (req, res) => {
    const title = String(req.body?.title || '').trim();
    const body = String(req.body?.body || '').trim();
    const napIds: number[] = [];
    if (Array.isArray(req.body?.napIds)) {
      for (const raw of req.body.napIds as unknown[]) {
        const n = Number(raw);
        if (n > 0 && !napIds.includes(n)) napIds.push(n);
      }
    }
    const channels = Array.isArray(req.body?.channels)
      ? req.body.channels.filter((c: string) => c === 'sms' || c === 'email')
      : ['sms'];
    if (!title || !body) return res.status(400).json({ error: 'Title and message are required' });
    if (!napIds.length) {
      return res.status(400).json({ error: 'Select at least one NAP box' });
    }
    if (!channels.length) return res.status(400).json({ error: 'Select SMS and/or email' });

    const rawClientIds = req.body?.clientIds;
    const clientIds: number[] | null = Array.isArray(rawClientIds)
      ? rawClientIds.map((id: unknown) => Number(id))
      : null;
    const users = subscribersOnNaps(napIds, clientIds);
    if (Array.isArray(rawClientIds) && !users.length) {
      return res.status(400).json({ error: 'Select at least one subscriber on the chosen NAP boxes' });
    }
    attachOpenBalances(users);

    const info = db
      .prepare(
        `INSERT INTO network_outage_notices
           (title, body, nap_ids, client_ids, channels, status, recipient_count, created_by, sent_at, expires_at)
         VALUES (?, ?, ?, ?, ?, 'sent', ?, ?, datetime('now'), ?)`
      )
      .run(
        title,
        body,
        JSON.stringify(napIds),
        Array.isArray(rawClientIds) ? JSON.stringify(users.map((u) => Number(u.id))) : null,
        JSON.stringify(channels),
        users.length,
        (req as any).user?.username || (req as any).user?.email || 'staff',
        parseExpiry(req.body?.expiresAt ?? req.body?.expires_at)
      );
    const noticeId = Number(info.lastInsertRowid);

    let sent = 0;
    for (const u of users) {
      const personalTitle = fillTemplate(title, u);
      const personalBody = fillTemplate(body, u);
      pushPortalActivity({
        pppoeUserId: u.id,
        type: 'outage_notice',
        title: personalTitle,
        body: personalBody,
        entityType: 'network_outage_notice',
        entityId: noticeId,
        payload: { napIds },
      });
      try {
        const r = await notifyClientChannels(u, channels as ('sms' | 'email')[], title, body, 'outage_notice');
        if (Array.isArray(r) ? r.some((x: any) => x?.status === 'sent') : (r as any)?.status === 'sent') {
          sent += 1;
        } else if (r && typeof r === 'object') {
          // notifyClient may return per-channel results
          sent += 1;
        }
      } catch {
        /* continue */
      }
    }

    res.status(201).json({
      ok: true,
      id: noticeId,
      recipientCount: users.length,
      attempted: users.length,
      sentHint: sent,
    });
  });

  ispOpsRouter.post('/outage-notices/:id/resolve', (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM network_outage_notices WHERE id = ?').get(id) as any;
    if (!row) return res.status(404).json({ error: 'Notice not found' });
    db.prepare(
      `UPDATE network_outage_notices
       SET status = 'resolved', resolved_at = datetime('now'), resolved_by = ?
       WHERE id = ?`
    ).run((req as any).user?.username || (req as any).user?.email || 'staff', id);
    res.json({ ok: true, id, status: 'resolved' });
  });

  ispOpsRouter.put('/outage-notices/:id/expiry', (req, res) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT id FROM network_outage_notices WHERE id = ?').get(id);
    if (!row) return res.status(404).json({ error: 'Notice not found' });
    const expiresAt = parseExpiry(req.body?.expiresAt ?? req.body?.expires_at);
    if (req.body?.expiresAt !== null && req.body?.expires_at !== null && !expiresAt && (req.body?.expiresAt || req.body?.expires_at)) {
      return res.status(400).json({ error: 'Enter a valid expiry date and time' });
    }
    db.prepare(`UPDATE network_outage_notices SET expires_at = ? WHERE id = ?`).run(expiresAt, id);
    res.json({ ok: true, id, expiresAt });
  });

  // Staff ticket reply (so threads work both ways)
  ispOpsRouter.post('/job-orders/:id/messages', (req, res) => {
    const id = Number(req.params.id);
    const job = db.prepare('SELECT * FROM job_orders WHERE id = ?').get(id) as any;
    if (!job) return res.status(404).json({ error: 'Job order not found' });
    const body = String(req.body?.body || '').trim();
    if (!body) return res.status(400).json({ error: 'Enter a message' });
    let attachment: string | null = null;
    try {
      attachment = savePortalAttachment(req.body?.attachment, `jo-staff-${id}`);
    } catch (e: any) {
      return res.status(400).json({ error: e?.message || 'Invalid attachment' });
    }
    const author = (req as any).user?.username || (req as any).user?.name || 'Staff';
    const info = db
      .prepare(
        `INSERT INTO job_order_messages (job_order_id, author_role, author_name, body, attachment_path)
         VALUES (?, 'staff', ?, ?, ?)`
      )
      .run(id, author, body, attachment);
    if (job.pppoe_user_id) {
      pushPortalActivity({
        pppoeUserId: Number(job.pppoe_user_id),
        type: 'ticket',
        title: `Update on ${job.number}`,
        body: body.slice(0, 180),
        entityType: 'job_order',
        entityId: id,
      });
      publishPortalEvent({
        type: 'ticket',
        action: 'updated',
        pppoeUserId: Number(job.pppoe_user_id),
        entityType: 'job_order',
        entityId: id,
        title: `Update on ${job.number}`,
        body: body.slice(0, 180),
      });
    }
    res.status(201).json({
      id: Number(info.lastInsertRowid),
      authorRole: 'staff',
      authorName: author,
      body,
      attachmentPath: attachment,
      createdAt: new Date().toISOString(),
    });
  });

  ispOpsRouter.get('/job-orders/:id/messages', (req, res) => {
    const id = Number(req.params.id);
    const job = db.prepare('SELECT id FROM job_orders WHERE id = ?').get(id);
    if (!job) return res.status(404).json({ error: 'Job order not found' });
    const messages = db
      .prepare(
        `SELECT id, author_role AS authorRole, author_name AS authorName, body,
                attachment_path AS attachmentPath, created_at AS createdAt
         FROM job_order_messages WHERE job_order_id = ? ORDER BY id ASC`
      )
      .all(id);
    res.json({ messages });
  });

  // Staff review queues for add-ons / reconnect / referrals
  ispOpsRouter.get('/portal-requests/addons', (_req, res) => {
    res.json({
      items: db
        .prepare(
          `SELECT r.id, r.status, r.note, r.created_at AS createdAt, r.pppoe_user_id AS pppoeUserId,
                  a.name AS addonName, a.price,
                  u.customer_name AS customerName, u.account_number AS accountNumber
           FROM portal_addon_requests r
           JOIN portal_addon_catalog a ON a.id = r.addon_id
           LEFT JOIN pppoe_users u ON u.id = r.pppoe_user_id
           WHERE r.status = 'pending' ORDER BY r.id DESC LIMIT 100`
        )
        .all(),
    });
  });

  ispOpsRouter.post('/portal-requests/addons/:id/decide', (req, res) => {
    const id = Number(req.params.id);
    const accept = String(req.body?.decision || '') === 'accept';
    const row = db.prepare('SELECT * FROM portal_addon_requests WHERE id = ?').get(id) as any;
    if (!row || row.status !== 'pending') return res.status(404).json({ error: 'Request not found' });
    const reviewNote = String(req.body?.note || '').trim() || null;
    db.prepare(
      `UPDATE portal_addon_requests SET status = ?, review_note = ?, reviewed_at = datetime('now') WHERE id = ?`
    ).run(accept ? 'accepted' : 'rejected', reviewNote, id);
    const addon = db.prepare('SELECT name FROM portal_addon_catalog WHERE id = ?').get(row.addon_id) as any;
    pushPortalActivity({
      pppoeUserId: row.pppoe_user_id,
      type: 'addon_request',
      title: accept ? 'Add-on approved' : 'Add-on declined',
      body: `${addon?.name || 'Add-on'}${reviewNote ? ` — ${reviewNote}` : ''}`,
      entityType: 'portal_addon_request',
      entityId: id,
    });
    res.json({ ok: true });
  });

  ispOpsRouter.get('/portal-requests/reconnects', (_req, res) => {
    res.json({
      items: db
        .prepare(
          `SELECT r.id, r.reason, r.status, r.created_at AS createdAt, r.pppoe_user_id AS pppoeUserId,
                  u.customer_name AS customerName, u.account_number AS accountNumber, u.status AS accountStatus
           FROM portal_reconnect_requests r
           LEFT JOIN pppoe_users u ON u.id = r.pppoe_user_id
           WHERE r.status = 'pending' ORDER BY r.id DESC LIMIT 100`
        )
        .all(),
    });
  });

  ispOpsRouter.post('/portal-requests/reconnects/:id/decide', (req, res) => {
    const id = Number(req.params.id);
    const accept = String(req.body?.decision || '') === 'accept';
    const row = db.prepare('SELECT * FROM portal_reconnect_requests WHERE id = ?').get(id) as any;
    if (!row || row.status !== 'pending') return res.status(404).json({ error: 'Request not found' });
    const reviewNote = String(req.body?.note || '').trim() || null;
    db.prepare(
      `UPDATE portal_reconnect_requests SET status = ?, review_note = ?, reviewed_at = datetime('now') WHERE id = ?`
    ).run(accept ? 'accepted' : 'rejected', reviewNote, id);
    pushPortalActivity({
      pppoeUserId: row.pppoe_user_id,
      type: 'reconnect_request',
      title: accept ? 'Reconnect approved' : 'Reconnect declined',
      body: reviewNote || (accept ? 'Temporary reconnect granted — settle your balance soon.' : 'Request was not approved.'),
      entityType: 'portal_reconnect_request',
      entityId: id,
    });
    res.json({ ok: true });
  });

  ispOpsRouter.get('/portal-requests/extensions', (_req, res) => {
    res.json({
      items: db
        .prepare(
          `SELECT r.id, r.days_requested AS daysRequested, r.reason, r.status,
                  r.created_at AS createdAt, r.pppoe_user_id AS pppoeUserId,
                  u.customer_name AS customerName, u.account_number AS accountNumber,
                  u.status AS accountStatus, u.subscription_due AS subscriptionDue
           FROM portal_extension_requests r
           LEFT JOIN pppoe_users u ON u.id = r.pppoe_user_id
           WHERE r.status = 'pending' ORDER BY r.id DESC LIMIT 100`
        )
        .all(),
    });
  });

  ispOpsRouter.post('/portal-requests/extensions/:id/decide', (req, res) => {
    void (async () => {
      const id = Number(req.params.id);
      const accept = String(req.body?.decision || '') === 'accept';
      const row = db.prepare('SELECT * FROM portal_extension_requests WHERE id = ?').get(id) as any;
      if (!row || row.status !== 'pending') return res.status(404).json({ error: 'Request not found' });
      const reviewNote = String(req.body?.note || '').trim() || null;

      if (!accept) {
        db.prepare(
          `UPDATE portal_extension_requests
           SET status = 'rejected', review_note = ?, reviewed_at = datetime('now') WHERE id = ?`
        ).run(reviewNote, id);
        pushPortalActivity({
          pppoeUserId: row.pppoe_user_id,
          type: 'extension_request',
          title: 'Extension declined',
          body: reviewNote || 'Your extension request was not approved.',
          entityType: 'portal_extension_request',
          entityId: id,
        });
        return res.json({ ok: true });
      }

      // Same use-cap as the portal. Staff may grant fewer days than asked,
      // and never more than the policy (or than the subscriber requested).
      const asked = Math.max(1, Math.floor(Number(row.days_requested) || EXTENSION_DAYS));
      const cap = Math.min(asked, EXTENSION_DAYS);
      let days = cap;
      if (req.body?.days != null && req.body.days !== '') {
        const n = Math.floor(Number(req.body.days));
        if (!Number.isFinite(n) || n < 1) {
          return res.status(400).json({ error: 'Grant at least 1 day.' });
        }
        if (n > cap) {
          return res.status(400).json({
            error: `You can grant at most ${cap} day${cap === 1 ? '' : 's'} for this request.`,
          });
        }
        days = n;
      }
      let grant: ExtensionGrant;
      try {
        grant = grantExtension(row.pppoe_user_id, {
          requestId: id,
          note: reviewNote || 'Approved by staff',
          days,
        });
      } catch {
        return res.status(500).json({ error: 'Could not apply the extension. Nothing was changed.' });
      }
      if (!grant.ok) {
        if (grant.reason === 'no-subscriber') return res.status(404).json({ error: 'Subscriber not found' });
        db.prepare(
          `UPDATE portal_extension_requests
           SET status = 'rejected', review_note = ?, reviewed_at = datetime('now') WHERE id = ?`
        ).run(`All ${EXTENSION_MAX_USES} extensions already used`, id);
        return res.status(409).json({ error: `This subscriber has already used all ${EXTENSION_MAX_USES} extensions` });
      }
      const granted = grant.grantedDays;
      const previousDue = grant.previousDue;
      const newDue = grant.newDue;
      await syncRouterAfterExtension(row.pppoe_user_id).catch(() => undefined);

      pushPortalActivity({
        pppoeUserId: row.pppoe_user_id,
        type: 'extension_request',
        title: 'Extension approved',
        body: `${granted} day${granted === 1 ? '' : 's'} added — new due date ${newDue}.${reviewNote ? ` ${reviewNote}` : ''}`,
        entityType: 'portal_extension_request',
        entityId: id,
      });
      res.json({ ok: true, grantedDays: granted, previousDue, newDue });
    })().catch((e: any) => {
      res.status(500).json({ error: e?.message || 'Could not apply extension' });
    });
  });

  ispOpsRouter.get('/portal-requests/referrals', (_req, res) => {
    res.json({
      items: db
        .prepare(
          `SELECT r.id, r.code, r.referred_name AS name, r.referred_contact AS contact,
                  r.referred_address AS address, r.status, r.created_at AS createdAt,
                  u.customer_name AS referrerName, u.account_number AS referrerAccount
           FROM portal_referrals r
           LEFT JOIN pppoe_users u ON u.id = r.referrer_pppoe_user_id
           ORDER BY r.id DESC LIMIT 100`
        )
        .all(),
    });
  });

  ispOpsRouter.post('/portal-requests/referrals/:id/status', (req, res) => {
    const id = Number(req.params.id);
    const status = String(req.body?.status || '');
    if (status !== 'contacted' && status !== 'dismissed' && status !== 'pending') {
      return res.status(400).json({ error: 'Status must be pending, contacted, or dismissed.' });
    }
    const row = db.prepare('SELECT id FROM portal_referrals WHERE id = ?').get(id) as { id: number } | undefined;
    if (!row) return res.status(404).json({ error: 'Referral not found' });
    db.prepare('UPDATE portal_referrals SET status = ? WHERE id = ?').run(status, id);
    res.json({ ok: true, id, status });
  });
}
