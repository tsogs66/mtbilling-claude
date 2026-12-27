/**
 * Payment integrity: merchant idempotency, duplicate e-wallet refs,
 * atomic pay-link approval, subscriber balance, and receipt ownership.
 * Boots the Express app against the throwaway MT_DATA_DIR from run-tests.mjs.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import bcrypt from 'bcryptjs';

process.env.MT_SKIP_LISTEN = '1';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const { db } = await import('./db.js');
const { app } = await import('./index.js');
const { signToken } = await import('./auth.js');
const billing = await import('./billing.js');

db.prepare(
  `UPDATE app_settings SET license_activated = 1, license_duration = 'lifetime', license_expires_at = NULL WHERE id = 1`
).run();
db.prepare(
  `INSERT INTO profiles (name, rate_limit, price, type, ppp_profile) VALUES ('UNLI50', '50M/50M', 500, 'pppoe', 'UNLI50')`
).run();

const PROOF =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function listen(): Promise<{ server: http.Server; base: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

async function req(
  base: string,
  pathname: string,
  opts: {
    method?: string;
    token?: string;
    portalToken?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {}
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.portalToken) headers['X-Portal-Token'] = opts.portalToken;
  const res = await fetch(`${base}${pathname}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body != null ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}

function insertMerchant(username: string, password: string) {
  const info = db
    .prepare(
      `INSERT INTO users (username, password_hash, role, email, mobile, must_change_password)
       VALUES (?, ?, 'Merchant', ?, '09171234567', 0)`
    )
    .run(username, bcrypt.hashSync(password, 4), username);
  return Number(info.lastInsertRowid);
}

function insertSubscriber(username: string, account: string) {
  const info = db
    .prepare(
      `INSERT INTO pppoe_users (
         username, password, customer_name, account_number, profile, status, subscription_due,
         price, contact, email, service, portal_enabled, portal_pin_hash, portal_must_change_password
       ) VALUES (?, 'pppoe-secret', ?, ?, 'UNLI50', 'Active', date('now', '+5 day'), 500, '09170001111', ?, 'pppoe', 1, ?, 0)`
    )
    .run(username, username, account, `${username}@example.com`, bcrypt.hashSync('portal-pass', 4));
  return Number(info.lastInsertRowid);
}

function openPortalSession(userId: number) {
  const token = `sess-${userId}-${Math.random().toString(16).slice(2)}`;
  db.prepare(
    `INSERT INTO client_portal_sessions (token, pppoe_user_id, expires_at) VALUES (?, ?, datetime('now', '+2 day'))`
  ).run(token, userId);
  return token;
}

function paymentCount(userId: number) {
  return Number(
    (
      db
        .prepare(`SELECT COUNT(*) AS n FROM transactions WHERE pppoe_user_id = ? AND type = 'payment'`)
        .get(userId) as { n: number }
    ).n
  );
}

const { server, base } = await listen();

try {
  const merchantA = insertMerchant('merchant-a@isp.test', 'merchant-pass');
  const merchantB = insertMerchant('merchant-b@isp.test', 'merchant-pass');
  const tokenA = signToken({ id: merchantA, username: 'merchant-a@isp.test', role: 'Merchant' });
  const tokenB = signToken({ id: merchantB, username: 'merchant-b@isp.test', role: 'Merchant' });

  const subPay = insertSubscriber('pay.sub', 'ACC-PAY');
  const subOther = insertSubscriber('other.sub', 'ACC-OTHER');
  const portalPay = openPortalSession(subPay);
  const portalOther = openPortalSession(subOther);

  // ── Merchant collection idempotency ───────────────────────────────────────
  const idemKey = 'collect-retry-1';
  const first = await req(base, '/api/merchant/collect', {
    method: 'POST',
    token: tokenA,
    headers: { 'Idempotency-Key': idemKey },
    body: { userId: subPay, months: 1, collectionType: 'cash', channel: 'cash', idempotencyKey: idemKey },
  });
  assert.equal(first.status, 200, `first collect failed: ${first.text}`);
  assert.ok(first.json?.orNumber, 'first collect issues an OR number');
  assert.ok(first.json?.linkId, 'first collect returns payment link id');
  const orNumber = first.json.orNumber;
  const linkId = first.json.linkId;
  const txId = first.json.transactionId;
  const afterFirst = paymentCount(subPay);

  const replay = await req(base, '/api/merchant/collect', {
    method: 'POST',
    token: tokenA,
    headers: { 'Idempotency-Key': idemKey },
    body: { userId: subPay, months: 1, collectionType: 'cash', channel: 'cash', idempotencyKey: idemKey },
  });
  assert.equal(replay.status, 200, `idempotent replay failed: ${replay.text}`);
  assert.equal(replay.json?.orNumber, orNumber, 'replay returns the original OR number');
  assert.equal(replay.json?.linkId, linkId, 'replay returns the original payment link');
  assert.equal(replay.json?.transactionId, txId, 'replay returns the original transaction');
  assert.equal(paymentCount(subPay), afterFirst, 'replay does not create a second payment');
  assert.equal(
    Number((db.prepare(`SELECT COUNT(*) AS n FROM payment_links WHERE pppoe_user_id = ?`).get(subPay) as { n: number }).n),
    1,
    'replay does not create a second payment link'
  );

  // ── Duplicate e-wallet reference ──────────────────────────────────────────
  const subWallet = insertSubscriber('wallet.sub', 'ACC-WALLET');
  const online1 = await req(base, '/api/merchant/collect', {
    method: 'POST',
    token: tokenA,
    body: {
      userId: subWallet,
      months: 1,
      collectionType: 'online',
      channel: 'gcash',
      reference: 'GCASH-REF-9988',
      proofImage: PROOF,
    },
  });
  assert.equal(online1.status, 200, `online collect failed: ${online1.text}`);
  const onlineDup = await req(base, '/api/merchant/collect', {
    method: 'POST',
    token: tokenA,
    body: {
      userId: subWallet,
      months: 1,
      collectionType: 'online',
      channel: 'maya',
      reference: 'GCASH-REF-9988',
      proofImage: PROOF,
    },
  });
  assert.equal(onlineDup.status, 400, 'duplicate e-wallet reference is rejected');
  assert.match(String(onlineDup.json?.error || ''), /already used/i);

  // ── Atomic markPaymentLinkPaid ────────────────────────────────────────────
  const raceUser = insertSubscriber('race.sub', 'ACC-RACE');
  const raceLink = billing.createPaymentLink({ pppoeUserId: raceUser, months: 1, createdBy: 'portal' });
  const [raceA, raceB] = await Promise.all([
    billing.markPaymentLinkPaid(raceLink.token, 'RACE-1'),
    billing.markPaymentLinkPaid(raceLink.token, 'RACE-1'),
  ]);
  const posted = [raceA, raceB].filter((r) => !r.alreadyPaid);
  const skipped = [raceA, raceB].filter((r) => r.alreadyPaid);
  assert.equal(posted.length, 1, 'only one concurrent approval posts');
  assert.equal(skipped.length, 1, 'the other concurrent approval is treated as already paid');
  assert.equal(paymentCount(raceUser), 1, 'concurrent approval does not double-post');
  const again = await billing.markPaymentLinkPaid(raceLink.token, 'RACE-1');
  assert.equal(again.alreadyPaid, true);
  assert.equal(paymentCount(raceUser), 1, 'repeat approval does not double-post');

  // ── Subscriber balance sums every open invoice, not just the latest 24 ────
  const balUser = insertSubscriber('bal.sub', 'ACC-BAL');
  const balToken = openPortalSession(balUser);
  for (let i = 1; i <= 25; i++) {
    db.prepare(
      `INSERT INTO invoices (number, pppoe_user_id, customer_name, amount, amount_paid, status, due_date)
       VALUES (?, ?, 'Balance', 100, 0, 'unpaid', '2026-12-01')`
    ).run(`INV-BAL-${i}`, balUser);
  }
  const me = await req(base, '/api/public/portal/me', { portalToken: balToken });
  assert.equal(me.status, 200, `portal me failed: ${me.text}`);
  assert.equal(Number(me.json?.balance), 2500, 'balance includes invoices beyond the latest 24');
  assert.equal((me.json?.invoices || []).length, 24, 'invoice list stays capped at 24');

  // Submitted proof must surface even if an older pending link exists.
  db.prepare(
    `INSERT INTO payment_links (pppoe_user_id, token, amount, months, status, expires_at, created_by)
     VALUES (?, 'pending-old', 500, 1, 'pending', datetime('now', '+2 day'), 'portal')`
  ).run(balUser);
  db.prepare(
    `INSERT INTO payment_links (pppoe_user_id, token, amount, months, status, expires_at, pay_channel, submitted_at, created_by)
     VALUES (?, 'submitted-new', 500, 1, 'submitted', datetime('now', '+2 day'), 'gcash', datetime('now'), 'portal')`
  ).run(balUser);
  const meProof = await req(base, '/api/public/portal/me', { portalToken: balToken });
  assert.equal(meProof.json?.paymentLink?.status, 'submitted', 'awaiting-review proof is not hidden by an older pending link');

  // ── Receipt ownership: direct tx + invoice-linked tx with null user ───────
  const directReceipt = await req(base, `/api/public/portal/receipts/${txId}`, { portalToken: portalPay });
  assert.equal(directReceipt.status, 200, `owner can read direct receipt: ${directReceipt.text}`);
  assert.equal(directReceipt.json?.receipt?.orNumber, orNumber);
  const stolenDirect = await req(base, `/api/public/portal/receipts/${txId}`, { portalToken: portalOther });
  assert.equal(stolenDirect.status, 404, 'other subscriber cannot read a direct receipt');

  const invInfo = db
    .prepare(
      `INSERT INTO invoices (number, pppoe_user_id, customer_name, amount, amount_paid, status)
       VALUES ('INV-RCPT-1', ?, 'pay.sub', 200, 200, 'paid')`
    )
    .run(subPay);
  const invoiceId = Number(invInfo.lastInsertRowid);
  const txInfo = db
    .prepare(
      `INSERT INTO transactions (pppoe_user_id, customer_name, amount, type, channel, method, invoice_id, or_number, receipt_json)
       VALUES (NULL, 'pay.sub', 200, 'payment', 'invoice', 'cash', ?, 'OR-INV-1', ?)`
    )
    .run(invoiceId, JSON.stringify({ orNumber: 'OR-INV-1', total: 200, customer: 'pay.sub' }));
  const invoiceTxId = Number(txInfo.lastInsertRowid);
  db.prepare(
    `INSERT INTO invoice_payments (invoice_id, amount, method, transaction_id, note)
     VALUES (?, 200, 'cash', ?, 'Invoice INV-RCPT-1')`
  ).run(invoiceId, invoiceTxId);

  const invoiceReceipt = await req(base, `/api/public/portal/receipts/${invoiceTxId}`, { portalToken: portalPay });
  assert.equal(invoiceReceipt.status, 200, `owner can read invoice-linked receipt: ${invoiceReceipt.text}`);
  const stolenInvoice = await req(base, `/api/public/portal/receipts/${invoiceTxId}`, { portalToken: portalOther });
  assert.equal(stolenInvoice.status, 404, 'other subscriber cannot read an invoice-linked receipt');

  // ── Merchant receipt scoping ──────────────────────────────────────────────
  const merchantReceipt = await req(base, `/api/merchant/receipts/${linkId}`, { token: tokenA });
  assert.equal(merchantReceipt.status, 200, `owning merchant can read receipt: ${merchantReceipt.text}`);
  assert.equal(merchantReceipt.json?.orNumber, orNumber);
  const otherMerchant = await req(base, `/api/merchant/receipts/${linkId}`, { token: tokenB });
  assert.equal(otherMerchant.status, 404, 'another merchant cannot read this collection receipt');
  const byTx = await req(base, `/api/merchant/receipts/${txId}`, { token: tokenA });
  assert.equal(byTx.status, 200, 'merchant can look up receipt by transaction id');

  console.log('portalPaymentsReceipts.test.ts: ok');
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  process.exit(process.exitCode || 0);
}
