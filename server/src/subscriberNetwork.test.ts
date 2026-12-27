/**
 * Optical RX priority, safe OLT ONU reboot guards, and reboot RBAC / audit.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.MT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-sub-net-'));
process.env.JWT_SECRET = 'subscriber-network-test';

const { db, initSchema, migrate, seed } = await import('./db.js');
const { initExtra } = await import('./extra.js');
const { initIspOps } = await import('./ispOps.js');
const { initIspDesk } = await import('./ispDesk.js');
const { initGenieacs, rememberAcsDeviceDocs } = await import('./genieacs.js');
const { ensureOltInventory } = await import('./oltLink.js');
const { onuCache } = await import('./onuPollCache.js');
const { rebootOltOnu, OltWebError } = await import('./oltOnu.js');
const {
  unifyOptical,
  opticalBadgeFromSummary,
  decideOnuMatch,
  staffCanRebootOnu,
  staffCanRefreshOptical,
  cachedOpticalSummary,
  attachCachedOptical,
  rebootSubscriberOnu,
  rebootOltOnuByIndex,
  resetSubscriberNetworkSafetyState,
  SubscriberNetworkError,
  subscriberNetworkPayload,
} = await import('./subscriberNetwork.js');
const { markOnuCacheStale, peekCachedOnuPoll } = await import('./onuPollCache.js');
const { requiredPermissionsForApiPath } = await import('./apiPermissions.js');

initSchema();
migrate();
seed();
initExtra();
initIspOps();
initIspDesk();
initGenieacs();
ensureOltInventory(db);

// ── Optical RX priority & fallback ──────────────────────────────────────────
{
  const both = unifyOptical({
    oltRxDbm: -18.2,
    oltTxDbm: 2.1,
    oltRxHealth: 'ok',
    oltUpdatedAt: '2026-12-20T00:00:00.000Z',
    tr069RxDbm: -21.5,
    tr069TxDbm: 1.8,
    tr069RxHealth: 'warning',
    tr069UpdatedAt: '2026-12-19T00:00:00.000Z',
  });
  assert.equal(both.source, 'olt', 'OLT RX wins when both readings exist');
  assert.equal(both.rxDbm, -18.2);
  assert.equal(both.oltRxDbm, -18.2);
  assert.equal(both.tr069RxDbm, -21.5, 'TR-069 reading is kept for the dual display');
  assert.equal(both.rxHealth, 'ok');

  const fallback = unifyOptical({
    oltRxDbm: null,
    tr069RxDbm: -27.4,
    tr069RxHealth: 'warning',
    tr069UpdatedAt: '2026-12-20T01:00:00.000Z',
  });
  assert.equal(fallback.source, 'tr069', 'falls back to TR-069 when OLT RX is missing');
  assert.equal(fallback.rxDbm, -27.4);
  assert.equal(fallback.oltRxDbm, null);
  assert.equal(fallback.tr069RxDbm, -27.4);

  const empty = unifyOptical({});
  assert.equal(empty.source, null);
  assert.equal(empty.rxDbm, null);
  assert.equal(opticalBadgeFromSummary(empty), null, 'null summary stays null for list badges');
  const bothBadge = opticalBadgeFromSummary(both);
  assert.equal(bothBadge?.rxDbm, -18.2);
  assert.equal(bothBadge?.rxHealth, 'ok');
  assert.equal(bothBadge?.source, 'olt');
  assert.equal(bothBadge?.updatedAt, '2026-12-20T00:00:00.000Z');
  assert.equal(typeof bothBadge?.stale, 'boolean');
}

// ── Ambiguous ONU match is refused ──────────────────────────────────────────
{
  const onu = (id: number, mac: string, extra: Record<string, unknown> = {}) =>
    ({
      oltId: 1,
      oltName: 'OLT-A',
      cgiConfigured: true,
      polledAt: '2026-12-20T00:00:00.000Z',
      onu: {
        ponId: '0/1/1',
        onuId: id,
        name: '',
        description: '',
        mac,
        equipId: '',
        swVersion: '',
        hwVersion: '',
        runningState: 1,
        online: true,
        vendorId: '',
        onuType: '',
        rxPower: -16,
        txPower: 2,
        rxPowerRange: null,
        rxHealth: 'ok',
        distanceM: 100,
        temperatureC: 40,
        voltage: null,
        biasCurrent: null,
        uptimeSec: 10,
        ethPorts: null,
        potsPorts: null,
        subscriber: { id: 9, username: 'ana', name: 'Ana' },
        matchedVia: 'cpe-mac',
        macOffset: 0,
        matchRule: 'exact',
        macBlockCandidates: 1,
        ...extra,
      },
    }) as any;

  assert.equal(decideOnuMatch([]).ok, false);
  assert.equal(decideOnuMatch([onu(3, '14:09:DC:32:88:C9')]).ok, true, 'one exact match is usable');
  const multi = decideOnuMatch([onu(3, '14:09:DC:32:88:C9'), onu(4, '14:09:DC:32:88:CA')]);
  assert.equal(multi.ok, false);
  assert.equal(multi.ok === false && multi.ambiguous, true, 'two ONUs for one subscriber is ambiguous');
  const block = decideOnuMatch([onu(3, '14:09:DC:32:88:C9', { macBlockCandidates: 2, matchRule: 'same-block' })]);
  assert.equal(block.ok, false);
  assert.equal(block.ok === false && block.ambiguous, true, 'a contested MAC block is refused');
}

// ── Fake whitebox CGI: list + detail + reboot, with a live MAC ──────────────
const ONU_MAC = '14:09:DC:32:88:C9';
let liveMac = ONU_MAC;
let rebootCalls: { module: string; ponId: string; onuId: string }[] = [];
let onuListCalls = 0;
const server = http.createServer((req, res) => {
  const u = new URL(req.url || '', 'http://x');
  const mod = u.searchParams.get('module');
  const send = (o: unknown) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(o));
  };
  if (mod === 'onu_list_get') {
    onuListCalls += 1;
    return send({
      code: 0,
      description: 'success.',
      data: {
        PageNumber: 1,
        PageSize: 50,
        PageTotal: 1,
        list: [
          {
            PonId: '0/1/1',
            OnuId: 3,
            OnuName: 'onu3',
            Mac: liveMac,
            RunningState: 1,
          },
        ],
      },
    });
  }
  if (mod === 'onu_info_detail') {
    return send({
      code: 0,
      description: 'success.',
      data: { PonId: '0/1/1', OnuId: 3, MAC: liveMac, RxPower: -16.2, TxPower: 2.1, RunningState: 1 },
    });
  }
  if (mod === 'onu_reboot' || mod === 'onu_config') {
    rebootCalls.push({
      module: mod,
      ponId: String(u.searchParams.get('PonId') || ''),
      onuId: String(u.searchParams.get('OnuId') || ''),
    });
    return send({ code: 0, description: 'success.', data: {} });
  }
  send({ code: 1, description: 'unknown module.' });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

await assert.rejects(
  () => rebootOltOnu({ baseUrl }, { ponId: '0/1/1', onuId: 3, expectedMac: 'AA:BB:CC:DD:EE:FF' }),
  (e: unknown) => e instanceof OltWebError && /Reboot refused/.test((e as Error).message),
  'MAC mismatch blocks reboot'
);
assert.equal(rebootCalls.length, 0, 'mismatch never reaches the reboot CGI');

liveMac = 'AA:BB:CC:00:11:22';
await assert.rejects(
  () => rebootOltOnu({ baseUrl }, { ponId: '0/1/1', onuId: 3, expectedMac: ONU_MAC }),
  (e: unknown) => e instanceof OltWebError && /shifted index/.test((e as Error).message),
  'a shifted ONU index cannot reboot the wrong subscriber'
);
assert.equal(rebootCalls.length, 0, 'shifted index never reaches the reboot CGI');

liveMac = ONU_MAC;
const rebooted = await rebootOltOnu({ baseUrl }, { ponId: '0/1/1', onuId: 3, expectedMac: ONU_MAC });
assert.equal(rebooted.module, 'onu_reboot');
assert.equal(rebootCalls.length, 1);
assert.equal(rebootCalls[0].ponId, '0/1/1');

// Unsupported firmware: unknown module on both attempts.
const rejectServer = http.createServer((req, res) => {
  const u = new URL(req.url || '', 'http://x');
  const mod = u.searchParams.get('module');
  res.writeHead(200, { 'Content-Type': 'application/json' });
  if (mod === 'onu_list_get') {
    return res.end(
      JSON.stringify({
        code: 0,
        data: { PageTotal: 1, list: [{ PonId: '0/1/1', OnuId: 3, Mac: ONU_MAC, RunningState: 1 }] },
      })
    );
  }
  res.end(JSON.stringify({ code: 1, description: 'unknown module.' }));
});
await new Promise<void>((r) => rejectServer.listen(0, '127.0.0.1', r));
const rejectUrl = `http://127.0.0.1:${(rejectServer.address() as { port: number }).port}`;
await assert.rejects(
  () => rebootOltOnu({ baseUrl: rejectUrl }, { ponId: '0/1/1', onuId: 3, expectedMac: ONU_MAC }),
  (e: unknown) => e instanceof OltWebError && /does not support CGI ONU reboot/.test((e as Error).message),
  'unsupported firmware is a clean error'
);

// ── Cache-only optical badge + subscriber payload secrets ───────────────────
const oltInsert = db
  .prepare(`INSERT INTO olts (name, host, web_base_url, status) VALUES ('OLT-TEST', ?, ?, 'online')`)
  .run(baseUrl, baseUrl);
const oltId = Number(oltInsert.lastInsertRowid);
ensureOltInventory(db);

const subInsert = db
  .prepare(
    `INSERT INTO pppoe_users (username, password, customer_name, account_number, profile, status, service, cpe_mac, acs_device_id, portal_pin_hash)
     VALUES ('ana', 'secret-pass', 'Ana Cruz', 'ACC-ANA', 'UNLI50', 'Active', 'pppoe', ?, 'ACS-ANA-1', 'pin-hash')`
  )
  .run(ONU_MAC);
const subId = Number(subInsert.lastInsertRowid);

await onuCache.read(oltId, async () => ({
  onus: [
    {
      ponId: '0/1/1',
      onuId: 3,
      name: 'onu3',
      description: '',
      mac: ONU_MAC,
      equipId: '',
      swVersion: '',
      hwVersion: '',
      runningState: 1,
      online: true,
      vendorId: '',
      onuType: '',
      rxPower: -16.2,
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
      subscriber: { id: subId, username: 'ana', name: 'Ana Cruz' },
      matchedVia: 'cpe-mac' as const,
      macOffset: 0,
      matchRule: 'exact' as const,
      macBlockCandidates: 1,
    },
  ],
  total: 1,
  withOptical: 1,
  matched: 1,
  matchedByOffset: 0,
  matchedByBlock: 0,
  ambiguous: 0,
  errors: [],
  fetchedAt: '2026-12-20T02:00:00.000Z',
}));

rememberAcsDeviceDocs([
  {
    _id: 'ACS-ANA-1',
    _lastInform: new Date().toISOString(),
    InternetGatewayDevice: {
      DeviceInfo: {
        Manufacturer: { _value: 'Huawei' },
        ModelName: { _value: 'HG8145' },
        SerialNumber: { _value: 'HWTC123' },
        SoftwareVersion: { _value: 'V3' },
      },
      WANDevice: {
        1: {
          X_GponInterafceConfig: { RXPower: { _value: '-22.4' }, TXPower: { _value: '2.0' } },
        },
      },
    },
  },
]);

const badge = cachedOpticalSummary(subId);
assert.ok(badge, 'cached optical badge is present');
assert.equal(badge!.source, 'olt', 'list badge prefers OLT RX');
assert.equal(badge!.rxDbm, -16.2);
assert.equal(badge!.updatedAt, '2026-12-20T02:00:00.000Z');
assert.equal(badge!.stale, true, 'a reading older than 15 minutes is stale');

const attached = attachCachedOptical([
  { id: subId, username: 'ana' },
  { subscriberId: subId, username: 'ana' },
  { username: 'ana' },
  { mac: ONU_MAC, subscriberId: null },
]);
assert.equal(attached[0].optical?.rxDbm, -16.2, 'batch attach matches subscriber id');
assert.equal(attached[1].optical?.rxDbm, -16.2, 'batch attach matches subscriberId');
assert.equal(attached[2].optical?.rxDbm, -16.2, 'batch attach matches username for Active Connections');
assert.equal(attached[3].optical?.rxDbm, -16.2, 'unlinked IPoE lease MAC matches a cached ONU');
assert.equal(attached[0].optical?.updatedAt, '2026-12-20T02:00:00.000Z');

assert.deepEqual(
  requiredPermissionsForApiPath('/isp/subscribers/12/network'),
  ['pppoe', 'ipoe', 'network', 'tech-tools', 'map', 'dashboard', 'job-orders', 'invoices', 'portal'],
  'ipoe-only staff can open the subscriber drawer'
);

const payload = await subscriberNetworkPayload(subId, { role: 'admin' });
assert.equal(payload.id, subId);
assert.equal((payload as any).password, undefined, 'password is never returned');
assert.equal((payload as any).portal_pin_hash, undefined, 'portal pin hash is never returned');
assert.equal(payload.optical.source, 'olt');
assert.equal(payload.optical.rxDbm, -16.2);
assert.equal(payload.reboot.canReboot, true);
assert.equal(payload.reboot.oltAvailable, true);
assert.equal(payload.olt?.onuId, 3);
assert.equal(payload.optical.stale, true);

onuListCalls = 0;
const readOnlyRefresh = await subscriberNetworkPayload(subId, {
  refresh: true,
  role: 'Read-only',
  licensed: true,
});
assert.equal(onuListCalls, 0, 'read-only ?refresh=1 falls back to cache');
assert.equal(readOnlyRefresh.optical.rxDbm, -16.2);

const unlicensedRefresh = await subscriberNetworkPayload(subId, {
  refresh: true,
  role: 'admin',
  licensed: false,
});
assert.equal(onuListCalls, 0, 'unlicensed ?refresh=1 falls back to cache');
assert.equal(unlicensedRefresh.optical.rxDbm, -16.2);

resetSubscriberNetworkSafetyState();
await subscriberNetworkPayload(subId, { refresh: true, role: 'admin', licensed: true });
assert.ok(onuListCalls > 0, 'writable licensed refresh polls the OLT');
const pollsAfterFirst = onuListCalls;
await subscriberNetworkPayload(subId, { refresh: true, role: 'admin', licensed: true });
assert.equal(onuListCalls, pollsAfterFirst, '?refresh=1 cooldown skips a second live poll');
assert.equal(staffCanRefreshOptical('Read-only'), false);
assert.equal(staffCanRefreshOptical('admin'), true);

// ── RBAC + audit for subscriber ONU reboot ──────────────────────────────────
assert.equal(staffCanRebootOnu('admin'), true);
assert.equal(staffCanRebootOnu('Read-only'), false, 'viewer role cannot reboot');

db.prepare(`INSERT OR REPLACE INTO roles (name, description, permissions) VALUES ('cashier', 'Cashier', ?)`).run(
  JSON.stringify(['sales'])
);
db.prepare(`INSERT OR REPLACE INTO roles (name, description, permissions) VALUES ('field-tech', 'Field tech', ?)`).run(
  JSON.stringify(['tech-tools'])
);
assert.equal(staffCanRebootOnu('cashier'), false, 'billing-only role cannot reboot');
assert.equal(staffCanRebootOnu('field-tech'), true, 'tech-tools may reboot');

await assert.rejects(
  () => rebootSubscriberOnu({ subscriberId: subId, via: 'olt', role: 'Read-only', username: 'viewer' }),
  (e: unknown) => e instanceof SubscriberNetworkError && e.status === 403,
  'read-only reboot is forbidden'
);
const denied = db
  .prepare(`SELECT message FROM logs WHERE source = 'onu-reboot' ORDER BY id DESC LIMIT 1`)
  .get() as { message: string };
assert.match(denied.message, /viewer/, 'denied reboot is audited');
assert.match(denied.message, /forbidden/);

rebootCalls = [];
resetSubscriberNetworkSafetyState();
const ok = await rebootSubscriberOnu({
  subscriberId: subId,
  via: 'olt',
  role: 'admin',
  username: 'admin',
});
assert.equal(ok.ok, true);
assert.equal(ok.via, 'olt');
assert.equal(rebootCalls.length, 1, 'admin OLT reboot reaches the CGI after MAC check');
const audited = db
  .prepare(`SELECT message FROM logs WHERE source = 'onu-reboot' AND message LIKE '%admin%' ORDER BY id DESC LIMIT 1`)
  .get() as { message: string };
assert.match(audited.message, /via olt/);
assert.match(audited.message, /; ok$/);

const staleBadge = cachedOpticalSummary(subId);
assert.ok(staleBadge, 'cache stays readable after an OLT reboot');
assert.equal(staleBadge!.rxDbm, -16.2);
assert.equal(staleBadge!.stale, true, 'reboot marks the OLT cache stale instead of deleting it');
assert.equal(peekCachedOnuPoll(oltId)?.stale, true);

await assert.rejects(
  () => rebootSubscriberOnu({ subscriberId: subId, via: 'olt', role: 'admin', username: 'admin' }),
  (e: unknown) =>
    e instanceof SubscriberNetworkError && e.status === 429 && typeof e.retryAfterSec === 'number' && e.retryAfterSec > 0,
  'repeat ONU reboot within 60s returns 429'
);

resetSubscriberNetworkSafetyState();
rememberAcsDeviceDocs([
  {
    _id: 'ACS-ANA-1',
    _lastInform: '2020-01-01T00:00:00.000Z',
    InternetGatewayDevice: {
      DeviceInfo: { Manufacturer: { _value: 'Huawei' }, ModelName: { _value: 'HG8145' } },
    },
  },
]);
rebootCalls = [];
const fallbackOffline = await rebootSubscriberOnu({
  subscriberId: subId,
  via: 'auto',
  role: 'admin',
  username: 'admin',
});
assert.equal(fallbackOffline.via, 'olt', 'auto falls back to OLT when TR-069 is offline');
assert.equal(fallbackOffline.fallback, true);
assert.equal(fallbackOffline.fallbackFrom, 'tr069');
assert.equal(rebootCalls.length, 1);
const fallbackLog = db
  .prepare(`SELECT message FROM logs WHERE source = 'onu-reboot' ORDER BY id DESC LIMIT 1`)
  .get() as { message: string };
assert.match(fallbackLog.message, /fallback from tr069/);

resetSubscriberNetworkSafetyState();
rememberAcsDeviceDocs([
  {
    _id: 'ACS-ANA-1',
    _lastInform: new Date().toISOString(),
    InternetGatewayDevice: {
      DeviceInfo: { Manufacturer: { _value: 'Huawei' }, ModelName: { _value: 'HG8145' } },
    },
  },
]);
rebootCalls = [];
const fallbackFail = await rebootSubscriberOnu({
  subscriberId: subId,
  via: 'auto',
  role: 'admin',
  username: 'admin',
});
assert.equal(fallbackFail.via, 'olt', 'auto falls back to OLT when TR-069 reboot fails');
assert.equal(fallbackFail.fallback, true);
assert.equal(rebootCalls.length, 1);

await assert.rejects(
  () =>
    rebootOltOnuByIndex({
      oltId,
      ponId: '0/1/1',
      onuId: 3,
      expectedMac: '00:11:22:33:44:55',
      role: 'admin',
      username: 'admin',
    }),
  (e: unknown) => e instanceof SubscriberNetworkError && /MAC/.test((e as Error).message),
  'OLT panel reboot also refuses a MAC mismatch'
);

markOnuCacheStale(oltId);
assert.ok(cachedOpticalSummary(subId), 'markStale keeps the badge');

server.close();
rejectServer.close();
console.log('subscriberNetwork.test.ts: ok');
