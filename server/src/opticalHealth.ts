/**
 * Cross-OLT optical health for the /optical-health staff page.
 *
 * Strictly cache-only: walks listCachedOltPolls() and attachCachedOptical().
 * Never starts a live OLT CGI or GenieACS conversation.
 */
import type { Request, Response } from 'express';
import { db } from './db.js';
import { listLinkedOlts } from './oltLink.js';
import { gradeRxPower, macToInt, type OltOnuDetail } from './oltOnu.js';
import { listCachedOltPolls, opticalCacheUpdatedAt } from './onuPollCache.js';
import {
  attachCachedOptical,
  type OpticalBadge,
  type RxHealth,
} from './subscriberNetwork.js';

export type OpticalHealthStatus = 'healthy' | 'needs-attention' | 'unhealthy' | 'offline' | 'unknown';
export type OpticalHealthRowKind = 'matched' | 'unmatched-onu' | 'unmatched-subscriber';
export type OpticalRxBucket = 'ok' | 'warning' | 'critical' | 'unknown';

export type OpticalHealthItem = {
  id: string;
  rowKind: OpticalHealthRowKind;
  matched: boolean;
  health: OpticalHealthStatus;
  belowStandard: boolean;
  optical: OpticalBadge;
  onuOnline: boolean | null;
  sessionOnline: boolean | null;
  rxPower: number | null;
  txPower: number | null;
  distanceM: number | null;
  temperatureC: number | null;
  uptimeSec: number | null;
  mac: string | null;
  ponId: string | null;
  onuId: number | null;
  oltId: number | null;
  oltName: string | null;
  napId: number | null;
  napName: string | null;
  plcPort: string | null;
  subscriberId: number | null;
  username: string | null;
  customerName: string | null;
  service: string | null;
  billingStatus: string | null;
  profile: string | null;
  stale: boolean;
  updatedAt: string | null;
};

export type OpticalHealthOltSummary = {
  oltId: number;
  oltName: string;
  total: number;
  healthy: number;
  needsAttention: number;
  unhealthy: number;
  offline: number;
  unknown: number;
  stale: number;
  updatedAt: string | null;
};

export type OpticalHealthPonSummary = {
  oltId: number;
  oltName: string;
  ponId: string;
  total: number;
  healthy: number;
  needsAttention: number;
  unhealthy: number;
  offline: number;
  unknown: number;
};

export type OpticalHealthSummary = {
  total: number;
  healthy: number;
  needsAttention: number;
  unhealthy: number;
  offline: number;
  unknown: number;
  belowStandard: number;
  unmatchedOnus: number;
  oltCount: number;
  polledOltCount: number;
};

export type OpticalHealthPayload = {
  summary: OpticalHealthSummary;
  byOlt: OpticalHealthOltSummary[];
  byPon: OpticalHealthPonSummary[];
  items: OpticalHealthItem[];
  opticalCacheUpdatedAt: string | null;
};

export type OpticalHealthSummaryPayload = {
  summary: OpticalHealthSummary;
  opticalCacheUpdatedAt: string | null;
};

type SubscriberJoinRow = {
  id: number;
  username: string;
  customer_name: string | null;
  status: string | null;
  online: number | boolean | null;
  service: string | null;
  profile: string | null;
  nap_id: number | null;
  plc_port: string | number | null;
  cpe_mac: string | null;
  onu_serial: string | null;
  acs_device_id: string | null;
  napName: string | null;
  napPonPort: number | null;
  napOltName: string | null;
};

const HEALTH_RANK: Record<OpticalHealthStatus, number> = {
  offline: 0,
  unhealthy: 1,
  'needs-attention': 2,
  healthy: 3,
  unknown: 4,
};

function finiteNumber(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function serviceLabel(raw: string | null | undefined): string {
  const v = String(raw || 'pppoe')
    .trim()
    .toLowerCase();
  if (v === 'ipoe' || v === 'i-poe') return 'ipoe';
  return 'pppoe';
}

function isBillableStatus(status: string | null | undefined): boolean {
  return String(status || '')
    .trim()
    .toLowerCase() === 'active';
}

function plcPortLabel(port: string | number | null | undefined): string | null {
  if (port == null) return null;
  const raw = String(port).trim();
  return raw ? raw : null;
}

/** Grade RX using the OLT's own range when present, otherwise the app fallback band. */
export function opticalRxBucket(
  rxDbm: number | null | undefined,
  rxHealth?: string | null,
  range?: number[] | null
): OpticalRxBucket {
  const rx = finiteNumber(rxDbm);
  if (rx == null) return 'unknown';
  const raw = String(rxHealth || '')
    .trim()
    .toLowerCase();
  if (raw === 'ok' || raw === 'good') return 'ok';
  if (raw === 'warn' || raw === 'warning') return 'warning';
  if (raw === 'crit' || raw === 'critical') return 'critical';
  const graded = gradeRxPower(rx, range && range.length ? range : null);
  if (graded === 'ok') return 'ok';
  if (graded === 'warning') return 'warning';
  if (graded === 'critical') return 'critical';
  return 'unknown';
}

/**
 * Classify one ONU or subscriber-only row.
 *
 * Offline ONU state wins so a last RX reading cannot hide a fiber cut.
 * Subscriber-only rows keep onuOnline null and classify by the optical reading.
 */
export function classifyOpticalHealth(input: {
  onuOnline: boolean | null;
  rxDbm: number | null;
  rxHealth?: string | null;
  stale?: boolean;
  rxPowerRange?: number[] | null;
}): OpticalHealthStatus {
  if (input.onuOnline === false) return 'offline';
  const bucket = opticalRxBucket(input.rxDbm, input.rxHealth, input.rxPowerRange);
  if (bucket === 'unknown') return 'unknown';
  if (bucket === 'critical') return 'unhealthy';
  if (bucket === 'warning' || input.stale) return 'needs-attention';
  return 'healthy';
}

export function isBelowStandardRx(
  health: OpticalHealthStatus,
  rxDbm: number | null,
  rxHealth?: string | null,
  range?: number[] | null
): boolean {
  if (health !== 'unhealthy' && health !== 'needs-attention') return false;
  const bucket = opticalRxBucket(rxDbm, rxHealth, range);
  return bucket === 'warning' || bucket === 'critical';
}

function opticalBadge(input: {
  rxDbm: number | null;
  rxHealth: RxHealth | string | null;
  source: 'olt' | 'tr069' | null;
  updatedAt: string | null;
  stale: boolean;
}): OpticalBadge {
  if (input.rxDbm == null || !input.source) return null;
  const health = opticalRxBucket(input.rxDbm, input.rxHealth);
  return {
    rxDbm: input.rxDbm,
    rxHealth: health === 'ok' ? 'ok' : health === 'warning' ? 'warning' : health === 'critical' ? 'critical' : 'unknown',
    source: input.source,
    updatedAt: input.updatedAt,
    stale: input.stale,
  };
}

function emptyCounts() {
  return { total: 0, healthy: 0, needsAttention: 0, unhealthy: 0, offline: 0, unknown: 0, stale: 0 };
}

function tallyHealth(
  counts: ReturnType<typeof emptyCounts>,
  health: OpticalHealthStatus,
  stale: boolean
) {
  counts.total += 1;
  if (health === 'healthy') counts.healthy += 1;
  else if (health === 'needs-attention') counts.needsAttention += 1;
  else if (health === 'unhealthy') counts.unhealthy += 1;
  else if (health === 'offline') counts.offline += 1;
  else counts.unknown += 1;
  if (stale) counts.stale += 1;
}

function loadSubscribers(): SubscriberJoinRow[] {
  return db
    .prepare(
      `SELECT u.id, u.username, u.customer_name, u.status, u.online, u.service, u.profile,
              u.nap_id, u.plc_port, u.cpe_mac, u.onu_serial, u.acs_device_id,
              n.name AS napName, n.pon_port AS napPonPort,
              COALESCE(
                (SELECT name FROM naps o WHERE o.id = n.parent_id),
                (SELECT s.name || ' (splitter)' FROM splitters s WHERE s.id = n.origin_splitter_id)
              ) AS napOltName
       FROM pppoe_users u
       LEFT JOIN naps n ON n.id = u.nap_id`
    )
    .all() as SubscriberJoinRow[];
}

function subscriberMacKeys(sub: SubscriberJoinRow): number[] {
  const keys: number[] = [];
  for (const raw of [sub.cpe_mac, sub.onu_serial]) {
    const n = macToInt(raw);
    if (n != null) keys.push(n);
  }
  return keys;
}

function matchSubscriberForOnu(
  onu: OltOnuDetail,
  byId: Map<number, SubscriberJoinRow>,
  byMac: Map<number, SubscriberJoinRow[]>
): SubscriberJoinRow | null {
  const linked = Number(onu.subscriber?.id || 0);
  if (linked > 0 && byId.has(linked)) return byId.get(linked) || null;
  const onuMac = macToInt(onu.mac);
  if (onuMac == null) return null;
  const hits = byMac.get(onuMac) || [];
  if (hits.length === 1) return hits[0];
  return null;
}

function itemFromOnu(
  oltId: number,
  oltName: string,
  onu: OltOnuDetail,
  sub: SubscriberJoinRow | null,
  stale: boolean,
  updatedAt: string | null
): OpticalHealthItem {
  const onuOnline = onu.online === true || onu.runningState === 1;
  const rxPower = finiteNumber(onu.rxPower);
  const health = classifyOpticalHealth({
    onuOnline,
    rxDbm: rxPower,
    rxHealth: onu.rxHealth,
    stale,
    rxPowerRange: onu.rxPowerRange,
  });
  const matched = !!sub;
  return {
    id: `onu:${oltId}:${onu.ponId}:${onu.onuId}`,
    rowKind: matched ? 'matched' : 'unmatched-onu',
    matched,
    health,
    belowStandard: isBelowStandardRx(health, rxPower, onu.rxHealth, onu.rxPowerRange),
    optical: opticalBadge({
      rxDbm: rxPower,
      rxHealth: onu.rxHealth,
      source: rxPower != null ? 'olt' : null,
      updatedAt,
      stale,
    }),
    onuOnline,
    sessionOnline: sub ? !!sub.online : null,
    rxPower,
    txPower: finiteNumber(onu.txPower),
    distanceM: finiteNumber(onu.distanceM),
    temperatureC: finiteNumber(onu.temperatureC),
    uptimeSec: finiteNumber(onu.uptimeSec),
    mac: onu.mac ? String(onu.mac).toUpperCase() : sub?.cpe_mac || null,
    ponId: onu.ponId ? String(onu.ponId) : null,
    onuId: Number.isFinite(Number(onu.onuId)) ? Number(onu.onuId) : null,
    oltId,
    oltName,
    napId: sub?.nap_id != null ? Number(sub.nap_id) : null,
    napName: sub?.napName || null,
    plcPort: plcPortLabel(sub?.plc_port),
    subscriberId: sub ? Number(sub.id) : null,
    username: sub?.username || null,
    customerName: sub ? String(sub.customer_name || '').trim() || sub.username : null,
    service: sub ? serviceLabel(sub.service) : null,
    billingStatus: sub?.status ? String(sub.status) : null,
    profile: sub?.profile ? String(sub.profile) : null,
    stale,
    updatedAt,
  };
}

function itemFromSubscriber(
  sub: SubscriberJoinRow & { optical: OpticalBadge }
): OpticalHealthItem {
  const optical = sub.optical ?? null;
  const rxPower = optical ? finiteNumber(optical.rxDbm) : null;
  const stale = !!optical?.stale;
  const health = classifyOpticalHealth({
    onuOnline: null,
    rxDbm: rxPower,
    rxHealth: optical?.rxHealth ?? null,
    stale,
  });
  return {
    id: `sub:${sub.id}`,
    rowKind: 'unmatched-subscriber',
    matched: false,
    health,
    belowStandard: isBelowStandardRx(health, rxPower, optical?.rxHealth ?? null),
    optical,
    onuOnline: null,
    sessionOnline: !!sub.online,
    rxPower,
    txPower: null,
    distanceM: null,
    temperatureC: null,
    uptimeSec: null,
    mac: sub.cpe_mac ? String(sub.cpe_mac) : null,
    ponId: sub.napPonPort != null && Number.isFinite(Number(sub.napPonPort)) ? String(sub.napPonPort) : null,
    onuId: null,
    oltId: null,
    oltName: sub.napOltName || null,
    napId: sub.nap_id != null ? Number(sub.nap_id) : null,
    napName: sub.napName || null,
    plcPort: plcPortLabel(sub.plc_port),
    subscriberId: Number(sub.id),
    username: String(sub.username || ''),
    customerName: String(sub.customer_name || '').trim() || String(sub.username || ''),
    service: serviceLabel(sub.service),
    billingStatus: sub.status ? String(sub.status) : null,
    profile: sub.profile ? String(sub.profile) : null,
    stale,
    updatedAt: optical?.updatedAt || null,
  };
}

export function compareOpticalHealthItems(a: OpticalHealthItem, b: OpticalHealthItem): number {
  const rank = HEALTH_RANK[a.health] - HEALTH_RANK[b.health];
  if (rank) return rank;
  const aRx = a.rxPower;
  const bRx = b.rxPower;
  if (aRx == null && bRx == null) {
    /* fall through */
  } else if (aRx == null) return 1;
  else if (bRx == null) return -1;
  else if (aRx !== bRx) return aRx - bRx;
  return String(a.customerName || a.username || a.mac || a.id).localeCompare(
    String(b.customerName || b.username || b.mac || b.id),
    undefined,
    { sensitivity: 'base' }
  );
}

export function buildOpticalHealth(): OpticalHealthPayload {
  const subscribers = loadSubscribers();
  const byId = new Map<number, SubscriberJoinRow>();
  const byMac = new Map<number, SubscriberJoinRow[]>();
  for (const sub of subscribers) {
    byId.set(Number(sub.id), sub);
    for (const mac of subscriberMacKeys(sub)) {
      const list = byMac.get(mac);
      if (list) list.push(sub);
      else byMac.set(mac, [sub]);
    }
  }

  const matchedSubscriberIds = new Set<number>();
  const items: OpticalHealthItem[] = [];
  const cached = listCachedOltPolls();
  const polledById = new Map(cached.map((row) => [row.oltId, row]));

  for (const poll of cached) {
    for (const onu of poll.poll.onus || []) {
      const sub = matchSubscriberForOnu(onu, byId, byMac);
      if (sub) matchedSubscriberIds.add(Number(sub.id));
      items.push(itemFromOnu(poll.oltId, poll.oltName, onu, sub, poll.stale, poll.updatedAt));
    }
  }

  const unmatchedBillable = subscribers.filter(
    (sub) => isBillableStatus(sub.status) && !matchedSubscriberIds.has(Number(sub.id))
  );
  const withOptical = attachCachedOptical(
    unmatchedBillable.map((sub) => ({
      ...sub,
      id: sub.id,
      username: sub.username,
      cpeMac: sub.cpe_mac,
    }))
  );
  for (const sub of withOptical) items.push(itemFromSubscriber(sub));

  items.sort(compareOpticalHealthItems);

  const summaryCounts = emptyCounts();
  let belowStandard = 0;
  let unmatchedOnus = 0;
  for (const item of items) {
    tallyHealth(summaryCounts, item.health, item.stale);
    if (item.belowStandard) belowStandard += 1;
    if (item.rowKind === 'unmatched-onu') unmatchedOnus += 1;
  }

  const linked = listLinkedOlts(db);
  const oltMeta = new Map<number, { oltId: number; oltName: string }>();
  for (const olt of linked) {
    const oltId = Number(olt.oltId || olt.id);
    if (!oltId) continue;
    oltMeta.set(oltId, { oltId, oltName: String(olt.name || `OLT ${oltId}`) });
  }
  for (const poll of cached) {
    if (!oltMeta.has(poll.oltId)) oltMeta.set(poll.oltId, { oltId: poll.oltId, oltName: poll.oltName });
  }

  const byOltMap = new Map<number, OpticalHealthOltSummary>();
  for (const meta of oltMeta.values()) {
    const poll = polledById.get(meta.oltId);
    byOltMap.set(meta.oltId, {
      oltId: meta.oltId,
      oltName: meta.oltName,
      ...emptyCounts(),
      updatedAt: poll?.updatedAt || null,
    });
  }

  const byPonMap = new Map<string, OpticalHealthPonSummary>();
  for (const item of items) {
    if (item.oltId == null) continue;
    const olt = byOltMap.get(item.oltId);
    if (olt) tallyHealth(olt, item.health, item.stale);
    if (!item.ponId) continue;
    const key = `${item.oltId}::${item.ponId}`;
    let pon = byPonMap.get(key);
    if (!pon) {
      pon = {
        oltId: item.oltId,
        oltName: item.oltName || olt?.oltName || `OLT ${item.oltId}`,
        ponId: item.ponId,
        total: 0,
        healthy: 0,
        needsAttention: 0,
        unhealthy: 0,
        offline: 0,
        unknown: 0,
      };
      byPonMap.set(key, pon);
    }
    pon.total += 1;
    if (item.health === 'healthy') pon.healthy += 1;
    else if (item.health === 'needs-attention') pon.needsAttention += 1;
    else if (item.health === 'unhealthy') pon.unhealthy += 1;
    else if (item.health === 'offline') pon.offline += 1;
    else pon.unknown += 1;
  }

  const byOlt = [...byOltMap.values()].sort((a, b) =>
    a.oltName.localeCompare(b.oltName, undefined, { sensitivity: 'base' })
  );
  const byPon = [...byPonMap.values()].sort((a, b) => {
    const olt = a.oltName.localeCompare(b.oltName, undefined, { sensitivity: 'base' });
    if (olt) return olt;
    return a.ponId.localeCompare(b.ponId, undefined, { numeric: true, sensitivity: 'base' });
  });

  return {
    summary: {
      total: summaryCounts.total,
      healthy: summaryCounts.healthy,
      needsAttention: summaryCounts.needsAttention,
      unhealthy: summaryCounts.unhealthy,
      offline: summaryCounts.offline,
      unknown: summaryCounts.unknown,
      belowStandard,
      unmatchedOnus,
      oltCount: oltMeta.size,
      polledOltCount: cached.length,
    },
    byOlt,
    byPon,
    items,
    opticalCacheUpdatedAt: opticalCacheUpdatedAt(),
  };
}

export function wantsOpticalHealthSummaryOnly(query: Request['query'] | undefined): boolean {
  const raw = query?.summaryOnly;
  const value = Array.isArray(raw) ? raw[0] : raw;
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

export function opticalHealthSummaryPayload(
  payload: OpticalHealthPayload = buildOpticalHealth()
): OpticalHealthSummaryPayload {
  return {
    summary: payload.summary,
    opticalCacheUpdatedAt: payload.opticalCacheUpdatedAt,
  };
}

export function opticalHealthHandler(req: Request, res: Response) {
  const payload = buildOpticalHealth();
  if (wantsOpticalHealthSummaryOnly(req.query)) {
    res.json(opticalHealthSummaryPayload(payload));
    return;
  }
  res.json(payload);
}
