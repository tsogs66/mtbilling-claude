/**
 * SNMP decoding + GETNEXT walking, exercised against a real UDP agent served
 * from this test. The walk is what makes per-ONU polling possible at all:
 * the previous code could only GET one scalar and flattened a response to
 * "the last string it saw".
 */
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import {
  decodeOidBytes,
  decodeBerInteger,
  parseSnmpResponse,
  oidUnder,
  snmpWalk,
} from './olt.js';

// ── BER primitives ──────────────────────────────────────────────────────────
assert.equal(decodeOidBytes(Buffer.from([0x2b, 0x06, 0x01, 0x02, 0x01, 0x01, 0x01, 0x00])), '1.3.6.1.2.1.1.1.0');
// Multi-byte subidentifier (enterprise 2011 = Huawei) must round-trip.
assert.equal(decodeOidBytes(Buffer.from([0x2b, 0x06, 0x01, 0x04, 0x01, 0x8f, 0x5b])), '1.3.6.1.4.1.2011');

// The whole point: optical power is signed and nearly always negative.
assert.equal(decodeBerInteger(Buffer.from([0xf6, 0x6e]), true), -2450, '-24.50 dBm as 0.01 dBm units');
assert.equal(decodeBerInteger(Buffer.from([0xff]), true), -1, 'single negative byte');
assert.equal(decodeBerInteger(Buffer.from([0x00, 0xff]), true), 255, 'positive with high bit in a later byte');
assert.equal(decodeBerInteger(Buffer.from([0xf6, 0x6e]), false), 63086, 'unsigned types are not sign-extended');
assert.equal(decodeBerInteger(Buffer.from([]), true), null, 'empty is not a number');

assert.ok(oidUnder('1.3.6.1.2.1.1.1.0', '1.3.6.1.2.1.1'), 'child is under root');
assert.ok(oidUnder('1.3.6.1.2.1.1', '1.3.6.1.2.1.1'), 'root is under itself');
assert.ok(!oidUnder('1.3.6.1.2.1.11', '1.3.6.1.2.1.1'), 'sibling with a shared prefix is NOT under root');

// ── A minimal SNMPv2c agent, so the walk is tested end to end ───────────────
function berLen(n: number): Buffer {
  if (n < 128) return Buffer.from([n]);
  if (n < 256) return Buffer.from([0x81, n]);
  return Buffer.from([0x82, (n >> 8) & 0xff, n & 0xff]);
}
function tlv(tag: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), berLen(body.length), body]);
}
function encodeOid(oid: string): Buffer {
  const p = oid.split('.').map(Number);
  const out: number[] = [p[0] * 40 + p[1]];
  for (let i = 2; i < p.length; i++) {
    let v = p[i];
    if (v < 128) out.push(v);
    else {
      const st: number[] = [v & 0x7f];
      v >>= 7;
      while (v > 0) { st.push(0x80 | (v & 0x7f)); v >>= 7; }
      for (let j = st.length - 1; j >= 0; j--) out.push(st[j]);
    }
  }
  return Buffer.from(out);
}
function intBytes(n: number): Buffer {
  const b: number[] = [];
  let v = n;
  do { b.unshift(v & 0xff); v >>= 8; } while (v !== 0 && v !== -1);
  if (n >= 0 && b[0] & 0x80) b.unshift(0x00);
  if (n < 0 && !(b[0] & 0x80)) b.unshift(0xff);
  return Buffer.from(b);
}

// An ONU table shaped like a real one: status, serial, RX power in 0.01 dBm.
const MIB: [string, number, Buffer][] = [
  ['1.3.6.1.2.1.1.1.0', 0x04, Buffer.from('EPON OLT 8PE')],
  ['1.3.6.1.4.1.9999.1.1.1', 0x02, intBytes(1)],
  ['1.3.6.1.4.1.9999.1.1.2', 0x02, intBytes(1)],
  ['1.3.6.1.4.1.9999.1.2.1', 0x04, Buffer.from('HWTC11112222')],
  ['1.3.6.1.4.1.9999.1.2.2', 0x04, Buffer.from('HWTC33334444')],
  ['1.3.6.1.4.1.9999.1.3.1', 0x02, intBytes(-2450)],
  ['1.3.6.1.4.1.9999.1.3.2', 0x02, intBytes(-2815)],
  // Sorts AFTER the walked subtree, so the walk ends by leaving it rather
  // than by running out of MIB — the two terminations are different paths.
  ['1.3.6.1.4.1.19999.9.9', 0x02, intBytes(7)],
];
const cmp = (a: string, b: string) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? -1) - (y[i] ?? -1);
    if (d) return d;
  }
  return 0;
};
MIB.sort((a, b) => cmp(a[0], b[0]));

const server = dgram.createSocket('udp4');
server.on('message', (msg, rinfo) => {
  const parsed = parseSnmpResponse(msg);           // our parser reads requests too
  const reqOid = parsed?.varbinds[0]?.oid ?? '';
  const next = MIB.find(([o]) => cmp(o, reqOid) > 0);
  const vb = next
    ? tlv(0x30, Buffer.concat([tlv(0x06, encodeOid(next[0])), tlv(next[1], next[2])]))
    : tlv(0x30, Buffer.concat([tlv(0x06, encodeOid(reqOid)), Buffer.from([0x82, 0x00])])); // endOfMibView
  const pdu = tlv(0xa2, Buffer.concat([
    Buffer.from([0x02, 0x04, 0, 0, 0, 1]),
    Buffer.from([0x02, 0x01, 0x00]),
    Buffer.from([0x02, 0x01, 0x00]),
    tlv(0x30, vb),
  ]));
  const resp = tlv(0x30, Buffer.concat([
    Buffer.from([0x02, 0x01, 0x01]),
    tlv(0x04, Buffer.from('public')),
    pdu,
  ]));
  server.send(resp, rinfo.port, rinfo.address);
});
await new Promise<void>((r) => server.bind(0, '127.0.0.1', r));
const port = (server.address() as { port: number }).port;

const walk = await snmpWalk('127.0.0.1', 'public', '1.3.6.1.4.1.9999', { port, timeoutMs: 1500 });
assert.equal(walk.varbinds.length, 6, 'walked exactly the six rows under the root');
assert.equal(walk.stoppedBy, 'end-of-subtree', 'stopped when it left the subtree, not on a cap');
assert.deepEqual(
  walk.varbinds.map((v) => v.oid),
  [
    '1.3.6.1.4.1.9999.1.1.1', '1.3.6.1.4.1.9999.1.1.2',
    '1.3.6.1.4.1.9999.1.2.1', '1.3.6.1.4.1.9999.1.2.2',
    '1.3.6.1.4.1.9999.1.3.1', '1.3.6.1.4.1.9999.1.3.2',
  ],
  'in lexicographic OID order'
);
assert.equal(walk.varbinds[2].value, 'HWTC11112222', 'serials decode as strings');
assert.equal(walk.varbinds[4].value, -2450, 'RX power keeps its sign (-24.50 dBm)');
assert.equal(walk.varbinds[5].value, -2815, 'second ONU RX power');

// Walking the last subtree instead ends by exhausting the agent's MIB.
const tail = await snmpWalk('127.0.0.1', 'public', '1.3.6.1.4.1.19999', { port, timeoutMs: 1500 });
assert.equal(tail.varbinds.length, 1, 'one row in the last subtree');
assert.equal(tail.stoppedBy, 'end-of-mib', 'endOfMibView ends the walk');

// A cap must stop the walk and say so, rather than silently truncating.
const capped = await snmpWalk('127.0.0.1', 'public', '1.3.6.1.4.1.9999', { port, timeoutMs: 1500, maxVarbinds: 3 });
assert.equal(capped.varbinds.length, 3, 'honours maxVarbinds');
assert.equal(capped.stoppedBy, 'max-varbinds', 'reports that it was capped');

// An unreachable agent must resolve, not hang.
const dead = await snmpWalk('127.0.0.1', 'public', '1.3.6.1.4.1.9999', { port: 1, timeoutMs: 300 });
assert.equal(dead.varbinds.length, 0, 'no varbinds from a dead agent');
assert.equal(dead.stoppedBy, 'no-reply', 'reports no reply');

// ── Discovery: group a walk into table columns and flag the useful ones ────
import { groupVarbindsIntoColumns } from './olt.js';

const cols = groupVarbindsIntoColumns(walk.varbinds);
const byPrefix = (p: string) => cols.find((c) => c.prefix === p)!;

assert.equal(cols.length, 3, 'three columns: status, serial, rx power');
assert.equal(byPrefix('1.3.6.1.4.1.9999.1.3').looksLike, 'optical-power', 'negative dBm-shaped column flagged');
assert.equal(byPrefix('1.3.6.1.4.1.9999.1.2').looksLike, 'serial', 'vendor-serial column flagged');
assert.equal(byPrefix('1.3.6.1.4.1.9999.1.1').looksLike, 'status', 'small-enum column flagged as status');
assert.equal(byPrefix('1.3.6.1.4.1.9999.1.3').rows, 2, 'one reading per ONU');
assert.deepEqual(byPrefix('1.3.6.1.4.1.9999.1.3').samples, [-2450, -2815], 'samples keep the sign');

// A scalar is not a table column and must not be reported as one.
assert.equal(
  groupVarbindsIntoColumns([{ oid: '1.3.6.1.2.1.1.1.0', tag: 0x04, value: 'EPON OLT' }]).length,
  0,
  'a single value is a scalar, not a column'
);

// A status enum must not be mistaken for dBm: receive power is negative, and
// mislabelling "1" as optical is worse than leaving the column unclassified.
const statusOnly = groupVarbindsIntoColumns([
  { oid: '1.3.6.1.4.1.1.2.1', tag: 0x02, value: 1 },
  { oid: '1.3.6.1.4.1.1.2.2', tag: 0x02, value: 1 },
  { oid: '1.3.6.1.4.1.1.2.3', tag: 0x02, value: 0 },
]);
assert.equal(statusOnly[0].looksLike, 'status', 'all-positive small enum stays status');

// Real receive levels in each common scaling.
for (const [scale, vals] of [
  ['0.01 dBm', [-2450, -2815]],
  ['0.1 dBm', [-245, -281]],
  ['whole dBm', [-24, -28]],
] as const) {
  const c = groupVarbindsIntoColumns(
    vals.map((v, i) => ({ oid: `1.3.6.1.4.1.1.9.${i + 1}`, tag: 0x02, value: v }))
  );
  assert.equal(c[0].looksLike, 'optical-power', `recognised at ${scale}`);
}

// MAC-addressed EPON ONUs are serials too.
const macCols = groupVarbindsIntoColumns([
  { oid: '1.3.6.1.4.1.1.1.1', tag: 0x04, value: '48:35:2e:19:a6:45' },
  { oid: '1.3.6.1.4.1.1.1.2', tag: 0x04, value: '48:35:2e:19:a6:46' },
]);
assert.equal(macCols[0].looksLike, 'serial', 'MAC-addressed ONUs are recognised');

server.close();
console.log('olt.test.ts: ok');

export {};
