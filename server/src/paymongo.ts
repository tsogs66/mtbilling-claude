/**
 * PayMongo hosted checkout + webhook fulfillment for subscriber pay links.
 * Docs: https://docs.paymongo.com/docs/payment-channels-hosted-checkout
 */
import crypto from 'crypto';
import { db } from './db.js';
import { markPaymentLinkPaid } from './billing.js';
import { fulfillCashierRemittancePaymongo, ensureCashierRemittanceColumns } from './cashierCollectibles.js';
import { sendPaymentConfirmationSms } from './notify.js';
import { notifyStaff, subscriberLabel } from './staffNotifications.js';

export type PaymongoSettings = {
  enabled: boolean;
  secretKey: string;
  publicKey: string;
  webhookSecret: string;
  methods: string[];
  secretKeySet: boolean;
  publicKeySet: boolean;
  webhookSecretSet: boolean;
  /** Manual QR + proof upload on the pay page (not PayMongo hosted checkout). */
  manualGcash: boolean;
  manualMaya: boolean;
  /** Cash at merchant + ISP confirmation. */
  manualCash: boolean;
};

const DEFAULT_METHODS = ['gcash', 'paymaya', 'qrph'];

function columnExists(table: string, col: string) {
  try {
    return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((r) => r.name === col);
  } catch {
    return false;
  }
}

export function ensurePaymongoColumns() {
  const cols: [string, string][] = [
    ['paymongo_enabled', 'INTEGER DEFAULT 0'],
    ['paymongo_secret_key', 'TEXT'],
    ['paymongo_public_key', 'TEXT'],
    ['paymongo_webhook_secret', 'TEXT'],
    ['paymongo_methods', "TEXT DEFAULT 'gcash,paymaya,qrph'"],
    ['backup_auto_enabled', 'INTEGER DEFAULT 0'],
    ['backup_auto_hours', 'INTEGER DEFAULT 24'],
    ['backup_retain_count', 'INTEGER DEFAULT 14'],
    ['backup_last_at', 'TEXT'],
    ['fair_use_auto_throttle', 'INTEGER DEFAULT 0'],
    ['fair_use_throttle_profile', 'TEXT'],
  ];
  for (const [col, type] of cols) {
    if (!columnExists('app_settings', col)) {
      db.exec(`ALTER TABLE app_settings ADD COLUMN ${col} ${type}`);
    }
  }
  // Pay-page channel toggles. When PayMongo is already live, prefer hosted checkout
  // over manual GCash/Maya QR proof (cash stays available).
  const addingManual = !columnExists('app_settings', 'pay_manual_gcash');
  for (const [col, type] of [
    ['pay_manual_gcash', 'INTEGER DEFAULT 1'],
    ['pay_manual_maya', 'INTEGER DEFAULT 1'],
    ['pay_manual_cash', 'INTEGER DEFAULT 1'],
  ] as [string, string][]) {
    if (!columnExists('app_settings', col)) {
      db.exec(`ALTER TABLE app_settings ADD COLUMN ${col} ${type}`);
    }
  }
  if (addingManual) {
    const r = db.prepare('SELECT paymongo_enabled FROM app_settings WHERE id = 1').get() as
      | { paymongo_enabled?: number }
      | undefined;
    if (Number(r?.paymongo_enabled) === 1) {
      db.prepare(
        `UPDATE app_settings SET pay_manual_gcash = 0, pay_manual_maya = 0, pay_manual_cash = 1 WHERE id = 1`
      ).run();
    }
  }
  if (!columnExists('payment_links', 'paymongo_checkout_id')) {
    db.exec('ALTER TABLE payment_links ADD COLUMN paymongo_checkout_id TEXT');
  }
}

function row() {
  ensurePaymongoColumns();
  return db.prepare('SELECT * FROM app_settings WHERE id = 1').get() as any;
}

export function getPaymongoSettings(): PaymongoSettings {
  const r = row();
  const methods = String(r.paymongo_methods || DEFAULT_METHODS.join(','))
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return {
    enabled: Number(r.paymongo_enabled) === 1,
    secretKey: '',
    publicKey: '',
    webhookSecret: '',
    methods: methods.length ? methods : [...DEFAULT_METHODS],
    secretKeySet: !!r.paymongo_secret_key,
    publicKeySet: !!r.paymongo_public_key,
    webhookSecretSet: !!r.paymongo_webhook_secret,
    manualGcash: r.pay_manual_gcash == null ? true : Number(r.pay_manual_gcash) === 1,
    manualMaya: r.pay_manual_maya == null ? true : Number(r.pay_manual_maya) === 1,
    manualCash: r.pay_manual_cash == null ? true : Number(r.pay_manual_cash) === 1,
  };
}

/** Public pay-page options (safe to expose without secrets). */
export function getPublicPayOptions() {
  const s = getPaymongoSettings();
  const paymongoLive = s.enabled && s.secretKeySet;
  return {
    paymongo: paymongoLive,
    methods: paymongoLive ? s.methods : [],
    manualGcash: s.manualGcash,
    manualMaya: s.manualMaya,
    manualCash: s.manualCash,
  };
}

export function assertManualChannelAllowed(channel: string) {
  const s = getPaymongoSettings();
  const ch = String(channel || '').toLowerCase().trim();
  if (ch === 'gcash' && !s.manualGcash) {
    throw new Error('Manual GCash proof is disabled. Pay online with PayMongo or choose Cash.');
  }
  if (ch === 'maya' && !s.manualMaya) {
    throw new Error('Manual Maya proof is disabled. Pay online with PayMongo or choose Cash.');
  }
  if (ch === 'cash' && !s.manualCash) {
    throw new Error('Cash payment is disabled on this portal.');
  }
}

/**
 * Reject a key that cannot possibly work, naming what was pasted.
 * PayMongo's own rejection (HTTP 401, "Received non-200 response: 404") gives
 * the operator nothing to go on, so it is worth catching here instead.
 */
export function assertPaymongoKeyShape(key: string, want: 'secret' | 'public'): string {
  const k = key.trim();
  if (/\s/.test(k)) {
    throw new Error(
      `The ${want} key contains a space or line break. Copy it again from the PayMongo dashboard without wrapping.`
    );
  }
  const isSecret = /^sk_(live|test)_/.test(k);
  const isPublic = /^pk_(live|test)_/.test(k);
  if (want === 'secret') {
    if (isPublic) {
      throw new Error('That is a PUBLIC key (pk_…). The secret key field needs sk_live_… or sk_test_….');
    }
    if (!isSecret) {
      throw new Error('A PayMongo secret key starts with sk_live_ or sk_test_. Check what was pasted.');
    }
  } else {
    if (isSecret) {
      throw new Error('That is a SECRET key (sk_…). The public key field needs pk_live_… or pk_test_….');
    }
    if (!isPublic) {
      throw new Error('A PayMongo public key starts with pk_live_ or pk_test_. Check what was pasted.');
    }
  }
  return k;
}

export function updatePaymongoSettings(patch: Record<string, unknown>) {
  ensurePaymongoColumns();
  const cur = row();
  const enabled =
    patch.enabled != null ? (patch.enabled ? 1 : 0) : Number(cur.paymongo_enabled) === 1 ? 1 : 0;
  const methods = Array.isArray(patch.methods)
    ? (patch.methods as string[]).map(String).join(',')
    : patch.methods != null
      ? String(patch.methods)
      : cur.paymongo_methods || DEFAULT_METHODS.join(',');
  // Catch a mis-pasted key at save time. Until this existed, a public key in
  // the secret field (or a key with a stray newline) saved happily and then
  // failed every checkout with PayMongo's opaque 401 for as long as it stayed.
  const secret =
    patch.secretKey != null && String(patch.secretKey).trim()
      ? assertPaymongoKeyShape(String(patch.secretKey).trim(), 'secret')
      : cur.paymongo_secret_key;
  const pub =
    patch.publicKey != null && String(patch.publicKey).trim()
      ? assertPaymongoKeyShape(String(patch.publicKey).trim(), 'public')
      : cur.paymongo_public_key;
  const wh =
    patch.webhookSecret != null && String(patch.webhookSecret).trim()
      ? String(patch.webhookSecret).trim()
      : cur.paymongo_webhook_secret;
  const manualGcash =
    patch.manualGcash != null
      ? patch.manualGcash
        ? 1
        : 0
      : cur.pay_manual_gcash == null
        ? 1
        : Number(cur.pay_manual_gcash) === 1
          ? 1
          : 0;
  const manualMaya =
    patch.manualMaya != null
      ? patch.manualMaya
        ? 1
        : 0
      : cur.pay_manual_maya == null
        ? 1
        : Number(cur.pay_manual_maya) === 1
          ? 1
          : 0;
  const manualCash =
    patch.manualCash != null
      ? patch.manualCash
        ? 1
        : 0
      : cur.pay_manual_cash == null
        ? 1
        : Number(cur.pay_manual_cash) === 1
          ? 1
          : 0;
  db.prepare(
    `UPDATE app_settings SET paymongo_enabled = ?, paymongo_secret_key = ?, paymongo_public_key = ?,
       paymongo_webhook_secret = ?, paymongo_methods = ?,
       pay_manual_gcash = ?, pay_manual_maya = ?, pay_manual_cash = ? WHERE id = 1`
  ).run(enabled, secret || null, pub || null, wh || null, methods, manualGcash, manualMaya, manualCash);
  return getPaymongoSettings();
}

/**
 * A PayMongo call that failed, with two messages: one for whoever runs the
 * ISP and one safe to show a subscriber.
 *
 * This split matters because PayMongo answers an invalid secret key with
 * `{"code":"network_error","detail":"Received non-200 response: 404"}` under
 * HTTP 401 — wording that sounds like an outage or a bad URL. Passing that
 * through to the pay page told subscribers "PayMongo: Received non-200
 * response: 404" while the real cause was a key the operator needed to
 * re-paste, so nobody looked at the key.
 */
export class PaymongoError extends Error {
  readonly kind: 'config' | 'auth' | 'network' | 'gateway';
  /** Full detail: logs, staff screens and the Test connection button. */
  readonly operator: string;
  /** Safe to show a paying subscriber — never mentions keys or internals. */
  readonly subscriber: string;
  readonly status: number;

  constructor(opts: {
    kind: 'config' | 'auth' | 'network' | 'gateway';
    operator: string;
    subscriber?: string;
    status?: number;
  }) {
    super(opts.operator);
    this.name = 'PaymongoError';
    this.kind = opts.kind;
    this.operator = opts.operator;
    this.subscriber =
      opts.subscriber ||
      'Online payment is temporarily unavailable. Please try again shortly, or pay with GCash, Maya or cash.';
    this.status = opts.status ?? 0;
  }
}

/** Operator-facing message for any error out of a PayMongo call. */
export function paymongoOperatorMessage(e: unknown): string {
  if (e instanceof PaymongoError) return e.operator;
  return e instanceof Error ? e.message : String(e);
}

/** Subscriber-safe message for any error out of a PayMongo call. */
export function paymongoSubscriberMessage(e: unknown): string {
  if (e instanceof PaymongoError) return e.subscriber;
  return 'Online payment is temporarily unavailable. Please try again shortly, or pay with GCash, Maya or cash.';
}

const PAYMONGO_TIMEOUT_MS = 20_000;

/**
 * One POST to the PayMongo API, with a bounded wait and errors that name the
 * actual problem. Node's fetch has no default timeout, so a host that is
 * firewalled with a DROP (rather than a refusal) used to leave the subscriber's
 * "Pay online" button spinning until something upstream gave up.
 */
async function paymongoPost(path: string, body: unknown): Promise<any> {
  const sk = secretKey();
  if (!sk) {
    throw new PaymongoError({
      kind: 'config',
      operator:
        'PayMongo secret key is not configured. Add it under Payment Links → PayMongo (it starts with sk_live_ or sk_test_).',
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PAYMONGO_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`https://api.paymongo.com${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authHeader(sk) },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    const timedOut = /abort/i.test(msg);
    throw new PaymongoError({
      kind: 'network',
      operator: timedOut
        ? `PayMongo did not respond within ${Math.round(PAYMONGO_TIMEOUT_MS / 1000)}s. Check that this server can reach api.paymongo.com on port 443 (DNS, firewall, upstream outage).`
        : `Could not reach api.paymongo.com: ${msg}. Check this server's DNS and outbound HTTPS.`,
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (res.ok) return data;

  const detail =
    data?.errors?.[0]?.detail || data?.errors?.[0]?.title || text.slice(0, 200) || `HTTP ${res.status}`;

  // PayMongo returns 401 both for a missing header and for a key it does not
  // recognise; in the latter case `detail` is the misleading "Received non-200
  // response: 404". Report the cause, not their wording.
  if (res.status === 401) {
    const looksLikePublicKey = /^pk_/i.test(sk);
    throw new PaymongoError({
      kind: 'auth',
      status: 401,
      operator: looksLikePublicKey
        ? 'PayMongo rejected the credentials: the secret key field holds a PUBLIC key (pk_…). Paste the SECRET key (sk_live_… or sk_test_…) under Payment Links → PayMongo.'
        : `PayMongo rejected the secret key (HTTP 401). Re-paste the secret key under Payment Links → PayMongo — a live panel needs sk_live_…, and the key must have no stray spaces or line breaks. PayMongo's own wording for this is "${detail}".`,
    });
  }

  if (res.status === 402 || res.status === 403) {
    throw new PaymongoError({
      kind: 'gateway',
      status: res.status,
      operator: `PayMongo refused the request (HTTP ${res.status}): ${detail}. This usually means the account is not activated for one of the selected payment methods — check which of GCash / Maya / QR Ph your PayMongo dashboard has enabled, and untick the rest under Payment Links → PayMongo.`,
    });
  }

  if (res.status === 400 || res.status === 422) {
    throw new PaymongoError({
      kind: 'gateway',
      status: res.status,
      operator: `PayMongo rejected the checkout details (HTTP ${res.status}): ${detail}`,
    });
  }

  throw new PaymongoError({
    kind: 'gateway',
    status: res.status,
    operator: `PayMongo error (HTTP ${res.status}): ${detail}`,
  });
}

function secretKey(): string {
  const r = row();
  return String(r.paymongo_secret_key || '').trim();
}

function authHeader(sk: string) {
  return `Basic ${Buffer.from(`${sk}:`).toString('base64')}`;
}

/** Low-level PayMongo Checkout Session v2 (subscriber pay links + merchant remittances). */
export async function createPaymongoCheckoutSession(opts: {
  amount: number;
  description: string;
  lineItemName: string;
  referenceNumber: string;
  successUrl: string;
  cancelUrl: string;
  metadata?: Record<string, string>;
}) {
  ensurePaymongoColumns();
  const s = row();
  if (Number(s.paymongo_enabled) !== 1) {
    throw new PaymongoError({
      kind: 'config',
      operator: 'PayMongo is switched off. Turn it on under Payment Links → PayMongo.',
    });
  }

  const amountCentavos = Math.round(Number(opts.amount) * 100);
  if (!Number.isFinite(amountCentavos) || amountCentavos < 1000) {
    throw new PaymongoError({
      kind: 'config',
      operator: `PayMongo needs at least ₱10.00 per checkout; this one is ₱${(Number(opts.amount) || 0).toFixed(2)}. Check the subscriber's plan price and open balance.`,
      subscriber: 'The amount due is too small to pay online. Please pay with GCash, Maya or cash.',
    });
  }

  for (const [label, url] of [['success', opts.successUrl], ['cancel', opts.cancelUrl]] as const) {
    if (!/^https?:\/\/[^/]+/i.test(String(url || ''))) {
      throw new PaymongoError({
        kind: 'config',
        operator: `PayMongo needs an absolute ${label} URL but got "${url}". Set the panel's public address (Settings → Panel URL / public base URL) so the pay page can hand PayMongo a full https:// link.`,
      });
    }
  }

  const methods = String(s.paymongo_methods || DEFAULT_METHODS.join(','))
    .split(',')
    .map((x: string) => x.trim().toLowerCase())
    .filter(Boolean);

  const body = {
    data: {
      attributes: {
        send_email_receipt: false,
        show_description: true,
        show_line_items: true,
        description: opts.description,
        line_items: [
          {
            name: opts.lineItemName,
            quantity: 1,
            amount: amountCentavos,
            currency: 'PHP',
          },
        ],
        payment_method_types: methods.length ? methods : DEFAULT_METHODS,
        success_url: opts.successUrl,
        cancel_url: opts.cancelUrl,
        reference_number: opts.referenceNumber,
        metadata: opts.metadata || {},
      },
    },
  };

  const data = await paymongoPost('/v2/checkout_sessions', body);

  const session = data?.data;
  const checkoutId = session?.id;
  const checkoutUrl = session?.attributes?.checkout_url;
  if (!checkoutUrl) {
    throw new PaymongoError({
      kind: 'gateway',
      operator: 'PayMongo accepted the request but returned no checkout URL, so there is no QR page to send the subscriber to.',
    });
  }

  return { checkoutId, checkoutUrl, referenceNumber: opts.referenceNumber };
}

/** Create a PayMongo Checkout Session v2 for a pending payment link. */
export async function createPaymongoCheckout(opts: {
  token: string;
  successUrl: string;
  cancelUrl: string;
}) {
  ensurePaymongoColumns();
  const link = db.prepare('SELECT * FROM payment_links WHERE token = ?').get(opts.token) as any;
  if (!link) throw new Error('Payment link not found');
  if (link.status === 'paid') throw new Error('Already paid');
  if (link.status === 'expired' || (link.expires_at && Date.parse(link.expires_at) < Date.now())) {
    throw new Error('Payment link expired');
  }

  const user = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(link.pppoe_user_id) as any;
  const checkout = await createPaymongoCheckoutSession({
    amount: Number(link.amount),
    description: `Internet payment — ${user?.username || user?.account_number || 'subscriber'}`,
    lineItemName: `${link.months || 1} month subscription`,
    referenceNumber: opts.token,
    successUrl: opts.successUrl,
    cancelUrl: opts.cancelUrl,
    metadata: {
      kind: 'payment_link',
      payment_link_token: opts.token,
      payment_link_id: String(link.id),
      pppoe_user_id: String(link.pppoe_user_id),
    },
  });

  db.prepare(
    `UPDATE payment_links SET paymongo_checkout_id = ?, pay_channel = COALESCE(pay_channel, 'paymongo') WHERE id = ?`
  ).run(checkout.checkoutId || null, link.id);

  db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
    'info',
    'paymongo',
    `Checkout created for token ${opts.token.slice(0, 8)}… · ${checkout.checkoutId || 'no-id'} · ₱${Number(link.amount).toFixed(2)}`
  );

  return { checkoutId: checkout.checkoutId, checkoutUrl: checkout.checkoutUrl, token: opts.token };
}

/**
 * Prove out the PayMongo integration from this server and say which stage
 * fails. Without this the operator cannot tell a wrong key from a blocked
 * host from a payment method their account was never approved for — all three
 * surface on the pay page as the same unhelpful line.
 */
export async function testPaymongoConnection(): Promise<{
  ok: boolean;
  stage: 'disabled' | 'no-key' | 'key-shape' | 'network' | 'auth' | 'methods' | 'ready';
  message: string;
  detail?: string;
  methods?: string[];
}> {
  ensurePaymongoColumns();
  const s = row();
  if (Number(s.paymongo_enabled) !== 1) {
    return { ok: false, stage: 'disabled', message: 'PayMongo is switched off. Turn it on, then test again.' };
  }
  const sk = String(s.paymongo_secret_key || '').trim();
  if (!sk) {
    return {
      ok: false,
      stage: 'no-key',
      message: 'No PayMongo secret key saved. Paste the sk_live_… key and save, then test again.',
    };
  }
  if (!/^sk_(live|test)_/.test(sk)) {
    return {
      ok: false,
      stage: 'key-shape',
      message: /^pk_/i.test(sk)
        ? 'The secret key field holds a PUBLIC key (pk_…). Paste the secret key (sk_live_…).'
        : 'The saved secret key does not look like a PayMongo secret key (expected sk_live_… or sk_test_…).',
    };
  }

  const methods = String(s.paymongo_methods || DEFAULT_METHODS.join(','))
    .split(',')
    .map((x: string) => x.trim().toLowerCase())
    .filter(Boolean);

  // A real checkout session, at the ₱10 minimum, against the configured
  // methods: the only call that exercises the key AND the methods together,
  // which is exactly what the subscriber's "Pay online" button does.
  try {
    const data = await paymongoPost('/v2/checkout_sessions', {
      data: {
        attributes: {
          send_email_receipt: false,
          description: 'MT-Billing connection test',
          line_items: [{ name: 'Connection test', quantity: 1, amount: 1000, currency: 'PHP' }],
          payment_method_types: methods.length ? methods : DEFAULT_METHODS,
          success_url: 'https://example.com/mt-billing-test-success',
          cancel_url: 'https://example.com/mt-billing-test-cancel',
          reference_number: `mtbtest-${Date.now()}`,
          metadata: { kind: 'connection_test' },
        },
      },
    });
    const url = data?.data?.attributes?.checkout_url;
    if (!url) {
      return {
        ok: false,
        stage: 'methods',
        message: 'PayMongo accepted the key but returned no checkout URL, so no QR page would open.',
        methods,
      };
    }
    const live = sk.startsWith('sk_live_');
    return {
      ok: true,
      stage: 'ready',
      message: `PayMongo is reachable and the ${live ? 'live' : 'test'} key works. A checkout page was created with ${
        methods.length ? methods.join(', ') : DEFAULT_METHODS.join(', ')
      }${live ? '' : ' — note this is a TEST key, so real subscribers cannot pay with it'}.`,
      methods,
    };
  } catch (e: unknown) {
    const stage =
      e instanceof PaymongoError
        ? e.kind === 'auth'
          ? 'auth'
          : e.kind === 'network'
            ? 'network'
            : 'methods'
        : 'network';
    return { ok: false, stage, message: paymongoOperatorMessage(e) };
  }
}

function timingSafeEqualStr(a: string, b: string) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Verify PayMongo webhook signature (paymongo-signature header).
 *
 * Fails CLOSED. This endpoint is public and unauthenticated, and a "paid" event
 * activates a subscriber for free via markPaymentLinkPaid() — so the signature
 * is the only thing separating a real payment from a forged one. Previously an
 * unset webhook secret returned true ("allow in dev"), which meant any install
 * that had not pasted the webhook secret would accept a hand-crafted POST as
 * proof of payment. A subscriber can read their own pay-link token straight out
 * of the URL they were sent, so that was self-service free internet.
 *
 * Returns a reason so the caller can log/report exactly why a webhook bounced —
 * a silently-rejected webhook is very hard to debug from the PayMongo side.
 */
export function verifyPaymongoWebhook(
  rawBody: string,
  signatureHeader: string | undefined
): { ok: boolean; reason?: string } {
  const r = row();
  if (Number(r.paymongo_enabled) !== 1) {
    return { ok: false, reason: 'PayMongo is disabled on this panel' };
  }
  const wh = String(r.paymongo_webhook_secret || '').trim();
  if (!wh) {
    return {
      ok: false,
      reason:
        'PayMongo webhook secret is not configured — set it in Settings → PayMongo (webhook signing secret from the PayMongo dashboard) before webhooks can be trusted',
    };
  }
  return verifyPaymongoSignature(rawBody, signatureHeader, wh)
    ? { ok: true }
    : { ok: false, reason: 'signature mismatch' };
}

/** Raw HMAC check. Callers should prefer verifyPaymongoWebhook (config + signature). */
export function verifyPaymongoSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  webhookSecret?: string
): boolean {
  const wh = String(webhookSecret ?? row().paymongo_webhook_secret ?? '').trim();
  if (!wh) return false;
  if (!signatureHeader) return false;
  // Format: t=timestamp,te=test_sig,li=live_sig
  const parts = Object.fromEntries(
    signatureHeader.split(',').map((p) => {
      const [k, ...rest] = p.trim().split('=');
      return [k, rest.join('=')];
    })
  );
  const t = parts.t || '';
  const sig = parts.li || parts.te || '';
  if (!t || !sig) return false;
  const expected = crypto.createHmac('sha256', wh).update(`${t}.${rawBody}`).digest('hex');
  return timingSafeEqualStr(expected, sig);
}

/** Fulfill a paid checkout — activates the subscriber via markPaymentLinkPaid. */
export async function handlePaymongoWebhook(payload: any) {
  ensurePaymongoColumns();
  const type = String(payload?.data?.attributes?.type || payload?.data?.type || payload?.type || '');
  const eventData = payload?.data?.attributes?.data || payload?.data?.data || payload?.data;

  const isPaid =
    type.includes('payment.paid') ||
    type === 'checkout_session.payment.paid' ||
    String(eventData?.attributes?.status || '').toLowerCase() === 'paid';

  if (!isPaid && !type.includes('paid')) {
    return { ok: true, ignored: true, type };
  }

  const attrs = eventData?.attributes || {};
  const token =
    attrs.reference_number ||
    attrs.metadata?.payment_link_token ||
    attrs.payment_intent?.attributes?.metadata?.payment_link_token ||
    null;

  const checkoutId = eventData?.id || attrs.checkout_session_id || null;
  let resolvedToken = token ? String(token) : null;
  const metaKind = String(attrs.metadata?.kind || attrs.payment_intent?.attributes?.metadata?.kind || '');
  const payments = attrs.payments || [];
  const payId = payments[0]?.id || attrs.payment_intent?.id || checkoutId || 'paymongo';
  const sourceType = payments[0]?.attributes?.source?.type || payments[0]?.attributes?.source?.id || 'paymongo';

  // Merchant cash remittance — funds go to ISP; auto-accept deposit (no subscriber activation).
  ensureCashierRemittanceColumns();
  const isRemittance =
    metaKind === 'cashier_remittance' ||
    (resolvedToken && String(resolvedToken).startsWith('crmt')) ||
    (!!checkoutId &&
      !!(db.prepare('SELECT id FROM cashier_deposits WHERE paymongo_checkout_id = ?').get(String(checkoutId)) as any));

  if (isRemittance) {
    try {
      const result = fulfillCashierRemittancePaymongo({
        remitToken: resolvedToken,
        checkoutId: checkoutId ? String(checkoutId) : null,
        paymentId: String(payId),
      });
      const dep = result.deposit;
      if (!result.alreadyPaid && dep) {
        try {
          notifyStaff({
            type: 'payment_paymongo_merchant',
            title: 'Merchant cash remittance (PayMongo)',
            body: `${dep.cashierUsername} remitted ₱${Number(dep.amountTotal || 0).toLocaleString('en-PH', { maximumFractionDigits: 2 })} via PayMongo (${dep.itemCount} cash payment${dep.itemCount === 1 ? '' : 's'})`,
            entityType: 'cashier_deposit',
            entityId: Number(dep.id),
            status: 'accepted',
            payload: {
              cashierUserId: dep.cashierUserId,
              cashierUsername: dep.cashierUsername,
              paymentId: payId,
              amount: dep.amountTotal,
            },
          });
        } catch {
          /* ignore */
        }
      }
      db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
        'info',
        'paymongo',
        `Merchant remittance confirmed · deposit #${dep?.id} · ${payId}${result.alreadyPaid ? ' (already)' : ''}`
      );
      return { ok: true, remittance: true, alreadyPaid: !!result.alreadyPaid, depositId: dep?.id, paymentId: payId };
    } catch (e: any) {
      db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
        'warning',
        'paymongo',
        `Merchant remittance fulfill failed: ${e?.message || e}`
      );
      throw e;
    }
  }

  if (!resolvedToken && checkoutId) {
    const rowLink = db
      .prepare('SELECT token FROM payment_links WHERE paymongo_checkout_id = ?')
      .get(String(checkoutId)) as { token?: string } | undefined;
    resolvedToken = rowLink?.token || null;
  }

  if (!resolvedToken) {
    db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
      'warning',
      'paymongo',
      `Webhook paid event missing payment link token (type=${type})`
    );
    return { ok: false, error: 'missing payment link reference' };
  }

  try {
    db.prepare(
      `UPDATE payment_links SET pay_channel = ?, external_ref = COALESCE(?, external_ref) WHERE token = ?`
    ).run(String(sourceType).slice(0, 32), String(payId), resolvedToken);

    const result = await markPaymentLinkPaid(resolvedToken, String(payId), { channel: 'paymongo' });
    db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
      'info',
      'paymongo',
      `Payment confirmed · token ${resolvedToken.slice(0, 8)}… · ${payId}${result.alreadyPaid ? ' (already paid)' : ''}`
    );

    // SMS confirmation (payment + new due date) — fire-and-forget so webhook ACK stays fast.
    if (!result.alreadyPaid) {
      const payment = (result as any).payment;
      const user = payment?.user;
      const contact = String(user?.contact || '').trim();
      const total = Number(payment?.total ?? payment?.amount ?? 0);
      if (user && contact) {
        sendPaymentConfirmationSms({ ...user, contact }, total)
          .then((r) => {
            db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
              r.sent ? 'info' : 'warning',
              'paymongo',
              `Payment SMS ${r.sent ? 'sent' : 'not sent'} to ${contact}: ${r.detail || ''}`
            );
          })
          .catch((e: any) => {
            db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
              'warning',
              'paymongo',
              `Payment SMS failed: ${e?.message || e}`
            );
          });
      } else {
        db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
          'warning',
          'paymongo',
          `Payment SMS skipped — no phone on file for token ${resolvedToken.slice(0, 8)}…`
        );
      }

      // Merchant-initiated PayMongo: staff inbox only (no remittance queue — funds already with ISP).
      try {
        const linkRow = db
          .prepare('SELECT * FROM payment_links WHERE token = ?')
          .get(resolvedToken) as any;
        const cashierId = linkRow?.cashier_user_id != null ? Number(linkRow.cashier_user_id) : null;
        if (cashierId && Number.isFinite(cashierId)) {
          try {
            const who = subscriberLabel(Number(linkRow.pppoe_user_id));
            const amt = Number(linkRow.amount) || total || 0;
            notifyStaff({
              type: 'payment_paymongo_merchant',
              title: 'Merchant PayMongo payment',
              body: `${who} paid ₱${amt.toLocaleString('en-PH', { maximumFractionDigits: 2 })} via PayMongo (merchant ${linkRow.cashier_username || cashierId}) — funds settled online, no remittance`,
              entityType: 'payment_link',
              entityId: Number(linkRow.id),
              pppoeUserId: Number(linkRow.pppoe_user_id) || null,
              status: 'paid',
              payload: {
                cashierUserId: cashierId,
                cashierUsername: linkRow.cashier_username || null,
                paymentId: payId,
                amount: amt,
              },
            });
          } catch {
            /* ignore staff notify failures */
          }
        }
      } catch {
        /* ignore */
      }
    }

    return { ok: true, alreadyPaid: !!result.alreadyPaid, token: resolvedToken, paymentId: payId };
  } catch (e: any) {
    db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
      'warning',
      'paymongo',
      `Webhook fulfill failed for ${resolvedToken.slice(0, 8)}…: ${e?.message || e}`
    );
    throw e;
  }
}

export function getBackupAutoSettings() {
  ensurePaymongoColumns();
  const r = row();
  return {
    enabled: Number(r.backup_auto_enabled) === 1,
    everyHours: Math.max(1, Number(r.backup_auto_hours) || 24),
    retainCount: Math.max(1, Number(r.backup_retain_count) || 14),
    lastAt: r.backup_last_at || null,
  };
}

export function updateBackupAutoSettings(patch: {
  enabled?: boolean;
  everyHours?: number;
  retainCount?: number;
}) {
  ensurePaymongoColumns();
  const cur = getBackupAutoSettings();
  const enabled = patch.enabled != null ? (patch.enabled ? 1 : 0) : cur.enabled ? 1 : 0;
  const hours = patch.everyHours != null ? Math.max(1, Number(patch.everyHours) || 24) : cur.everyHours;
  const retain = patch.retainCount != null ? Math.max(1, Number(patch.retainCount) || 14) : cur.retainCount;
  db.prepare(
    `UPDATE app_settings SET backup_auto_enabled = ?, backup_auto_hours = ?, backup_retain_count = ? WHERE id = 1`
  ).run(enabled, hours, retain);
  return getBackupAutoSettings();
}

export function getFairUseThrottleSettings() {
  ensurePaymongoColumns();
  const r = row();
  return {
    autoThrottle: Number(r.fair_use_auto_throttle) === 1,
    throttleProfile: String(r.fair_use_throttle_profile || '').trim() || null,
  };
}

export function updateFairUseThrottleSettings(patch: { autoThrottle?: boolean; throttleProfile?: string | null }) {
  ensurePaymongoColumns();
  const cur = getFairUseThrottleSettings();
  const auto = patch.autoThrottle != null ? (patch.autoThrottle ? 1 : 0) : cur.autoThrottle ? 1 : 0;
  const profile =
    patch.throttleProfile !== undefined ? String(patch.throttleProfile || '').trim() || null : cur.throttleProfile;
  db.prepare(
    `UPDATE app_settings SET fair_use_auto_throttle = ?, fair_use_throttle_profile = ? WHERE id = 1`
  ).run(auto, profile);
  return getFairUseThrottleSettings();
}
