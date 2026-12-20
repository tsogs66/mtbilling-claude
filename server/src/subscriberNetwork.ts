/**
 * Unified subscriber network view: profile, live session, OLT optics,
 * TR-069 telemetry, and a safe TR-069 / OLT ONU reboot.
 *
 * List pages consume {@link cachedOpticalSummary} — cache only, never a live
 * OLT or ACS call. The drawer endpoint may refresh OLT caches when asked.
 */
import { db } from './db.js';
import { roleIsReadOnly, userHasPermission } from './auth.js';
import { openInvoiceSummaryForUser, withTimeout } from './billing.js';
import {
  extractAcsTelemetry,
  getAcsDevice,
  peekCachedAcsDeviceDoc,
  rebootAcsDevice,
} from './genieacs.js';
import { fetchPppActive, fetchPppActiveTraffic, pppNameKey } from './mikrotik.js';
import {
  buildMacIndex,
  gradeRxPower,
  macToInt,
  macsEqual,
  rebootOltOnu,
  resolveOnuMac,
  type OltOnuDetail,
  type OnuMatchRule,
  type OnuMatchVia,
} from './oltOnu.js';
import { listLinkedOlts, readOltAccess } from './oltLink.js';
import {
  invalidateOnuCache,
  listCachedOltPolls,
  oltWebConn,
  refreshAllOltOnuCaches,
} from './onuPollCache.js';

const LIVE_READ_BUDGET_MS = 4000;
const ACS_ONLINE_MS = 15 * 60 * 1000;

export type OpticalSource = 'olt' | 'tr069' | null;
export type RxHealth = 'ok' | 'warning' | 'critical' | 'unknown';

export type OpticalSummary = {
  rxDbm: number | null;
  txDbm: number | null;
  rxHealth: RxHealth;
  source: OpticalSource;
  updatedAt: string | null;
  oltRxDbm: number | null;
  tr069RxDbm: number | null;
};

export type OpticalBadge = {
  rxDbm: number;
  rxHealth: RxHealth;
  source: 'olt' | 'tr069';
} | null;

export type SubscriberOltMatch = {
  oltId: number;
  oltName: string;
  ponId: string;
  onuId: number;
  mac: string;
  status: 'online' | 'offline';
  rxPower: number | null;
  txPower: number | null;
  rxHealth: RxHealth;
  distance: number | null;
  temperature: number | null;
  uptime: number | null;
  matchedVia: OnuMatchVia | null;
  matchRule: OnuMatchRule | null;
  polledAt: string | null;
  rebootSupported: boolean;
};

export type SubscriberTr069 = {
  deviceId: string;
  model: string | null;
  manufacturer: string | null;
  serial: string | null;
  softwareVersion: string | null;
  lastInform: string | null;
  online: boolean;
  rxDbm: number | null;
  txDbm: number | null;
  rxDisplay: string | null;
  txDisplay: string | null;
  rxHealth: RxHealth;
  wanIp: string | null;
  wifiSsids: string[];
};

export class SubscriberNetworkError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status = 400, code = 'subscriber-network-error') {
    super(message);
    this.name = 'SubscriberNetworkError';
    this.status = status;
    this.code = code;
  }
}

type SubscriberRow = {
  id: number;
  username: string;
  customer_name: string | null;
  account_number: string | null;
  profile: string | null;
  status: string | null;
  contact: string | null;
  email: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  subscription_due: string | null;
  price: number | null;
  router_id: number | null;
  nap_id: number | null;
  plc_port: string | null;
  cpe_mac: string | null;
  onu_serial: string | null;
  acs_device_id: string | null;
  online: number | null;
  password?: string | null;
  portal_pin_hash?: string | null;
};

type CachedOnuHit = {
  oltId: number;
  oltName: string;
  cgiConfigured: boolean;
  onu: OltOnuDetail;
  polledAt: string | null;
};

function daysPast(due: string | null): number | null {
  if (!due) return null;
  const d = Date.parse(`${String(due).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(d)) return null;
  return Math.floor((Date.now() - d) / 86400000);
}

function loadSubscriber(id: number): SubscriberRow | undefined {
  return db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(id) as SubscriberRow | undefined;
}

function routerName(routerId: number | null): string | null {
  if (!routerId) return null;
  const row = db.prepare('SELECT name FROM routers WHERE id = ?').get(routerId) as { name: string } | undefined;
  return row?.name || null;
}

function napInfo(napId: number | null, plcPort: string | null) {
  if (!napId) return null;
  const nap = db.prepare('SELECT id, name FROM naps WHERE id = ?').get(napId) as
    | { id: number; name: string }
    | undefined;
  if (!nap) return null;
  return { id: nap.id, name: nap.name, plc_port: plcPort || null };
}

function planPrice(profile: string | null, fallback: number | null): number | null {
  if (profile) {
    const row = db.prepare('SELECT price FROM profiles WHERE name = ?').get(profile) as { price: number } | undefined;
    if (row && Number.isFinite(Number(row.price))) return Number(row.price);
  }
  return fallback != null && Number.isFinite(Number(fallback)) ? Number(fallback) : null;
}

/** Staff who may reboot: writable role plus network or tech-tools. */
export function staffCanRebootOnu(role: string | null | undefined): boolean {
  if (!role) return false;
  if (roleIsReadOnly(role)) return false;
  return userHasPermission(role, 'network') || userHasPermission(role, 'tech-tools');
}

/**
 * Prefer a matched OLT RX when it is a real reading; otherwise TR-069.
 * Both raw readings are kept so the UI can show them side by side.
 */
export function unifyOptical(input: {
  oltRxDbm?: number | null;
  oltTxDbm?: number | null;
  oltRxHealth?: RxHealth | null;
  oltUpdatedAt?: string | null;
  tr069RxDbm?: number | null;
  tr069TxDbm?: number | null;
  tr069RxHealth?: RxHealth | null;
  tr069UpdatedAt?: string | null;
}): OpticalSummary {
  const oltRx = input.oltRxDbm != null && Number.isFinite(input.oltRxDbm) ? Number(input.oltRxDbm) : null;
  const tr069Rx = input.tr069RxDbm != null && Number.isFinite(input.tr069RxDbm) ? Number(input.tr069RxDbm) : null;
  const oltTx = input.oltTxDbm != null && Number.isFinite(input.oltTxDbm) ? Number(input.oltTxDbm) : null;
  const tr069Tx = input.tr069TxDbm != null && Number.isFinite(input.tr069TxDbm) ? Number(input.tr069TxDbm) : null;

  if (oltRx != null) {
    return {
      rxDbm: oltRx,
      txDbm: oltTx,
      rxHealth: input.oltRxHealth || gradeRxPower(oltRx, null),
      source: 'olt',
      updatedAt: input.oltUpdatedAt || null,
      oltRxDbm: oltRx,
      tr069RxDbm: tr069Rx,
    };
  }
  if (tr069Rx != null) {
    return {
      rxDbm: tr069Rx,
      txDbm: tr069Tx,
      rxHealth: input.tr069RxHealth || gradeRxPower(tr069Rx, null),
      source: 'tr069',
      updatedAt: input.tr069UpdatedAt || null,
      oltRxDbm: oltRx,
      tr069RxDbm: tr069Rx,
    };
  }
  return {
    rxDbm: null,
    txDbm: oltTx ?? tr069Tx,
    rxHealth: 'unknown',
    source: null,
    updatedAt: input.oltUpdatedAt || input.tr069UpdatedAt || null,
    oltRxDbm: oltRx,
    tr069RxDbm: tr069Rx,
  };
}

export function opticalBadgeFromSummary(summary: OpticalSummary | null | undefined): OpticalBadge {
  if (!summary || summary.rxDbm == null || !summary.source) return null;
  return { rxDbm: summary.rxDbm, rxHealth: summary.rxHealth, source: summary.source };
}

function acsOnline(lastInform: string | null): boolean {
  if (!lastInform) return false;
  const t = Date.parse(lastInform);
  if (!Number.isFinite(t)) return false;
  return Date.now() - t <= ACS_ONLINE_MS;
}

function tr069FromDoc(deviceId: string, doc: unknown | null): SubscriberTr069 {
  if (!doc) {
    return {
      deviceId,
      model: null,
      manufacturer: null,
      serial: null,
      softwareVersion: null,
      lastInform: null,
      online: false,
      rxDbm: null,
      txDbm: null,
      rxDisplay: null,
      txDisplay: null,
      rxHealth: 'unknown',
      wanIp: null,
      wifiSsids: [],
    };
  }
  const telemetry = extractAcsTelemetry(doc);
  const rxDbm = telemetry.optical.rxDbm;
  return {
    deviceId,
    model: telemetry.device.model,
    manufacturer: telemetry.device.manufacturer,
    serial: telemetry.device.serialNumber,
    softwareVersion: telemetry.device.softwareVersion,
    lastInform: telemetry.lastInform,
    online: acsOnline(telemetry.lastInform),
    rxDbm,
    txDbm: telemetry.optical.txDbm,
    rxDisplay: telemetry.optical.rxDisplay,
    txDisplay: telemetry.optical.txDisplay,
    rxHealth: gradeRxPower(rxDbm, null),
    wanIp: telemetry.wan.find((w) => w.externalIp)?.externalIp || null,
    wifiSsids: telemetry.wifi.map((w) => w.ssid).filter((s): s is string => !!s),
  };
}

function subscriberMacKeys(sub: {
  id: number;
  username: string;
  cpe_mac?: string | null;
  onu_serial?: string | null;
}): number[] {
  const keys: number[] = [];
  for (const raw of [sub.cpe_mac, sub.onu_serial]) {
    const n = macToInt(raw);
    if (n != null) keys.push(n);
  }
  return keys;
}

function onuMatchesSubscriber(
  onu: OltOnuDetail,
  sub: { id: number; username: string; cpe_mac?: string | null; onu_serial?: string | null },
  macIndex: ReturnType<typeof buildMacIndex>
): boolean {
  if (onu.subscriber?.id === sub.id) return true;
  const resolved = resolveOnuMac(onu.mac, macIndex);
  if (resolved.sub?.id === sub.id) return true;
  const onuMac = macToInt(onu.mac);
  if (onuMac == null) return false;
  return subscriberMacKeys(sub).includes(onuMac);
}

function collectCachedOnuHits(sub: SubscriberRow): CachedOnuHit[] {
  const macIndex = buildMacIndex();
  const hits: CachedOnuHit[] = [];
  for (const cached of listCachedOltPolls()) {
    for (const onu of cached.poll.onus || []) {
      if (!onuMatchesSubscriber(onu, sub, macIndex)) continue;
      hits.push({
        oltId: cached.oltId,
        oltName: cached.oltName,
        cgiConfigured: cached.cgiConfigured,
        onu,
        polledAt: cached.poll.fetchedAt || null,
      });
    }
  }
  return hits;
}

export type OnuMatchDecision =
  | { ok: true; hit: CachedOnuHit }
  | { ok: false; reason: string; ambiguous: boolean };

/**
 * A reboot (and a confident OLT badge) needs exactly one unambiguous ONU.
 * Multi-match and contested MAC blocks are refused rather than guessed.
 */
export function decideOnuMatch(hits: CachedOnuHit[]): OnuMatchDecision {
  if (!hits.length) return { ok: false, reason: 'No cached OLT ONU matched this subscriber.', ambiguous: false };
  if (hits.length > 1) {
    return {
      ok: false,
      reason: `ONU match is ambiguous (${hits.length} ONUs matched this subscriber). Reboot refused.`,
      ambiguous: true,
    };
  }
  const hit = hits[0];
  const candidates = Number(hit.onu.macBlockCandidates || 0);
  if (candidates > 1) {
    return {
      ok: false,
      reason: 'ONU match is ambiguous (several subscribers share this MAC block). Reboot refused.',
      ambiguous: true,
    };
  }
  if (!hit.onu.mac || macToInt(hit.onu.mac) == null) {
    return { ok: false, reason: 'Matched ONU has no MAC address. Reboot refused.', ambiguous: false };
  }
  // Exact matches are always usable. Offset / same-block links are usable only
  // when the poll already recorded a single owner for that MAC block.
  const rule = hit.onu.matchRule;
  if (rule && rule !== 'exact' && candidates > 1) {
    return {
      ok: false,
      reason: 'ONU match is not exact and could not be verified as unambiguous. Reboot refused.',
      ambiguous: true,
    };
  }
  return { ok: true, hit };
}

function oltPayload(hit: CachedOnuHit, rebootSupported: boolean): SubscriberOltMatch {
  const onu = hit.onu;
  return {
    oltId: hit.oltId,
    oltName: hit.oltName,
    ponId: onu.ponId,
    onuId: onu.onuId,
    mac: onu.mac,
    status: onu.online ? 'online' : 'offline',
    rxPower: onu.rxPower,
    txPower: onu.txPower,
    rxHealth: onu.rxHealth,
    distance: onu.distanceM,
    temperature: onu.temperatureC,
    uptime: onu.uptimeSec,
    matchedVia: onu.matchedVia,
    matchRule: onu.matchRule,
    polledAt: hit.polledAt,
    rebootSupported,
  };
}

function lastSession(subscriberId: number, username: string) {
  return db
    .prepare(
      `SELECT framed_ip, mac, started_at, stopped_at FROM session_history
       WHERE pppoe_user_id = ? OR username = ?
       ORDER BY id DESC LIMIT 1`
    )
    .get(subscriberId, username) as
    | { framed_ip: string | null; mac: string | null; started_at: string | null; stopped_at: string | null }
    | undefined;
}

async function liveSessionFor(sub: SubscriberRow): Promise<{
  online: boolean;
  ip: string | null;
  caller_id: string | null;
  uptime: string | null;
  rx_rate: number | null;
  tx_rate: number | null;
}> {
  const fallbackMac = sub.cpe_mac || null;
  const history = lastSession(sub.id, sub.username);
  const base = {
    online: !!sub.online,
    ip: history?.framed_ip || null,
    caller_id: history?.mac || fallbackMac,
    uptime: null as string | null,
    rx_rate: null as number | null,
    tx_rate: null as number | null,
  };

  if (!sub.router_id) return base;
  const router = db.prepare('SELECT * FROM routers WHERE id = ?').get(sub.router_id) as
    | { host?: string; port?: number; api_user?: string; api_pass?: string }
    | undefined;
  if (!router?.host || !router.api_user) return base;

  const sessions = await withTimeout(
    fetchPppActive({
      host: String(router.host),
      port: Number(router.port) || 8728,
      api_user: String(router.api_user),
      api_pass: String(router.api_pass || ''),
    }),
    LIVE_READ_BUDGET_MS,
    null
  );
  if (!sessions) return base;

  const key = pppNameKey(sub.username);
  const live = sessions.find((s) => pppNameKey(s.name) === key);
  if (!live) {
    return { ...base, online: false };
  }

  let rx_rate: number | null = null;
  let tx_rate: number | null = null;
  try {
    const traffic = await withTimeout(
      fetchPppActiveTraffic(
        {
          host: String(router.host),
          port: Number(router.port) || 8728,
          api_user: String(router.api_user),
          api_pass: String(router.api_pass || ''),
        },
        [live.name],
        { addresses: live.address && live.address !== '-' ? { [live.name]: live.address } : {}, fast: true }
      ),
      2000,
      null
    );
    const row = traffic?.[live.name];
    if (row) {
      rx_rate = row.download;
      tx_rate = row.upload;
    }
  } catch {
    /* rates stay optional */
  }

  return {
    online: true,
    ip: live.address && live.address !== '-' ? live.address : base.ip,
    caller_id: live.caller && live.caller !== '-' ? live.caller : base.caller_id,
    uptime: live.uptime && live.uptime !== '-' ? live.uptime : null,
    rx_rate,
    tx_rate,
  };
}

async function tr069ForSubscriber(
  sub: SubscriberRow,
  opts?: { allowFetch?: boolean }
): Promise<SubscriberTr069 | null> {
  const deviceId = String(sub.acs_device_id || '').trim();
  if (!deviceId) return null;
  let doc = peekCachedAcsDeviceDoc(deviceId);
  if (!doc && opts?.allowFetch) {
    try {
      doc = await withTimeout(getAcsDevice(deviceId), LIVE_READ_BUDGET_MS, null);
    } catch {
      doc = null;
    }
  }
  return tr069FromDoc(deviceId, doc);
}

function rebootCapabilities(
  role: string | null | undefined,
  tr069: SubscriberTr069 | null,
  match: OnuMatchDecision
) {
  const tr069Available = !!tr069?.deviceId;
  let oltAvailable = false;
  let oltReason: string | undefined;
  if (!match.ok) {
    oltReason = match.reason;
  } else if (!match.hit.cgiConfigured) {
    oltReason = 'OLT web CGI is not configured for the matched OLT.';
  } else {
    oltAvailable = true;
  }
  return {
    canReboot: staffCanRebootOnu(role),
    tr069Available,
    oltAvailable,
    ...(oltReason && !oltAvailable ? { oltReason } : {}),
  };
}

export async function subscriberNetworkPayload(
  id: number,
  opts?: { refresh?: boolean; role?: string | null }
) {
  const sub = loadSubscriber(id);
  if (!sub) throw new SubscriberNetworkError('subscriber-not-found', 404, 'subscriber-not-found');

  if (opts?.refresh) {
    await refreshAllOltOnuCaches();
  }

  const [session, tr069] = await Promise.all([
    liveSessionFor(sub),
    tr069ForSubscriber(sub, { allowFetch: true }),
  ]);

  const hits = collectCachedOnuHits(sub);
  const match = decideOnuMatch(hits);
  const olt = match.ok ? oltPayload(match.hit, match.hit.cgiConfigured) : null;
  const optical = unifyOptical({
    oltRxDbm: olt?.rxPower ?? null,
    oltTxDbm: olt?.txPower ?? null,
    oltRxHealth: olt?.rxHealth ?? null,
    oltUpdatedAt: olt?.polledAt ?? null,
    tr069RxDbm: tr069?.rxDbm ?? null,
    tr069TxDbm: tr069?.txDbm ?? null,
    tr069RxHealth: tr069?.rxHealth ?? null,
    tr069UpdatedAt: tr069?.lastInform ?? null,
  });

  const open = openInvoiceSummaryForUser(sub.id);
  return {
    id: sub.id,
    username: sub.username,
    customer_name: sub.customer_name,
    account_number: sub.account_number,
    plan_name: sub.profile,
    plan_price: planPrice(sub.profile, sub.price),
    profile: sub.profile,
    status: sub.status,
    contact: sub.contact,
    email: sub.email,
    address: sub.address,
    lat: sub.lat,
    lng: sub.lng,
    expiration: sub.subscription_due,
    days_past_due: daysPast(sub.subscription_due),
    open_balance: open.balance,
    router_id: sub.router_id,
    router_name: routerName(sub.router_id),
    nap: napInfo(sub.nap_id, sub.plc_port),
    cpe_mac: sub.cpe_mac,
    onu_serial: sub.onu_serial,
    acs_device_id: sub.acs_device_id,
    online: session.online,
    ip: session.ip,
    caller_id: session.caller_id,
    uptime: session.uptime,
    rx_rate: session.rx_rate,
    tx_rate: session.tx_rate,
    session: {
      online: session.online,
      ip: session.ip,
      caller_id: session.caller_id,
      uptime: session.uptime,
      rx_rate: session.rx_rate,
      tx_rate: session.tx_rate,
    },
    olt,
    oltMatch: match.ok ? 'matched' : match.ambiguous ? 'ambiguous' : 'none',
    tr069,
    optical,
    reboot: rebootCapabilities(opts?.role, tr069, match),
  };
}

/**
 * Cache-only optical badge for list pages. Never polls an OLT or GenieACS.
 */
export function cachedOpticalSummary(subscriberId: number): OpticalBadge {
  const sub = loadSubscriber(subscriberId);
  if (!sub) return null;
  const hits = collectCachedOnuHits(sub);
  const match = decideOnuMatch(hits);
  const oltRx = match.ok ? match.hit.onu.rxPower : null;
  const oltHealth = match.ok ? match.hit.onu.rxHealth : null;
  const deviceId = String(sub.acs_device_id || '').trim();
  const doc = deviceId ? peekCachedAcsDeviceDoc(deviceId) : null;
  const tr069 = doc ? tr069FromDoc(deviceId, doc) : null;
  return opticalBadgeFromSummary(
    unifyOptical({
      oltRxDbm: oltRx,
      oltRxHealth: oltHealth,
      tr069RxDbm: tr069?.rxDbm ?? null,
      tr069RxHealth: tr069?.rxHealth ?? null,
    })
  );
}

export function attachCachedOptical<T extends { id?: unknown; subscriberId?: number | null }>(
  rows: T[]
): (T & { optical: OpticalBadge })[] {
  return rows.map((row) => {
    const linked = Number(row.subscriberId || 0);
    const id = linked > 0 ? linked : typeof row.id === 'number' ? row.id : 0;
    return { ...row, optical: id ? cachedOpticalSummary(id) : null };
  });
}

function writeOnuRebootLog(entry: {
  level: 'info' | 'warning' | 'error';
  user: string;
  subscriberId?: number | null;
  username?: string | null;
  via: string;
  target: string;
  outcome: string;
}) {
  const who = entry.user || 'staff';
  const sub =
    entry.subscriberId != null
      ? `subscriber ${entry.subscriberId}${entry.username ? ` (${entry.username})` : ''}`
      : 'no subscriber';
  db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
    entry.level,
    'onu-reboot',
    `ONU reboot by ${who}: ${sub}; via ${entry.via}; target ${entry.target}; ${entry.outcome}`
  );
}

export type OnuRebootVia = 'tr069' | 'olt' | 'auto';

export function parseRebootVia(raw: unknown): OnuRebootVia {
  const v = String(raw || 'auto').trim().toLowerCase();
  if (v === 'tr069' || v === 'olt' || v === 'auto') return v;
  throw new SubscriberNetworkError('via must be tr069, olt, or auto', 400, 'invalid-via');
}

function chooseVia(
  requested: OnuRebootVia,
  tr069Available: boolean,
  oltAvailable: boolean
): 'tr069' | 'olt' {
  if (requested === 'tr069') {
    if (!tr069Available) throw new SubscriberNetworkError('TR-069 is not linked for this subscriber.', 400, 'tr069-unavailable');
    return 'tr069';
  }
  if (requested === 'olt') {
    if (!oltAvailable) throw new SubscriberNetworkError('OLT ONU reboot is not available for this subscriber.', 400, 'olt-unavailable');
    return 'olt';
  }
  if (tr069Available) return 'tr069';
  if (oltAvailable) return 'olt';
  throw new SubscriberNetworkError(
    'Neither TR-069 nor a verified OLT ONU is available to reboot.',
    400,
    'reboot-unavailable'
  );
}

async function rebootViaOlt(hit: CachedOnuHit): Promise<{ target: Record<string, unknown>; message: string }> {
  const access = readOltAccess(db, hit.oltId);
  const conn = access ? oltWebConn(access) : null;
  if (!conn) {
    throw new SubscriberNetworkError('OLT web CGI is not configured for the matched OLT.', 400, 'olt-cgi-missing');
  }
  const result = await rebootOltOnu(conn, {
    ponId: hit.onu.ponId,
    onuId: hit.onu.onuId,
    expectedMac: hit.onu.mac,
  });
  invalidateOnuCache(hit.oltId);
  return {
    target: {
      oltId: hit.oltId,
      oltName: hit.oltName,
      ponId: result.ponId,
      onuId: result.onuId,
      mac: result.mac,
      module: result.module,
    },
    message: `Reboot sent to ${hit.oltName} PON ${result.ponId} ONU ${result.onuId}.`,
  };
}

export async function rebootSubscriberOnu(opts: {
  subscriberId: number;
  via?: unknown;
  role?: string | null;
  username?: string | null;
}): Promise<{ ok: true; via: 'tr069' | 'olt'; target: Record<string, unknown>; message: string }> {
  const actor = String(opts.username || 'staff');
  const sub = loadSubscriber(opts.subscriberId);
  if (!sub) {
    writeOnuRebootLog({
      level: 'warning',
      user: actor,
      subscriberId: opts.subscriberId,
      via: String(opts.via || 'auto'),
      target: 'none',
      outcome: 'failed: subscriber-not-found',
    });
    throw new SubscriberNetworkError('subscriber-not-found', 404, 'subscriber-not-found');
  }

  if (!staffCanRebootOnu(opts.role)) {
    writeOnuRebootLog({
      level: 'warning',
      user: actor,
      subscriberId: sub.id,
      username: sub.username,
      via: String(opts.via || 'auto'),
      target: 'none',
      outcome: 'failed: forbidden',
    });
    throw new SubscriberNetworkError('ONU reboot requires a writable role with network or tech-tools permission.', 403, 'forbidden');
  }

  let via: 'tr069' | 'olt' = 'tr069';
  try {
    const requested = parseRebootVia(opts.via);
    const tr069Available = !!String(sub.acs_device_id || '').trim();
    // A reboot is a live action: if the ONU cache is cold, poll once so the
    // match can be verified. Drawer/list reads still never poll on their own.
    if (!collectCachedOnuHits(sub).length && (requested === 'olt' || (requested === 'auto' && !tr069Available))) {
      await refreshAllOltOnuCaches();
    }
    const match = decideOnuMatch(collectCachedOnuHits(sub));
    const oltAvailable = match.ok && match.hit.cgiConfigured;
    via = chooseVia(requested, tr069Available, oltAvailable);

    if (via === 'tr069') {
      const deviceId = String(sub.acs_device_id).trim();
      await rebootAcsDevice(deviceId);
      const target = { deviceId };
      writeOnuRebootLog({
        level: 'info',
        user: actor,
        subscriberId: sub.id,
        username: sub.username,
        via,
        target: `acs ${deviceId}`,
        outcome: 'ok',
      });
      return { ok: true, via, target, message: `TR-069 reboot queued for ${deviceId}.` };
    }

    if (!match.ok) {
      throw new SubscriberNetworkError(match.reason, 400, match.ambiguous ? 'onu-ambiguous' : 'onu-unmatched');
    }
    const sent = await rebootViaOlt(match.hit);
    writeOnuRebootLog({
      level: 'info',
      user: actor,
      subscriberId: sub.id,
      username: sub.username,
      via,
      target: `${match.hit.oltName} PON ${match.hit.onu.ponId} ONU ${match.hit.onu.onuId} MAC ${match.hit.onu.mac}`,
      outcome: 'ok',
    });
    return { ok: true, via, target: sent.target, message: sent.message };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'onu-reboot-failed';
    writeOnuRebootLog({
      level: 'error',
      user: actor,
      subscriberId: sub.id,
      username: sub.username,
      via,
      target: 'unknown',
      outcome: `failed: ${msg}`,
    });
    if (e instanceof SubscriberNetworkError) throw e;
    throw new SubscriberNetworkError(msg, 502, 'onu-reboot-failed');
  }
}

/**
 * Direct OLT panel reboot. Same MAC re-verification as the subscriber path.
 * When the ONU is matched to a subscriber, an ambiguous cached match is refused.
 */
export async function rebootOltOnuByIndex(opts: {
  oltId: number;
  ponId: string;
  onuId: number;
  expectedMac: string;
  role?: string | null;
  username?: string | null;
}): Promise<{ ok: true; via: 'olt'; target: Record<string, unknown>; message: string }> {
  const actor = String(opts.username || 'staff');
  const access = readOltAccess(db, opts.oltId);
  if (!access) {
    writeOnuRebootLog({
      level: 'warning',
      user: actor,
      via: 'olt',
      target: `olt ${opts.oltId}`,
      outcome: 'failed: OLT not found',
    });
    throw new SubscriberNetworkError('OLT not found', 404, 'olt-not-found');
  }

  if (!staffCanRebootOnu(opts.role)) {
    writeOnuRebootLog({
      level: 'warning',
      user: actor,
      via: 'olt',
      target: `olt ${opts.oltId} PON ${opts.ponId} ONU ${opts.onuId}`,
      outcome: 'failed: forbidden',
    });
    throw new SubscriberNetworkError('ONU reboot requires a writable role with network or tech-tools permission.', 403, 'forbidden');
  }

  const conn = oltWebConn(access);
  if (!conn) {
    throw new SubscriberNetworkError('Set the OLT web address (or host) before rebooting an ONU.', 400, 'olt-cgi-missing');
  }

  const oltName =
    (listLinkedOlts(db).find((o) => Number(o.oltId || o.id) === Number(access.id || opts.oltId))?.name as string) ||
    `OLT ${opts.oltId}`;

  try {
    // If a cached poll already linked this ONU, refuse an ambiguous block.
    const cached = listCachedOltPolls().find((p) => p.oltId === Number(access.id || opts.oltId));
    const cachedOnu = cached?.poll.onus.find(
      (o) => String(o.ponId) === String(opts.ponId) && Number(o.onuId) === Number(opts.onuId)
    );
    if (cachedOnu && Number(cachedOnu.macBlockCandidates || 0) > 1) {
      throw new SubscriberNetworkError(
        'ONU match is ambiguous (several subscribers share this MAC block). Reboot refused.',
        400,
        'onu-ambiguous'
      );
    }
    if (cachedOnu?.mac && opts.expectedMac && !macsEqual(cachedOnu.mac, opts.expectedMac)) {
      throw new SubscriberNetworkError(
        `Cached ONU MAC ${cachedOnu.mac} does not match expected MAC ${opts.expectedMac}. Reboot refused.`,
        400,
        'mac-mismatch'
      );
    }

    const result = await rebootOltOnu(conn, {
      ponId: opts.ponId,
      onuId: opts.onuId,
      expectedMac: opts.expectedMac,
    });
    invalidateOnuCache(opts.oltId);
    const target = {
      oltId: Number(access.id || opts.oltId),
      oltName,
      ponId: result.ponId,
      onuId: result.onuId,
      mac: result.mac,
      module: result.module,
    };
    writeOnuRebootLog({
      level: 'info',
      user: actor,
      subscriberId: cachedOnu?.subscriber?.id ?? null,
      username: cachedOnu?.subscriber?.username ?? null,
      via: 'olt',
      target: `${oltName} PON ${result.ponId} ONU ${result.onuId} MAC ${result.mac}`,
      outcome: 'ok',
    });
    return {
      ok: true,
      via: 'olt',
      target,
      message: `Reboot sent to ${oltName} PON ${result.ponId} ONU ${result.onuId}.`,
    };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'onu-reboot-failed';
    writeOnuRebootLog({
      level: 'error',
      user: actor,
      via: 'olt',
      target: `${oltName} PON ${opts.ponId} ONU ${opts.onuId} MAC ${opts.expectedMac}`,
      outcome: `failed: ${msg}`,
    });
    if (e instanceof SubscriberNetworkError) throw e;
    const status = /MAC|refused|ambiguous|required/i.test(msg) ? 400 : 502;
    throw new SubscriberNetworkError(msg, status, status === 400 ? 'onu-reboot-refused' : 'onu-reboot-failed');
  }
}

