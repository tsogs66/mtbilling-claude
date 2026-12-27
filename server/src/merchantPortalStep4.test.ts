/**
 * Merchant shift summary + CSV, remittance history, PayMongo cancel/resume,
 * admin deposit visibility, and unremitted-cash delete guard.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import bcrypt from 'bcryptjs';

process.env.MT_SKIP_LISTEN = '1';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const { db } = await import('./db.js');
const { app } = await import('./index.js');
const { signToken } = await import('./auth.js');
const { merchantCollectionSummaryCsv, merchantCollectionSummary } = await import('./cashierCollectibles.js');

db.prepare(
  `UPDATE app_settings SET license_activated = 1, license_duration = 'lifetime', license_expires_at = NULL WHERE id = 1`
).run();
db.prepare(
  `INSERT INTO profiles (name, rate_limit, price, type, ppp_profile) VALUES ('UNLI50', '50M/50M', 500, 'pppoe', 'UNLI50')`
).run();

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
  opts: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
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

function insertMerchant(username: string) {
  const info = db
    .prepare(
      `INSERT INTO users (username, password_hash, role, email, mobile, must_change_password)
       VALUES (?, ?, 'Merchant', ?, '09171234567', 0)`
    )
    .run(username, bcrypt.hashSync('merchant-pass', 4), username);
  return Number(info.lastInsertRowid);
}

function insertSubscriber(username: string, account: string) {
  const info = db
    .prepare(
      `INSERT INTO pppoe_users (
         username, password, customer_name, account_number, profile, status, subscription_due,
         price, contact, email, service, portal_enabled, portal_must_change_password
       ) VALUES (?, 'pppoe-secret', ?, ?, 'UNLI50', 'Active', date('now', '+5 day'), 500, '09170001111', ?, 'pppoe', 1, 0)`
    )
    .run(username, username, account, `${username}@example.com`);
  return Number(info.lastInsertRowid);
}

const { server, base } = await listen();

try {
  const admin = db.prepare(`SELECT id, username, role FROM users WHERE username = 'admin'`).get() as {
    id: number;
    username: string;
    role: string;
  };
  const adminToken = signToken({ id: admin.id, username: admin.username, role: admin.role });

  const merchantA = insertMerchant('shift-a@isp.test');
  const merchantB = insertMerchant('shift-b@isp.test');
  const tokenA = signToken({ id: merchantA, username: 'shift-a@isp.test', role: 'Merchant' });
  const tokenB = signToken({ id: merchantB, username: 'shift-b@isp.test', role: 'Merchant' });

  const subCash = insertSubscriber('cash.sub', 'ACC-CASH');
  const subOnline = insertSubscriber('online.sub', 'ACC-ONLINE');
  const today = new Date().toISOString().slice(0, 10);

  const cash = await req(base, '/api/merchant/collect', {
    method: 'POST',
    token: tokenA,
    body: { userId: subCash, months: 1, amount: 500, collectionType: 'cash', channel: 'cash' },
  });
  assert.equal(cash.status, 200, `cash collect failed: ${cash.text}`);
  assert.equal(Number(cash.json?.amount), 500, 'cash collect posts the requested matching amount');

  const online = await req(base, '/api/merchant/collect', {
    method: 'POST',
    token: tokenA,
    body: {
      userId: subOnline,
      months: 1,
      amount: 500,
      collectionType: 'online',
      channel: 'gcash',
      reference: 'GCASH-STEP4-1',
      proofImage:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    },
  });
  assert.equal(online.status, 200, `online collect failed: ${online.text}`);

  const summary = await req(base, `/api/merchant/summary?from=${today}&to=${today}`, { token: tokenA });
  assert.equal(summary.status, 200, `summary failed: ${summary.text}`);
  assert.equal(summary.json.cashTotal, 500, 'shift summary cash total');
  assert.equal(summary.json.onlineTotal, 500, 'shift summary online total');
  assert.equal(summary.json.transactionCount, 2, 'shift summary counts both collections');
  assert.equal(summary.json.payments.length, 2);

  const csv = await req(base, `/api/merchant/summary?from=${today}&to=${today}&format=csv`, { token: tokenA });
  assert.equal(csv.status, 200, `csv failed: ${csv.text}`);
  assert.match(csv.text, /cash_total/);
  assert.match(csv.text, /500\.00/);
  const built = merchantCollectionSummaryCsv(
    merchantCollectionSummary({ cashierUserId: merchantA, from: today, to: today })
  );
  assert.match(built, /"cash_total","500.00"/);
  assert.match(built, /"online_total","500.00"/);
  assert.match(built, /"transaction_count","2"/);

  const otherSummary = await req(base, `/api/merchant/summary?from=${today}&to=${today}`, { token: tokenB });
  assert.equal(otherSummary.json.transactionCount, 0, 'summary is scoped to the signed-in merchant');

  const collectibles = await req(base, '/api/merchant/collectibles?status=open', { token: tokenA });
  const openIds = (collectibles.json.collectibles || []).map((c: any) => Number(c.id));
  assert.ok(openIds.length >= 1, 'cash collection is queued for remittance');

  const submitted = await req(base, '/api/merchant/deposits', {
    method: 'POST',
    token: tokenA,
    body: { collectibleIds: openIds, note: 'shift remit' },
  });
  assert.equal(submitted.status, 201, `deposit submit failed: ${submitted.text}`);
  const depositId = Number(submitted.json.deposit.id);

  const rejected = await req(base, `/api/merchant-deposits/${depositId}/reject`, {
    method: 'POST',
    token: adminToken,
    body: { note: 'Blurry deposit slip' },
  });
  assert.equal(rejected.status, 200, `reject failed: ${rejected.text}`);

  const history = await req(base, '/api/merchant/deposits?status=all', { token: tokenA });
  assert.equal(history.status, 200);
  const rejectedRow = (history.json.deposits || []).find((d: any) => Number(d.id) === depositId);
  assert.ok(rejectedRow, 'merchant remittance history includes the rejected deposit');
  assert.equal(rejectedRow.status, 'rejected');
  assert.equal(rejectedRow.reviewNote, 'Blurry deposit slip');

  const adminList = await req(base, '/api/merchant-deposits?status=all', { token: adminToken });
  assert.equal(adminList.status, 200);
  const adminRejected = (adminList.json.deposits || []).find((d: any) => Number(d.id) === depositId);
  assert.ok(adminRejected, 'admin deposits list includes rejected remittances');
  assert.equal(adminRejected.reviewNote, 'Blurry deposit slip');

  db.prepare(
    `INSERT INTO cashier_deposits (
       cashier_user_id, cashier_username, mode, amount_total, item_count, note, status, pay_channel, remit_token
     ) VALUES (?, ?, 'single', 500, 1, 'abandoned', 'awaiting_payment', 'paymongo', 'crmt-test')`
  ).run(merchantA, 'shift-a@isp.test');
  const awaitingId = Number((db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id);

  const adminAwaiting = await req(base, '/api/merchant-deposits?status=all', { token: adminToken });
  assert.ok(
    (adminAwaiting.json.deposits || []).some((d: any) => Number(d.id) === awaitingId && d.status === 'awaiting_payment'),
    'admin deposits list includes awaiting-payment remittances'
  );

  const resumeOff = await req(base, `/api/merchant/deposits/${awaitingId}/resume-paymongo`, {
    method: 'POST',
    token: tokenA,
  });
  assert.equal(resumeOff.status, 400, 'resume fails clearly when PayMongo is off');

  const stolenResume = await req(base, `/api/merchant/deposits/${awaitingId}/resume-paymongo`, {
    method: 'POST',
    token: tokenB,
  });
  assert.equal(stolenResume.status, 400, 'another merchant cannot resume this remittance');

  const cancelled = await req(base, `/api/merchant/deposits/${awaitingId}/cancel-paymongo`, {
    method: 'POST',
    token: tokenA,
  });
  assert.equal(cancelled.status, 200, `cancel failed: ${cancelled.text}`);
  assert.equal(cancelled.json.deposit.status, 'cancelled');

  const blocked = await req(base, `/api/merchants/${merchantA}`, { method: 'DELETE', token: adminToken });
  assert.equal(blocked.status, 400, 'delete is blocked while cash is unremitted');
  assert.match(String(blocked.json.error || ''), /unremitted/i);
  assert.ok(Number(blocked.json.unremittedTotal) > 0);

  const stillThere = db.prepare('SELECT id FROM users WHERE id = ?').get(merchantA);
  assert.ok(stillThere, 'merchant row remains after blocked delete');

  const openAgain = await req(base, '/api/merchant/collectibles?status=open', { token: tokenA });
  for (const row of openAgain.json.collectibles || []) {
    db.prepare(`UPDATE cashier_collectibles SET status = 'collected', collected_at = datetime('now') WHERE id = ?`).run(
      row.id
    );
  }
  db.prepare(
    `UPDATE cashier_collectibles SET status = 'collected', collected_at = datetime('now')
     WHERE cashier_user_id = ? AND status IN ('open', 'submitted')`
  ).run(merchantA);

  const deleted = await req(base, `/api/merchants/${merchantA}`, { method: 'DELETE', token: adminToken });
  assert.equal(deleted.status, 200, `delete after remit failed: ${deleted.text}`);

  console.log('merchantPortalStep4.test.ts: ok');
} finally {
  server.close();
}
