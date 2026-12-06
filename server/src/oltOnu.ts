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
  /** Panel subscriber this ONU belongs to, matched on MAC. */
  subscriber: { id: number; username: string; name: string } | null;
};

export type OltWebConn = {
  /** Base URL of the OLT web UI, e.g. https://olt.example.com (no trailing slash). */
  baseUrl: string;
  /** Sent as Cookie when the OLT requires a session. Optional: several ship wide open. */
  cookie?: string | null;
  timeoutMs?: number;
};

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
        ...(conn.cookie ? { Cookie: conn.cookie } : {}),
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

function mapDetail(row: any, summary: OltOnuSummary): OltOnuDetail {
  const rxPower = num(row?.RxPower);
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
    txPower: num(row?.TxPower),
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

/** MAC → subscriber, for attaching ONU readings to the people they serve. */
function subscribersByMac(): Map<string, { id: number; username: string; name: string }> {
  const rows = db
    .prepare(
      `SELECT id, username, customer_name, cpe_mac, onu_serial FROM pppoe_users
       WHERE (cpe_mac IS NOT NULL AND trim(cpe_mac) != '')
          OR (onu_serial IS NOT NULL AND trim(onu_serial) != '')`
    )
    .all() as { id: number; username: string; customer_name: string; cpe_mac: string | null; onu_serial: string | null }[];
  const map = new Map<string, { id: number; username: string; name: string }>();
  for (const r of rows) {
    const who = { id: r.id, username: r.username, name: r.customer_name || r.username };
    for (const raw of [r.cpe_mac, r.onu_serial]) {
      const key = String(raw || '').toUpperCase().replace(/[^0-9A-F]/g, '');
      if (key.length >= 12) map.set(key.slice(-12), who);
    }
  }
  return map;
}

export type OnuPollResult = {
  onus: OltOnuDetail[];
  total: number;
  withOptical: number;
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
  opts?: { concurrency?: number; limit?: number }
): Promise<OnuPollResult> {
  const concurrency = Math.max(1, Math.min(8, opts?.concurrency ?? 4));
  const list = await fetchOnuList(conn);
  const slice = opts?.limit ? list.slice(0, opts.limit) : list;
  const byMac = subscribersByMac();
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
        });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, slice.length) }, worker));

  for (const o of onus) {
    const key = o.mac.replace(/[^0-9A-F]/g, '');
    if (key.length >= 12) o.subscriber = byMac.get(key.slice(-12)) || null;
  }
  onus.sort((a, b) => a.ponId.localeCompare(b.ponId) || a.onuId - b.onuId);

  return {
    onus,
    total: list.length,
    withOptical: onus.filter((o) => o.rxPower != null).length,
    errors: errors.slice(0, 10),
    fetchedAt: new Date().toISOString(),
  };
}
