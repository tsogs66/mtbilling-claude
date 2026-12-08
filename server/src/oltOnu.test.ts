/**
 * Per-ONU polling over the OLT's web CGI.
 *
 * The fixtures are the exact payloads a live WK-OLT-8PE returned, so a change
 * that breaks the field mapping fails here rather than on someone's plant.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.MT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-oltonu-'));
process.env.JWT_SECRET = 'olt-onu-test';

const { db, initSchema, migrate, seed } = await import('./db.js');
const { initExtra } = await import('./extra.js');
const { initIspOps } = await import('./ispOps.js');
const { initIspDesk } = await import('./ispDesk.js');
const { initGenieacs } = await import('./genieacs.js');
// Same order as index.ts: cpe_mac comes from initGenieacs, onu_serial from
// initIspDesk, and ONU→subscriber matching reads both.
initSchema();
migrate();
seed();
initExtra();
initIspOps();
initIspDesk();
initGenieacs();

const { pollOltOnus, gradeRxPower, oltCgi, OltWebError, macToInt, intToMac, buildMacIndex, matchOnuMac, resolveOnuMac, macBlockKey, oltAuthHeaders } =
  await import('./oltOnu.js');

// Verbatim from the hardware.
const DETAIL_ONU3 = {
  PonId: '0/1/1', OnuId: 3, OnuName: '546M_PON 0/1/1_ONU 3', OnuDesc: '', EquipId: '546M',
  MAC: '14:09:DC:32:88:C9', ControlFlag: 1, VendorId: 'HWTC', OnuType: 'HGU',
  SwVersion: 'V3R017C10S125', HwVersion: '10C7.A', RunningState: 1, Range: 223,
  ConfigState: 4, MatchState: 1, MultSrvPrfName: 'default-mult-srv-profile',
  LastTime: 1796518245, RunningTime: 72427, TxPower: 2.39, RxPower: -14.33,
  RxpowerRange: [-40, -35, -30, -1, 1, 6], BiasCurrent: 17, Voltage: 3,
  Temperature: 61, EthNum: 4, PotsNum: 1, CatvNum: 0,
};
const LIST = [
  { PonId: '0/1/1', OnuId: 1, OnuName: '45V5_PON 0/1/1_ONU 1', OnuDesc: '', EquipId: '45V5', Mac: 'C4:0D:96:EF:78:7F', SwVersion: 'V5R020C10S170', HwVersion: '15AD.A', RunningState: 1, ConfigState: 4 },
  { PonId: '0/1/1', OnuId: 3, OnuName: '546M_PON 0/1/1_ONU 3', OnuDesc: '', EquipId: '546M', Mac: '14:09:DC:32:88:C9', SwVersion: 'V3R017C10S125', HwVersion: '10C7.A', RunningState: 1, ConfigState: 4 },
  { PonId: '0/1/1', OnuId: 9, OnuName: 'dark_PON 0/1/1_ONU 9', OnuDesc: '', EquipId: 'dark', Mac: 'AA:BB:CC:00:11:22', SwVersion: '', HwVersion: '', RunningState: 0, ConfigState: 4 },
];

let detailCalls = 0;
let maxInFlight = 0;
let inFlight = 0;
const server = http.createServer((req, res) => {
  const u = new URL(req.url || '', 'http://x');
  const mod = u.searchParams.get('module');
  const send = (o: unknown) => {
    res.writeHead(200, { 'Content-Type': 'text/html;charset=UTF-8' });
    res.end(JSON.stringify(o));
  };
  if (mod === 'onu_list_get') {
    // Paged, like the real CGI.
    const size = Number(u.searchParams.get('PageSize')) || 20;
    const page = Number(u.searchParams.get('PageNumber')) || 1;
    const slice = LIST.slice((page - 1) * size, page * size);
    return send({ code: 0, description: 'success.', data: { PageNumber: page, PageSize: size, PageTotal: LIST.length, list: slice } });
  }
  if (mod === 'onu_info_detail') {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    detailCalls += 1;
    const onuId = Number(u.searchParams.get('OnuId'));
    setTimeout(() => {
      inFlight -= 1;
      if (onuId === 9) {
        return send({ code: 1, description: 'onu not registered.' }); // a dark ONU
      }
      if (onuId === 1) {
        // Registered but dark: the OLT reports 0 for both powers.
        return send({ code: 0, description: 'success.', data: { ...DETAIL_ONU3, OnuId: 1, RunningState: 0, RxPower: 0, TxPower: 0 } });
      }
      send({ code: 0, description: 'success.', data: { ...DETAIL_ONU3, OnuId: onuId } });
    }, 15);
    return;
  }
  if (mod === 'html_login_page') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<html><body>login</body></html>');
  }
  send({ code: 1, description: 'unknown module.' });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

// A subscriber whose CPE MAC matches ONU 3, stored in the panel's usual format.
db.prepare(
  `INSERT INTO pppoe_users (username, password, customer_name, profile, status, service, cpe_mac)
   VALUES ('juan','x','Juan Dela Cruz','UNLI50','Active','pppoe','14-09-dc-32-88-c9')`
).run();

const r = await pollOltOnus({ baseUrl }, { concurrency: 3 });

assert.equal(r.total, 3, 'listed every ONU across pages');
assert.equal(r.onus.length, 3, 'one row per ONU');
assert.equal(detailCalls, 3, 'one detail call per ONU');
assert.ok(maxInFlight <= 3, `concurrency is bounded (saw ${maxInFlight})`);

const onu1 = r.onus.find((o) => o.onuId === 1)!;
assert.equal(onu1.rxPower, null, '0/0 is no reading, not 0.00 dBm');
assert.equal(onu1.txPower, null, 'both powers are dropped together');
assert.equal(onu1.rxHealth, 'unknown', 'a dark ONU is unknown, never graded');

const onu3 = r.onus.find((o) => o.onuId === 3)!;
assert.equal(onu3.rxPower, -14.33, 'RX power in dBm, already scaled');
assert.equal(onu3.txPower, 2.39, 'TX power');
assert.equal(onu3.distanceM, 223, 'distance in metres');
assert.equal(onu3.temperatureC, 61, 'temperature');
assert.equal(onu3.uptimeSec, 72427, 'uptime');
assert.equal(onu3.vendorId, 'HWTC', 'vendor');
assert.equal(onu3.onuType, 'HGU', 'ONU type');
assert.equal(onu3.online, true, 'RunningState 1 is online');
assert.equal(onu3.rxHealth, 'ok', '-14.33 sits inside the OLT thresholds');

// The whole point of the feature: the reading is attached to a person.
assert.ok(onu3.subscriber, 'ONU matched to a subscriber');
assert.equal(onu3.subscriber!.username, 'juan', 'matched on MAC despite dash formatting');

// A detail failure degrades to the list entry instead of losing the poll.
const dark = r.onus.find((o) => o.onuId === 9)!;
assert.equal(dark.online, false, 'RunningState 0 is offline');
assert.equal(dark.rxPower, null, 'no optical reading for the failed detail');
assert.equal(dark.rxHealth, 'unknown', 'unknown rather than a made-up grade');
assert.equal(dark.mac, 'AA:BB:CC:00:11:22', 'list data survives the detail failure');
assert.equal(r.errors.length, 1, 'the failure is reported, not swallowed');
assert.match(r.errors[0], /onu not registered/, "the OLT's own wording is kept");
assert.equal(r.withOptical, 1, 'counts only ONUs that really returned optical data');

// Grading uses the OLT's own thresholds, which differ per optics module.
const RANGE = [-40, -35, -30, -1, 1, 6];
assert.equal(gradeRxPower(-14.33, RANGE), 'ok');
assert.equal(gradeRxPower(-31, RANGE), 'warning', 'past the warn threshold');
assert.equal(gradeRxPower(-36, RANGE), 'critical', 'past the critical threshold');
assert.equal(gradeRxPower(2, RANGE), 'critical', 'too hot is critical too');
assert.equal(gradeRxPower(null, RANGE), 'unknown');
assert.equal(gradeRxPower(-14, null), 'ok', 'falls back to a sane band with no thresholds');
assert.equal(gradeRxPower(-33, null), 'critical', 'fallback band still catches a dying drop');

// An HTML body means the session expired — say so, do not parse garbage.
await assert.rejects(
  () => oltCgi({ baseUrl }, 'html_login_page'),
  (e: unknown) => e instanceof OltWebError && /session cookie/i.test((e as Error).message),
  'an HTML response is reported as a session problem'
);

// An unreachable OLT fails with the address in the message, not a stack trace.
await assert.rejects(
  () => oltCgi({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 400 }, 'onu_list_get'),
  (e: unknown) => e instanceof OltWebError && /Could not reach the OLT web API/.test((e as Error).message)
);

// An OLT with no optical reading sends 0 for both powers. Seen live on a dark
// ONU, which used to grade "warning" because 0 sits inside the upper band.
const { onus: zeroRows } = await pollOltOnus({ baseUrl }, { concurrency: 1, limit: 1 });
assert.ok(zeroRows.length, 'sanity: polled at least one ONU');

const graded = gradeRxPower(0, [-40, -35, -30, -1, 1, 6]);
assert.equal(graded, 'warning', 'a literal 0 would grade warning — which is why it must not reach the grader');

// ── MAC arithmetic ──────────────────────────────────────────────────────────
assert.equal(macToInt('14:09:DC:32:88:C9'), 0x1409dc3288c9, 'colon form');
assert.equal(macToInt('14-09-dc-32-88-c9'), 0x1409dc3288c9, 'dashed lowercase is the same MAC');
assert.equal(macToInt('1409DC3288C9'), 0x1409dc3288c9, 'bare hex');
assert.equal(macToInt('nonsense'), null, 'not a MAC');
assert.equal(intToMac(0x1409dc3288c9), '14:09:DC:32:88:C9', 'round trip');

// ── Offset matching: the OLT and MikroTik disagree by one on the same CPE ───
// A CPE gets a block of MACs and uses different ones per interface, so the
// address the OLT registers is commonly one off the PPPoE caller-id.
db.prepare(
  `INSERT INTO pppoe_users (username, password, customer_name, profile, status, service, cpe_mac)
   VALUES ('maria','x','Maria Santos','UNLI50','Active','pppoe','AA:BB:CC:11:22:34')`
).run();
db.prepare(
  `INSERT INTO pppoe_users (username, password, customer_name, profile, status, service, cpe_mac)
   VALUES ('pedro','x','Pedro Cruz','UNLI50','Active','pppoe','11:22:33:44:55:00')`
).run();

const idx = buildMacIndex();

const exact = matchOnuMac('14:09:DC:32:88:C9', idx);
assert.equal(exact?.sub.username, 'juan', 'exact match still wins');
assert.equal(exact?.offset, 0, 'exact match reports offset 0');
assert.equal(exact?.via, 'cpe-mac', 'and says which source matched');

// ONU MAC one BELOW the recorded CPE MAC.
const minus = matchOnuMac('AA:BB:CC:11:22:33', idx);
assert.equal(minus?.sub.username, 'maria', 'found one below');
assert.equal(minus?.offset, 1, 'offset reported so the link is explainable');

// ONU MAC one ABOVE.
const plus = matchOnuMac('AA:BB:CC:11:22:35', idx);
assert.equal(plus?.sub.username, 'maria', 'found one above');
assert.equal(plus?.offset, -1, 'negative offset: the record is below the ONU');

// Borrowing across an octet boundary must work — 00 - 1 is FF of the one below.
assert.equal(matchOnuMac('11:22:33:44:54:FF', idx)?.sub.username, 'pedro', 'offset carries across octets');

// Beyond the tolerance, no match — better unmatched than wrongly attributed.
assert.equal(matchOnuMac('AA:BB:CC:11:22:40', idx), null, 'far MACs do not match');
assert.equal(matchOnuMac('AA:BB:CC:11:22:33', idx, 0), null, 'tolerance 0 disables offset matching');
assert.equal(matchOnuMac('AA:BB:CC:11:22:34', idx, 0)?.offset, 0, 'tolerance 0 still allows exact');

// Nearest wins: an exact hit is never displaced by a closer-by-accident offset.
const both = buildMacIndex();
assert.equal(matchOnuMac('14:09:DC:32:88:C9', both)?.offset, 0, 'exact preferred over any offset');

// ── Same MAC block: the final hex digit is an interface index ───────────────
// Some ONU vendors register the PON side as base + 9 while the PPPoE session
// shows base + 0, so the two differ by more than the offset tolerance but
// share every digit above the last. Taken from live plant: the OLT reports
// 80:F1:A4:0E:CC:D9 where the router's caller-id ends CC:D0.
db.prepare(
  `INSERT INTO pppoe_users (username, password, customer_name, profile, status, service, cpe_mac)
   VALUES ('nora','x','Nora Reyes','UNLI50','Active','pppoe','80:F1:A4:0E:CC:D0')`
).run();
const blockIdx = buildMacIndex();
const nine = resolveOnuMac('80:F1:A4:0E:CC:D9', blockIdx);
assert.equal(nine.sub?.username, 'nora', 'last digit 9 vs 0 still finds the subscriber');
assert.equal(nine.rule, 'same-block', 'and reports that it matched on the block, not a near offset');
assert.equal(nine.offset, -9, 'offset says the record sits 9 below the ONU');
assert.equal(nine.blockCandidates, 1, 'one subscriber owns the block');

// The same arithmetic the other way round.
db.prepare(
  `INSERT INTO pppoe_users (username, password, customer_name, profile, status, service, cpe_mac)
   VALUES ('ben','x','Ben Tan','UNLI50','Active','pppoe','3C:FB:5C:2E:C8:7F')`
).run();
const up = resolveOnuMac('3C:FB:5C:2E:C8:70', buildMacIndex());
assert.equal(up.sub?.username, 'ben', 'matched a record above, inside the block');
assert.equal(up.offset, 15, 'full width of a block is reachable');

// A block boundary is a hard stop: these are two different ONUs in live plant.
assert.equal(
  resolveOnuMac('3C:FB:5C:2E:C7:E9', buildMacIndex()).sub,
  null,
  'C7:E9 does not reach a record at C8:7F — different block'
);

// Ambiguity: sibling CPEs from one batch share a block, so nothing is guessed.
db.prepare(
  `INSERT INTO pppoe_users (username, password, customer_name, profile, status, service, cpe_mac)
   VALUES ('ana','x','Ana Lopez','UNLI50','Active','pppoe','12:34:56:78:9A:B0')`
).run();
db.prepare(
  `INSERT INTO pppoe_users (username, password, customer_name, profile, status, service, cpe_mac)
   VALUES ('cris','x','Cris Yu','UNLI50','Active','pppoe','12:34:56:78:9A:BE')`
).run();
const shared = resolveOnuMac('12:34:56:78:9A:B7', buildMacIndex());
assert.equal(shared.sub, null, 'two subscribers in one block means no link');
assert.equal(shared.blockCandidates, 2, 'and the count is reported so it can be resolved by hand');

// A near offset still wins inside a contested block — it is the stronger signal.
const contested = resolveOnuMac('12:34:56:78:9A:BF', buildMacIndex());
assert.equal(contested.sub?.username, 'cris', 'BE is one below BF, so the near rule settles it');
assert.equal(contested.rule, 'near', 'reported as a near match, not a block match');

// Exact beats the block rule.
const exactInBlock = resolveOnuMac('12:34:56:78:9A:B0', buildMacIndex());
assert.equal(exactInBlock.rule, 'exact', 'an exact hit is never downgraded to a block match');

// Tolerance 0 means exact only — block matching included.
assert.equal(
  resolveOnuMac('80:F1:A4:0E:CC:D9', buildMacIndex(), 0).sub,
  null,
  'tolerance 0 disables block matching too'
);

// An empty block reports no candidates, which is not the same as an ambiguous one.
assert.equal(resolveOnuMac('FE:DC:BA:98:76:50', buildMacIndex()).blockCandidates, 0, 'empty block, no candidates');

assert.equal(macBlockKey(0x80f1a40eccd9), macBlockKey(0x80f1a40eccd0), 'a block ignores the final digit');
assert.notEqual(macBlockKey(0x80f1a40eccd9), macBlockKey(0x80f1a40ecce0), 'and stops at the boundary');

// ── Live PPPoE caller-ids name the ONUs that have no cpe_mac on file ────────
db.prepare(
  `INSERT INTO pppoe_users (username, password, customer_name, profile, status, service)
   VALUES ('rosa','x','Rosa Lim','UNLI50','Active','pppoe')`
).run();
const withCallers = buildMacIndex(new Map([['bbccdd001122', 'rosa']]));
const viaPpp = matchOnuMac('BB:CC:DD:00:11:23', withCallers);
assert.equal(viaPpp?.sub.username, 'rosa', 'matched through the live session, offset included');
assert.equal(viaPpp?.via, 'ppp-caller-id', 'and says it came from the router, not the CPE record');

// A recorded cpe_mac outranks a caller-id for the same address.
const ranked = buildMacIndex(new Map([['1409dc3288c9', 'rosa']]));
assert.equal(ranked.get(0x1409dc3288c9)?.via, 'cpe-mac', 'cpe-mac is trusted first');

// ── Auth headers ────────────────────────────────────────────────────────────
assert.deepEqual(oltAuthHeaders({ baseUrl: 'x' }), {}, 'an open OLT needs no headers');
assert.deepEqual(
  oltAuthHeaders({ baseUrl: 'x', cfAccessClientId: 'id.access', cfAccessClientSecret: 'sec' }),
  { 'CF-Access-Client-Id': 'id.access', 'CF-Access-Client-Secret': 'sec' },
  'Cloudflare Access service token'
);
assert.equal(
  oltAuthHeaders({ baseUrl: 'x', cfAccessClientId: 'id.access' })['CF-Access-Client-Id'],
  undefined,
  'half a service token is not sent'
);
assert.equal(
  oltAuthHeaders({ baseUrl: 'x', basicUser: 'admin', basicPass: 'pw' }).Authorization,
  `Basic ${Buffer.from('admin:pw').toString('base64')}`,
  'HTTP Basic'
);
assert.equal(oltAuthHeaders({ baseUrl: 'x', cookie: 'sid=1' }).Cookie, 'sid=1', 'session cookie');

server.close();
fs.rmSync(process.env.MT_DATA_DIR!, { recursive: true, force: true });
console.log('oltOnu.test.ts: ok');

export {};
