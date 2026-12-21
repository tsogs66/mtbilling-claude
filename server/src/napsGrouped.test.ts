/**
 * GET /api/naps/grouped: PLC port order, capacity / online / optical counts,
 * and subscribers that are not assigned to any NAP box.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

process.env.MT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-naps-grouped-'));
process.env.JWT_SECRET = 'naps-grouped-test';

const { db, initSchema, migrate, seed } = await import('./db.js');
const { initExtra } = await import('./extra.js');
const { initIspOps } = await import('./ispOps.js');
const { initIspDesk } = await import('./ispDesk.js');
const { initGenieacs } = await import('./genieacs.js');
const { ensureOltInventory, createLinkedOlt } = await import('./oltLink.js');
const { onuCache } = await import('./onuPollCache.js');
const { requiredPermissionsForApiPath } = await import('./apiPermissions.js');
const { buildNapsGrouped, napsGroupedHandler, opticalHealthBucket } = await import('./napsGrouped.js');

initSchema();
migrate();
seed();
initExtra();
initIspOps();
initIspDesk();
initGenieacs();
ensureOltInventory(db);

assert.deepEqual(
  requiredPermissionsForApiPath('/naps/grouped'),
  ['pppoe', 'network', 'tech-tools', 'map'],
  'grouped NAP list is open to PPPoE, Network, Tech Tools, and Map staff'
);
assert.deepEqual(
  requiredPermissionsForApiPath('/naps/4/subscribers'),
  ['pppoe', 'network', 'tech-tools'],
  'existing per-NAP subscriber list stays on its original gate'
);

assert.equal(opticalHealthBucket(null), 'unknown');
assert.equal(opticalHealthBucket({ rxDbm: -18, rxHealth: 'ok', source: 'olt' }), 'good');
assert.equal(opticalHealthBucket({ rxDbm: -28, rxHealth: 'warning', source: 'olt' }), 'warn');
assert.equal(opticalHealthBucket({ rxDbm: -32, rxHealth: 'critical', source: 'tr069' }), 'critical');

const olt = createLinkedOlt(db, { name: 'OLT-North', host: '10.0.0.8', lat: 14.5, lng: 121.0 });
ensureOltInventory(db);

const napA = Number(
  db
    .prepare(
      `INSERT INTO naps (name, kind, ports, parent_id, code, splitter_ratio, pon_port, lat, lng)
       VALUES ('NAP-A', 'nap', 8, ?, 'A1', '1:8', 2, 14.51, 121.01)`
    )
    .run(olt.napId).lastInsertRowid
);
const napB = Number(
  db
    .prepare(
      `INSERT INTO naps (name, kind, ports, parent_id, code, splitter_ratio, pon_port, lat, lng)
       VALUES ('NAP-B', 'nap', 16, ?, 'B1', '1:16', 3, 14.52, 121.02)`
    )
    .run(olt.napId).lastInsertRowid
);

const addSub = (row: {
  username: string;
  name: string;
  napId: number | null;
  port: string | null;
  online: number;
  mac?: string | null;
  service?: string;
  contact?: string;
}) =>
  Number(
    db
      .prepare(
        `INSERT INTO pppoe_users
           (username, password, customer_name, profile, status, service, nap_id, plc_port, online, cpe_mac, contact, onu_serial, address)
         VALUES (?, 'x', ?, 'UNLI50', 'Active', ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.username,
        row.name,
        row.service || 'pppoe',
        row.napId,
        row.port,
        row.online,
        row.mac || null,
        row.contact || null,
        row.mac ? `SN-${row.username}` : null,
        `${row.name} street`
      ).lastInsertRowid
  );

// Insert out of PLC order so the payload has to sort.
const zed = addSub({ username: 'zed', name: 'Zed Cruz', napId: napA, port: '8', online: 1, mac: 'AA:00:00:00:00:08' });
const ana = addSub({ username: 'ana', name: 'Ana Reyes', napId: napA, port: '2', online: 0, mac: 'AA:00:00:00:00:02', contact: '09170000002' });
const mia = addSub({ username: 'mia', name: 'Mia Santos', napId: napA, port: '10', online: 1, mac: 'AA:00:00:00:00:10', service: 'ipoe' });
const ben = addSub({ username: 'ben', name: 'Ben Lopez', napId: napB, port: '1', online: 1, mac: 'AA:00:00:00:00:11' });
const free = addSub({
  username: 'free',
  name: 'Free Agent',
  napId: null,
  port: null,
  online: 0,
  mac: 'AA:00:00:00:00:99',
  contact: '09179999999',
});

const onu = (
  id: number,
  mac: string,
  subscriber: { id: number; username: string; name: string },
  rxPower: number,
  rxHealth: 'ok' | 'warning' | 'critical' | 'unknown'
) => ({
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
  rxPower,
  txPower: 2,
  rxPowerRange: null,
  rxHealth,
  distanceM: 100,
  temperatureC: 40,
  voltage: null,
  biasCurrent: null,
  uptimeSec: 10,
  ethPorts: null,
  potsPorts: null,
  subscriber,
  matchedVia: 'cpe-mac' as const,
  macOffset: 0,
  matchRule: 'exact' as const,
  macBlockCandidates: 1,
});

await onuCache.read(olt.oltId, async () => ({
  onus: [
    onu(2, 'AA:00:00:00:00:02', { id: ana, username: 'ana', name: 'Ana Reyes' }, -18.2, 'ok'),
    onu(8, 'AA:00:00:00:00:08', { id: zed, username: 'zed', name: 'Zed Cruz' }, -28.1, 'warning'),
    onu(10, 'AA:00:00:00:00:10', { id: mia, username: 'mia', name: 'Mia Santos' }, -31.4, 'critical'),
    onu(1, 'AA:00:00:00:00:11', { id: ben, username: 'ben', name: 'Ben Lopez' }, -19.0, 'ok'),
  ],
  total: 4,
  withOptical: 4,
  matched: 4,
  matchedByOffset: 0,
  matchedByBlock: 0,
  ambiguous: 0,
  errors: [],
  fetchedAt: '2026-12-20T00:00:00.000Z',
}));

const payload = buildNapsGrouped();
assert.equal(payload.naps.length, 2, 'only NAP boxes, not the OLT pin');
assert.equal(payload.summary.napCount, 2);
assert.equal(payload.summary.assignedSubscribers, 4);
assert.equal(payload.summary.unassignedSubscribers, 1);
assert.equal(payload.summary.online, 3);
assert.equal(payload.summary.offline, 2);
assert.equal(payload.summary.weakRx, 1);
assert.equal(payload.summary.criticalRx, 1);
assert.equal(payload.summary.weakCriticalRx, 2);

const boxA = payload.naps.find((n) => n.id === napA);
assert.ok(boxA, 'NAP-A is present');
assert.equal(boxA!.code, 'A1');
assert.equal(boxA!.oltName, 'OLT-North');
assert.equal(boxA!.ponPort, 2);
assert.equal(boxA!.splitterRatio, '1:8');
assert.equal(boxA!.totalPorts, 8);
assert.equal(boxA!.usedPorts, 3);
assert.equal(boxA!.online, 2);
assert.equal(boxA!.offline, 1);
assert.deepEqual(boxA!.optical, { good: 1, warn: 1, critical: 1, unknown: 0 });
assert.deepEqual(
  boxA!.subscribers.map((s) => s.plcPort),
  ['2', '8', '10'],
  'subscribers are ordered by PLC port ascending'
);
assert.equal(boxA!.subscribers[0].username, 'ana');
assert.equal(boxA!.subscribers[0].name, 'Ana Reyes');
assert.equal(boxA!.subscribers[0].contact, '09170000002');
assert.equal(boxA!.subscribers[0].optical?.rxHealth, 'ok');
assert.equal(boxA!.subscribers[1].optical?.rxHealth, 'warning');
assert.equal(boxA!.subscribers[2].service, 'ipoe');
assert.equal(boxA!.subscribers[2].optical?.rxHealth, 'critical');
assert.equal(boxA!.lat, 14.51);
assert.equal(boxA!.lng, 121.01);

const boxB = payload.naps.find((n) => n.id === napB);
assert.ok(boxB);
assert.equal(boxB!.usedPorts, 1);
assert.equal(boxB!.totalPorts, 16);
assert.deepEqual(boxB!.optical, { good: 1, warn: 0, critical: 0, unknown: 0 });

assert.equal(payload.unassigned.length, 1);
assert.equal(payload.unassigned[0].id, free);
assert.equal(payload.unassigned[0].username, 'free');
assert.equal(payload.unassigned[0].napId, null);
assert.equal(payload.unassigned[0].optical, null, 'unassigned subscriber with no cached ONU stays unknown');
assert.equal(payload.unassigned[0].phone, '09179999999');

// Same payload over HTTP, matching the live route.
const app = express();
app.get('/api/naps/grouped', napsGroupedHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const addr = server.address();
const port = typeof addr === 'object' && addr ? addr.port : 0;
const httpPayload = await new Promise<any>((resolve, reject) => {
  http
    .get(`http://127.0.0.1:${port}/api/naps/grouped`, (res) => {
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
await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));

assert.equal(httpPayload.naps[0].subscribers.length + httpPayload.naps[1].subscribers.length, 4);
assert.deepEqual(
  httpPayload.naps.find((n: any) => n.id === napA).subscribers.map((s: any) => s.username),
  ['ana', 'zed', 'mia']
);
assert.equal(httpPayload.unassigned[0].username, 'free');
assert.equal(httpPayload.summary.weakCriticalRx, 2);

console.log('napsGrouped.test.ts: ok');
