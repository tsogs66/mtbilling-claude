/**
 * Subscriber / merchant portal security regressions.
 * Boots the Express app against the throwaway MT_DATA_DIR from run-tests.mjs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import bcrypt from 'bcryptjs';

process.env.MT_SKIP_LISTEN = '1';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const { db } = await import('./db.js');
const { app } = await import('./index.js');
const { signToken } = await import('./auth.js');
const { publishPortalEvent, subscribePortalEvents } = await import('./portalEvents.js');
const { ensureDefaultPortalCredentials } = await import('./ispOps.js');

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
  opts: { method?: string; token?: string; portalToken?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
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

function insertMerchant(username: string, password: string, mustChange = 0) {
  const info = db
    .prepare(
      `INSERT INTO users (username, password_hash, role, email, mobile, must_change_password)
       VALUES (?, ?, 'Merchant', ?, '09171234567', ?)`
    )
    .run(username, bcrypt.hashSync(password, 4), username, mustChange);
  return Number(info.lastInsertRowid);
}

function insertSubscriber(username: string, account: string, extra: Record<string, unknown> = {}) {
  const info = db
    .prepare(
      `INSERT INTO pppoe_users (
         username, password, customer_name, account_number, profile, status, subscription_due,
         price, contact, email, service, portal_enabled, portal_pin_hash, portal_must_change_password, nonpayment_since
       ) VALUES (?, 'pppoe-secret', ?, ?, 'UNLI50', ?, date('now', '+5 day'), 500, ?, ?, 'pppoe', 1, ?, 0, ?)`
    )
    .run(
      username,
      extra.customer_name || username,
      account,
      extra.status || 'Active',
      extra.contact || '09170001111',
      extra.email || `${username}@example.com`,
      extra.hash || bcrypt.hashSync(String(extra.portalPassword || 'portal-pass'), 4),
      extra.nonpayment_since ?? null
    );
  return Number(info.lastInsertRowid);
}

function openPortalSession(userId: number) {
  const token = `sess-${userId}-${Math.random().toString(16).slice(2)}`;
  db.prepare(
    `INSERT INTO client_portal_sessions (token, pppoe_user_id, expires_at) VALUES (?, ?, datetime('now', '+2 day'))`
  ).run(token, userId);
  return token;
}

const { server, base } = await listen();

try {
  const adminLogin = await req(base, '/api/login', {
    method: 'POST',
    body: { username: 'admin', password: 'admin123' },
  });
  assert.equal(adminLogin.status, 200, 'admin login');
  const adminToken = adminLogin.json.token as string;

  const merchantId = insertMerchant('merchant@isp.test', 'merchant-pass', 0);
  const merchantToken = signToken({ id: merchantId, username: 'merchant@isp.test', role: 'Merchant' });

  const blockedApprove = await req(base, '/api/payment-links/1/approve', {
    method: 'POST',
    token: merchantToken,
    body: {},
  });
  assert.equal(blockedApprove.status, 403, 'merchant cannot approve payment proofs');

  const blockedDelete = await req(base, '/api/payment-links/1', { method: 'DELETE', token: merchantToken });
  assert.equal(blockedDelete.status, 403, 'merchant cannot delete payment links');

  const blockedSettlement = await req(base, '/api/merchant-settlement', { token: merchantToken });
  assert.equal(blockedSettlement.status, 403, 'merchant cannot read staff settlement');

  const blockedCatalog = await req(base, '/api/payment-merchants', { token: merchantToken });
  assert.equal(blockedCatalog.status, 403, 'merchant cannot read staff payment-merchants');

  const staffNoSalesId = db
    .prepare(`INSERT INTO users (username, password_hash, role) VALUES ('viewer1', ?, 'Read-only')`)
    .run(bcrypt.hashSync('viewer-pass', 4));
  const viewerToken = signToken({
    id: Number(staffNoSalesId.lastInsertRowid),
    username: 'viewer1',
    role: 'Read-only',
  });
  const viewerCatalog = await req(base, '/api/payment-merchants', { token: viewerToken });
  // Read-only is granted every menu for browsing, so GET may succeed; writes must not.
  const viewerWrite = await req(base, '/api/payment-merchants', {
    method: 'POST',
    token: viewerToken,
    body: { name: 'Nope' },
  });
  assert.equal(viewerWrite.status, 403, 'read-only cannot write payment merchants');
  void viewerCatalog;

  const staffSettlement = await req(base, '/api/merchant-settlement', { token: adminToken });
  assert.equal(staffSettlement.status, 200, 'admin can read merchant settlement');
  const staffCatalog = await req(base, '/api/payment-merchants', { token: adminToken });
  assert.equal(staffCatalog.status, 200, 'admin can read payment merchants');

  const forcedId = insertMerchant('forced@isp.test', 'temp-pass', 1);
  const forcedToken = signToken({ id: forcedId, username: 'forced@isp.test', role: 'Merchant' });
  const forcedCollect = await req(base, '/api/merchant/collect', {
    method: 'POST',
    token: forcedToken,
    body: { userId: 1, months: 1, collectionType: 'cash' },
  });
  assert.equal(forcedCollect.status, 403, 'forced password change blocks collect');
  assert.equal(forcedCollect.json?.mustChangePassword, true);
  const forcedMe = await req(base, '/api/merchant/me', { token: forcedToken });
  assert.equal(forcedMe.status, 200, 'forced merchant can still read /merchant/me');

  db.prepare('DELETE FROM users WHERE id = ?').run(merchantId);
  const deletedMe = await req(base, '/api/me', { token: merchantToken });
  assert.equal(deletedMe.status, 401, 'deleted merchant JWT is rejected');
  const deletedCollect = await req(base, '/api/merchant/recent', { token: merchantToken });
  assert.equal(deletedCollect.status, 401, 'deleted merchant cannot use portal APIs');

  const liveMerchantId = insertMerchant('live-merchant@isp.test', 'merchant-pass', 0);
  const liveMerchantToken = signToken({
    id: liveMerchantId,
    username: 'live-merchant@isp.test',
    role: 'Merchant',
  });
  const subA = insertSubscriber('sub.a', 'ACC-A', {
    contact: '09171234567',
    email: 'alice@gmail.com',
    portalPassword: 'portal-pass',
  });
  const search = await req(base, '/api/merchant/subscribers?q=sub.a', { token: liveMerchantToken });
  assert.equal(search.status, 200, 'merchant search');
  const hit = (search.json.subscribers || [])[0];
  assert.ok(hit, 'search hit');
  assert.equal(hit.contact, '0917***4567', 'phone is masked');
  assert.equal(hit.email, 'a***@gmail.com', 'email is masked');
  assert.equal(hit.password, undefined);
  assert.equal(hit.portal_pin_hash, undefined);

  const collect = await req(base, '/api/merchant/collect', {
    method: 'POST',
    token: liveMerchantToken,
    body: { userId: subA, months: 1, collectionType: 'cash', channel: 'cash' },
  });
  assert.equal(collect.status, 200, `collect failed: ${collect.text}`);
  const payUser = collect.json?.payment?.user || {};
  assert.equal(payUser.password, undefined, 'collect must not return PPPoE password');
  assert.equal(payUser.portal_pin_hash, undefined, 'collect must not return portal hash');
  assert.equal(payUser.username, 'sub.a');
  assert.ok(payUser.id);

  const subB = insertSubscriber('sub.b', 'ACC-B', { portalPassword: 'portal-pass' });
  const tokenA = openPortalSession(subA);
  const tokenB = openPortalSession(subB);

  const attachDir = path.resolve(process.cwd(), 'data', 'portal-attachments');
  fs.mkdirSync(attachDir, { recursive: true });
  const attachRel = 'portal-attachments/jo-test-a.jpg';
  fs.writeFileSync(path.join(process.cwd(), 'data', attachRel), Buffer.from('fake-image'));
  const job = db
    .prepare(
      `INSERT INTO job_orders (number, pppoe_user_id, customer_name, type, status, description)
       VALUES ('JO-TEST-A', ?, 'A', 'repair', 'open', 'test')`
    )
    .run(subA);
  db.prepare(
    `INSERT INTO job_order_messages (job_order_id, author_role, author_name, body, attachment_path)
     VALUES (?, 'subscriber', 'A', 'photo', ?)`
  ).run(Number(job.lastInsertRowid), attachRel);

  const ownAttach = await fetch(`${base}/api/public/portal/attachment?path=${encodeURIComponent(attachRel)}`, {
    headers: { 'X-Portal-Token': tokenA },
  });
  assert.equal(ownAttach.status, 200, 'owner can read attachment');
  const stolen = await fetch(`${base}/api/public/portal/attachment?path=${encodeURIComponent(attachRel)}`, {
    headers: { 'X-Portal-Token': tokenB },
  });
  assert.equal(stolen.status, 403, 'other subscriber cannot read attachment');

  const leaked: any[] = [];
  const unsub = subscribePortalEvents((event) => leaked.push(event), { pppoeUserId: subA });
  publishPortalEvent({
    type: 'payment_paymongo_merchant',
    title: 'Merchant cash remittance (PayMongo)',
    body: 'staff only',
  });
  publishPortalEvent({
    type: 'payment',
    pppoeUserId: subB,
    title: 'other subscriber',
  });
  publishPortalEvent({
    type: 'payment',
    pppoeUserId: subA,
    title: 'own payment',
  });
  unsub();
  assert.equal(
    leaked.some((e) => e.pppoeUserId == null),
    false,
    'staff/remittance events without pppoeUserId are not delivered to subscribers'
  );
  assert.equal(
    leaked.some((e) => e.title === 'other subscriber'),
    false,
    'other subscriber events stay filtered'
  );
  assert.equal(
    leaked.some((e) => e.title === 'own payment'),
    true,
    'own events still arrive'
  );

  const setPw = await req(base, `/api/client-portal/accounts/${subA}`, {
    method: 'PUT',
    token: adminToken,
    body: { password: 'brand-new-pass' },
  });
  assert.equal(setPw.status, 200, `admin password set: ${setPw.text}`);
  const revoked = await req(base, '/api/public/portal/me', { portalToken: tokenA });
  assert.equal(revoked.status, 401, 'admin custom password revokes subscriber sessions');

  const tokenB2 = openPortalSession(subB);
  db.prepare(
    `INSERT INTO portal_otp_codes (pppoe_user_id, purpose, channel, target, code, expires_at, failed_attempts)
     VALUES (?, 'contact_update', 'sms', '09179990000', '123456', datetime('now', '+15 minutes'), 0)`
  ).run(subB);
  for (let i = 0; i < 4; i++) {
    const bad = await req(base, '/api/public/portal/contact/verify', {
      method: 'POST',
      portalToken: tokenB2,
      body: { code: '000000' },
    });
    assert.equal(bad.status, 400, `otp miss ${i + 1}`);
  }
  const locked = await req(base, '/api/public/portal/contact/verify', {
    method: 'POST',
    portalToken: tokenB2,
    body: { code: '000000' },
  });
  assert.equal(locked.status, 429, 'otp locks after 5 failures');

  const disabledId = insertSubscriber('sub.disabled', 'ACC-D', {
    status: 'disabled',
    portalPassword: 'portal-pass',
  });
  const disabledToken = openPortalSession(disabledId);
  const ext = await req(base, '/api/public/portal/extension-request', {
    method: 'POST',
    portalToken: disabledToken,
    body: {},
  });
  assert.equal(ext.status, 403, 'staff-disabled line cannot self-extend');

  const autoId = insertSubscriber('sub.auto', 'ACC-AUTO', { portalPassword: 'portal-pass' });
  db.prepare(
    `UPDATE pppoe_users SET portal_enabled = 0, portal_pin_hash = NULL, portal_disabled_by_staff = 1 WHERE id = ?`
  ).run(autoId);
  const auto = await req(base, '/api/client-portal/auto-provision', { method: 'POST', token: adminToken, body: {} });
  assert.equal(auto.status, 200, 'auto-provision');
  const afterAuto = db.prepare('SELECT portal_enabled, portal_disabled_by_staff FROM pppoe_users WHERE id = ?').get(autoId) as any;
  assert.equal(Number(afterAuto.portal_enabled), 0, 'auto-create does not re-enable staff-disabled portal accounts');
  const skipped = ensureDefaultPortalCredentials(autoId);
  assert.equal(skipped.skipped, true);

  const ticketUser = insertSubscriber('sub.ticket', 'ACC-T', { portalPassword: 'portal-pass' });
  const ticketToken = openPortalSession(ticketUser);
  const longTicket = await req(base, '/api/public/portal/ticket', {
    method: 'POST',
    portalToken: ticketToken,
    body: { description: 'x'.repeat(2001) },
  });
  assert.equal(longTicket.status, 400, 'ticket length limit');

  const resetMerchantId = insertMerchant('reset-merchant@isp.test', 'keep-this-pass', 0);
  const beforeHash = (
    db.prepare('SELECT password_hash FROM users WHERE id = ?').get(resetMerchantId) as { password_hash: string }
  ).password_hash;
  const reset = await req(base, '/api/public/merchant/forgot-password', {
    method: 'POST',
    body: { email: 'reset-merchant@isp.test', mobile: '09171234567' },
  });
  assert.ok(reset.status === 502 || reset.status === 503, `reset should fail honestly without delivery, got ${reset.status}`);
  const afterHash = (
    db.prepare('SELECT password_hash FROM users WHERE id = ?').get(resetMerchantId) as { password_hash: string }
  ).password_hash;
  assert.equal(afterHash, beforeHash, 'merchant password is unchanged when SMS/email delivery fails');

  console.log('portalSecurity.test.ts: ok');
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  process.exit(process.exitCode || 0);
}
