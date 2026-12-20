/**
 * Per-ONU status from an OLT's own web API.
 *
 * Whitebox EPON OLTs (WK / VSOL / CDATA skins) expose a CGI at
 * `/cgi-bin/h.cgi?module=<name>` that the web UI itself calls. It carries far
 * more than their SNMP agent does — optical power, distance, temperature and
 * the OLT's own alarm thresholds — and on the boxes seen so far SNMP is not
 * enabled at all, so this is the only route to per-ONU data.
 *
 * Shapes are taken from a live WK-OLT-8PE (web V3.3.1_240705):
 *
 *   module=onu_list_get&PageSize=20&PageNumber=1
 *     { code, description, data: { PageNumber, PageSize, PageTotal, list: [...] } }
 *   module=onu_info_detail&OnuId=3&PonId=0%2F1%2F1
 *     { code, description, data: { RxPower, TxPower, Range, RunningState, ... } }
 */
import { db } from './db.js';

export type OltOnuSummary = {
  ponId: string;
  onuId: number;
  name: string;
  description: string;
  mac: string;
  equipId: string;
  swVersion: string;
  hwVersion: string;
  /** OLT's own code; 1 is the running/online state on every box seen so far. */
  runningState: number;
  online: boolean;
};

export type OltOnuDetail = OltOnuSummary & {
  vendorId: string;
  onuType: string;
  /** dBm, already scaled by the OLT — not raw 0.01 dBm units. */
  rxPower: number | null;
  txPower: number | null;
  /** The OLT's own thresholds for RX, used to grade the reading. */
  rxPowerRange: number[] | null;
  rxHealth: 'ok' | 'warning' | 'critical' | 'unknown';
  /** Metres from the OLT. */
  distanceM: number | null;
  temperatureC: number | null;
  voltage: number | null;
  biasCurrent: number | null;
  uptimeSec: number | null;
  ethPorts: number | null;
  potsPorts: number | null;
  /** Panel subscriber this ONU belongs to. */
  subscriber: { id: number; username: string; name: string } | null;
  /** Which rule found the subscriber, so a wrong link is explainable. */
  matchedVia: OnuMatchVia | null;
  /**
   * MAC distance between the ONU and the subscriber record that matched.
   * CPEs are assigned a small block and hand different addresses to different
   * interfaces, so the MAC an OLT sees is commonly one off the PPPoE caller-id
   * MikroTik sees for the same box.
   */
  macOffset: number | null;
  /** Which arithmetic reached the subscriber, so a loose link is explainable. */
  matchRule: OnuMatchRule | null;
  /**
   * How many distinct subscribers sit in this ONU's MAC block. Above one the
   * subscriber is left blank deliberately: sibling CPEs from the same batch
   * share a block, so picking one would be a coin toss.
   */
  macBlockCandidates: number;
};

export type OnuMatchVia = 'cpe-mac' | 'onu-serial' | 'ppp-caller-id';

/**
 * How a subscriber's recorded MAC was reached from the one the OLT registered.
 *
 *   exact       the two addresses are identical
 *   near        a small signed offset, e.g. the CPE's WAN side is base + 1
 *   same-block  identical but for the final hex digit, which some vendors use
 *               as an interface index — the OLT registers base + 9 while the
 *               PPPoE session shows base + 0
 */
export type OnuMatchRule = 'exact' | 'near' | 'same-block';

export type OltWebConn = {
  /** Base URL of the OLT web UI, e.g. https://olt.example.com (no trailing slash). */
  baseUrl: string;
  /** Sent as Cookie when the OLT itself requires a session. */
  cookie?: string | null;
  /**
   * Cloudflare Access service token. When the OLT sits behind Access — the
   * right answer for one reachable from the internet — Cloudflare rejects
   * anything without these two headers before the OLT is ever touched, so the
   * panel needs its own token rather than a human's browser session.
   */
  cfAccessClientId?: string | null;
  cfAccessClientSecret?: string | null;
  /** HTTP Basic, for OLTs or reverse proxies that use it. */
  basicUser?: string | null;
  basicPass?: string | null;
  timeoutMs?: number;
};

/** Auth headers for a connection, empty when the OLT is open. */
export function oltAuthHeaders(conn: OltWebConn): Record<string, string> {
  const h: Record<string, string> = {};
  if (conn.cookie) h.Cookie = conn.cookie;
  if (conn.cfAccessClientId && conn.cfAccessClientSecret) {
    h['CF-Access-Client-Id'] = conn.cfAccessClientId;
    h['CF-Access-Client-Secret'] = conn.cfAccessClientSecret;
  }
  if (conn.basicUser) {
    h.Authorization = `Basic ${Buffer.from(`${conn.basicUser}:${conn.basicPass || ''}`).toString('base64')}`;
  }
  return h;
}

export class OltWebError extends Error {
  readonly status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.name = 'OltWebError';
    this.status = status;
  }
}

function normalizeBase(raw: string): string {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) throw new OltWebError('OLT web address is not set.');
  return /^https?:\/\//i.test(s) ? s : `http://${s}`;
}

/** One CGI call. Returns `data`, or throws with the OLT's own description. */
export async function oltCgi(
  conn: OltWebConn,
  module: string,
  params: Record<string, string | number> = {}
): Promise<any> {
  const base = normalizeBase(conn.baseUrl);
  const qs = new URLSearchParams({ module, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
  const url = `${base}/cgi-bin/h.cgi?${qs.toString()}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), conn.timeoutMs ?? 15_000);
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        Accept: 'application/json, text/plain, */*',
        ...oltAuthHeaders(conn),
      },
      signal: controller.signal,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new OltWebError(
      /abort/i.test(msg)
        ? `OLT web API did not respond within ${Math.round((conn.timeoutMs ?? 15_000) / 1000)}s (${base}).`
        : `Could not reach the OLT web API at ${base}: ${msg}`
    );
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  if (res.status === 401 || res.status === 403) {
    const viaAccess = /cloudflare|cf-access|access denied/i.test(text.slice(0, 2000));
    throw new OltWebError(
      viaAccess
        ? `Cloudflare Access refused the request (HTTP ${res.status}). Add a service token for this OLT: create one in Cloudflare Zero Trust, allow it on the OLT's Access application, then set the Client ID and Secret on the OLT here.`
        : `The OLT refused the request (HTTP ${res.status}). It needs credentials — set a session cookie or Basic auth on the OLT here.`,
      res.status
    );
  }
  if (!res.ok) throw new OltWebError(`OLT web API returned HTTP ${res.status} for ${module}.`, res.status);

  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    // A login page instead of JSON is the usual sign the session expired.
    throw new OltWebError(
      `OLT web API returned ${text.trim().startsWith('<') ? 'an HTML page, not JSON — the session cookie is probably missing or expired' : 'an unreadable response'} for ${module}.`,
      res.status
    );
  }
  if (body?.code !== 0) {
    throw new OltWebError(`OLT web API rejected ${module}: ${body?.description || `code ${body?.code}`}.`);
  }
  return body?.data;
}

const num = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function mapSummary(row: any): OltOnuSummary {
  const runningState = Number(row?.RunningState);
  return {
    ponId: String(row?.PonId ?? ''),
    onuId: Number(row?.OnuId ?? 0),
    name: String(row?.OnuName ?? ''),
    description: String(row?.OnuDesc ?? ''),
    mac: String(row?.Mac ?? row?.MAC ?? '').toUpperCase(),
    equipId: String(row?.EquipId ?? ''),
    swVersion: String(row?.SwVersion ?? ''),
    hwVersion: String(row?.HwVersion ?? ''),
    runningState,
    online: runningState === 1,
  };
}

/**
 * Grade a receive level against the OLT's own thresholds rather than a
 * hardcoded band, because they differ per optics module. The array is
 * ascending, e.g. [-40, -35, -30, -1, 1, 6]: outside the inner pair is a
 * warning, outside the outer pair is critical.
 */
export function gradeRxPower(rx: number | null, range: number[] | null): OltOnuDetail['rxHealth'] {
  if (rx == null) return 'unknown';
  if (!range || range.length < 6) {
    // Fallback band for EPON/GPON when the OLT reports no thresholds.
    if (rx < -30 || rx > 0) return 'critical';
    if (rx < -27 || rx > -3) return 'warning';
    return 'ok';
  }
  const [, critLow, warnLow, warnHigh, critHigh] = range;
  if (rx <= critLow || rx >= critHigh) return 'critical';
  if (rx <= warnLow || rx >= warnHigh) return 'warning';
  return 'ok';
}

/**
 * An OLT reports 0 for both powers when it has no optical reading — a dark or
 * deregistered ONU. A genuine PON receive level of exactly 0.00 dBm is not
 * physically plausible (it would saturate the receiver), so treating the pair
 * as data graded an offline ONU "warning" instead of leaving it unknown, and
 * inflated the count of ONUs reporting optics.
 */
function opticalOrNull(rx: number | null, tx: number | null): { rx: number | null; tx: number | null } {
  if (rx === 0 && tx === 0) return { rx: null, tx: null };
  return { rx, tx };
}

function mapDetail(row: any, summary: OltOnuSummary): OltOnuDetail {
  const { rx: rxPower, tx: txPower } = opticalOrNull(num(row?.RxPower), num(row?.TxPower));
  const rxPowerRange = Array.isArray(row?.RxpowerRange)
    ? (row.RxpowerRange as unknown[]).map(Number).filter((n) => Number.isFinite(n))
    : null;
  return {
    ...summary,
    mac: String(row?.MAC ?? row?.Mac ?? summary.mac).toUpperCase(),
    name: String(row?.OnuName ?? summary.name),
    vendorId: String(row?.VendorId ?? ''),
    onuType: String(row?.OnuType ?? ''),
    rxPower,
    txPower,
    rxPowerRange: rxPowerRange && rxPowerRange.length ? rxPowerRange : null,
    rxHealth: gradeRxPower(rxPower, rxPowerRange),
    distanceM: num(row?.Range),
    temperatureC: num(row?.Temperature),
    voltage: num(row?.Voltage),
    biasCurrent: num(row?.BiasCurrent),
    uptimeSec: num(row?.RunningTime),
    ethPorts: num(row?.EthNum),
    potsPorts: num(row?.PotsNum),
    subscriber: null,
    matchedVia: null,
    macOffset: null,
    matchRule: null,
    macBlockCandidates: 0,
  };
}

/** Every ONU on the OLT, following the CGI's paging. */
export async function fetchOnuList(conn: OltWebConn, opts?: { pageSize?: number; maxPages?: number }): Promise<OltOnuSummary[]> {
  const pageSize = opts?.pageSize ?? 50;
  const maxPages = opts?.maxPages ?? 40;
  const out: OltOnuSummary[] = [];
  let page = 1;
  let total = Infinity;
  while (page <= maxPages && out.length < total) {
    // eslint-disable-next-line no-await-in-loop
    const data = await oltCgi(conn, 'onu_list_get', { PageSize: pageSize, PageNumber: page });
    const list = Array.isArray(data?.list) ? data.list : [];
    total = Number.isFinite(Number(data?.PageTotal)) ? Number(data.PageTotal) : out.length + list.length;
    out.push(...list.map(mapSummary));
    if (!list.length) break;
    page += 1;
  }
  return out;
}

export async function fetchOnuDetail(conn: OltWebConn, summary: OltOnuSummary): Promise<OltOnuDetail> {
  const data = await oltCgi(conn, 'onu_info_detail', { OnuId: summary.onuId, PonId: summary.ponId });
  return mapDetail(data, summary);
}

export type OnuSubscriberRef = { id: number; username: string; name: string };

/** 48-bit integer for a MAC in any of the formats the panel stores. */
export function macToInt(mac: string | null | undefined): number | null {
  const hex = String(mac || '').toUpperCase().replace(/[^0-9A-F]/g, '');
  if (hex.length < 12) return null;
  const v = Number.parseInt(hex.slice(-12), 16);
  return Number.isFinite(v) ? v : null;
}

export function intToMac(v: number): string {
  const hex = v.toString(16).toUpperCase().padStart(12, '0');
  return (hex.match(/../g) || []).join(':');
}

/** Default search width either side of the ONU's MAC. */
export const DEFAULT_MAC_TOLERANCE = 2;

type MacIndexEntry = { sub: OnuSubscriberRef; via: OnuMatchVia };
type MacBlockEntry = MacIndexEntry & { mac: number };

/**
 * A MAC block is the address with its final hex digit dropped — the 16
 * consecutive addresses a CPE is typically allocated and hands out per
 * interface.
 */
export function macBlockKey(mac: number): number {
  return Math.floor(mac / 16);
}

const VIA_RANK: Record<OnuMatchVia, number> = { 'cpe-mac': 0, 'onu-serial': 1, 'ppp-caller-id': 2 };

/**
 * Block view of a MAC index, built once per index and cached against it.
 * Callers build an index, then resolve every ONU against it, so an index is
 * never mutated after its first lookup.
 */
const blockCache = new WeakMap<Map<number, MacIndexEntry>, Map<number, MacBlockEntry[]>>();
function blockIndexFor(index: Map<number, MacIndexEntry>): Map<number, MacBlockEntry[]> {
  const cached = blockCache.get(index);
  if (cached) return cached;
  const blocks = new Map<number, MacBlockEntry[]>();
  for (const [mac, entry] of index) {
    const key = macBlockKey(mac);
    const list = blocks.get(key);
    if (list) list.push({ ...entry, mac });
    else blocks.set(key, [{ ...entry, mac }]);
  }
  blockCache.set(index, blocks);
  return blocks;
}

/**
 * Every MAC the panel knows for a subscriber, keyed as a 48-bit integer so
 * near-misses can be found by arithmetic rather than string compare.
 *
 * Three sources, in the order they are trusted:
 *   cpe-mac        what TR-069 autolink recorded from the CPE itself
 *   onu-serial     what the installer entered on the job order
 *   ppp-caller-id  the MAC MikroTik sees on the live PPPoE session
 */
export function buildMacIndex(callerIds?: Map<string, string>): Map<number, MacIndexEntry> {
  const index = new Map<number, MacIndexEntry>();
  const put = (mac: string | null | undefined, sub: OnuSubscriberRef, via: OnuMatchVia) => {
    const key = macToInt(mac);
    // First writer wins, so cpe-mac is not displaced by a weaker source.
    if (key != null && !index.has(key)) index.set(key, { sub, via });
  };

  const rows = db
    .prepare(
      `SELECT id, username, customer_name, cpe_mac, onu_serial FROM pppoe_users
       WHERE (cpe_mac IS NOT NULL AND trim(cpe_mac) != '')
          OR (onu_serial IS NOT NULL AND trim(onu_serial) != '')`
    )
    .all() as { id: number; username: string; customer_name: string; cpe_mac: string | null; onu_serial: string | null }[];
  for (const r of rows) {
    const sub = { id: r.id, username: r.username, name: r.customer_name || r.username };
    put(r.cpe_mac, sub, 'cpe-mac');
    put(r.onu_serial, sub, 'onu-serial');
  }

  if (callerIds?.size) {
    const byUsername = new Map(
      (db.prepare('SELECT id, username, customer_name FROM pppoe_users').all() as {
        id: number;
        username: string;
        customer_name: string;
      }[]).map((u) => [String(u.username || '').toLowerCase(), u])
    );
    for (const [mac, username] of callerIds) {
      const u = byUsername.get(String(username || '').toLowerCase());
      if (u) put(mac, { id: u.id, username: u.username, name: u.customer_name || u.username }, 'ppp-caller-id');
    }
  }
  return index;
}

/**
 * Find the subscriber behind an ONU MAC, allowing a small numeric offset.
 *
 * A CPE is allocated a block of MACs and uses different ones per interface —
 * the OLT registers the PON/WAN side while MikroTik's PPPoE caller-id is
 * typically the adjacent address. Exact matches are always preferred; the
 * nearest offset wins only when nothing matches exactly, and the distance is
 * reported so a suspicious link is visible rather than silent.
 */
export type OnuMacResolution = {
  sub: OnuSubscriberRef | null;
  via: OnuMatchVia | null;
  /** Recorded MAC minus the ONU's, so a badge can show which way it differs. */
  offset: number | null;
  rule: OnuMatchRule | null;
  /** Distinct subscribers in the ONU's MAC block; above one nothing is guessed. */
  blockCandidates: number;
};

export function resolveOnuMac(
  onuMac: string,
  index: Map<number, MacIndexEntry>,
  tolerance = DEFAULT_MAC_TOLERANCE
): OnuMacResolution {
  const miss: OnuMacResolution = { sub: null, via: null, offset: null, rule: null, blockCandidates: 0 };
  const base = macToInt(onuMac);
  if (base == null) return miss;

  const exact = index.get(base);
  if (exact) return { sub: exact.sub, via: exact.via, offset: 0, rule: 'exact', blockCandidates: 1 };

  // Tolerance 0 means exact only, block matching included.
  const width = Math.max(0, Math.min(16, tolerance));
  if (width === 0) return miss;

  for (let d = 1; d <= width; d++) {
    for (const signed of [d, -d]) {
      const hit = index.get(base + signed);
      if (hit) return { sub: hit.sub, via: hit.via, offset: signed, rule: 'near', blockCandidates: 1 };
    }
  }

  // Last resort: the same block, i.e. everything but the final hex digit.
  // Only usable when one subscriber owns the block — two means sibling devices
  // from the same batch, and a link would be a guess.
  const siblings = blockIndexFor(index).get(macBlockKey(base)) || [];
  const owners = new Set(siblings.map((s) => s.sub.id));
  if (owners.size !== 1) return { ...miss, blockCandidates: owners.size };
  const best = siblings
    .slice()
    .sort((a, b) => VIA_RANK[a.via] - VIA_RANK[b.via] || Math.abs(a.mac - base) - Math.abs(b.mac - base))[0];
  return { sub: best.sub, via: best.via, offset: best.mac - base, rule: 'same-block', blockCandidates: 1 };
}

/** Back-compatible view of {@link resolveOnuMac}: the match, or null. */
export function matchOnuMac(
  onuMac: string,
  index: Map<number, MacIndexEntry>,
  tolerance = DEFAULT_MAC_TOLERANCE
): { sub: OnuSubscriberRef; via: OnuMatchVia; offset: number; rule: OnuMatchRule } | null {
  const r = resolveOnuMac(onuMac, index, tolerance);
  return r.sub ? { sub: r.sub, via: r.via!, offset: r.offset!, rule: r.rule! } : null;
}

export type OnuPollResult = {
  onus: OltOnuDetail[];
  total: number;
  withOptical: number;
  matched: number;
  /** How many were found only by an offset, i.e. the OLT and MikroTik MACs differ. */
  matchedByOffset: number;
  /** Found only by sharing a MAC block, i.e. the final hex digit differs. */
  matchedByBlock: number;
  /** Left unmatched because several subscribers share the ONU's MAC block. */
  ambiguous: number;
  errors: string[];
  fetchedAt: string;
};

/**
 * List every ONU, then read each one's optical detail.
 *
 * One request per ONU is what the OLT offers — there is no bulk optical
 * endpoint — so a 92-ONU shelf is ~95 calls. Bounded concurrency keeps that
 * off the OLT's single-threaded CGI, and a detail failure degrades to the
 * list entry rather than losing the whole poll.
 */
export async function pollOltOnus(
  conn: OltWebConn,
  opts?: {
    concurrency?: number;
    limit?: number;
    /** PPPoE caller-id MAC → username, to match ONUs against live sessions. */
    callerIds?: Map<string, string>;
    /** How far either side of the ONU MAC to look. 0 disables offset matching. */
    macTolerance?: number;
  }
): Promise<OnuPollResult> {
  const concurrency = Math.max(1, Math.min(8, opts?.concurrency ?? 4));
  const list = await fetchOnuList(conn);
  const slice = opts?.limit ? list.slice(0, opts.limit) : list;
  const macIndex = buildMacIndex(opts?.callerIds);
  const onus: OltOnuDetail[] = [];
  const errors: string[] = [];

  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const i = cursor++;
      if (i >= slice.length) return;
      const s = slice[i];
      try {
        onus.push(await fetchOnuDetail(conn, s));
      } catch (e: unknown) {
        errors.push(`${s.ponId} ONU ${s.onuId}: ${e instanceof Error ? e.message : String(e)}`);
        onus.push({
          ...s,
          vendorId: '',
          onuType: '',
          rxPower: null,
          txPower: null,
          rxPowerRange: null,
          rxHealth: 'unknown',
          distanceM: null,
          temperatureC: null,
          voltage: null,
          biasCurrent: null,
          uptimeSec: null,
          ethPorts: null,
          potsPorts: null,
          subscriber: null,
          matchedVia: null,
          macOffset: null,
          matchRule: null,
          macBlockCandidates: 0,
        });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, slice.length) }, worker));

  for (const o of onus) {
    const hit = resolveOnuMac(o.mac, macIndex, opts?.macTolerance);
    o.macBlockCandidates = hit.blockCandidates;
    if (hit.sub) {
      o.subscriber = hit.sub;
      o.matchedVia = hit.via;
      o.macOffset = hit.offset;
      o.matchRule = hit.rule;
    }
  }
  onus.sort((a, b) => a.ponId.localeCompare(b.ponId) || a.onuId - b.onuId);

  return {
    onus,
    total: list.length,
    withOptical: onus.filter((o) => o.rxPower != null).length,
    matched: onus.filter((o) => o.subscriber).length,
    matchedByOffset: onus.filter((o) => o.subscriber && o.macOffset !== 0).length,
    matchedByBlock: onus.filter((o) => o.matchRule === 'same-block').length,
    ambiguous: onus.filter((o) => !o.subscriber && o.macBlockCandidates > 1).length,
    errors: errors.slice(0, 10),
    fetchedAt: new Date().toISOString(),
  };
}

/** True when two MACs are the same 48-bit address, ignoring punctuation. */
export function macsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = macToInt(a);
  const right = macToInt(b);
  return left != null && right != null && left === right;
}

function ponIdsEqual(a: string, b: string): boolean {
  return String(a || '').trim() === String(b || '').trim();
}

/**
 * Find the ONU currently registered at (ponId, onuId). Used right before a
 * reboot so a shifted index cannot target the wrong subscriber.
 */
export async function lookupOnuAt(
  conn: OltWebConn,
  ponId: string,
  onuId: number
): Promise<OltOnuSummary | null> {
  const list = await fetchOnuList(conn);
  return list.find((o) => ponIdsEqual(o.ponId, ponId) && o.onuId === Number(onuId)) || null;
}

function cgiLooksUnsupported(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /unknown module|invalid module|no such module|not support|unsupported|undefined module/i.test(msg);
}

/**
 * Reboot one ONU through the whitebox EPON web CGI.
 *
 * Safety:
 *   1. `expectedMac` is required.
 *   2. The ONU currently at (ponId, onuId) is re-read and its MAC must match.
 *   3. Only reboot-specific CGI modules are tried (`onu_reboot`, then
 *      `onu_config` with Action=reboot). Factory-reset / deregister / unauth
 *      modules are never guessed.
 *   4. If the firmware rejects both, a clean error is thrown — the caller
 *      never hangs and never falls through to a destructive command.
 */
export async function rebootOltOnu(
  conn: OltWebConn,
  target: { ponId: string; onuId: number; expectedMac: string }
): Promise<{ ponId: string; onuId: number; mac: string; module: string }> {
  const ponId = String(target.ponId || '').trim();
  const onuId = Number(target.onuId);
  const expectedMac = String(target.expectedMac || '').trim();
  if (!ponId) throw new OltWebError('PON id is required to reboot an ONU.');
  if (!Number.isFinite(onuId) || onuId <= 0) throw new OltWebError('ONU id is required to reboot an ONU.');
  if (macToInt(expectedMac) == null) {
    throw new OltWebError('A verified ONU MAC is required before reboot.');
  }

  const live = await lookupOnuAt(conn, ponId, onuId);
  if (!live) {
    throw new OltWebError(`No ONU is registered at PON ${ponId} ONU ${onuId}. Reboot refused.`);
  }
  if (!macsEqual(live.mac, expectedMac)) {
    throw new OltWebError(
      `ONU MAC at PON ${ponId} ONU ${onuId} is ${live.mac || 'unknown'}, not ${expectedMac.toUpperCase()}. Reboot refused so a shifted index cannot hit the wrong subscriber.`
    );
  }

  const attempts: { module: string; params: Record<string, string | number> }[] = [
    { module: 'onu_reboot', params: { PonId: ponId, OnuId: onuId } },
    { module: 'onu_config', params: { PonId: ponId, OnuId: onuId, Action: 'reboot' } },
  ];

  let lastError: unknown = null;
  for (const attempt of attempts) {
    try {
      await oltCgi(conn, attempt.module, attempt.params);
      return { ponId, onuId, mac: live.mac, module: attempt.module };
    } catch (e: unknown) {
      lastError = e;
      const msg = e instanceof Error ? e.message : String(e);
      // Auth, timeout and unreachable are not "try another module".
      if (e instanceof OltWebError && (e.status === 401 || e.status === 403)) throw e;
      if (/did not respond|Could not reach the OLT/i.test(msg)) throw e;
      if (!cgiLooksUnsupported(e) && attempt.module === 'onu_reboot') {
        // The module exists but the OLT rejected this ONU (offline, bad id, …).
        throw e instanceof OltWebError
          ? e
          : new OltWebError(e instanceof Error ? e.message : 'OLT ONU reboot failed');
      }
    }
  }

  const detail = lastError instanceof Error ? lastError.message : 'no response';
  throw new OltWebError(
    `OLT firmware rejected or does not support CGI ONU reboot (${detail}).`
  );
}
