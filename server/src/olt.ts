import dgram from 'dgram';
import net from 'net';

export interface OltConn {
  host?: string;
  snmpPort?: number;
  snmpCommunity?: string;
  /** Extra TCP ports to try for reachability (telnet/ssh/http). */
  ports?: number[];
}

export interface OltProbeResult {
  online: boolean;
  sysName: string | null;
  sysDescr: string | null;
  vendor: string | null;
  model: string | null;
  firmware: string | null;
  uptimeTicks: number | null;
  probedPort: number | null;
  error?: string;
}

function tcpConnect(host: string, port: number, timeoutMs = 2500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    try {
      socket.connect(port, host);
    } catch {
      done(false);
    }
  });
}

/** Encode ASN.1 OID numbers into BER bytes. */
function encodeOid(oid: string): Buffer {
  const parts = oid.replace(/^\./, '').split('.').map((n) => parseInt(n, 10));
  const out: number[] = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    if (v < 128) {
      out.push(v);
    } else {
      const stack: number[] = [];
      stack.push(v & 0x7f);
      v >>= 7;
      while (v > 0) {
        stack.push(0x80 | (v & 0x7f));
        v >>= 7;
      }
      for (let j = stack.length - 1; j >= 0; j--) out.push(stack[j]);
    }
  }
  return Buffer.from(out);
}

function berLen(n: number): Buffer {
  if (n < 128) return Buffer.from([n]);
  if (n < 256) return Buffer.from([0x81, n]);
  return Buffer.from([0x82, (n >> 8) & 0xff, n & 0xff]);
}

function berSeq(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), berLen(body.length), body]);
}



// ─── BER decoding for table walks ────────────────────────────────────────────
//
// decodeSnmpString() above flattens a response down to "the last string it
// saw", which is enough for one scalar GET and useless for a walk: continuing
// a walk needs the OID that came back, not just its value. It also reads
// integers unsigned, which silently corrupts the one field this is all for —
// optical power is signed and almost always negative (-2450 = -24.50 dBm).

/** SNMPv2c exception tags that end a walk. */
const SNMP_END_OF_MIB_VIEW = 0x82;
const SNMP_NO_SUCH_OBJECT = 0x80;
const SNMP_NO_SUCH_INSTANCE = 0x81;

export type SnmpVarbind = {
  oid: string;
  tag: number;
  /** Decoded value: string for OctetString/OID, number for the integer family. */
  value: string | number | null;
};

type Tlv = { tag: number; value: Buffer; next: number };

function readTlv(buf: Buffer, start: number): Tlv | null {
  if (start + 2 > buf.length) return null;
  let i = start;
  const tag = buf[i++];
  let len = buf[i++];
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || i + n > buf.length) return null;
    len = 0;
    for (let k = 0; k < n; k++) len = (len << 8) | buf[i++];
  }
  if (len < 0 || i + len > buf.length) return null;
  return { tag, value: buf.subarray(i, i + len), next: i + len };
}

/** BER OID bytes → dotted string. */
export function decodeOidBytes(b: Buffer): string {
  if (!b.length) return '';
  const out: number[] = [Math.floor(b[0] / 40), b[0] % 40];
  let acc = 0;
  for (let i = 1; i < b.length; i++) {
    acc = acc * 128 + (b[i] & 0x7f);
    if (!(b[i] & 0x80)) {
      out.push(acc);
      acc = 0;
    }
  }
  return out.join('.');
}

/**
 * Two's-complement INTEGER. Unsigned types (Counter32/Gauge32/TimeTicks,
 * tags 0x41-0x43 and 0x46) are never negative and must not be sign-extended.
 */
export function decodeBerInteger(b: Buffer, signed: boolean): number | null {
  if (!b.length || b.length > 8) return null;
  let v = 0;
  for (const byte of b) v = v * 256 + byte;
  if (signed && b[0] & 0x80) v -= Math.pow(2, b.length * 8);
  return v;
}

function decodeVarbindValue(tag: number, slice: Buffer): string | number | null {
  switch (tag) {
    case 0x02: // INTEGER — signed
      return decodeBerInteger(slice, true);
    case 0x41: // Counter32
    case 0x42: // Gauge32 / Unsigned32
    case 0x43: // TimeTicks
    case 0x46: // Counter64
      return decodeBerInteger(slice, false);
    case 0x04: // OctetString — printable where possible, else hex (MACs, bitmaps)
      return looksPrintable(slice)
        ? slice.toString('utf8').replace(/\0/g, '').trim()
        : slice.toString('hex').replace(/(..)(?=.)/g, '$1:');
    case 0x06:
      return decodeOidBytes(slice);
    case 0x05: // Null
      return null;
    case 0x40: // IpAddress
      return slice.length === 4 ? Array.from(slice).join('.') : slice.toString('hex');
    default:
      return slice.length ? slice.toString('hex') : null;
  }
}

function looksPrintable(b: Buffer): boolean {
  if (!b.length) return true;
  for (const c of b) {
    if (c === 0x09 || c === 0x0a || c === 0x0d) continue;
    if (c < 0x20 || c > 0x7e) return false;
  }
  return true;
}

/** Varbinds out of a response PDU, or null if it is not one we can read. */
export function parseSnmpResponse(buf: Buffer): {
  errorStatus: number;
  varbinds: SnmpVarbind[];
} | null {
  const msg = readTlv(buf, 0);
  if (!msg || msg.tag !== 0x30) return null;
  const body = msg.value;

  const version = readTlv(body, 0);
  if (!version) return null;
  const community = readTlv(body, version.next);
  if (!community) return null;
  const pdu = readTlv(body, community.next);
  if (!pdu) return null;

  const p = pdu.value;
  const reqId = readTlv(p, 0);
  if (!reqId) return null;
  const errStatus = readTlv(p, reqId.next);
  if (!errStatus) return null;
  const errIndex = readTlv(p, errStatus.next);
  if (!errIndex) return null;
  const vbList = readTlv(p, errIndex.next);
  if (!vbList || vbList.tag !== 0x30) return null;

  const varbinds: SnmpVarbind[] = [];
  let i = 0;
  while (i < vbList.value.length) {
    const vb = readTlv(vbList.value, i);
    if (!vb || vb.tag !== 0x30) break;
    i = vb.next;
    const oidTlv = readTlv(vb.value, 0);
    if (!oidTlv || oidTlv.tag !== 0x06) continue;
    const valTlv = readTlv(vb.value, oidTlv.next);
    if (!valTlv) continue;
    varbinds.push({
      oid: decodeOidBytes(oidTlv.value),
      tag: valTlv.tag,
      value: decodeVarbindValue(valTlv.tag, valTlv.value),
    });
  }
  return { errorStatus: decodeBerInteger(errStatus.value, false) ?? 0, varbinds };
}

/** True when `oid` sits under `root` (and is not root itself). */
export function oidUnder(oid: string, root: string): boolean {
  const r = root.replace(/^\./, '');
  return oid === r || oid.startsWith(`${r}.`);
}

function buildSnmpRequest(community: string, oid: string, requestId: number, pduTag: number): Buffer {
  const oidBytes = encodeOid(oid);
  const oidTlv = Buffer.concat([Buffer.from([0x06]), berLen(oidBytes.length), oidBytes]);
  const nullTlv = Buffer.from([0x05, 0x00]);
  const varbindList = berSeq(0x30, berSeq(0x30, oidTlv, nullTlv));
  const reqId = Buffer.concat([
    Buffer.from([0x02, 0x04]),
    Buffer.from([
      (requestId >>> 24) & 0xff,
      (requestId >>> 16) & 0xff,
      (requestId >>> 8) & 0xff,
      requestId & 0xff,
    ]),
  ]);
  const pdu = berSeq(pduTag, reqId, Buffer.from([0x02, 0x01, 0x00]), Buffer.from([0x02, 0x01, 0x00]), varbindList);
  const commBuf = Buffer.from(community, 'utf8');
  return berSeq(
    0x30,
    Buffer.from([0x02, 0x01, 0x01]), // SNMPv2c
    Buffer.concat([Buffer.from([0x04]), berLen(commBuf.length), commBuf]),
    pdu
  );
}

/** One GETNEXT. Resolves null on timeout or an unreadable reply. */
function snmpGetNext(
  host: string,
  community: string,
  oid: string,
  port: number,
  timeoutMs: number
): Promise<SnmpVarbind | null> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    let settled = false;
    const done = (v: SnmpVarbind | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        /* ignore */
      }
      resolve(v);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    sock.once('error', () => done(null));
    sock.on('message', (msg) => {
      const parsed = parseSnmpResponse(msg);
      if (!parsed || parsed.errorStatus !== 0) return done(null);
      done(parsed.varbinds[0] ?? null);
    });
    const req = buildSnmpRequest(community, oid, Math.floor(Math.random() * 0x7fffffff), 0xa1);
    sock.send(req, 0, req.length, port, host, (err) => {
      if (err) done(null);
    });
  });
}

export type SnmpWalkResult = {
  varbinds: SnmpVarbind[];
  /** Why the walk stopped — a capped walk is still usable, just incomplete. */
  stoppedBy: 'end-of-subtree' | 'end-of-mib' | 'max-varbinds' | 'deadline' | 'no-reply';
};

/**
 * GETNEXT walk of `root`. Bounded by both a varbind cap and a wall-clock
 * deadline: an OLT with hundreds of ONUs across several tables can otherwise
 * hold a request open for minutes, and this runs behind an HTTP call.
 */
export async function snmpWalk(
  host: string,
  community: string,
  root: string,
  opts?: { port?: number; timeoutMs?: number; maxVarbinds?: number; deadlineMs?: number }
): Promise<SnmpWalkResult> {
  const port = opts?.port || 161;
  const timeoutMs = opts?.timeoutMs ?? 2500;
  const maxVarbinds = opts?.maxVarbinds ?? 500;
  const deadline = Date.now() + (opts?.deadlineMs ?? 20_000);

  const varbinds: SnmpVarbind[] = [];
  let cursor = root.replace(/^\./, '');
  let stoppedBy: SnmpWalkResult['stoppedBy'] = 'end-of-subtree';

  while (varbinds.length < maxVarbinds) {
    if (Date.now() > deadline) {
      stoppedBy = 'deadline';
      break;
    }
    // eslint-disable-next-line no-await-in-loop
    const vb = await snmpGetNext(host, community, cursor, port, timeoutMs);
    if (!vb) {
      stoppedBy = varbinds.length ? 'no-reply' : 'no-reply';
      break;
    }
    if (vb.tag === SNMP_END_OF_MIB_VIEW || vb.tag === SNMP_NO_SUCH_OBJECT || vb.tag === SNMP_NO_SUCH_INSTANCE) {
      stoppedBy = 'end-of-mib';
      break;
    }
    if (!oidUnder(vb.oid, root)) {
      stoppedBy = 'end-of-subtree';
      break;
    }
    // A device that returns the same OID would spin this loop forever.
    if (vb.oid === cursor) {
      stoppedBy = 'end-of-mib';
      break;
    }
    varbinds.push(vb);
    cursor = vb.oid;
  }
  if (varbinds.length >= maxVarbinds) stoppedBy = 'max-varbinds';
  return { varbinds, stoppedBy };
}

/**
 * One GET, decoded with the real BER parser.
 *
 * This used to route through decodeSnmpString(), which flat-scans TLVs and
 * does `i += len` on the outer SEQUENCE — skipping the entire message body
 * and returning null for every well-formed SNMP response. The effect was that
 * no SNMP value was ever read from an OLT: probeOlt() fell back to a TCP
 * connect for "online", and vendor / model / firmware / sysName were always
 * null, with nothing to show that SNMP had been tried at all.
 */
function snmpGet(host: string, community: string, oid: string, port = 161, timeoutMs = 2500): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    let settled = false;
    const done = (val: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* ignore */
      }
      resolve(val);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    socket.once('error', () => done(null));
    socket.on('message', (msg) => {
      const parsed = parseSnmpResponse(msg);
      if (!parsed || parsed.errorStatus !== 0) return done(null);
      const vb = parsed.varbinds[0];
      if (!vb || vb.value == null) return done(null);
      done(String(vb.value));
    });
    const req = buildSnmpRequest(community, oid, Math.floor(Math.random() * 0x7fffffff), 0xa0);
    socket.send(req, 0, req.length, port, host, (err) => {
      if (err) done(null);
    });
  });
}

function inferVendor(descr: string | null): string | null {
  if (!descr) return null;
  const d = descr.toLowerCase();
  if (d.includes('huawei')) return 'Huawei';
  if (d.includes('zte') || d.includes('zxan') || d.includes('c300') || d.includes('c600')) return 'ZTE';
  if (d.includes('fiberhome') || d.includes('an5516')) return 'FiberHome';
  if (d.includes('vsol') || d.includes('v1600')) return 'VSOL';
  if (d.includes('cdata') || d.includes('fd1')) return 'C-Data';
  if (d.includes('mikrotik')) return 'MikroTik';
  if (d.includes('cisco')) return 'Cisco';
  return null;
}

function inferModel(descr: string | null): string | null {
  if (!descr) return null;
  // Common patterns: "Huawei MA5800-X15 ..." / "ZTE C300 ..."
  const m =
    descr.match(/\b(MA\d{4}[-\w]*)\b/i) ||
    descr.match(/\b(C[36]00[-\w]*)\b/i) ||
    descr.match(/\b(AN\d{4}[-\w]*)\b/i) ||
    descr.match(/\b(V1600[-\w]*)\b/i) ||
    descr.match(/\b(FD\d{3,4}[-\w]*)\b/i);
  return m ? m[1] : descr.slice(0, 80);
}

/**
 * Probe an OLT by IP: TCP reachability on common management ports,
 * then SNMPv2c sysDescr / sysName / sysUpTime when community is set.
 */
// ─── ONU discovery ──────────────────────────────────────────────────────────
//
// EPON OLTs put their ONU tables under a vendor enterprise OID, and whitebox
// boxes (WK / VSOL / CDATA / BDCOM skins) rarely publish a MIB. So rather than
// guess at OIDs, read sysObjectID to learn the vendor arc and report what is
// actually there, with the columns that look like ONU data flagged.

/** Tables that identify themselves, tried before falling back to the vendor arc. */
const STANDARD_PON_ROOTS: { oid: string; label: string }[] = [
  { oid: '1.3.6.1.2.1.155', label: 'DOT3-EPON-MIB (RFC 4837)' },
  { oid: '1.3.6.1.2.1.10.250', label: 'EPON interface MIB' },
];

export type OltMibColumn = {
  /** Shared prefix of a column, i.e. the table column minus its row index. */
  prefix: string;
  rows: number;
  /** Up to three sample values, so the shape is visible without the full walk. */
  samples: (string | number | null)[];
  /** Why this column looks interesting, if it does. */
  looksLike?: 'optical-power' | 'serial' | 'status' | 'distance';
};

export type OltDiscovery = {
  reachable: boolean;
  sysDescr: string | null;
  sysObjectId: string | null;
  vendorArc: string | null;
  scannedRoots: { oid: string; label: string; varbinds: number; stoppedBy: string }[];
  columns: OltMibColumn[];
  totalVarbinds: number;
  hint: string;
  error?: string;
};

/**
 * Optical power is reported in tenths or hundredths of a dBm, so a healthy
 * EPON/GPON receive level (-8 to -30 dBm) lands in one of these ranges
 * depending on the vendor's scaling.
 *
 * At least one reading must be negative. Receive power always is, and without
 * that rule a status column of 1s matches "dBm in whole units" and gets
 * labelled optical — which is worse than saying nothing, because the whole
 * point of this report is to tell someone where the dBm actually lives.
 */
function looksLikeOpticalPower(values: (string | number | null)[]): boolean {
  const nums = values.filter((v): v is number => typeof v === 'number');
  if (!nums.length || !nums.some((n) => n < 0)) return false;
  const inRange = (n: number) =>
    (n >= -4000 && n <= 1000) || (n >= -400 && n <= 100) || (n >= -40 && n <= 10);
  return nums.every(inRange);
}

function looksLikeSerial(values: (string | number | null)[]): boolean {
  const strs = values.filter((v): v is string => typeof v === 'string');
  if (!strs.length) return false;
  // EPON ONUs are addressed by MAC; GPON ONTs by a 12-char vendor serial.
  return strs.every((v) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(v) || /^[A-Z]{4}[0-9A-F]{8}$/i.test(v));
}

/** Most specific first: a column can satisfy more than one shape. */
function classifyColumn(samples: (string | number | null)[]): OltMibColumn['looksLike'] | undefined {
  if (looksLikeSerial(samples)) return 'serial';
  if (looksLikeOpticalPower(samples)) return 'optical-power';
  const nums = samples.filter((v): v is number => typeof v === 'number');
  if (nums.length === samples.length && nums.every((n) => n >= 0 && n <= 4)) return 'status';
  if (nums.length === samples.length && nums.every((n) => n > 10 && n <= 60000)) return 'distance';
  return undefined;
}

/** Group walked varbinds into table columns (OID minus its trailing index). */
export function groupVarbindsIntoColumns(varbinds: SnmpVarbind[]): OltMibColumn[] {
  const byPrefix = new Map<string, (string | number | null)[]>();
  for (const vb of varbinds) {
    const prefix = vb.oid.replace(/\.\d+$/, '');
    const list = byPrefix.get(prefix) || [];
    list.push(vb.value);
    byPrefix.set(prefix, list);
  }
  const cols: OltMibColumn[] = [];
  for (const [prefix, values] of byPrefix) {
    // A single reading is a scalar, not a table column worth reporting on.
    if (values.length < 2) continue;
    const samples = values.slice(0, 3);
    cols.push({ prefix, rows: values.length, samples, looksLike: classifyColumn(values) });
  }
  return cols.sort((a, b) => b.rows - a.rows || a.prefix.localeCompare(b.prefix));
}

/**
 * Walk an OLT and report what per-ONU data it exposes.
 *
 * Read-only and bounded. The result is meant to be read by a person (or pasted
 * to whoever is wiring the poller) — it does not try to be the poller itself,
 * because the column meanings differ per vendor and guessing them would
 * produce confident nonsense.
 */
export async function discoverOltOnuMib(
  conn: OltConn & { maxVarbinds?: number; deadlineMs?: number }
): Promise<OltDiscovery> {
  const host = String(conn.host || '').trim();
  const port = conn.snmpPort || 161;
  const community = conn.snmpCommunity || 'public';
  const maxVarbinds = conn.maxVarbinds ?? 400;
  const deadlineMs = conn.deadlineMs ?? 25_000;

  const empty: OltDiscovery = {
    reachable: false,
    sysDescr: null,
    sysObjectId: null,
    vendorArc: null,
    scannedRoots: [],
    columns: [],
    totalVarbinds: 0,
    hint: '',
  };
  if (!host) return { ...empty, error: 'IP address / host is required.' };

  const [sysDescr, sysObjectId] = await Promise.all([
    snmpGet(host, community, '1.3.6.1.2.1.1.1.0', port),
    snmpGet(host, community, '1.3.6.1.2.1.1.2.0', port),
  ]);
  if (!sysDescr && !sysObjectId) {
    return {
      ...empty,
      error: `No SNMP reply from ${host}:${port} with community "${community}". Check that SNMP is enabled on the OLT and the community matches.`,
      hint: 'If this OLT has no SNMP, its web UI may expose a JSON API instead — that is the other route to per-ONU data.',
    };
  }

  // sysObjectID is 1.3.6.1.4.1.<enterprise>.<...>; the first four arcs under
  // enterprises are the vendor's own tree.
  const m = String(sysObjectId || '').match(/^1\.3\.6\.1\.4\.1\.(\d+)/);
  const vendorArc = m ? `1.3.6.1.4.1.${m[1]}` : null;

  const roots = [
    ...STANDARD_PON_ROOTS,
    ...(vendorArc ? [{ oid: vendorArc, label: `vendor enterprise arc (${vendorArc})` }] : []),
  ];

  const scannedRoots: OltDiscovery['scannedRoots'] = [];
  const all: SnmpVarbind[] = [];
  const deadline = Date.now() + deadlineMs;
  for (const root of roots) {
    if (Date.now() > deadline || all.length >= maxVarbinds) break;
    // eslint-disable-next-line no-await-in-loop
    const w = await snmpWalk(host, community, root.oid, {
      port,
      maxVarbinds: maxVarbinds - all.length,
      deadlineMs: Math.max(2000, deadline - Date.now()),
    });
    scannedRoots.push({ oid: root.oid, label: root.label, varbinds: w.varbinds.length, stoppedBy: w.stoppedBy });
    all.push(...w.varbinds);
  }

  const columns = groupVarbindsIntoColumns(all);
  const optical = columns.filter((c) => c.looksLike === 'optical-power');
  const hint = !all.length
    ? vendorArc
      ? `SNMP answers, but nothing was returned under ${vendorArc} or the standard EPON MIBs. This OLT may keep ONU data off SNMP — check whether its web UI calls a JSON API.`
      : 'SNMP answers but reports no vendor enterprise OID, so there is no vendor tree to walk.'
    : optical.length
      ? `Found ${columns.length} table column(s); ${optical.length} look like optical power. Those are the candidates for per-ONU RX/TX dBm.`
      : `Found ${columns.length} table column(s), none obviously optical power. The ONU table may be deeper than the scan limit, or this OLT reports optical levels only over its CLI / web UI.`;

  return {
    reachable: true,
    sysDescr,
    sysObjectId,
    vendorArc,
    scannedRoots,
    columns,
    totalVarbinds: all.length,
    hint,
  };
}

export async function probeOlt(conn: OltConn): Promise<OltProbeResult> {
  const host = String(conn.host || '').trim();
  if (!host) {
    return {
      online: false,
      sysName: null,
      sysDescr: null,
      vendor: null,
      model: null,
      firmware: null,
      uptimeTicks: null,
      probedPort: null,
      error: 'IP address / host is required.',
    };
  }

  const snmpPort = conn.snmpPort || 161;
  const community = conn.snmpCommunity || 'public';
  const tryPorts = conn.ports?.length
    ? conn.ports
    : [snmpPort, 23, 22, 80, 443, 8080];

  let probedPort: number | null = null;
  for (const p of tryPorts) {
    // eslint-disable-next-line no-await-in-loop
    const ok = await tcpConnect(host, p);
    if (ok) {
      probedPort = p;
      break;
    }
  }

  // SNMP can succeed even when TCP-to-161 is filtered differently; always try.
  const [sysDescr, sysName, uptimeRaw] = await Promise.all([
    snmpGet(host, community, '1.3.6.1.2.1.1.1.0', snmpPort),
    snmpGet(host, community, '1.3.6.1.2.1.1.5.0', snmpPort),
    snmpGet(host, community, '1.3.6.1.2.1.1.3.0', snmpPort),
  ]);

  const snmpOk = !!(sysDescr || sysName);
  const online = snmpOk || probedPort != null;
  if (!online) {
    return {
      online: false,
      sysName: null,
      sysDescr: null,
      vendor: null,
      model: null,
      firmware: null,
      uptimeTicks: null,
      probedPort: null,
      error: `Host ${host} unreachable (tried TCP ${tryPorts.join(', ')} and SNMP ${snmpPort}).`,
    };
  }

  const vendor = inferVendor(sysDescr);
  const model = inferModel(sysDescr);
  const uptimeTicks = uptimeRaw != null && /^\d+$/.test(uptimeRaw) ? Number(uptimeRaw) : null;

  return {
    online: true,
    sysName: sysName || null,
    sysDescr: sysDescr || null,
    vendor,
    model,
    firmware: sysDescr ? sysDescr.slice(0, 120) : null,
    uptimeTicks,
    probedPort: snmpOk ? snmpPort : probedPort,
  };
}
