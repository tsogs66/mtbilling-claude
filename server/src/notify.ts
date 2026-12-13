import { extensionsExhausted } from './extensions.js';
import { db } from './db.js';
import { buildBrandedEmail, buildReceiptEmailBody, parseLogoDataUrl } from './emailTemplate.js';
import { formatCurrency } from './currency.js';

export interface NotifySettings {
  reminder_enabled: number;
  days_before: number;
  email_enabled: number;
  sms_enabled: number;
  autodisable_enabled: number;
  autodisable_hours: number;
  email_from: string;
  sms_sender: string;
  smtp_host?: string | null;
  smtp_port?: number | null;
  smtp_secure?: number | null;
  smtp_user?: string | null;
  smtp_pass?: string | null;
  smtp_from?: string | null;
  sms_api_url?: string | null;
  sms_api_user?: string | null;
  sms_api_pass?: string | null;
  sms_type?: number | null;
  sms_provider?: string | null;
  /** Past-due dunning SMS. 1 = the unified scheduler may text on warn days. */
  dunning_enabled?: number | null;
  /** Comma-separated days past due on which the dunning SMS is sent (e.g. "0,3"). */
  dunning_warn_days?: string | null;
  /** Day number substituted for {disconnect} in the dunning SMS. */
  dunning_disconnect_day?: number | null;
  dunning_message?: string | null;
  /** PPP profile used during grace when the subscriber has no expiration profile. */
  non_payment_profile?: string | null;
  /** 1 after isp_settings dunning columns have been copied into this row. */
  billing_policy_migrated?: number | null;
}

/** Default dunning SMS. Matches the historical isp_settings column default. */
export const DEFAULT_DUNNING_MESSAGE =
  'Hi {name}, account {username} is {days} day(s) past due. Please pay to avoid disconnection on day {disconnect}.';

export function getSettings(): NotifySettings {
  const row = db.prepare('SELECT * FROM notify_settings WHERE id = 1').get() as NotifySettings;
  return normalizeBillingPolicy(row);
}

function normalizeBillingPolicy(row: NotifySettings): NotifySettings {
  const disconnect = Number(row?.dunning_disconnect_day);
  const profile = String(row?.non_payment_profile || '').trim();
  return {
    ...row,
    dunning_enabled: row?.dunning_enabled == null ? 1 : row.dunning_enabled ? 1 : 0,
    dunning_warn_days: row?.dunning_warn_days == null ? '0,3' : String(row.dunning_warn_days),
    dunning_disconnect_day: Number.isFinite(disconnect) && disconnect >= 0 ? Math.floor(disconnect) : 7,
    dunning_message: row?.dunning_message == null || row.dunning_message === ''
      ? DEFAULT_DUNNING_MESSAGE
      : String(row.dunning_message),
    non_payment_profile: profile && profile.toLowerCase() !== 'default' ? profile : 'non-payments',
  };
}

// Never leak stored secrets to the client; report only whether they are set.
export function getPublicSettings() {
  const s = getSettings();
  return {
    ...s,
    smtp_pass: undefined,
    sms_api_pass: undefined,
    billing_policy_migrated: undefined,
    smtp_pass_set: !!s.smtp_pass,
    sms_api_pass_set: !!s.sms_api_pass,
  };
}

const COLS = [
  'reminder_enabled', 'days_before', 'email_enabled', 'sms_enabled', 'autodisable_enabled',
  'autodisable_hours', 'email_from', 'sms_sender', 'smtp_host', 'smtp_port', 'smtp_secure',
  'smtp_user', 'smtp_pass', 'smtp_from', 'sms_api_url', 'sms_api_user', 'sms_api_pass', 'sms_type', 'sms_provider',
  'dunning_enabled', 'dunning_warn_days', 'dunning_disconnect_day', 'dunning_message', 'non_payment_profile',
];
const BOOL_COLS = new Set([
  'reminder_enabled', 'email_enabled', 'sms_enabled', 'autodisable_enabled', 'smtp_secure', 'dunning_enabled',
]);

export function updateSettings(patch: Record<string, any>) {
  const cur = getSettings() as Record<string, any>;
  for (const col of COLS) {
    if (!(col in patch)) continue;
    // Ignore blank password fields so a save doesn't wipe stored secrets.
    if ((col === 'smtp_pass' || col === 'sms_api_pass') && (patch[col] == null || patch[col] === '')) continue;
    let val = patch[col];
    if (BOOL_COLS.has(col)) val = val ? 1 : 0;
    cur[col] = val;
  }
  db.prepare(
    `UPDATE notify_settings SET
       reminder_enabled=@reminder_enabled, days_before=@days_before, email_enabled=@email_enabled,
       sms_enabled=@sms_enabled, autodisable_enabled=@autodisable_enabled, autodisable_hours=@autodisable_hours,
       email_from=@email_from, sms_sender=@sms_sender, smtp_host=@smtp_host, smtp_port=@smtp_port,
       smtp_secure=@smtp_secure, smtp_user=@smtp_user, smtp_pass=@smtp_pass, smtp_from=@smtp_from,
       sms_api_url=@sms_api_url, sms_api_user=@sms_api_user, sms_api_pass=@sms_api_pass, sms_type=@sms_type,
       sms_provider=@sms_provider,
       dunning_enabled=@dunning_enabled, dunning_warn_days=@dunning_warn_days,
       dunning_disconnect_day=@dunning_disconnect_day, dunning_message=@dunning_message,
       non_payment_profile=@non_payment_profile
     WHERE id=1`
  ).run({
    reminder_enabled: cur.reminder_enabled ? 1 : 0,
    days_before: Number(cur.days_before) || 3,
    email_enabled: cur.email_enabled ? 1 : 0,
    sms_enabled: cur.sms_enabled ? 1 : 0,
    autodisable_enabled: cur.autodisable_enabled ? 1 : 0,
    autodisable_hours: Number(cur.autodisable_hours) || 24,
    email_from: cur.email_from || 'billing@pa-north.net',
    sms_sender: cur.sms_sender || 'PA-NORTH',
    smtp_host: cur.smtp_host || null,
    smtp_port: Number(cur.smtp_port) || 587,
    smtp_secure: cur.smtp_secure ? 1 : 0,
    smtp_user: cur.smtp_user || null,
    smtp_pass: cur.smtp_pass || null,
    smtp_from: cur.smtp_from || null,
    sms_api_url: cur.sms_api_url || null,
    sms_api_user: cur.sms_api_user || null,
    sms_api_pass: cur.sms_api_pass || null,
    sms_type: Number(cur.sms_type) || 1,
    sms_provider: cur.sms_provider || 'isms',
    dunning_enabled: cur.dunning_enabled ? 1 : 0,
    dunning_warn_days: cur.dunning_warn_days == null ? '0,3' : String(cur.dunning_warn_days),
    dunning_disconnect_day: policyDisconnectDay(cur.dunning_disconnect_day),
    dunning_message: cur.dunning_message == null || cur.dunning_message === ''
      ? DEFAULT_DUNNING_MESSAGE
      : String(cur.dunning_message),
    non_payment_profile: policyProfileName(cur.non_payment_profile),
  });
  mirrorDunningOntoIspSettings();
  return getPublicSettings();
}

function policyDisconnectDay(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 7;
}

function policyProfileName(value: unknown): string {
  const name = String(value || '').trim();
  return name && name.toLowerCase() !== 'default' ? name : 'non-payments';
}

/**
 * PPP profile applied while an account is inside the grace window.
 * A subscriber-specific expiration profile wins. "default" / blank falls
 * through to the unified policy, then to the historical non-payments name.
 */
export function resolveNonPaymentProfile(...candidates: Array<string | null | undefined>): string {
  for (const raw of candidates) {
    const name = String(raw || '').trim();
    if (name && name.toLowerCase() !== 'default') return name;
  }
  return policyProfileName(getSettings().non_payment_profile);
}

function tableExists(name: string): boolean {
  return !!db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(name);
}

/**
 * Keep the legacy isp_settings dunning columns aligned with the policy row so
 * a direct SQL read of the old table still shows the live values. BIR columns
 * on that table are never written here.
 */
function mirrorDunningOntoIspSettings() {
  if (!tableExists('isp_settings')) return;
  const cols = new Set(
    (db.prepare(`PRAGMA table_info(isp_settings)`).all() as { name: string }[]).map((c) => c.name)
  );
  if (!cols.has('dunning_enabled')) return;
  const s = getSettings();
  db.prepare(
    `UPDATE isp_settings SET
       dunning_enabled = ?, dunning_warn_days = ?, dunning_disconnect_day = ?, dunning_message = ?
     WHERE id = 1`
  ).run(
    s.dunning_enabled ? 1 : 0,
    s.dunning_warn_days == null ? '0,3' : String(s.dunning_warn_days),
    policyDisconnectDay(s.dunning_disconnect_day),
    s.dunning_message || DEFAULT_DUNNING_MESSAGE
  );
}

/**
 * One-time copy of dunning settings that used to live on isp_settings into
 * notify_settings. Runs on every startup until the marker is set, then leaves
 * the unified row alone so a later edit is not overwritten by the old columns.
 * BIR / RADIUS columns on isp_settings are not read or written.
 */
export function migrateBillingPolicyFromIspSettings() {
  if (!tableExists('notify_settings')) return;
  const notifyCols = new Set(
    (db.prepare(`PRAGMA table_info(notify_settings)`).all() as { name: string }[]).map((c) => c.name)
  );
  if (!notifyCols.has('billing_policy_migrated')) return;
  const row = db.prepare('SELECT billing_policy_migrated FROM notify_settings WHERE id = 1').get() as
    | { billing_policy_migrated: number | null }
    | undefined;
  if (!row || Number(row.billing_policy_migrated)) return;

  let enabled = 1;
  let warnDays = '0,3';
  let disconnectDay = 7;
  let message = DEFAULT_DUNNING_MESSAGE;
  if (tableExists('isp_settings')) {
    const isp = db.prepare('SELECT * FROM isp_settings WHERE id = 1').get() as Record<string, unknown> | undefined;
    if (isp) {
      if (isp.dunning_enabled != null) enabled = isp.dunning_enabled ? 1 : 0;
      if (isp.dunning_warn_days != null && String(isp.dunning_warn_days) !== '') {
        warnDays = String(isp.dunning_warn_days);
      }
      if (isp.dunning_disconnect_day != null) disconnectDay = policyDisconnectDay(isp.dunning_disconnect_day);
      if (isp.dunning_message != null && String(isp.dunning_message) !== '') {
        message = String(isp.dunning_message);
      }
    }
  }

  db.prepare(
    `UPDATE notify_settings SET
       dunning_enabled = ?, dunning_warn_days = ?, dunning_disconnect_day = ?,
       dunning_message = ?, non_payment_profile = COALESCE(NULLIF(non_payment_profile, ''), 'non-payments'),
       billing_policy_migrated = 1
     WHERE id = 1`
  ).run(enabled, warnDays, disconnectDay, message);
  console.log('[billing-policy] migrated dunning settings into the unified enforcement policy');
}

async function getMailer(): Promise<any> {
  try {
    const spec = 'nodemailer';
    const m: any = await import(spec);
    return m.default || m;
  } catch {
    return null;
  }
}

/** SMS body as typed — no company-name signature footer. */
export function formatSmsMessage(message: string): string {
  return String(message ?? '').replace(/\s+$/, '');
}

// Normalize a PH mobile number to international format for the SMS gateway.
export function normalizePhone(n: string): string {
  const digits = (n || '').replace(/[^0-9]/g, '');
  if (digits.startsWith('63')) return digits;
  if (digits.startsWith('0')) return `63${digits.slice(1)}`;
  if (digits.startsWith('9') && digits.length === 10) return `63${digits}`;
  return digits;
}

/** Compare two phone numbers after PH normalization (09… / +63… / 9…). */
export function phonesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizePhone(String(a || ''));
  const nb = normalizePhone(String(b || ''));
  return !!na && !!nb && na === nb;
}

function normalizePhoneE164(n: string): string {
  const digits = normalizePhone(n);
  return digits ? `+${digits}` : '';
}

const SMSGATE_DEFAULT_URL = 'https://api.sms-gate.app/3rdparty/v1/messages';

/** Resolve SMSGate send URL — cloud default or local Android server base. */
function resolveSmsgateMessagesUrl(apiUrl?: string | null): string {
  const raw = (apiUrl || SMSGATE_DEFAULT_URL).trim().replace(/\/+$/, '');
  if (/\/message(s)?$/i.test(raw)) return raw;
  if (/^https?:\/\//i.test(raw)) return `${raw}/message`;
  return SMSGATE_DEFAULT_URL;
}

async function sendEmailSmtp(
  s: NotifySettings,
  to: string,
  subject: string,
  message: string,
  opts?: { html?: string; logo?: ReturnType<typeof parseLogoDataUrl>; logoCid?: string | null }
) {
  const mailer = await getMailer();
  if (!mailer) return { status: 'failed', detail: 'SMTP configured but nodemailer not installed' };
  try {
    const transport = mailer.createTransport({
      host: s.smtp_host,
      port: Number(s.smtp_port) || 587,
      secure: !!s.smtp_secure,
      auth: s.smtp_user ? { user: s.smtp_user, pass: s.smtp_pass || '' } : undefined,
    });

    let html = opts?.html;
    let text = message;
    let logo = opts?.logo ?? null;
    let logoCid = opts?.logoCid ?? null;

    if (!html) {
      const branded = buildBrandedEmail({ subject, plainText: message });
      html = branded.html;
      text = branded.text;
      logo = branded.logo;
      logoCid = branded.logoCid;
    }

    const attachments =
      logo && logoCid
        ? [
            {
              filename: `logo.${logo.ext}`,
              content: logo.buffer,
              contentType: logo.mime,
              cid: logoCid,
            },
          ]
        : undefined;

    await transport.sendMail({
      from: s.smtp_from || s.email_from,
      to,
      subject,
      text,
      html,
      attachments,
    });
    return { status: 'sent', detail: `sent via SMTP ${s.smtp_host}` };
  } catch (e: any) {
    return { status: 'failed', detail: `SMTP error: ${e?.message || 'send failed'}` };
  }
}

const SEMAPHORE_DEFAULT_URL = 'https://semaphore.co/api/v4/messages';

async function sendSmsSemaphore(s: NotifySettings, to: string, message: string) {
  try {
    const url = s.sms_api_url || SEMAPHORE_DEFAULT_URL;
    const params = new URLSearchParams({
      apikey: s.sms_api_pass || '',
      number: normalizePhone(to),
      message,
    });
    if (s.sms_sender) params.set('sendername', s.sms_sender);
    const r = await fetch(url, { method: 'POST', body: params });
    const text = (await r.text()).trim();
    let data: any;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!r.ok) {
      const err = data?.message || data?.error || text.slice(0, 200);
      return { status: 'failed', detail: `Semaphore: ${err || `HTTP ${r.status}`}` };
    }
    const items = Array.isArray(data) ? data : data ? [data] : [];
    if (!items.length) {
      return { status: 'failed', detail: `Semaphore: unexpected response: ${text.slice(0, 200) || 'empty'}` };
    }
    const failed = items.filter((x: any) => String(x.status || '').toLowerCase() === 'failed');
    if (failed.length) {
      return { status: 'failed', detail: `Semaphore: delivery failed for ${failed.map((x: any) => x.recipient || 'recipient').join(', ')}` };
    }
    const ids = items.map((x: any) => x.message_id).filter(Boolean).join(', ');
    const statuses = [...new Set(items.map((x: any) => x.status).filter(Boolean))].join(', ');
    return { status: 'sent', detail: `Semaphore: ${statuses || 'ok'}${ids ? ` (#${ids})` : ''}` };
  } catch (e: any) {
    return { status: 'failed', detail: `Semaphore error: ${e?.message || 'unreachable'}` };
  }
}

async function sendSmsSmsgate(s: NotifySettings, to: string, message: string) {
  if (!s.sms_api_user || !s.sms_api_pass) {
    return { status: 'failed', detail: 'SMSGate: username and password required' };
  }
  try {
    const phone = normalizePhoneE164(to);
    if (!phone) return { status: 'failed', detail: 'SMSGate: invalid phone number' };
    const url = resolveSmsgateMessagesUrl(s.sms_api_url);
    const auth = Buffer.from(`${s.sms_api_user}:${s.sms_api_pass}`).toString('base64');
    const body: Record<string, unknown> = {
      textMessage: { text: message },
      phoneNumbers: [phone],
    };
    const sim = Number(s.sms_type);
    if (sim >= 1 && sim <= 3) body.simNumber = sim;
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify(body),
    });
    const text = (await r.text()).trim();
    let data: any;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!r.ok) {
      const err = data?.message || data?.error || text.slice(0, 200);
      return { status: 'failed', detail: `SMSGate: ${err || `HTTP ${r.status}`}` };
    }
    const item = Array.isArray(data) ? data[0] : data;
    const id = item?.id || item?.messageId || item?.message_id;
    const state = item?.state || item?.status || 'queued';
    return { status: 'sent', detail: `SMSGate: ${state}${id ? ` (#${id})` : ''}` };
  } catch (e: any) {
    return { status: 'failed', detail: `SMSGate error: ${e?.message || 'unreachable'}` };
  }
}

async function sendSmsBulk(s: NotifySettings, to: string, message: string) {
  try {
    const url = new URL(s.sms_api_url as string);
    url.searchParams.set('un', s.sms_api_user || '');
    url.searchParams.set('pwd', s.sms_api_pass || '');
    url.searchParams.set('dstno', normalizePhone(to));
    url.searchParams.set('msg', message);
    url.searchParams.set('type', String(Number(s.sms_type) || 1));
    url.searchParams.set('agreedterm', 'YES');
    if (s.sms_sender) url.searchParams.set('sendid', s.sms_sender);
    const r = await fetch(url.toString(), { method: 'GET' });
    const body = (await r.text()).trim();
    // iSMS returns a numeric status code (e.g. 2000 = success) in the body.
    const ok = r.ok && /2000|success|ok/i.test(body);
    return ok ? { status: 'sent', detail: `iSMS: ${body || 'ok'}` } : { status: 'failed', detail: `iSMS: ${body || `HTTP ${r.status}`}` };
  } catch (e: any) {
    return { status: 'failed', detail: `SMS gateway error: ${e?.message || 'unreachable'}` };
  }
}

function daysUntil(due?: string | null): number | null {
  if (!due) return null;
  const raw = String(due).trim();
  const day = raw.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed)) return null;
    const dueDay = new Date(parsed).toISOString().slice(0, 10);
    const dueMs = new Date(`${dueDay}T00:00:00Z`).getTime();
    const todayMs = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`).getTime();
    return Math.round((dueMs - todayMs) / 86400000);
  }
  const dueMs = new Date(`${day}T00:00:00Z`).getTime();
  const todayMs = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`).getTime();
  return Math.round((dueMs - todayMs) / 86400000);
}

/** Hours past the end of the due date (positive = overdue). Null if no/invalid due or still on/before due day. */
export function hoursPastDue(due?: string | null, asOfMs = Date.now()): number | null {
  if (!due) return null;
  const raw = String(due).trim();
  let dueDay = raw.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDay)) {
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed)) return null;
    dueDay = new Date(parsed).toISOString().slice(0, 10);
  }
  // Account remains valid through the due date; overdue clock starts at next midnight UTC.
  const overdueFrom = new Date(`${dueDay}T00:00:00Z`).getTime() + 24 * 3600000;
  if (!Number.isFinite(overdueFrom)) return null;
  const hours = (asOfMs - overdueFrom) / 3600000;
  return hours > 0 ? hours : null;
}

/**
 * True when the subscription due date has passed (account is expired / overdue).
 * `asOf` (YYYY-MM-DD) evaluates it on that date instead of today.
 */
export function isSubscriptionExpired(due?: string | null, asOf?: string | null): boolean {
  return hoursPastDue(due, asOfMsFrom(asOf)) != null;
}

/** Midnight UTC of `asOf`, or now when it is not given. */
function asOfMsFrom(asOf?: string | null): number {
  const day = String(asOf || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return Date.now();
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : Date.now();
}

/**
 * Dashboard “Expired” accounts: past due date, or billing status already marked
 * expired / non-payment / disabled-after-nonpayment.
 */
export function isExpiredAccount(row: {
  status?: string | null;
  panelStatus?: string | null;
  subscriptionDue?: string | null;
  subscription_due?: string | null;
  nonpaymentSince?: string | null;
  nonpayment_since?: string | null;
}, asOf?: string | null): boolean {
  const panel = String(row.panelStatus ?? row.status ?? '')
    .toLowerCase()
    .replace(/\s+/g, '-');
  if (panel === 'expired' || panel === 'non-payment' || panel === 'nonpayment') return true;
  const due = row.subscriptionDue ?? row.subscription_due ?? null;
  const npSince = row.nonpaymentSince ?? row.nonpayment_since ?? null;
  if (panel === 'disabled' && (npSince || isSubscriptionExpired(due, asOf))) return true;
  return isSubscriptionExpired(due, asOf);
}

/**
 * Dashboard “Non-payment” accounts: limited / unpaid billing hold.
 * Includes explicit status, nonpayment_since (also after auto-disable), and
 * live MikroTik profile on the expire / non-payments profile.
 */
export function isNonPaymentAccount(row: {
  status?: string | null;
  panelStatus?: string | null;
  nonpaymentSince?: string | null;
  nonpayment_since?: string | null;
  mikrotikProfile?: string | null;
  expirationProfile?: string | null;
  expiration_profile?: string | null;
}): boolean {
  const panel = String(row.panelStatus ?? row.status ?? '')
    .toLowerCase()
    .replace(/\s+/g, '-');
  if (panel === 'non-payment' || panel === 'nonpayment' || panel === 'expired') return true;

  const npSince = row.nonpaymentSince ?? row.nonpayment_since ?? null;
  if (npSince) return true;

  const mt = String(row.mikrotikProfile || '').trim().toLowerCase();
  if (!mt) return false;
  if (/non[-_\s]?pay/.test(mt)) return true;
  const exp = String(row.expirationProfile ?? row.expiration_profile ?? '')
    .trim()
    .toLowerCase();
  if (exp && mt === exp && /non[-_\s]?pay/.test(exp)) return true;
  return false;
}

/** Billing-active accounts — shared by Account Status + Router Status tiles. */
export function isBillingActiveAccount(row: {
  status?: string | null;
  panelStatus?: string | null;
  nonpaymentSince?: string | null;
  nonpayment_since?: string | null;
  mikrotikProfile?: string | null;
  expirationProfile?: string | null;
  expiration_profile?: string | null;
}): boolean {
  const panel = String(row.panelStatus ?? row.status ?? '')
    .toLowerCase()
    .replace(/\s+/g, '-');
  if (panel !== 'active') return false;
  return !isNonPaymentAccount(row);
}

function statusKey(status?: string | null): string {
  return String(status || '').toLowerCase().replace(/\s+/g, '-');
}

/**
 * Deliver a single notification. Real delivery happens when a gateway webhook
 * is configured (NOTIFY_EMAIL_WEBHOOK / NOTIFY_SMS_WEBHOOK); otherwise the
 * message is recorded as simulated so the workflow is fully demonstrable
 * without external credentials.
 */
async function deliver(
  channel: 'email' | 'sms',
  recipient: string | null,
  subject: string,
  message: string,
  opts?: { html?: string; logo?: ReturnType<typeof parseLogoDataUrl>; logoCid?: string | null }
) {
  if (!recipient) return { status: 'failed', detail: `no ${channel} address on file` };
  const s = getSettings();
  const outbound = channel === 'sms' ? formatSmsMessage(message) : message;

  if (channel === 'email' && s.smtp_host) return sendEmailSmtp(s, recipient, subject, outbound, opts);
  if (channel === 'sms' && s.sms_api_pass) {
    const provider = String(s.sms_provider || 'isms').toLowerCase();
    if (provider === 'semaphore') return sendSmsSemaphore(s, recipient, outbound);
    if (provider === 'smsgate' && s.sms_api_user) return sendSmsSmsgate(s, recipient, outbound);
    if (s.sms_api_url && s.sms_api_user) return sendSmsBulk(s, recipient, outbound);
  }

  const webhook = channel === 'email' ? process.env.NOTIFY_EMAIL_WEBHOOK : process.env.NOTIFY_SMS_WEBHOOK;
  if (webhook) {
    try {
      const branded =
        channel === 'email' && !opts?.html
          ? buildBrandedEmail({ subject, plainText: outbound })
          : null;
      const r = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel,
          to: recipient,
          subject,
          message: outbound,
          html: opts?.html || branded?.html || undefined,
        }),
      });
      return r.ok ? { status: 'sent', detail: 'delivered via gateway' } : { status: 'failed', detail: `gateway HTTP ${r.status}` };
    } catch {
      return { status: 'failed', detail: 'gateway unreachable' };
    }
  }
  return { status: 'simulated', detail: `not delivered — no ${channel} gateway configured` };
}

function record(n: {
  channel: string;
  recipient: string | null;
  client_id?: number | null;
  customer_name?: string | null;
  subject?: string;
  message: string;
  type: string;
  status: string;
  detail: string;
}) {
  db.prepare(
    `INSERT INTO notifications (channel, recipient, client_id, customer_name, subject, message, type, status, detail)
     VALUES (@channel, @recipient, @client_id, @customer_name, @subject, @message, @type, @status, @detail)`
  ).run({
    channel: n.channel,
    recipient: n.recipient,
    client_id: n.client_id ?? null,
    customer_name: n.customer_name ?? null,
    subject: n.subject ?? null,
    message: n.message,
    type: n.type,
    status: n.status,
    detail: n.detail,
  });

  // System Logs (Logs page / `logs` table) — SMS send audit trail
  if (n.channel === 'sms') {
    const level = n.status === 'sent' ? 'info' : n.status === 'simulated' ? 'warning' : 'warning';
    const to = String(n.recipient || '—').trim() || '—';
    const who = n.customer_name ? ` (${n.customer_name})` : '';
    const kind = n.type ? ` [${n.type}]` : '';
    const detail = n.detail ? ` — ${n.detail}` : '';
    let preview = String(n.message || '')
      .replace(/\s+/g, ' ')
      .trim();
    // Never persist default/temp passwords in system logs
    preview = preview
      .replace(/default password:\s*\S+/gi, 'default password: [redacted]')
      .replace(/temporary (?:merchant )?portal password is:\s*\S+/gi, 'temporary password is: [redacted]')
      .replace(/password is:\s*\S+/gi, 'password is: [redacted]');
    preview = preview.slice(0, 120);
    const statusLabel =
      n.status === 'simulated' ? 'SIMULATED (not delivered)' : n.status;
    const body = preview ? ` · "${preview}${preview.length >= 120 ? '…' : ''}"` : '';
    try {
      db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
        level,
        'sms',
        `SMS ${statusLabel} → ${to}${who}${kind}${detail}${body}`
      );
    } catch {
      /* never break delivery on log failure */
    }
  }
}

interface Client {
  id: number;
  username: string;
  customer_name: string;
  email: string | null;
  contact: string | null;
  subscription_due: string | null;
  account_number?: string | null;
  profile?: string | null;
  price?: number | null;
  /** Open invoice balance, attached in bulk so fill does not query per token. */
  open_balance?: number | null;
}

/**
 * Public subscriber portal address for SMS/email templates.
 * Scheme (https://) is stripped so carriers are less likely to block the message as a link.
 */
function resolvePortalLink(): string {
  const stripScheme = (u: string) =>
    String(u || '')
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, '');
  try {
    const app = db
      .prepare(
        `SELECT portal_link, public_base_url, ngrok_url, ngrok_status,
                cf_tunnel_url, cf_tunnel_status, cf_tunnel_hostname
         FROM app_settings WHERE id = 1`
      )
      .get() as any;
    // Manual override from Subscriber Portal → Portal page settings
    const manual = stripScheme(app?.portal_link);
    if (manual) return manual;
    const cf =
      app?.cf_tunnel_status === 'running'
        ? app?.cf_tunnel_url ||
          (app?.cf_tunnel_hostname
            ? String(app.cf_tunnel_hostname).replace(/^https?:\/\//i, '')
            : '')
        : '';
    const ngrok = app?.ngrok_status === 'running' ? app?.ngrok_url : '';
    for (const raw of [app?.public_base_url, process.env.PUBLIC_BASE_URL, cf, ngrok]) {
      const host = stripScheme(String(raw || ''));
      if (host) return `${host}/portal`;
    }
  } catch {
    /* ignore */
  }
  return 'portal';
}

function lookupIspName(): string {
  try {
    const row = db.prepare('SELECT name FROM company WHERE id = 1').get() as { name?: string } | undefined;
    const name = String(row?.name || '').trim();
    return name || 'ISP';
  } catch {
    return 'ISP';
  }
}

function lookupOpenBalance(clientId: number): number {
  if (!clientId) return 0;
  try {
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(amount - amount_paid), 0) AS balance
         FROM invoices
         WHERE pppoe_user_id = ? AND status IN ('unpaid', 'partial', 'overdue')`
      )
      .get(clientId) as { balance: number } | undefined;
    return Number(row?.balance) || 0;
  } catch {
    return 0;
  }
}

/** Stamp open-invoice balances onto a batch so reminder fills stay one query. */
export function attachOpenBalances<T extends { id: number; open_balance?: number | null }>(clients: T[]) {
  if (!clients.length) return;
  try {
    const ids = clients.map((c) => Number(c.id)).filter((id) => id > 0);
    if (!ids.length) return;
    const ph = ids.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT pppoe_user_id AS id, COALESCE(SUM(amount - amount_paid), 0) AS balance
         FROM invoices
         WHERE status IN ('unpaid', 'partial', 'overdue') AND pppoe_user_id IN (${ph})
         GROUP BY pppoe_user_id`
      )
      .all(...ids) as { id: number; balance: number }[];
    const map = new Map(rows.map((r) => [Number(r.id), Number(r.balance) || 0]));
    for (const c of clients) c.open_balance = map.get(Number(c.id)) || 0;
  } catch {
    for (const c of clients) if (c.open_balance == null) c.open_balance = 0;
  }
}

/**
 * Subscribers on the given NAP boxes. When `clientIds` is an array, only those
 * accounts are returned (still limited to the chosen NAPs).
 */
export function subscribersOnNaps(napIds: number[], clientIds?: number[] | null): Client[] {
  const ids = [...new Set(napIds.map(Number).filter((n) => n > 0))];
  if (!ids.length) return [];
  const ph = ids.map(() => '?').join(',');
  let users = db.prepare(`SELECT * FROM pppoe_users WHERE nap_id IN (${ph})`).all(...ids) as Client[];
  if (Array.isArray(clientIds)) {
    const allow = new Set(clientIds.map(Number).filter((n) => n > 0));
    users = users.filter((u) => allow.has(Number(u.id)));
  }
  return users;
}

/** Monthly rate plus open invoices — the same figure the Command Center queue shows. */
function amountDue(client: Client): number {
  const open = client.open_balance != null ? Number(client.open_balance) : lookupOpenBalance(client.id);
  const price = Number(client.price) || 0;
  const balance = Number.isFinite(open) && open > 0.009 ? open : 0;
  return Math.round((balance + price) * 100) / 100;
}

function applyTokens(text: string, map: Record<string, string>): string {
  return text.replace(/\{([a-z0-9_]+)\}/gi, (full, raw) => {
    const key = String(raw).toLowerCase();
    return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : full;
  });
}

/** Token values for one subscriber. Legacy `{name}` / `{account}` aliases stay filled. */
export function templateFieldMap(client: Client, extras?: Record<string, string>): Record<string, string> {
  const name = client.customer_name || client.username || '';
  const account = client.account_number || '';
  const due = (client.subscription_due || '').slice(0, 10);
  const amount = client.price != null ? formatCurrency(Number(client.price)) : '';
  const balance = formatCurrency(amountDue(client));
  const password = extras?.password ?? extras?.default_password ?? String(client.contact || '').trim();
  const portalUrl = String(extras?.portal_url ?? extras?.portal_link ?? extras?.portal_address ?? resolvePortalLink())
    .trim()
    .replace(/^https?:\/\//i, '');
  const isp = String(extras?.isp_name ?? extras?.isp ?? lookupIspName()).trim() || 'ISP';
  const map: Record<string, string> = {
    subscriber_name: name,
    name,
    account_no: account,
    account,
    account_number: account,
    due_date: due,
    due,
    account_balance: balance,
    amount_due: balance,
    balance,
    amount,
    portal_address: portalUrl,
    portal_url: portalUrl,
    portal_link: portalUrl,
    isp_name: isp,
    isp,
    plan: client.profile || '',
    username: client.username || '',
    password,
    default_password: password,
  };
  if (extras) {
    for (const [k, v] of Object.entries(extras)) {
      if (v == null) continue;
      map[k.toLowerCase()] = String(v);
    }
    if (extras.portal_url || extras.portal_link || extras.portal_address) {
      const p = String(extras.portal_url ?? extras.portal_link ?? extras.portal_address)
        .trim()
        .replace(/^https?:\/\//i, '');
      map.portal_url = p;
      map.portal_link = p;
      map.portal_address = p;
    }
    if (extras.password || extras.default_password) {
      const pw = String(extras.password ?? extras.default_password);
      map.password = pw;
      map.default_password = pw;
    }
    if (extras.name || extras.subscriber_name) {
      const n = String(extras.subscriber_name ?? extras.name);
      map.name = n;
      map.subscriber_name = n;
    }
    if (extras.isp_name || extras.isp) {
      const n = String(extras.isp_name ?? extras.isp);
      map.isp_name = n;
      map.isp = n;
    }
  }
  return map;
}

// Personalize template tokens with the recipient's own details.
export function fillTemplate(text: string, client: Client, extras?: Record<string, string>): string {
  if (!text) return text;
  return applyTokens(text, templateFieldMap(client, extras));
}

const CLIENT_FIELDS =
  'SELECT id, username, customer_name, email, contact, subscription_due, account_number, profile, price FROM pppoe_users';

export function mergeFieldsFor(clientId?: number | null): {
  fields: Record<string, string>;
  sample: boolean;
  using: 'requested' | 'first' | 'sample';
  subscriber: { id: number; name: string; account: string } | null;
} | null {
  let client: Client | undefined;
  let using: 'requested' | 'first' | 'sample' = 'sample';
  if (clientId) {
    client = db.prepare(`${CLIENT_FIELDS} WHERE id = ?`).get(clientId) as Client | undefined;
    if (!client) return null;
    using = 'requested';
  } else {
    client = db.prepare(`${CLIENT_FIELDS} ORDER BY id LIMIT 1`).get() as Client | undefined;
    using = client ? 'first' : 'sample';
  }
  if (!client) {
    const portal = resolvePortalLink();
    const isp = lookupIspName();
    const money = formatCurrency(1500);
    return {
      sample: true,
      using: 'sample',
      subscriber: null,
      fields: {
        subscriber_name: 'Juan Dela Cruz',
        name: 'Juan Dela Cruz',
        account_no: '1001',
        account: '1001',
        account_number: '1001',
        due_date: '2026-08-15',
        due: '2026-08-15',
        account_balance: money,
        amount_due: money,
        balance: money,
        amount: money,
        portal_address: portal,
        portal_url: portal,
        portal_link: portal,
        isp_name: isp,
        isp,
        plan: 'Fiber 25',
        username: 'juan.d',
        password: '09171234567',
        default_password: '09171234567',
      },
    };
  }
  attachOpenBalances([client]);
  return {
    sample: false,
    using,
    subscriber: {
      id: client.id,
      name: client.customer_name || client.username || '',
      account: client.account_number || '',
    },
    fields: templateFieldMap(client),
  };
}

export function listNotifyAudience() {
  const naps = db
    .prepare(
      `SELECT n.id, n.name, n.code,
              (SELECT COUNT(*) FROM pppoe_users u WHERE u.nap_id = n.id) AS subscriberCount
       FROM naps n
       WHERE COALESCE(n.kind, 'nap') = 'nap'
       ORDER BY n.name COLLATE NOCASE`
    )
    .all();
  const subscribers = db
    .prepare(
      `SELECT u.id, u.username,
              COALESCE(NULLIF(u.customer_name, ''), u.username) AS customer,
              COALESCE(NULLIF(u.account_number, ''), u.username) AS account,
              u.email, u.contact, u.subscription_due AS due, u.price, u.profile AS plan,
              u.nap_id AS napId, n.name AS napName
       FROM pppoe_users u
       LEFT JOIN naps n ON n.id = u.nap_id
       ORDER BY customer COLLATE NOCASE`
    )
    .all();
  return { naps, subscribers };
}

/** Same wording as the Notifications → Successful Installation template. */
export const INSTALLATION_SUCCESS_TEMPLATE = {
  subject: 'Installation Complete',
  message:
    'Hi {name}, your internet installation is complete! Account #{account} ({plan}) is ready. Welcome aboard — enjoy your connection. For billing and support, open your subscriber portal: {portal_url}',
};

/** Same wording as the Notifications → Portal Account Activation template. */
export const PORTAL_ACTIVATION_TEMPLATE = {
  subject: 'Subscriber Portal Access',
  message:
    'Hi {name}, your subscriber portal is now active. Account number: {account}. Default password: {password} (your registered mobile number). Sign in here: {portal_url}. You can keep this password or set a new one after the first login.',
};

async function notifyClient(client: Client, channels: ('email' | 'sms')[], subject: string, message: string, type: string) {
  const subjectF = fillTemplate(subject, client);
  const messageF = fillTemplate(message, client);
  const results: string[] = [];
  for (const ch of channels) {
    const recipient = ch === 'email' ? client.email : client.contact;
    const outbound = ch === 'sms' ? formatSmsMessage(messageF) : messageF;
    const emailOpts =
      ch === 'email'
        ? (() => {
            const branded = buildBrandedEmail({ subject: subjectF, plainText: messageF });
            return { html: branded.html, logo: branded.logo, logoCid: branded.logoCid };
          })()
        : undefined;
    const r = await deliver(ch, recipient || null, subjectF, messageF, emailOpts);
    record({
      channel: ch,
      recipient: recipient || null,
      client_id: client.id,
      customer_name: client.customer_name,
      subject: subjectF,
      message: outbound,
      type,
      status: r.status,
      detail: r.detail,
    });
    results.push(`${ch}:${r.status}`);
  }
  return results;
}

/** Public wrapper used by fair-use / billing modules. */
export async function notifyClientChannels(
  client: any,
  channels: ('email' | 'sms')[],
  subject: string,
  message: string,
  type: string
) {
  return notifyClient(client as Client, channels, subject, message, type);
}

/** Send a branded HTML payment receipt email to a subscriber. */
export async function sendPaymentReceiptEmail(opts: {
  to: string;
  clientId?: number;
  customerName?: string | null;
  receipt: any;
}): Promise<{ sent: boolean; detail: string }> {
  const subject = `Payment Receipt — ${opts.receipt?.account || opts.customerName || 'Account'}`;
  const { bodyHtml, plainText } = buildReceiptEmailBody(opts.receipt);
  const branded = buildBrandedEmail({ subject, bodyHtml, plainText, isPaymentConfirmation: true });
  const r = await deliver('email', opts.to, subject, plainText, {
    html: branded.html,
    logo: branded.logo,
    logoCid: branded.logoCid,
  });
  record({
    channel: 'email',
    recipient: opts.to,
    client_id: opts.clientId ?? null,
    customer_name: opts.customerName ?? opts.receipt?.customer ?? null,
    subject,
    message: plainText,
    type: 'payment_receipt',
    status: r.status,
    detail: r.detail,
  });
  return { sent: r.status === 'sent', detail: r.detail };
}

/** Send an SMS confirming a processed payment — same wording as the "Payment Confirmation" template on the Notifications page. */
export async function sendPaymentConfirmationSms(
  client: Client,
  amountPaid: number
): Promise<{ sent: boolean; detail: string }> {
  if (!client?.contact) return { sent: false, detail: 'no phone number on file' };
  const subject = 'Payment Confirmation';
  const message = fillTemplate(
    'Hi {name}, we have received your payment of {amount} for your {plan} plan (Account #{account}). Your service is active until {due}. Thank you for your payment!',
    { ...client, price: amountPaid }
  );
  const r = await deliver('sms', client.contact, subject, message);
  record({
    channel: 'sms',
    recipient: client.contact,
    client_id: client.id,
    customer_name: client.customer_name,
    subject,
    message: formatSmsMessage(message),
    type: 'payment_confirmation',
    status: r.status,
    detail: r.detail,
  });
  return { sent: r.status === 'sent', detail: r.detail };
}

/** SMS when a merchant cancels a cash payment and reverses the subscriber due date. */
export async function sendPaymentCancelledSms(
  client: Client,
  amountPaid: number
): Promise<{ sent: boolean; detail: string }> {
  if (!client?.contact) return { sent: false, detail: 'no phone number on file' };
  const subject = 'Payment Cancelled';
  const message = fillTemplate(
    'Hi {name}, your payment of {amount} for Account #{account} ({plan}) was cancelled. Your service due date is now {due}. Please contact your merchant if you have questions.',
    { ...client, price: amountPaid }
  );
  const r = await deliver('sms', client.contact, subject, message);
  record({
    channel: 'sms',
    recipient: client.contact,
    client_id: client.id,
    customer_name: client.customer_name,
    subject,
    message: formatSmsMessage(message),
    type: 'payment_cancelled',
    status: r.status,
    detail: r.detail,
  });
  return { sent: r.status === 'sent', detail: r.detail };
}

async function sendTemplatedSms(
  client: Client,
  template: { subject: string; message: string },
  type: string,
  extras?: Record<string, string>
): Promise<{ sent: boolean; detail: string }> {
  if (!client?.contact) return { sent: false, detail: 'no phone number on file' };
  const s = getSettings();
  if (!s.sms_enabled) return { sent: false, detail: 'SMS notifications disabled' };
  const subject = fillTemplate(template.subject, client, extras);
  const message = fillTemplate(template.message, client, extras);
  const r = await deliver('sms', client.contact, subject, message);
  record({
    channel: 'sms',
    recipient: client.contact,
    client_id: client.id,
    customer_name: client.customer_name,
    subject,
    message: formatSmsMessage(message),
    type,
    status: r.status,
    detail: r.detail,
  });
  return { sent: r.status === 'sent', detail: r.detail };
}

/** Successful installation — Notifications template `successful_installation`. */
export async function sendInstallationSuccessNotice(client: any): Promise<{ sent: boolean; detail: string }> {
  return sendTemplatedSms(client as Client, INSTALLATION_SUCCESS_TEMPLATE, 'installation_success');
}

/**
 * Portal account activation — account #, default password (mobile), portal link.
 * Notifications template `portal_activation`.
 */
export async function sendPortalActivationNotice(client: any): Promise<{ sent: boolean; detail: string }> {
  const password = String(client?.contact || '').trim();
  if (!password) return { sent: false, detail: 'no phone number on file' };
  return sendTemplatedSms(client as Client, PORTAL_ACTIVATION_TEMPLATE, 'portal_activation', {
    password,
    default_password: password,
    portal_url: resolvePortalLink(),
  });
}

/** Manual broadcast/one-off send initiated from the Notifications page. */
export async function sendManual(opts: {
  channel: 'email' | 'sms' | 'both';
  target: 'all' | 'client' | 'selected';
  clientId?: number;
  clientIds?: number[];
  service?: string;
  subject?: string;
  message: string;
  /** Stored on the notifications row. Lets callers (dunning, area notices)
   *  label their sends at insert time instead of re-tagging the newest row. */
  type?: string;
}) {
  const channels: ('email' | 'sms')[] = opts.channel === 'both' ? ['email', 'sms'] : [opts.channel];
  let clients: Client[];
  if (opts.target === 'client' && opts.clientId) {
    clients = db.prepare(`${CLIENT_FIELDS} WHERE id = ?`).all(opts.clientId) as Client[];
  } else if (opts.target === 'selected' && opts.clientIds?.length) {
    const ph = opts.clientIds.map(() => '?').join(',');
    clients = db.prepare(`${CLIENT_FIELDS} WHERE id IN (${ph})`).all(...opts.clientIds) as Client[];
  } else {
    clients = db.prepare(CLIENT_FIELDS).all() as Client[];
  }
  attachOpenBalances(clients);
  let sent = 0;
  let skipped = 0;
  for (const c of clients) {
    const hasTarget = channels.some((ch) => (ch === 'email' ? c.email : c.contact));
    if (!hasTarget) {
      skipped++;
      continue;
    }
    await notifyClient(c, channels, opts.subject || 'Notice', opts.message, opts.type || 'manual');
    sent++;
  }
  return { recipients: clients.length, sent, skipped };
}

/** Whole days past the due date (0 = due today). Null when the due date is missing or still in the future. */
export function daysPastDue(due: string | null | undefined, asOfMs = Date.now()): number | null {
  if (!due) return null;
  const d = Date.parse(`${String(due).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(d)) return null;
  const days = Math.floor((asOfMs - d) / 86400000);
  return days >= 0 ? days : null;
}

function parseWarnDays(raw: string | null | undefined): number[] {
  const source = raw == null ? '0,3' : String(raw);
  return source
    .split(/[,\s]+/)
    .map((n) => n.trim())
    .filter((n) => n !== '')
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n >= 0);
}

/**
 * Past-due dunning SMS from the unified policy. Same rules the old hourly
 * ISP scheduler used: only the configured warn days, one text per subscriber
 * per day, and no send when automatic dunning is off.
 */
export async function runDunningSms(): Promise<{ sent: number }> {
  const s = getSettings();
  if (!s.dunning_enabled) return { sent: 0 };
  const warn = parseWarnDays(s.dunning_warn_days);
  if (!warn.length) return { sent: 0 };
  const users = db
    .prepare(
      `SELECT id, username, customer_name, contact, subscription_due, status
       FROM pppoe_users WHERE contact IS NOT NULL AND trim(contact) != ''`
    )
    .all() as {
    id: number;
    username: string;
    customer_name: string;
    contact: string;
    subscription_due: string;
    status: string;
  }[];
  let sent = 0;
  for (const u of users) {
    const days = daysPastDue(u.subscription_due);
    if (days == null || !warn.includes(days)) continue;
    const already = db
      .prepare(
        `SELECT id FROM notifications WHERE client_id = ? AND type = 'dunning' AND date(created_at) = date('now') LIMIT 1`
      )
      .get(u.id);
    if (already) continue;
    const message = String(s.dunning_message || DEFAULT_DUNNING_MESSAGE)
      .replaceAll('{name}', u.customer_name || u.username)
      .replaceAll('{username}', u.username)
      .replaceAll('{days}', String(days))
      .replaceAll('{disconnect}', String(policyDisconnectDay(s.dunning_disconnect_day)));
    try {
      // Label at insert time. Re-tagging "the newest notification for this
      // client" mislabelled an unrelated row whenever the SMS send inserted
      // nothing (channel disabled, no contact), which then suppressed the real
      // reminder for the rest of the day.
      const result = await sendManual({
        channel: 'sms',
        target: 'client',
        clientId: u.id,
        message,
        subject: 'Payment reminder',
        type: 'dunning',
      });
      if (result.sent > 0) sent += 1;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error(`[billing-policy] dunning SMS failed for ${u.username}: ${detail}`);
    }
  }
  return { sent };
}

export type BillingPolicyScope = 'all' | 'enforcement' | 'dunning';

function emptyEnforcementResult(): Awaited<ReturnType<typeof executeBillingEnforcement>> {
  return {
    remindersSent: 0,
    markedNonPayment: 0,
    profileSwitched: 0,
    restored: 0,
    disabled: 0,
    schedulesEnsured: 0,
    routerErrors: 0,
    expired: [],
    restoredUsers: [],
    disabledUsers: [],
  };
}

/**
 * Single billing enforcement and dunning pass.
 * `all` is the scheduler and "Run checks now".
 * `dunning` is "Send dunning SMS now" (texts only, does not disable).
 * `enforcement` is reminders + grace/disable without the past-due SMS.
 */
export async function runBillingPolicy(
  opts?: Parameters<typeof executeBillingEnforcement>[0] & { scope?: BillingPolicyScope }
): Promise<Awaited<ReturnType<typeof executeBillingEnforcement>> & { dunningSent: number }> {
  const scope = opts?.scope || 'all';
  const enforcement =
    scope === 'dunning' ? emptyEnforcementResult() : await executeBillingEnforcement(opts);
  const dunning = scope === 'enforcement' ? { sent: 0 } : await runDunningSms();
  return { ...enforcement, dunningSent: dunning.sent };
}

/** Reminder (N days before expiry) + grace/disable + dunning SMS. */
export async function runAutomations(opts?: { service?: string }) {
  const result = await runBillingPolicy({ service: opts?.service, scope: 'all' });
  return {
    remindersSent: result.remindersSent,
    marked: result.markedNonPayment,
    profileSwitched: result.profileSwitched,
    restored: result.restored,
    disabled: result.disabled,
    schedulesEnsured: result.schedulesEnsured,
    routerErrors: result.routerErrors,
    dunningSent: result.dunningSent,
  };
}

export type BillingCandidate = {
  id: number;
  username: string;
  customer: string;
  service: string;
  status: string;
  due: string | null;
  daysOverdue: number;
  hoursOverdue: number;
  hoursInNonPayment: number | null;
  profile: string;
  action: 'expire' | 'disable' | 'restore';
  /** Disabled with no grace because every extension was already used. */
  extensionsExhausted?: boolean;
};

function candidateBase(u: any, hoursOverdue: number | null): Omit<BillingCandidate, 'action'> {
  const d = daysUntil(u.subscription_due);
  const hoursInNp = u.nonpayment_since
    ? (Date.now() - Date.parse(u.nonpayment_since)) / 3600000
    : null;
  const overdue = hoursOverdue ?? 0;
  return {
    id: u.id,
    username: u.username,
    customer: u.customer_name || u.username,
    service: u.service || 'pppoe',
    status: u.status,
    due: u.subscription_due || null,
    daysOverdue: d != null && d < 0 ? Math.abs(d) : Math.floor(overdue / 24),
    hoursOverdue: Math.round(overdue * 10) / 10,
    hoursInNonPayment: hoursInNp != null && Number.isFinite(hoursInNp) ? Math.round(hoursInNp * 10) / 10 : null,
    profile: u.profile || '',
  };
}

function classifyOverdueUser(
  u: any,
  graceHours: number
): BillingCandidate | null {
  const hoursOverdue = hoursPastDue(u.subscription_due);
  if (hoursOverdue == null) return null;
  const st = statusKey(u.status);
  if (st === 'disabled') return null;

  const base = candidateBase(u, hoursOverdue);

  // Every extension is spent and the line is past due again: the extensions
  // were the grace, so go straight to non-payment + disabled. If the counter
  // cannot be read, fall through to the normal grace rules rather than cut a
  // line off on a guess.
  try {
    if (extensionsExhausted(u.id)) return { ...base, action: 'disable', extensionsExhausted: true };
  } catch {
    /* counter unavailable */
  }

  // Grace is measured from the account due date (not from when we first marked non-payment).
  if (hoursOverdue >= graceHours) {
    return { ...base, action: 'disable' };
  }

  // Within grace: switch/keep non-payment expire profile (recheck re-syncs MikroTik even if DB already marked).
  return { ...base, action: 'expire' };
}

/**
 * Due date was extended / still valid, but account is stuck on non-payment (or
 * disabled after non-payment). Recheck should restore the registered plan profile.
 */
function classifyRestoreUser(u: any): BillingCandidate | null {
  if (hoursPastDue(u.subscription_due) != null) return null;
  if (!u.subscription_due) return null;
  const st = statusKey(u.status);
  const isNp = st === 'non-payment' || st === 'nonpayment' || st === 'expired';
  const wasDisabledForNp = st === 'disabled' && !!u.nonpayment_since;
  if (!isNp && !wasDisabledForNp) return null;
  return { ...candidateBase(u, null), action: 'restore' };
}

/** Preview overdue / past-grace / restore-eligible accounts without mutating. */
export function previewBillingEnforcement(opts?: { service?: string }): {
  toExpire: BillingCandidate[];
  toDisable: BillingCandidate[];
  toRestore: BillingCandidate[];
  graceHours: number;
  autodisableEnabled: boolean;
} {
  const s = getSettings();
  const graceHours = Math.max(1, Number(s.autodisable_hours) || 24);
  const service = opts?.service ? String(opts.service).toLowerCase() : null;
  const all = (
    service
      ? db.prepare(`SELECT * FROM pppoe_users WHERE lower(coalesce(service, 'pppoe')) = ?`).all(service)
      : db.prepare(`SELECT * FROM pppoe_users`).all()
  ) as any[];

  const toExpire: BillingCandidate[] = [];
  const toDisable: BillingCandidate[] = [];
  const toRestore: BillingCandidate[] = [];

  for (const u of all) {
    const restore = classifyRestoreUser(u);
    if (restore) {
      toRestore.push(restore);
      continue;
    }
    const c = classifyOverdueUser(u, graceHours);
    if (!c) continue;
    if (c.action === 'disable') toDisable.push(c);
    else toExpire.push(c);
  }

  return {
    toExpire,
    toDisable,
    toRestore,
    graceHours,
    autodisableEnabled: !!s.autodisable_enabled,
  };
}

/** Execute expiry + auto-disable protocols (same rules as the scheduler). */
export async function executeBillingEnforcement(opts?: {
  service?: string;
  /** Manual recheck: disable past-grace even if autodisable_enabled is off */
  forceDisable?: boolean;
  /**
   * When false, skip MikroTik schedule refresh for healthy active accounts.
   * Manual HTTP recheck must stay under Cloudflare's ~100s limit — schedule
   * ensure for every subscriber is the common cause of 524 timeouts.
   * Default true (background scheduler / full runs).
   */
  ensureSchedules?: boolean;
  /**
   * When false (PPPoE Recheck expiry), skip pre-due expiry reminders so a mass
   * recheck does not fan out reminder SMS/email.
   * Non-payment (grace) profile switches never notify subscribers.
   * Disable-after-grace always notifies when email/SMS are enabled (including
   * when recheck is what disables the account).
   * Default true (background automations).
   */
  sendNotices?: boolean;
  /** Cap concurrent MikroTik syncs (expire/restore/disable). */
  routerConcurrency?: number;
  /**
   * Progress ticks for long runs. Called once per completed account so a
   * background job can report "12 of 30" instead of leaving the caller staring
   * at a spinner with no idea whether anything is happening.
   */
  onProgress?: (done: number, total: number, label: string) => void;
}): Promise<{
  remindersSent: number;
  markedNonPayment: number;
  profileSwitched: number;
  restored: number;
  disabled: number;
  schedulesEnsured: number;
  routerErrors: number;
  expired: BillingCandidate[];
  restoredUsers: BillingCandidate[];
  disabledUsers: BillingCandidate[];
}> {
  const s = getSettings();
  const now = Date.now();
  const forceDisable = !!opts?.forceDisable;
  const ensureSchedules = opts?.ensureSchedules !== false;
  /** Controls expiry reminders only. */
  const sendReminders = opts?.sendNotices !== false;
  const routerConcurrency = Math.max(1, Math.min(8, Number(opts?.routerConcurrency) || 3));
  const graceHours = Math.max(1, Number(s.autodisable_hours) || 24);
  const summary = {
    remindersSent: 0,
    markedNonPayment: 0,
    profileSwitched: 0,
    restored: 0,
    disabled: 0,
    schedulesEnsured: 0,
    routerErrors: 0,
    expired: [] as BillingCandidate[],
    restoredUsers: [] as BillingCandidate[],
    disabledUsers: [] as BillingCandidate[],
  };

  const {
    resolvePublicBaseUrl,
    ensureFreshPayLink,
    syncUserToRouter,
    enqueueRouterSync,
    resolveRouterSync,
    scheduleRouterExpiry,
    cancelRouterExpirySchedule,
    withTimeout,
  } = await import('./billing.js');
  const { baseUrl } = resolvePublicBaseUrl();
  const service = opts?.service ? String(opts.service).toLowerCase() : null;
  /** Bound each MikroTik sync so one stuck board cannot hang HTTP recheck past Cloudflare. */
  const syncBudgetMs = ensureSchedules ? 45_000 : 12_000;

  const all = (
    service
      ? db.prepare(`SELECT * FROM pppoe_users WHERE lower(coalesce(service, 'pppoe')) = ?`).all(service)
      : db.prepare(`SELECT * FROM pppoe_users`).all()
  ) as (Client & {
    status: string;
    profile: string;
    password?: string;
    expiration_profile?: string;
    router_id?: number;
    nonpayment_since: string | null;
    reminder_sent: string | null;
    address?: string;
    nap_id?: number;
    plc_port?: string;
    lat?: number;
    lng?: number;
    service?: string;
  })[];

  async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
      while (true) {
        const i = next++;
        if (i >= items.length) return;
        out[i] = await fn(items[i]);
      }
    });
    await Promise.all(workers);
    return out;
  }

  // ---- Phase 1: overdue expire / disable + restore (must finish for HTTP recheck) ----
  type ActionJob =
    | { kind: 'restore'; u: (typeof all)[0]; restore: BillingCandidate }
    | { kind: 'expire'; u: (typeof all)[0]; classified: BillingCandidate }
    | { kind: 'disable'; u: (typeof all)[0]; classified: BillingCandidate };

  const actionJobs: ActionJob[] = [];
  const scheduleCandidates: (typeof all)[0][] = [];

  for (const u of all) {
    const d = daysUntil(u.subscription_due);
    if (d == null) continue;
    const st = statusKey(u.status);

    // Expiry reminder + pay link (honor per-subscriber portal reminder prefs when present)
    let portalPrefs: {
      due_reminder_enabled: number;
      due_reminder_days: number;
      sms_enabled: number;
      email_enabled: number;
    } | null = null;
    try {
      portalPrefs = db
        .prepare(
          `SELECT due_reminder_enabled, due_reminder_days, sms_enabled, email_enabled
           FROM portal_reminder_prefs WHERE pppoe_user_id = ?`
        )
        .get(u.id) as any;
    } catch {
      portalPrefs = null;
    }
    const reminderDays = portalPrefs
      ? Math.max(1, Number(portalPrefs.due_reminder_days) || s.days_before)
      : s.days_before;
    const reminderAllowed =
      sendReminders &&
      s.reminder_enabled &&
      (!portalPrefs || Number(portalPrefs.due_reminder_enabled) === 1) &&
      st === 'active' &&
      d >= 0 &&
      d <= reminderDays &&
      u.reminder_sent !== u.subscription_due;

    if (reminderAllowed) {
      const channels: ('email' | 'sms')[] = [];
      if (s.email_enabled && (!portalPrefs || Number(portalPrefs.email_enabled) === 1)) channels.push('email');
      if (s.sms_enabled && (!portalPrefs || Number(portalPrefs.sms_enabled) === 1)) channels.push('sms');
      if (channels.length) {
        let payUrl = '';
        try {
          const link = ensureFreshPayLink(u.id, baseUrl || undefined);
          payUrl = link.url.startsWith('http') ? link.url : baseUrl ? `${baseUrl.replace(/\/$/, '')}${link.path}` : link.path;
        } catch {
          /* optional */
        }
        const subject = 'Your internet plan is about to expire';
        const msg = `Hi ${u.customer_name || u.username}, your ${u.profile} plan expires on ${u.subscription_due} (in ${d} day${d === 1 ? '' : 's'}). Please settle your payment to avoid disconnection.${payUrl ? ` Pay online: ${payUrl}` : ''}`;
        await notifyClient(u, channels, subject, msg, 'expiry_reminder');
        db.prepare('UPDATE pppoe_users SET reminder_sent = ? WHERE id = ?').run(u.subscription_due, u.id);
        summary.remindersSent++;
      }
    }

    const restore = classifyRestoreUser(u);
    if (restore) {
      actionJobs.push({ kind: 'restore', u, restore });
      continue;
    }

    const classified = classifyOverdueUser(u, graceHours);
    if (!classified) {
      if (st === 'active' && u.subscription_due) scheduleCandidates.push(u);
      continue;
    }
    if (classified.action === 'expire') {
      actionJobs.push({ kind: 'expire', u, classified });
      continue;
    }
    if (classified.action === 'disable' && (s.autodisable_enabled || forceDisable || classified.extensionsExhausted)) {
      actionJobs.push({ kind: 'disable', u, classified });
    }
  }

  let progressDone = 0;
  const totalJobs = actionJobs.length;
  const tick = (label: string) => {
    progressDone++;
    try {
      opts?.onProgress?.(progressDone, totalJobs, label);
    } catch {
      /* progress reporting must never break enforcement */
    }
  };

  await mapPool(actionJobs, routerConcurrency, async (job) => {
    try {
      await runActionJob(job);
    } finally {
      tick(job.u.username);
    }
  });

  async function runActionJob(job: ActionJob) {
    if (job.kind === 'restore') {
      const { u, restore } = job;
      db.prepare(
        "UPDATE pppoe_users SET status = 'Active', online = 1, nonpayment_since = NULL WHERE id = ?"
      ).run(u.id);
      const full = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(u.id) as any;
      const sync = await withTimeout(syncUserToRouter(full, 'restore'), syncBudgetMs, {
        ok: false,
        error: 'Router timed out during restore',
      });
      if (sync.ok) {
        summary.profileSwitched++;
        resolveRouterSync(full.router_id, full.id);
      } else {
        summary.routerErrors++;
        enqueueRouterSync(full.router_id, full.id, sync.error || 'Restore after extended due failed');
      }
      if (ensureSchedules) {
        await scheduleRouterExpiry(full, full.expiration_profile).catch(() => undefined);
        summary.schedulesEnsured++;
      } else {
        void scheduleRouterExpiry(full, full.expiration_profile).catch(() => undefined);
      }
      summary.restored++;
      summary.restoredUsers.push({ ...restore, status: 'Active', action: 'restore' });
      db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
        'info',
        'billing',
        `Restored ${u.username} to plan profile — due ${u.subscription_due} is not overdue${sync.ok ? ' (MikroTik synced)' : ` (router: ${sync.error})`}`
      );
      return;
    }

    if (job.kind === 'expire') {
      const { u, classified } = job;
      if (!u.nonpayment_since) {
        db.prepare("UPDATE pppoe_users SET nonpayment_since = ?, status = 'non-payment' WHERE id = ?").run(
          new Date(now).toISOString(),
          u.id
        );
      } else {
        db.prepare("UPDATE pppoe_users SET status = 'non-payment' WHERE id = ?").run(u.id);
      }
      summary.markedNonPayment++;
      const full = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(u.id) as any;
      const sync = await withTimeout(syncUserToRouter(full, 'expire'), syncBudgetMs, {
        ok: false,
        error: 'Router timed out during expire',
      });
      if (sync.ok) {
        summary.profileSwitched++;
        resolveRouterSync(full.router_id, full.id);
      } else {
        summary.routerErrors++;
        enqueueRouterSync(full.router_id, full.id, sync.error || 'Non-payment expire failed');
      }

      // Background scheduler refresh must not block HTTP recheck (Cloudflare ~100s).
      if (ensureSchedules) {
        await scheduleRouterExpiry(full, full.expiration_profile).catch(() => undefined);
        summary.schedulesEnsured++;
      } else {
        void scheduleRouterExpiry(full, full.expiration_profile).catch(() => undefined);
      }

      summary.expired.push({ ...classified, status: 'non-payment', action: 'expire' });

      // No subscriber SMS/email on grace / non-payment profile switch (recheck or
      // scheduler). Notices are only: (1) expiry reminder from Notification
      // settings days-before, and (2) disable after the grace period below.
      return;
    }

    if (job.kind === 'disable') {
      const { u, classified } = job;
      if (!u.nonpayment_since) {
        db.prepare('UPDATE pppoe_users SET nonpayment_since = ? WHERE id = ?').run(new Date(now).toISOString(), u.id);
      }
      db.prepare("UPDATE pppoe_users SET status = 'disabled', online = 0 WHERE id = ?").run(u.id);
      const full = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(u.id) as any;
      const sync = await withTimeout(syncUserToRouter(full, 'disable'), syncBudgetMs, {
        ok: false,
        error: 'Router timed out during disable',
      });
      if (sync.ok) {
        resolveRouterSync(full.router_id, full.id);
      } else {
        summary.routerErrors++;
        enqueueRouterSync(full.router_id, full.id, sync.error || 'Disable failed');
      }
      if (ensureSchedules) {
        await cancelRouterExpirySchedule(full).catch(() => undefined);
      } else {
        void cancelRouterExpirySchedule(full).catch(() => undefined);
      }

      summary.disabled++;
      summary.disabledUsers.push({
        ...classified,
        status: 'disabled',
        action: 'disable',
        hoursInNonPayment: classified.hoursOverdue,
      });

      // Notify when disabled after grace (recheck or scheduler). No notice for
      // the earlier non-payment profile switch during grace.
      {
        const channels: ('email' | 'sms')[] = [];
        if (s.email_enabled) channels.push('email');
        if (s.sms_enabled) channels.push('sms');
        let payUrl = '';
        try {
          const link = ensureFreshPayLink(u.id, baseUrl || undefined);
          payUrl = link.url.startsWith('http') ? link.url : baseUrl ? `${baseUrl.replace(/\/$/, '')}${link.path}` : link.path;
        } catch {
          /* optional */
        }
        const msg = `Hi ${u.customer_name || u.username}, your service has been disabled — ${classified.extensionsExhausted ? 'all your extensions were used and the subscription is still unpaid' : `subscription overdue past the ${graceHours}h grace period`} (due ${u.subscription_due}). Settle your balance to restore your connection.${payUrl ? ` Pay: ${payUrl}` : ''}`;
        if (channels.length) await notifyClient(u, channels, 'Service disabled — payment overdue', msg, 'auto_disable');
      }
      db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
        'warning',
        'billing',
        `Disabled ${u.username} — ${classified.hoursOverdue}h past due (${classified.extensionsExhausted ? 'all extensions used, no grace' : `grace ${graceHours}h`})${sync.ok ? ' (MikroTik synced)' : ` (router: ${sync.error})`}`
      );
    }
  }

  // ---- Phase 2: optional schedule refresh for healthy actives (skip on manual HTTP recheck) ----
  if (ensureSchedules && scheduleCandidates.length) {
    await mapPool(scheduleCandidates, routerConcurrency, async (u) => {
      await scheduleRouterExpiry(u, u.expiration_profile).catch(() => undefined);
      summary.schedulesEnsured++;
    });
  }

  return summary;
}

let policyTimerStarted = false;

/**
 * One clock for expiry reminders, non-payment / disable, and dunning SMS.
 * A second call is ignored so a leftover dunning timer cannot start beside it.
 */
export function startBillingPolicyScheduler(intervalMs = 5 * 60 * 1000) {
  if (policyTimerStarted) return;
  policyTimerStarted = true;
  const tick = () => {
    void runBillingPolicy().catch((err) => {
      const detail = err instanceof Error ? err.message : String(err);
      console.error(`[billing-policy] scheduler run failed: ${detail}`);
    });
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
}

/** @deprecated Use startBillingPolicyScheduler. Starts the same single timer. */
export function startNotifyScheduler(intervalMs = 5 * 60 * 1000) {
  startBillingPolicyScheduler(intervalMs);
}

export function listNotifications(limit = 200) {
  return db
    .prepare('SELECT id, channel, recipient, customer_name AS customer, subject, message, type, status, detail, created_at AS date FROM notifications ORDER BY id DESC LIMIT ?')
    .all(limit);
}
