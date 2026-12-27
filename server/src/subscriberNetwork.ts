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
import { getLicenseStatus } from './extra.js';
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
  listCachedOltPolls,
  markOnuCacheStale,
  oltWebConn,
  ONU_CACHE_STALE_MS,
  refreshAllOltOnuCaches,
} from './onuPollCache.js';

const LIVE_READ_BUDGET_MS = 4000;
const ACS_ONLINE_MS = 15 * 60 * 1000;
export const ONU_REBOOT_COOLDOWN_MS = 60_000;
export const OPTICAL_REFRESH_COOLDOWN_MS = 20_000;

export type OpticalSource = 'olt' | 'tr069' | null;
export type RxHealth = 'ok' | 'warning' | 'critical' | 'unknown';

export type OpticalSummary = {
  rxDbm: number | null;
  txDbm: number | null;
  rxHealth: RxHealth;
  source: OpticalSource;
  updatedAt: string | null;
  stale: boolean;
  oltRxDbm: number | null;
  tr069RxDbm: number | null;
};

export type OpticalBadge = {
  rxDbm: number;
  rxHealth: RxHealth;
  source: 'olt' | 'tr069';
  updatedAt?: string | null;
  stale?: boolean;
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
  readonly retryAfterSec?: number;
  constructor(message: string, status = 400, code = 'subscriber-network-error', retryAfterSec?: number) {
    super(message);
    this.name = 'SubscriberNetworkError';
    this.status = status;
    this.code = code;
    if (retryAfterSec != null) this.retryAfterSec = retryAfterSec;
  }
}

export function subscriberNetworkErrorBody(e: SubscriberNetworkError): {
  error: string;
  code: string;
  retryAfterSec?: number;
} {
  return {
    error: e.message,
    code: e.code,
    ...(e.retryAfterSec != null ? { retryAfterSec: e.retryAfterSec } : {}),
  };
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
  stale: boolean;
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

/** Live OLT refresh is the same plant action as a reboot. */
export function staffCanRefreshOptical(role: string | null | undefined): boolean {
  return staffCanRebootOnu(role);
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
  oltStale?: boolean;
  tr069RxDbm?: number | null;
  tr069TxDbm?: number | null;
  tr069RxHealth?: RxHealth | null;
  tr069UpdatedAt?: string | null;
  tr069Stale?: boolean;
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
      stale: !!input.oltStale || timestampIsStale(input.oltUpdatedAt),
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
      stale: !!input.tr069Stale || timestampIsStale(input.tr069UpdatedAt),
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
    stale: true,
    oltRxDbm: oltRx,
    tr069RxDbm: tr069Rx,
  };
}

function timestampIsStale(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return false;
  return Date.now() - t >= ONU_CACHE_STALE_MS;
}

export function opticalBadgeFromSummary(summary: OpticalSummary | null | undefined): OpticalBadge {
  if (!summary || summary.rxDbm == null || !summary.source) return null;
  return {
    rxDbm: summary.rxDbm,
    rxHealth: summary.rxHealth,
    source: summary.source,
    updatedAt: summary.updatedAt,
    stale: !!summary.stale,
  };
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

type OpticalLookup = {
  subscribersById: Map<number, SubscriberRow>;
  subscribersByUsername: Map<string, SubscriberRow>;
  macIndex: ReturnType<typeof buildMacIndex>;
  hitsBySubscriber: Map<number, CachedOnuHit[]>;
  hitsByMac: Map<number, CachedOnuHit[]>;
};

function usernameKey(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase();
}

function pushHit<K>(map: Map<K, CachedOnuHit[]>, key: K, hit: CachedOnuHit): void {
  const list = map.get(key);
  if (list) {
    if (!list.some((h) => h.oltId === hit.oltId && h.onu.ponId === hit.onu.ponId && h.onu.onuId === hit.onu.onuId)) {
      list.push(hit);
    }
  } else {
    map.set(key, [hit]);
  }
}

/** Build subscriber / MAC / ONU indexes once for a list request. */
export function buildOpticalLookup(): OpticalLookup {
  const rows = db.prepare('SELECT * FROM pppoe_users').all() as SubscriberRow[];
  const subscribersById = new Map<number, SubscriberRow>();
  const subscribersByUsername = new Map<string, SubscriberRow>();
  for (const row of rows) {
    subscribersById.set(row.id, row);
    const key = usernameKey(row.username);
    if (key && !subscribersByUsername.has(key)) subscribersByUsername.set(key, row);
  }

  const macIndex = buildMacIndex();
  const hitsBySubscriber = new Map<number, CachedOnuHit[]>();
  const hitsByMac = new Map<number, CachedOnuHit[]>();
  const subscriberIdsByMac = new Map<number, number[]>();
  for (const sub of rows) {
    for (const mac of subscriberMacKeys(sub)) {
      const list = subscriberIdsByMac.get(mac);
      if (list) list.push(sub.id);
      else subscriberIdsByMac.set(mac, [sub.id]);
    }
  }

  for (const cached of listCachedOltPolls()) {
    for (const onu of cached.poll.onus || []) {
      const hit: CachedOnuHit = {
        oltId: cached.oltId,
        oltName: cached.oltName,
        cgiConfigured: cached.cgiConfigured,
        onu,
        polledAt: cached.updatedAt || cached.poll.fetchedAt || null,
        stale: cached.stale,
      };
      const onuMac = macToInt(onu.mac);
      if (onuMac != null) pushHit(hitsByMac, onuMac, hit);

      const matchedIds = new Set<number>();
      if (onu.subscriber?.id) matchedIds.add(Number(onu.subscriber.id));
      const resolved = resolveOnuMac(onu.mac, macIndex);
      if (resolved.sub?.id) matchedIds.add(resolved.sub.id);
      if (onuMac != null) {
        for (const id of subscriberIdsByMac.get(onuMac) || []) matchedIds.add(id);
      }
      for (const id of matchedIds) {
        const sub = subscribersById.get(id);
        if (sub && onuMatchesSubscriber(onu, sub, macIndex)) pushHit(hitsBySubscriber, id, hit);
      }
    }
  }

  return { subscribersById, subscribersByUsername, macIndex, hitsBySubscriber, hitsByMac };
}

function collectCachedOnuHits(sub: SubscriberRow, lookup?: OpticalLookup): CachedOnuHit[] {
  const index = lookup || buildOpticalLookup();
  return index.hitsBySubscriber.get(sub.id) || [];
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

const opticalRefreshUntil = new Map<string, number>();
const rebootCooldownUntil = new Map<string, number>();

function cooldownRemainingSec(map: Map<string, number>, keys: string[], now = Date.now()): number {
  let retry = 0;
  for (const key of keys) {
    const until = map.get(key) || 0;
    if (until > now) retry = Math.max(retry, Math.ceil((until - now) / 1000));
  }
  return retry;
}

function markCooldown(map: Map<string, number>, keys: string[], windowMs: number, now = Date.now()): void {
  const until = now + windowMs;
  for (const key of keys) map.set(key, until);
}

function refreshCooldownKeys(subscriberId: number, oltId?: number | null): string[] {
  const keys = [`sub:${subscriberId}`];
  if (oltId) keys.push(`olt:${oltId}`);
  return keys;
}

function rebootCooldownKeys(opts: {
  subscriberId?: number | null;
  oltId?: number | null;
  ponId?: string | null;
  onuId?: number | null;
}): string[] {
  const keys: string[] = [];
  if (opts.subscriberId) keys.push(`sub:${opts.subscriberId}`);
  if (opts.oltId && opts.ponId != null && opts.onuId != null) {
    keys.push(`onu:${opts.oltId}:${opts.ponId}:${opts.onuId}`);
  }
  return keys;
}

function assertRebootCooldown(keys: string[]): void {
  const retryAfterSec = cooldownRemainingSec(rebootCooldownUntil, keys);
  if (retryAfterSec > 0) {
    throw new SubscriberNetworkError(
      `ONU reboot is cooling down. Retry in ${retryAfterSec}s.`,
      429,
      'reboot-cooldown',
      retryAfterSec
    );
  }
}

function licenseAllowsLiveRefresh(): boolean {
  try {
    return !!getLicenseStatus().activated;
  } catch {
    return false;
  }
}

/** Test helper: clear reboot / refresh cooldowns. */
export function resetSubscriberNetworkSafetyState(): void {
  opticalRefreshUntil.clear();
  rebootCooldownUntil.clear();
}

export async function subscriberNetworkPayload(
  id: number,
  opts?: { refresh?: boolean; role?: string | null; licensed?: boolean }
) {
  const sub = loadSubscriber(id);
  if (!sub) throw new SubscriberNetworkError('subscriber-not-found', 404, 'subscriber-not-found');

  const licensed = opts?.licensed ?? licenseAllowsLiveRefresh();
  const mayRefresh = !!opts?.refresh && licensed && staffCanRefreshOptical(opts?.role);
  if (mayRefresh) {
    const preview = decideOnuMatch(collectCachedOnuHits(sub));
    const keys = refreshCooldownKeys(sub.id, preview.ok ? preview.hit.oltId : null);
    if (cooldownRemainingSec(opticalRefreshUntil, keys) === 0) {
      markCooldown(opticalRefreshUntil, keys, OPTICAL_REFRESH_COOLDOWN_MS);
      await refreshAllOltOnuCaches();
    }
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
    oltStale: match.ok ? match.hit.stale : false,
    tr069RxDbm: tr069?.rxDbm ?? null,
    tr069TxDbm: tr069?.txDbm ?? null,
    tr069RxHealth: tr069?.rxHealth ?? null,
    tr069UpdatedAt: tr069?.lastInform ?? null,
    tr069Stale: tr069 ? !tr069.online : false,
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

function badgeFromHits(
  hits: CachedOnuHit[],
  tr069: SubscriberTr069 | null
): OpticalBadge {
  const match = decideOnuMatch(hits);
  const oltRx = match.ok ? match.hit.onu.rxPower : null;
  const oltHealth = match.ok ? match.hit.onu.rxHealth : null;
  return opticalBadgeFromSummary(
    unifyOptical({
      oltRxDbm: oltRx,
      oltRxHealth: oltHealth,
      oltUpdatedAt: match.ok ? match.hit.polledAt : null,
      oltStale: match.ok ? match.hit.stale : false,
      tr069RxDbm: tr069?.rxDbm ?? null,
      tr069RxHealth: tr069?.rxHealth ?? null,
      tr069UpdatedAt: tr069?.lastInform ?? null,
      tr069Stale: tr069 ? !tr069.online : false,
    })
  );
}

function badgeFromMac(mac: unknown, lookup: OpticalLookup): OpticalBadge {
  const key = macToInt(typeof mac === 'string' ? mac : mac != null ? String(mac) : null);
  if (key == null) return null;
  const hits = lookup.hitsByMac.get(key) || [];
  if (hits.length !== 1) return null;
  const hit = hits[0];
  if (hit.onu.rxPower == null || !Number.isFinite(Number(hit.onu.rxPower))) return null;
  return {
    rxDbm: Number(hit.onu.rxPower),
    rxHealth: hit.onu.rxHealth,
    source: 'olt',
    updatedAt: hit.polledAt,
    stale: hit.stale,
  };
}

function subscriberFromRow(
  row: {
    id?: unknown;
    subscriberId?: number | null;
    pppoe_user_id?: number | null;
    username?: unknown;
    user?: unknown;
  },
  lookup: OpticalLookup
): SubscriberRow | undefined {
  const linked = Number(row.subscriberId || row.pppoe_user_id || 0);
  if (linked > 0) return lookup.subscribersById.get(linked);
  if (typeof row.id === 'number' && lookup.subscribersById.has(row.id)) {
    return lookup.subscribersById.get(row.id);
  }
  const name = usernameKey(row.username || row.user);
  if (name) return lookup.subscribersByUsername.get(name);
  return undefined;
}

/**
 * Cache-only optical badge for list pages. Never polls an OLT or GenieACS.
 */
export function cachedOpticalSummary(subscriberId: number, lookup?: OpticalLookup): OpticalBadge {
  const index = lookup || buildOpticalLookup();
  const sub = index.subscribersById.get(subscriberId) || loadSubscriber(subscriberId);
  if (!sub) return null;
  const hits = collectCachedOnuHits(sub, index);
  const deviceId = String(sub.acs_device_id || '').trim();
  const doc = deviceId ? peekCachedAcsDeviceDoc(deviceId) : null;
  const tr069 = doc ? tr069FromDoc(deviceId, doc) : null;
  return badgeFromHits(hits, tr069);
}

/**
 * Cache-only ONU online flag for one subscriber. Never polls an OLT.
 * Ambiguous matches stay unknown rather than guessing.
 */
export function cachedOnuOnlineState(subscriberId: number, lookup?: OpticalLookup): boolean | null {
  const index = lookup || buildOpticalLookup();
  const sub = index.subscribersById.get(subscriberId) || loadSubscriber(subscriberId);
  if (!sub) return null;
  const match = decideOnuMatch(collectCachedOnuHits(sub, index));
  if (!match.ok) return null;
  return !!match.hit.onu.online;
}

export function attachCachedOptical<
  T extends {
    id?: unknown;
    subscriberId?: number | null;
    pppoe_user_id?: number | null;
    username?: unknown;
    user?: unknown;
    mac?: unknown;
    cpeMac?: unknown;
    cpe_mac?: unknown;
  },
>(rows: T[]): (T & { optical: OpticalBadge })[] {
  const lookup = buildOpticalLookup();
  return rows.map((row) => {
    const sub = subscriberFromRow(row, lookup);
    if (sub) {
      const optical = cachedOpticalSummary(sub.id, lookup);
      if (optical) return { ...row, optical };
    }
    const mac = row.mac ?? row.cpeMac ?? row.cpe_mac ?? null;
    return { ...row, optical: badgeFromMac(mac, lookup) };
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
  markOnuCacheStale(hit.oltId);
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

async function tr069OnlineForReboot(sub: SubscriberRow): Promise<boolean> {
  const deviceId = String(sub.acs_device_id || '').trim();
  if (!deviceId) return false;
  const tr069 = await tr069ForSubscriber(sub, { allowFetch: true });
  return !!tr069?.online;
}

async function finishOltReboot(
  sub: SubscriberRow,
  match: Extract<OnuMatchDecision, { ok: true }>,
  actor: string,
  extra?: { fallbackFrom?: 'tr069'; fallbackReason?: string }
): Promise<{
  ok: true;
  via: 'olt';
  target: Record<string, unknown>;
  message: string;
  fallback?: boolean;
  fallbackFrom?: 'tr069';
}> {
  const sent = await rebootViaOlt(match.hit);
  const fallback = extra?.fallbackFrom === 'tr069';
  writeOnuRebootLog({
    level: 'info',
    user: actor,
    subscriberId: sub.id,
    username: sub.username,
    via: fallback ? 'olt (fallback from tr069)' : 'olt',
    target: `${match.hit.oltName} PON ${match.hit.onu.ponId} ONU ${match.hit.onu.onuId} MAC ${match.hit.onu.mac}`,
    outcome: fallback ? `ok; fallback: ${extra?.fallbackReason || 'tr069-unavailable'}` : 'ok',
  });
  return {
    ok: true,
    via: 'olt',
    target: sent.target,
    message: fallback
      ? `${sent.message} TR-069 was unavailable, so the OLT reboot was used.`
      : sent.message,
    ...(fallback ? { fallback: true, fallbackFrom: 'tr069' as const } : {}),
  };
}

export async function rebootSubscriberOnu(opts: {
  subscriberId: number;
  via?: unknown;
  role?: string | null;
  username?: string | null;
  /** Subscriber portal self-service: skip staff RBAC and never live-poll OLTs. */
  selfService?: boolean;
}): Promise<{
  ok: true;
  via: 'tr069' | 'olt';
  target: Record<string, unknown>;
  message: string;
  fallback?: boolean;
  fallbackFrom?: 'tr069';
}> {
  const actor = String(opts.username || (opts.selfService ? 'subscriber' : 'staff'));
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

  if (!opts.selfService && !staffCanRebootOnu(opts.role)) {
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
    // Staff reboot may poll a cold cache so the match can be verified.
    // Portal self-service stays cache-only and never starts an OLT conversation
    // just to discover a match.
    if (
      !opts.selfService &&
      !collectCachedOnuHits(sub).length &&
      (requested === 'olt' || requested === 'auto')
    ) {
      await refreshAllOltOnuCaches();
    }
    const match = decideOnuMatch(collectCachedOnuHits(sub));
    if (opts.selfService && !match.ok && match.ambiguous) {
      throw new SubscriberNetworkError(match.reason, 400, 'onu-ambiguous');
    }
    const oltAvailable = match.ok && match.hit.cgiConfigured;
    const cooldownKeys = rebootCooldownKeys({
      subscriberId: sub.id,
      oltId: match.ok ? match.hit.oltId : null,
      ponId: match.ok ? match.hit.onu.ponId : null,
      onuId: match.ok ? match.hit.onu.onuId : null,
    });
    assertRebootCooldown(cooldownKeys);

    const tr069Online = requested === 'auto' && tr069Available ? await tr069OnlineForReboot(sub) : tr069Available;
    if (requested === 'auto' && tr069Available && !tr069Online && oltAvailable && match.ok) {
      via = 'olt';
      markCooldown(rebootCooldownUntil, cooldownKeys, ONU_REBOOT_COOLDOWN_MS);
      return await finishOltReboot(sub, match, actor, {
        fallbackFrom: 'tr069',
        fallbackReason: 'tr069-offline',
      });
    }

    via = chooseVia(requested, tr069Available, oltAvailable);
    markCooldown(rebootCooldownUntil, cooldownKeys, ONU_REBOOT_COOLDOWN_MS);

    if (via === 'tr069') {
      const deviceId = String(sub.acs_device_id).trim();
      try {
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
      } catch (tr069Err: unknown) {
        if (requested === 'auto' && oltAvailable && match.ok) {
          via = 'olt';
          const reason = tr069Err instanceof Error ? tr069Err.message : 'tr069-reboot-failed';
          return await finishOltReboot(sub, match, actor, {
            fallbackFrom: 'tr069',
            fallbackReason: reason,
          });
        }
        throw tr069Err;
      }
    }

    if (!match.ok) {
      throw new SubscriberNetworkError(match.reason, 400, match.ambiguous ? 'onu-ambiguous' : 'onu-unmatched');
    }
    return await finishOltReboot(sub, match, actor);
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

    const cooldownKeys = rebootCooldownKeys({
      subscriberId: cachedOnu?.subscriber?.id ?? null,
      oltId: Number(access.id || opts.oltId),
      ponId: opts.ponId,
      onuId: opts.onuId,
    });
    assertRebootCooldown(cooldownKeys);

    markCooldown(
      rebootCooldownUntil,
      rebootCooldownKeys({
        subscriberId: cachedOnu?.subscriber?.id ?? null,
        oltId: Number(access.id || opts.oltId),
        ponId: opts.ponId,
        onuId: opts.onuId,
      }),
      ONU_REBOOT_COOLDOWN_MS
    );
    const result = await rebootOltOnu(conn, {
      ponId: opts.ponId,
      onuId: opts.onuId,
      expectedMac: opts.expectedMac,
    });
    markOnuCacheStale(opts.oltId);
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

