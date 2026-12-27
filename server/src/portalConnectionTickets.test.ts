/**
 * Cache-only subscriber optical health, outage targeting + resolve/expiry,
 * ticket connection snapshots, and self-service ONU reboot guards.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import bcrypt from 'bcryptjs';

process.env.MT_SKIP_LISTEN = '1';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const { db } = await import('./db.js');
const { app } = await import('./index.js');
const { onuCache } = await import('./onuPollCache.js');
const { ensureOltInventory } = await import('./oltLink.js');
const { resetSubscriberNetworkSafetyState } = await import('./subscriberNetwork.js');
const { subscriberPortalOpticalHealth } = await import('./portalConnection.js');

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

function insertSubscriber(
  username: string,
  account: string,
  extra: Record<string, unknown> = {}
) {
  const info = db
    .prepare(
      `INSERT INTO pppoe_users (
         username, password, customer_name, account_number, profile, status, subscription_due,
         price, contact, email, service, portal_enabled, portal_pin_hash, portal_must_change_password,
         nap_id, cpe_mac, online
       ) VALUES (?, 'pppoe-secret', ?, ?, 'UNLI50', ?, date('now', '+5 day'), 500, ?, ?, 'pppoe', 1, ?, 0, ?, ?, ?)`
    )
    .run(
      username,
      extra.customer_name || username,
      account,
      extra.status || 'Active',
      extra.contact || '09170001111',
      extra.email || `${username}@example.com`,
      extra.hash || bcrypt.hashSync('portal-pass', 4),
      extra.nap_id ?? null,
      extra.cpe_mac ?? null,
      extra.online ?? 1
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

function onuFixture(opts: {
  onuId: number;
  mac: string;
  subscriberId: number;
  username: string;
  name: string;
  rxPower?: number;
  extra?: Record<string, unknown>;
}) {
  return {
    ponId: '0/1/1',
    onuId: opts.onuId,
    name: `onu${opts.onuId}`,
    description: '',
    mac: opts.mac,
    equipId: '',
    swVersion: '',
    hwVersion: '',
    runningState: 1,
    online: true,
    vendorId: '',
    onuType: '',
    rxPower: opts.rxPower ?? -18.2,
    txPower: 2.1,
    rxPowerRange: null,
    rxHealth: 'ok' as const,
    distanceM: 120,
    temperatureC: 41,
    voltage: null,
    biasCurrent: null,
    uptimeSec: 99,
    ethPorts: null,
    potsPorts: null,
    subscriber: { id: opts.subscriberId, username: opts.username, name: opts.name },
    matchedVia: 'cpe-mac' as const,
    macOffset: 0,
    matchRule: 'exact' as const,
    macBlockCandidates: 1,
    ...(opts.extra || {}),
  };
}

const ONU_MAC = '14:09:DC:32:88:C9';
let onuListCalls = 0;
let rebootCalls = 0;
const oltServer = http.createServer((req, res) => {
  const u = new URL(req.url || '', 'http://x');
  const mod = u.searchParams.get('module');
  res.writeHead(200, { 'Content-Type': 'application/json' });
  if (mod === 'onu_list_get') {
    onuListCalls += 1;
    return res.end(
      JSON.stringify({
        code: 0,
        data: {
          PageTotal: 1,
          list: [{ PonId: '0/1/1', OnuId: 3, Mac: ONU_MAC, RunningState: 1 }],
        },
      })
    );
  }
  if (mod === 'onu_info_detail') {
    return res.end(
      JSON.stringify({
        code: 0,
        data: { PonId: '0/1/1', OnuId: 3, MAC: ONU_MAC, RxPower: -18.2, TxPower: 2.1, RunningState: 1 },
      })
    );
  }
  if (mod === 'onu_reboot' || mod === 'onu_config') {
    rebootCalls += 1;
    return res.end(JSON.stringify({ code: 0, data: {} }));
  }
  res.end(JSON.stringify({ code: 1, description: 'unknown module.' }));
});
await new Promise<void>((r) => oltServer.listen(0, '127.0.0.1', r));
const oltUrl = `http://127.0.0.1:${(oltServer.address() as { port: number }).port}`;

const { server, base } = await listen();

try {
  const adminLogin = await req(base, '/api/login', {
    method: 'POST',
    body: { username: 'admin', password: 'admin123' },
  });
  assert.equal(adminLogin.status, 200, 'admin login');
  const adminToken = adminLogin.json.token as string;

  const napInsert = db
    .prepare(`INSERT INTO naps (name, code, kind, ports, status) VALUES ('NAP-PORTAL', 'NP1', 'nap', 16, 'active')`)
    .run();
  const napId = Number(napInsert.lastInsertRowid);

  const subA = insertSubscriber('porta', 'ACC-A', { nap_id: napId, cpe_mac: ONU_MAC, customer_name: 'Port A' });
  const subB = insertSubscriber('portb', 'ACC-B', {
    nap_id: napId,
    cpe_mac: '14:09:DC:32:88:CA',
    customer_name: 'Port B',
  });
  const tokenA = openPortalSession(subA);
  const tokenB = openPortalSession(subB);

  const oltInsert = db
    .prepare(`INSERT INTO olts (name, host, web_base_url, status) VALUES ('OLT-PORTAL', ?, ?, 'online')`)
    .run(oltUrl, oltUrl);
  const oltId = Number(oltInsert.lastInsertRowid);
  ensureOltInventory(db);

  onuCache.put(oltId, {
    onus: [
      onuFixture({
        onuId: 3,
        mac: ONU_MAC,
        subscriberId: subA,
        username: 'porta',
        name: 'Port A',
        rxPower: -18.2,
      }),
    ],
    total: 1,
    withOptical: 1,
    matched: 1,
    matchedByOffset: 0,
    matchedByBlock: 0,
    ambiguous: 0,
    fetchedAt: new Date().toISOString(),
    errors: [],
  });

  const callsBefore = onuListCalls;
  const conn = await req(base, '/api/public/portal/connection', { portalToken: tokenA });
  assert.equal(conn.status, 200, 'connection summary');
  assert.equal(conn.json.cached, true);
  assert.equal(conn.json.optical?.cached, true);
  assert.equal(conn.json.optical?.rxDbm, -18.2);
  assert.equal(conn.json.optical?.healthLabel, 'Healthy');
  assert.equal(conn.json.optical?.onuOnline, true);
  assert.ok(conn.json.optical?.readingAgeLabel, 'reading age is present');
  assert.equal(onuListCalls, callsBefore, 'portal connection never live-polls the OLT');

  const helper = subscriberPortalOpticalHealth(subA, { sessionOnline: true });
  assert.equal(helper.health, 'healthy');
  assert.equal(helper.cached, true);

  db.prepare(
    `INSERT INTO usage_daily (subject_type, subject_key, day, rx_bytes, tx_bytes, peak_rx_bps, peak_tx_bps)
     VALUES ('pppoe', 'porta', date('now'), 1500000, 250000, 1000, 200)`
  ).run();
  const connHist = await req(base, '/api/public/portal/connection', { portalToken: tokenA });
  assert.ok(Array.isArray(connHist.json.history), 'connection still returns usage history');

  const send = await req(base, '/api/outage-notices/send', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Fiber cut',
      body: 'Crew is on the way',
      napIds: [napId],
      clientIds: [subA],
      channels: ['sms'],
    },
  });
  assert.equal(send.status, 201, `subset notice send: ${send.text}`);
  const noticeId = Number(send.json.id);

  const noticesA = await req(base, '/api/public/portal/outage-notices', { portalToken: tokenA });
  const noticesB = await req(base, '/api/public/portal/outage-notices', { portalToken: tokenB });
  assert.equal(noticesA.json.notices?.some((n: any) => n.id === noticeId), true, 'targeted subscriber sees the notice');
  assert.equal(
    noticesB.json.notices?.some((n: any) => n.id === noticeId),
    false,
    'other subscriber on the same NAP does not see a subset notice'
  );

  const expiry = await req(base, `/api/outage-notices/${noticeId}/expiry`, {
    method: 'PUT',
    token: adminToken,
    body: { expiresAt: '2000-01-01T00:00:00.000Z' },
  });
  assert.equal(expiry.status, 200, 'expiry can be set');
  const afterExpiry = await req(base, '/api/public/portal/outage-notices', { portalToken: tokenA });
  assert.equal(
    afterExpiry.json.notices?.some((n: any) => n.id === noticeId),
    false,
    'expired notice is hidden'
  );

  const send2 = await req(base, '/api/outage-notices/send', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Restored soon',
      body: 'Work continues',
      napIds: [napId],
      clientIds: [subA],
      channels: ['sms'],
    },
  });
  const noticeId2 = Number(send2.json.id);
  const resolved = await req(base, `/api/outage-notices/${noticeId2}/resolve`, {
    method: 'POST',
    token: adminToken,
    body: {},
  });
  assert.equal(resolved.status, 200, 'resolve succeeds');
  const afterResolve = await req(base, '/api/public/portal/outage-notices', { portalToken: tokenA });
  assert.equal(
    afterResolve.json.notices?.some((n: any) => n.id === noticeId2),
    false,
    'resolved notice is hidden'
  );

  const ticket = await req(base, '/api/public/portal/ticket', {
    method: 'POST',
    portalToken: tokenA,
    body: { description: 'No internet since morning' },
  });
  assert.equal(ticket.status, 201, `ticket create: ${ticket.text}`);
  const job = db.prepare('SELECT description FROM job_orders WHERE id = ?').get(ticket.json.id) as {
    description?: string;
  };
  assert.match(String(job?.description || ''), /Connection snapshot/);
  assert.match(String(job?.description || ''), /Optical RX: -18\.2 dBm/);
  assert.match(String(job?.description || ''), /Health: Healthy/);
  assert.match(String(job?.description || ''), /Reading age:/);

  db.prepare(`UPDATE job_orders SET status = 'completed' WHERE id = ?`).run(ticket.json.id);
  const me = await req(base, '/api/public/portal/me', { portalToken: tokenA });
  assert.equal(
    (me.json.closedJobs || []).some((j: any) => Number(j.id) === Number(ticket.json.id)),
    true,
    'closed tickets appear in portal history'
  );

  resetSubscriberNetworkSafetyState();
  const rebootOff = await req(base, '/api/public/portal/onu-reboot', {
    method: 'POST',
    portalToken: tokenA,
    body: {},
  });
  assert.equal(rebootOff.status, 403, 'self-service reboot is off by default');
  assert.equal(rebootOff.json.code, 'reboot-disabled');

  db.prepare(`UPDATE app_settings SET portal_self_onu_reboot = 1 WHERE id = 1`).run();

  db.prepare(`UPDATE pppoe_users SET status = 'Disabled' WHERE id = ?`).run(subA);
  const rebootBlocked = await req(base, '/api/public/portal/onu-reboot', {
    method: 'POST',
    portalToken: tokenA,
    body: {},
  });
  assert.equal(rebootBlocked.status, 403, 'billing-disabled line cannot self-reboot');
  assert.equal(rebootBlocked.json.code, 'line-blocked');
  db.prepare(`UPDATE pppoe_users SET status = 'Active' WHERE id = ?`).run(subA);

  onuCache.put(oltId, {
    onus: [
      onuFixture({
        onuId: 3,
        mac: ONU_MAC,
        subscriberId: subA,
        username: 'porta',
        name: 'Port A',
      }),
      onuFixture({
        onuId: 4,
        mac: '14:09:DC:32:88:CB',
        subscriberId: subA,
        username: 'porta',
        name: 'Port A',
      }),
    ],
    total: 2,
    withOptical: 2,
    matched: 2,
    matchedByOffset: 0,
    matchedByBlock: 0,
    ambiguous: 1,
    fetchedAt: new Date().toISOString(),
    errors: [],
  });
  const rebootAmbiguous = await req(base, '/api/public/portal/onu-reboot', {
    method: 'POST',
    portalToken: tokenA,
    body: {},
  });
  assert.equal(rebootAmbiguous.status, 400, 'ambiguous OLT match is refused');
  assert.equal(rebootAmbiguous.json.code, 'onu-ambiguous');

  onuCache.put(oltId, {
    onus: [
      onuFixture({
        onuId: 3,
        mac: ONU_MAC,
        subscriberId: subA,
        username: 'porta',
        name: 'Port A',
      }),
    ],
    total: 1,
    withOptical: 1,
    matched: 1,
    matchedByOffset: 0,
    matchedByBlock: 0,
    ambiguous: 0,
    fetchedAt: new Date().toISOString(),
    errors: [],
  });
  resetSubscriberNetworkSafetyState();
  const rebootOk = await req(base, '/api/public/portal/onu-reboot', {
    method: 'POST',
    portalToken: tokenA,
    body: {},
  });
  assert.equal(rebootOk.status, 200, `first self-service reboot: ${rebootOk.text}`);
  const rebootCool = await req(base, '/api/public/portal/onu-reboot', {
    method: 'POST',
    portalToken: tokenA,
    body: {},
  });
  assert.equal(rebootCool.status, 429, 'repeat reboot hits the 60-second cooldown');
  assert.equal(rebootCool.json.code, 'reboot-cooldown');
  assert.ok(rebootCalls >= 1, 'successful reboot reached the OLT CGI');

  console.log('portalConnectionTickets.test.ts passed');
} finally {
  server.close();
  oltServer.close();
}
