/**
 * GET /api/olts/optical-health: cache-only health buckets, unmatched ONUs,
 * subscriber-only rows, and per-OLT / per-PON summaries.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

process.env.MT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-optical-health-'));
process.env.JWT_SECRET = 'optical-health-test';

const { db, initSchema, migrate, seed } = await import('./db.js');
const { initExtra } = await import('./extra.js');
const { initIspOps } = await import('./ispOps.js');
const { initIspDesk } = await import('./ispDesk.js');
const { initGenieacs } = await import('./genieacs.js');
const { ensureOltInventory, createLinkedOlt } = await import('./oltLink.js');
const { onuCache, markOnuCacheStale } = await import('./onuPollCache.js');
const { requiredPermissionsForApiPath } = await import('./apiPermissions.js');
const {
  buildOpticalHealth,
  classifyOpticalHealth,
  opticalHealthHandler,
  opticalHealthSummaryPayload,
  opticalRxBucket,
  wantsOpticalHealthSummaryOnly,
} = await import('./opticalHealth.js');

initSchema();
migrate();
seed();
initExtra();
initIspOps();
initIspDesk();
initGenieacs();
ensureOltInventory(db);
db.exec('DELETE FROM pppoe_users');

assert.deepEqual(
  requiredPermissionsForApiPath('/olts/optical-health'),
  ['pppoe', 'network', 'tech-tools', 'map'],
  'optical health is open to the same staff as /naps/grouped'
);
assert.deepEqual(requiredPermissionsForApiPath('/olts'), ['network'], 'generic OLT list stays on network');

assert.equal(opticalRxBucket(null), 'unknown');
assert.equal(opticalRxBucket(-18.2, 'ok'), 'ok');
assert.equal(opticalRxBucket(-28.1, 'warning'), 'warning');
assert.equal(opticalRxBucket(-32, 'critical'), 'critical');
assert.equal(opticalRxBucket(-31.5, null), 'critical');
assert.equal(opticalRxBucket(-28, null), 'warning');
assert.equal(opticalRxBucket(-18, null), 'ok');
assert.equal(opticalRxBucket(-34, null, [-40, -35, -30, -1, 1, 6]), 'warning');
assert.equal(opticalRxBucket(-36, null, [-40, -35, -30, -1, 1, 6]), 'critical');

assert.equal(classifyOpticalHealth({ onuOnline: true, rxDbm: -18, rxHealth: 'ok', stale: false }), 'healthy');
assert.equal(classifyOpticalHealth({ onuOnline: true, rxDbm: -28, rxHealth: 'warning', stale: false }), 'needs-attention');
assert.equal(classifyOpticalHealth({ onuOnline: true, rxDbm: -32, rxHealth: 'critical', stale: false }), 'unhealthy');
assert.equal(classifyOpticalHealth({ onuOnline: true, rxDbm: -18, rxHealth: 'ok', stale: true }), 'needs-attention');
assert.equal(classifyOpticalHealth({ onuOnline: false, rxDbm: -18, rxHealth: 'ok', stale: false }), 'offline');
assert.equal(classifyOpticalHealth({ onuOnline: true, rxDbm: null, rxHealth: 'unknown', stale: false }), 'unknown');
assert.equal(
  classifyOpticalHealth({ onuOnline: null, rxDbm: -18, rxHealth: 'ok', stale: false }),
  'healthy',
  'subscriber-only rows classify by optical reading'
);
assert.equal(classifyOpticalHealth({ onuOnline: null, rxDbm: null, rxHealth: null, stale: false }), 'unknown');

assert.equal(wantsOpticalHealthSummaryOnly({}), false);
assert.equal(wantsOpticalHealthSummaryOnly({ summaryOnly: '1' }), true);
assert.equal(wantsOpticalHealthSummaryOnly({ summaryOnly: 'true' }), true);
assert.equal(wantsOpticalHealthSummaryOnly({ summaryOnly: '0' }), false);

const oltNorth = createLinkedOlt(db, { name: 'OLT-North', host: '10.0.0.8', lat: 14.5, lng: 121.0 });
const oltSouth = createLinkedOlt(db, { name: 'OLT-South', host: '10.0.0.9', lat: 14.6, lng: 121.1 });
ensureOltInventory(db);

const napA = Number(
  db
    .prepare(
      `INSERT INTO naps (name, kind, ports, parent_id, code, splitter_ratio, pon_port, lat, lng)
       VALUES ('NAP-A', 'nap', 8, ?, 'A1', '1:8', 1, 14.51, 121.01)`
    )
    .run(oltNorth.napId).lastInsertRowid
);
const napB = Number(
  db
    .prepare(
      `INSERT INTO naps (name, kind, ports, parent_id, code, splitter_ratio, pon_port, lat, lng)
       VALUES ('NAP-B', 'nap', 8, ?, 'B1', '1:8', 2, 14.61, 121.11)`
    )
    .run(oltSouth.napId).lastInsertRowid
);

const addSub = (row: {
  username: string;
  name: string;
  napId: number | null;
  port: string | null;
  online: number;
  mac?: string | null;
  status?: string;
  service?: string;
}) =>
  Number(
    db
      .prepare(
        `INSERT INTO pppoe_users
           (username, password, customer_name, profile, status, service, nap_id, plc_port, online, cpe_mac, onu_serial)
         VALUES (?, 'x', ?, 'UNLI50', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.username,
        row.name,
        row.status || 'Active',
        row.service || 'pppoe',
        row.napId,
        row.port,
        row.online,
        row.mac || null,
        row.mac ? `SN-${row.username}` : null
      ).lastInsertRowid
  );

const healthyId = addSub({
  username: 'healthy',
  name: 'Healthy Sub',
  napId: napA,
  port: '1',
  online: 1,
  mac: 'AA:00:00:00:00:01',
});
const weakId = addSub({
  username: 'weak',
  name: 'Weak Sub',
  napId: napA,
  port: '2',
  online: 1,
  mac: 'AA:00:00:00:00:02',
});
const critId = addSub({
  username: 'crit',
  name: 'Critical Sub',
  napId: napA,
  port: '3',
  online: 0,
  mac: 'AA:00:00:00:00:03',
});
const offlineId = addSub({
  username: 'offline',
  name: 'Offline Sub',
  napId: napB,
  port: '1',
  online: 0,
  mac: 'AA:00:00:00:00:04',
});
const darkId = addSub({
  username: 'dark',
  name: 'Dark Sub',
  napId: napB,
  port: '2',
  online: 1,
  mac: 'AA:00:00:00:00:05',
});
const lonelyId = addSub({
  username: 'lonely',
  name: 'No ONU Sub',
  napId: napA,
  port: '8',
  online: 1,
  mac: 'AA:00:00:00:00:99',
});
addSub({
  username: 'disabled',
  name: 'Disabled Sub',
  napId: napA,
  port: '7',
  online: 0,
  mac: 'AA:00:00:00:00:77',
  status: 'Disabled',
});

const onu = (
  id: number,
  ponId: string,
  mac: string,
  subscriber: { id: number; username: string; name: string } | null,
  rxPower: number | null,
  rxHealth: 'ok' | 'warning' | 'critical' | 'unknown',
  online = true
) => ({
  ponId,
  onuId: id,
  name: '',
  description: '',
  mac,
  equipId: '',
  swVersion: '',
  hwVersion: '',
  runningState: online ? 1 : 0,
  online,
  vendorId: '',
  onuType: '',
  rxPower,
  txPower: rxPower == null ? null : 2.1,
  rxPowerRange: null as number[] | null,
  rxHealth,
  distanceM: 120,
  temperatureC: 41,
  voltage: null,
  biasCurrent: null,
  uptimeSec: online ? 100 : 0,
  ethPorts: null,
  potsPorts: null,
  subscriber,
  matchedVia: subscriber ? ('cpe-mac' as const) : null,
  macOffset: subscriber ? 0 : null,
  matchRule: subscriber ? ('exact' as const) : null,
  macBlockCandidates: subscriber ? 1 : 0,
});

onuCache.put(oltNorth.oltId, {
  onus: [
    onu(1, '0/1/1', 'AA:00:00:00:00:01', { id: healthyId, username: 'healthy', name: 'Healthy Sub' }, -18.2, 'ok'),
    onu(2, '0/1/1', 'AA:00:00:00:00:02', { id: weakId, username: 'weak', name: 'Weak Sub' }, -28.4, 'warning'),
    onu(3, '0/1/2', 'AA:00:00:00:00:03', { id: critId, username: 'crit', name: 'Critical Sub' }, -31.8, 'critical'),
    onu(9, '0/1/2', 'AA:00:00:00:00:09', null, -19.0, 'ok'),
  ],
  total: 4,
  withOptical: 4,
  matched: 3,
  matchedByOffset: 0,
  matchedByBlock: 0,
  ambiguous: 0,
  errors: [],
  fetchedAt: '2026-12-26T12:00:00.000Z',
});

onuCache.put(oltSouth.oltId, {
  onus: [
    onu(4, '0/2/1', 'AA:00:00:00:00:04', { id: offlineId, username: 'offline', name: 'Offline Sub' }, -17.0, 'ok', false),
    onu(5, '0/2/1', 'AA:00:00:00:00:05', { id: darkId, username: 'dark', name: 'Dark Sub' }, null, 'unknown'),
  ],
  total: 2,
  withOptical: 1,
  matched: 2,
  matchedByOffset: 0,
  matchedByBlock: 0,
  ambiguous: 0,
  errors: [],
  fetchedAt: '2026-12-26T12:05:00.000Z',
});

const payload = buildOpticalHealth();
assert.equal(payload.opticalCacheUpdatedAt, '2026-12-26T12:05:00.000Z');
assert.equal(payload.summary.oltCount >= 2, true);
assert.equal(payload.summary.polledOltCount, 2);
assert.equal(payload.summary.unmatchedOnus, 1);

const byUser = (username: string) => payload.items.find((row) => row.username === username);
const healthy = byUser('healthy');
const weak = byUser('weak');
const crit = byUser('crit');
const offline = byUser('offline');
const dark = byUser('dark');
const lonely = byUser('lonely');
const unmatched = payload.items.find((row) => row.rowKind === 'unmatched-onu');

assert.ok(healthy);
assert.equal(healthy!.health, 'healthy');
assert.equal(healthy!.matched, true);
assert.equal(healthy!.rowKind, 'matched');
assert.equal(healthy!.onuOnline, true);
assert.equal(healthy!.sessionOnline, true);
assert.equal(healthy!.napName, 'NAP-A');
assert.equal(healthy!.oltName, 'OLT-North');
assert.equal(healthy!.belowStandard, false);
assert.equal(healthy!.optical?.rxDbm, -18.2);

assert.ok(weak);
assert.equal(weak!.health, 'needs-attention');
assert.equal(weak!.belowStandard, true);

assert.ok(crit);
assert.equal(crit!.health, 'unhealthy');
assert.equal(crit!.belowStandard, true);
assert.equal(crit!.sessionOnline, false, 'billing/session offline is distinct from ONU health');

assert.ok(offline);
assert.equal(offline!.health, 'offline');
assert.equal(offline!.onuOnline, false);
assert.equal(offline!.belowStandard, false);

assert.ok(dark);
assert.equal(dark!.health, 'unknown');
assert.equal(dark!.rxPower, null);
assert.equal(dark!.optical, null);

assert.ok(lonely);
assert.equal(lonely!.rowKind, 'unmatched-subscriber');
assert.equal(lonely!.matched, false);
assert.equal(lonely!.onuOnline, null);
assert.equal(lonely!.sessionOnline, true);
assert.equal(lonely!.health, 'unknown');
assert.equal(lonely!.subscriberId, lonelyId);

assert.ok(unmatched);
assert.equal(unmatched!.matched, false);
assert.equal(unmatched!.subscriberId, null);
assert.equal(unmatched!.health, 'healthy');
assert.equal(unmatched!.mac, 'AA:00:00:00:00:09');
assert.equal(unmatched!.oltId, oltNorth.oltId);

assert.equal(
  payload.items.some((row) => row.username === 'disabled'),
  false,
  'disabled subscribers without a matched ONU stay off the billable unmatched list'
);

assert.equal(payload.summary.healthy, 2, 'matched healthy + unmatched ONU healthy');
assert.equal(payload.summary.needsAttention, 1);
assert.equal(payload.summary.unhealthy, 1);
assert.equal(payload.summary.offline, 1);
assert.equal(payload.summary.unknown, 2, 'dark ONU + unmatched subscriber with no reading');
assert.equal(payload.summary.belowStandard, 2);
assert.equal(payload.summary.total, 7);

const north = payload.byOlt.find((row) => row.oltId === oltNorth.oltId);
const south = payload.byOlt.find((row) => row.oltId === oltSouth.oltId);
assert.ok(north);
assert.ok(south);
assert.equal(north!.total, 4);
assert.equal(north!.healthy, 2);
assert.equal(north!.needsAttention, 1);
assert.equal(north!.unhealthy, 1);
assert.equal(north!.updatedAt, '2026-12-26T12:00:00.000Z');
assert.equal(south!.total, 2);
assert.equal(south!.offline, 1);
assert.equal(south!.unknown, 1);

const pon11 = payload.byPon.find((row) => row.oltId === oltNorth.oltId && row.ponId === '0/1/1');
const pon12 = payload.byPon.find((row) => row.oltId === oltNorth.oltId && row.ponId === '0/1/2');
const pon21 = payload.byPon.find((row) => row.oltId === oltSouth.oltId && row.ponId === '0/2/1');
assert.ok(pon11);
assert.ok(pon12);
assert.ok(pon21);
assert.equal(pon11!.total, 2);
assert.equal(pon11!.healthy, 1);
assert.equal(pon11!.needsAttention, 1);
assert.equal(pon12!.unhealthy, 1);
assert.equal(pon12!.healthy, 1);
assert.equal(pon21!.offline, 1);
assert.equal(pon21!.unknown, 1);

assert.equal(payload.items[0].health, 'offline', 'default order is worst health first');

markOnuCacheStale(oltNorth.oltId);
const stalePayload = buildOpticalHealth();
const staleHealthy = stalePayload.items.find((row) => row.username === 'healthy');
assert.ok(staleHealthy);
assert.equal(staleHealthy!.stale, true);
assert.equal(staleHealthy!.health, 'needs-attention', 'a stale but otherwise ok reading needs attention');
assert.equal(staleHealthy!.belowStandard, false, 'stale ok RX is not below-standard');
const staleNorth = stalePayload.byOlt.find((row) => row.oltId === oltNorth.oltId);
assert.equal(staleNorth!.stale, 4);

const app = express();
app.get('/api/olts/optical-health', opticalHealthHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const addr = server.address();
const port = typeof addr === 'object' && addr ? addr.port : 0;
function getJson(url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            assert.equal(res.statusCode, 200);
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on('error', reject);
  });
}

const httpPayload = await getJson(`http://127.0.0.1:${port}/api/olts/optical-health`);
const summaryPayload = await getJson(`http://127.0.0.1:${port}/api/olts/optical-health?summaryOnly=1`);
await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));

assert.equal(httpPayload.summary.unmatchedOnus, 1);
assert.equal(httpPayload.items.length, stalePayload.items.length);
assert.ok(Array.isArray(httpPayload.byPon));

assert.deepEqual(summaryPayload.summary, httpPayload.summary);
assert.equal(summaryPayload.opticalCacheUpdatedAt, httpPayload.opticalCacheUpdatedAt);
assert.equal('items' in summaryPayload, false, 'summaryOnly omits the full item list');
assert.equal('byOlt' in summaryPayload, false);
assert.equal('byPon' in summaryPayload, false);
assert.deepEqual(opticalHealthSummaryPayload(stalePayload), {
  summary: stalePayload.summary,
  opticalCacheUpdatedAt: stalePayload.opticalCacheUpdatedAt,
});

console.log('opticalHealth.test.ts: ok');
