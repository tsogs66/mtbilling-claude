/**
 * One-shot NAP box listing for the /naps staff page.
 *
 * Existing GET /api/naps and GET /api/naps/:id/subscribers stay as they are.
 * This payload groups every NAP with its subscribers, unassigned accounts, and
 * summary counts so the page does not fan out into N+1 subscriber requests.
 *
 * Optical badges come from attachCachedOptical — cache only, never a live OLT
 * or GenieACS poll.
 */
import type { Request, Response } from 'express';
import { db } from './db.js';
import { opticalCacheUpdatedAt } from './onuPollCache.js';
import { attachCachedOptical, type OpticalBadge } from './subscriberNetwork.js';

export type OpticalHealthBucket = 'good' | 'warn' | 'critical' | 'unknown';

export type NapOpticalCounts = {
  good: number;
  warn: number;
  critical: number;
  unknown: number;
};

export type GroupedNapSubscriber = {
  id: number;
  name: string;
  username: string;
  plan: string | null;
  online: boolean;
  status: string | null;
  contact: string | null;
  phone: string | null;
  address: string | null;
  cpeMac: string | null;
  mac: string | null;
  onuSerial: string | null;
  plcPort: string | null;
  service: string;
  napId: number | null;
  optical: OpticalBadge;
};

export type GroupedNapBox = {
  id: number;
  name: string;
  code: string | null;
  parentId: number | null;
  parentName: string | null;
  parentKind: string | null;
  oltName: string | null;
  ponPort: number | null;
  splitterRatio: string | null;
  ports: number;
  totalPorts: number;
  usedPorts: number;
  lat: number | null;
  lng: number | null;
  status: string | null;
  address: string | null;
  online: number;
  offline: number;
  optical: NapOpticalCounts;
  subscribers: GroupedNapSubscriber[];
};

export type NapsGroupedPayload = {
  naps: GroupedNapBox[];
  unassigned: GroupedNapSubscriber[];
  opticalCacheUpdatedAt: string | null;
  summary: {
    napCount: number;
    assignedSubscribers: number;
    unassignedSubscribers: number;
    online: number;
    offline: number;
    weakRx: number;
    criticalRx: number;
    weakCriticalRx: number;
  };
};

type NapRow = {
  id: number;
  name: string;
  code: string | null;
  ports: number | null;
  lat: number | null;
  lng: number | null;
  parentId: number | null;
  parentName: string | null;
  parentKind: string | null;
  ponPort: number | null;
  splitterRatio: string | null;
  status: string | null;
  address: string | null;
};

type SubscriberRow = {
  id: number;
  username: string;
  name: string | null;
  status: string | null;
  online: number | boolean | null;
  service: string | null;
  plan: string | null;
  plcPort: string | number | null;
  address: string | null;
  contact: string | null;
  cpeMac: string | null;
  onuSerial: string | null;
  napId: number | null;
};

const EMPTY_OPTICAL: NapOpticalCounts = { good: 0, warn: 0, critical: 0, unknown: 0 };

export function opticalHealthBucket(optical: OpticalBadge): OpticalHealthBucket {
  if (!optical || optical.rxDbm == null || !Number.isFinite(Number(optical.rxDbm))) return 'unknown';
  const raw = String(optical.rxHealth || '')
    .trim()
    .toLowerCase();
  if (raw === 'ok' || raw === 'good') return 'good';
  if (raw === 'warn' || raw === 'warning') return 'warn';
  if (raw === 'crit' || raw === 'critical') return 'critical';
  if (raw === 'unknown') return 'unknown';
  const rx = Number(optical.rxDbm);
  if (rx < -30 || rx > 0) return 'critical';
  if (rx < -27 || rx > -3) return 'warn';
  return 'good';
}

type PlcPortParts = { empty: boolean; num: number; suffix: string };

function plcPortParts(port: string | number | null | undefined): PlcPortParts {
  const raw = String(port ?? '').trim();
  if (!raw) return { empty: true, num: Number.POSITIVE_INFINITY, suffix: '' };
  const m = /^(\d+)(.*)$/.exec(raw);
  if (!m) return { empty: false, num: Number.POSITIVE_INFINITY, suffix: raw.toLowerCase() };
  return { empty: false, num: Number(m[1]), suffix: m[2].toLowerCase() };
}

/**
 * Natural PLC order: 1, 1A, 2, 10, then blank / non-numeric last.
 * Shared by GET /api/naps/grouped and GET /api/naps/:id/subscribers.
 */
export function comparePlcPorts(
  a: string | number | null | undefined,
  b: string | number | null | undefined
): number {
  const left = plcPortParts(a);
  const right = plcPortParts(b);
  if (left.empty !== right.empty) return left.empty ? 1 : -1;
  if (left.num !== right.num) return left.num - right.num;
  return left.suffix.localeCompare(right.suffix, undefined, { sensitivity: 'base' });
}

export function compareNapSubscriberOrder(
  a: { plcPort?: string | number | null; name?: string | null; customer?: string | null; username?: string | null },
  b: { plcPort?: string | number | null; name?: string | null; customer?: string | null; username?: string | null }
): number {
  const port = comparePlcPorts(a.plcPort, b.plcPort);
  if (port) return port;
  const nameA = String(a.name || a.customer || '');
  const nameB = String(b.name || b.customer || '');
  const name = nameA.localeCompare(nameB, undefined, { sensitivity: 'base' });
  if (name) return name;
  return String(a.username || '').localeCompare(String(b.username || ''), undefined, { sensitivity: 'base' });
}

function subscriberSort(a: GroupedNapSubscriber, b: GroupedNapSubscriber): number {
  return compareNapSubscriberOrder(a, b);
}

function serviceLabel(raw: string | null | undefined): string {
  const v = String(raw || 'pppoe')
    .trim()
    .toLowerCase();
  if (v === 'ipoe' || v === 'i-poe') return 'ipoe';
  return 'pppoe';
}

function toSubscriber(row: SubscriberRow & { optical: OpticalBadge }): GroupedNapSubscriber {
  const name = String(row.name || '').trim() || String(row.username || '');
  const contact = row.contact ? String(row.contact) : null;
  const mac = row.cpeMac ? String(row.cpeMac) : null;
  return {
    id: Number(row.id),
    name,
    username: String(row.username || ''),
    plan: row.plan ? String(row.plan) : null,
    online: !!row.online,
    status: row.status ? String(row.status) : null,
    contact,
    phone: contact,
    address: row.address ? String(row.address) : null,
    cpeMac: mac,
    mac,
    onuSerial: row.onuSerial ? String(row.onuSerial) : null,
    plcPort: row.plcPort != null && String(row.plcPort).trim() !== '' ? String(row.plcPort) : null,
    service: serviceLabel(row.service),
    napId: row.napId != null ? Number(row.napId) : null,
    optical: row.optical ?? null,
  };
}

function countOptical(subscribers: GroupedNapSubscriber[]): NapOpticalCounts {
  const counts = { ...EMPTY_OPTICAL };
  for (const sub of subscribers) counts[opticalHealthBucket(sub.optical)] += 1;
  return counts;
}

function tallyOnline(subscribers: GroupedNapSubscriber[]): { online: number; offline: number } {
  let online = 0;
  for (const sub of subscribers) if (sub.online) online += 1;
  return { online, offline: subscribers.length - online };
}

export function buildNapsGrouped(): NapsGroupedPayload {
  const napRows = db
    .prepare(
      `SELECT n.id, n.name, n.code, n.ports, n.lat, n.lng, n.parent_id AS parentId,
              n.pon_port AS ponPort, n.splitter_ratio AS splitterRatio, n.status, n.address,
              COALESCE(
                (SELECT name FROM naps o WHERE o.id = n.parent_id),
                (SELECT s.name || ' (splitter)' FROM splitters s WHERE s.id = n.origin_splitter_id)
              ) AS parentName,
              (SELECT kind FROM naps o WHERE o.id = n.parent_id) AS parentKind
       FROM naps n
       WHERE n.kind = 'nap'
       ORDER BY n.name COLLATE NOCASE, n.id`
    )
    .all() as NapRow[];

  const subscriberRows = db
    .prepare(
      `SELECT u.id, u.username, u.customer_name AS name, u.status, u.online, u.service,
              u.profile AS plan, u.plc_port AS plcPort, u.address, u.contact,
              u.cpe_mac AS cpeMac, u.onu_serial AS onuSerial, u.nap_id AS napId
       FROM pppoe_users u`
    )
    .all() as SubscriberRow[];

  const withOptical = attachCachedOptical(subscriberRows).map(toSubscriber);
  const napIds = new Set(napRows.map((n) => n.id));
  const byNap = new Map<number, GroupedNapSubscriber[]>();
  const unassigned: GroupedNapSubscriber[] = [];
  for (const sub of withOptical) {
    if (sub.napId && napIds.has(sub.napId)) {
      const list = byNap.get(sub.napId) || [];
      list.push(sub);
      byNap.set(sub.napId, list);
    } else {
      unassigned.push(sub);
    }
  }
  unassigned.sort(subscriberSort);

  const naps: GroupedNapBox[] = napRows.map((nap) => {
    const subscribers = (byNap.get(nap.id) || []).slice().sort(subscriberSort);
    const ports = Number(nap.ports) || 0;
    const { online, offline } = tallyOnline(subscribers);
    return {
      id: nap.id,
      name: nap.name,
      code: nap.code || null,
      parentId: nap.parentId != null ? Number(nap.parentId) : null,
      parentName: nap.parentName || null,
      parentKind: nap.parentKind || null,
      oltName: nap.parentName || null,
      ponPort: nap.ponPort != null && Number.isFinite(Number(nap.ponPort)) ? Number(nap.ponPort) : null,
      splitterRatio: nap.splitterRatio || null,
      ports,
      totalPorts: ports,
      usedPorts: subscribers.length,
      lat: nap.lat != null && Number.isFinite(Number(nap.lat)) ? Number(nap.lat) : null,
      lng: nap.lng != null && Number.isFinite(Number(nap.lng)) ? Number(nap.lng) : null,
      status: nap.status || null,
      address: nap.address || null,
      online,
      offline,
      optical: countOptical(subscribers),
      subscribers,
    };
  });

  const assigned = naps.flatMap((n) => n.subscribers);
  const all = assigned.concat(unassigned);
  const { online, offline } = tallyOnline(all);
  let weakRx = 0;
  let criticalRx = 0;
  for (const sub of all) {
    const bucket = opticalHealthBucket(sub.optical);
    if (bucket === 'warn') weakRx += 1;
    if (bucket === 'critical') criticalRx += 1;
  }

  return {
    naps,
    unassigned,
    opticalCacheUpdatedAt: opticalCacheUpdatedAt(),
    summary: {
      napCount: naps.length,
      assignedSubscribers: assigned.length,
      unassignedSubscribers: unassigned.length,
      online,
      offline,
      weakRx,
      criticalRx,
      weakCriticalRx: weakRx + criticalRx,
    },
  };
}

export function napsGroupedHandler(_req: Request, res: Response) {
  res.json(buildNapsGrouped());
}
