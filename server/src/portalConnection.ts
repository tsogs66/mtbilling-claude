/**
 * Subscriber-portal connection + optical health.
 *
 * Strictly cache-only: reads cachedOpticalSummary / classifyOpticalHealth and
 * the last stored session flag. Never starts an OLT SSH/Telnet/CGI poll.
 */
import { db } from './db.js';
import { classifyOpticalHealth, type OpticalHealthStatus } from './opticalHealth.js';
import {
  cachedOnuOnlineState,
  cachedOpticalSummary,
  type OpticalBadge,
} from './subscriberNetwork.js';
import { peekCachedAcsDeviceDoc } from './genieacs.js';

export const OPTICAL_HEALTH_LABEL: Record<OpticalHealthStatus, string> = {
  healthy: 'Healthy',
  'needs-attention': 'Needs Attention',
  unhealthy: 'Unhealthy',
  offline: 'Offline',
  unknown: 'Unknown',
};

export type PortalOpticalHealth = {
  rxDbm: number | null;
  rxHealth: string | null;
  health: OpticalHealthStatus;
  healthLabel: string;
  onuOnline: boolean | null;
  sessionOnline: boolean;
  source: 'olt' | 'tr069' | null;
  updatedAt: string | null;
  readingAgeSec: number | null;
  readingAgeLabel: string;
  stale: boolean;
  cached: true;
};

function finiteNumber(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function readingAgeSeconds(updatedAt: string | null | undefined, now = Date.now()): number | null {
  if (!updatedAt) return null;
  const t = Date.parse(String(updatedAt));
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((now - t) / 1000));
}

export function formatReadingAge(ageSec: number | null): string {
  if (ageSec == null) return 'No cached reading';
  if (ageSec < 45) return 'Just now';
  if (ageSec < 90) return '1 min ago';
  if (ageSec < 3600) return `${Math.round(ageSec / 60)} min ago`;
  if (ageSec < 5400) return '1 hour ago';
  if (ageSec < 86400) return `${Math.round(ageSec / 3600)} hours ago`;
  if (ageSec < 172800) return '1 day ago';
  return `${Math.round(ageSec / 86400)} days ago`;
}

function loadSubscriberRow(subscriberId: number): {
  id: number;
  username: string;
  status: string | null;
  online: number | null;
  acs_device_id: string | null;
} | undefined {
  return db
    .prepare(`SELECT id, username, status, online, acs_device_id FROM pppoe_users WHERE id = ?`)
    .get(subscriberId) as any;
}

function tr069UpdatedAt(deviceId: string | null | undefined): string | null {
  const id = String(deviceId || '').trim();
  if (!id) return null;
  const doc = peekCachedAcsDeviceDoc(id);
  if (!doc) return null;
  const raw = (doc as any)?._lastInform || (doc as any)?.lastInform || null;
  return raw ? String(raw) : null;
}

/**
 * Cache-only optical + session snapshot for one subscriber.
 * `sessionOnline` prefers an explicit live flag when the caller already has one.
 */
export function subscriberPortalOpticalHealth(
  subscriberId: number,
  opts?: { sessionOnline?: boolean | null }
): PortalOpticalHealth {
  const sub = loadSubscriberRow(subscriberId);
  const badge: OpticalBadge = cachedOpticalSummary(subscriberId);
  const rxDbm = badge ? finiteNumber(badge.rxDbm) : null;
  const stale = !!badge?.stale;
  const onuOnline = cachedOnuOnlineState(subscriberId);
  const sessionOnline =
    opts?.sessionOnline != null ? !!opts.sessionOnline : Number(sub?.online) === 1;
  const health = classifyOpticalHealth({
    onuOnline,
    rxDbm,
    rxHealth: badge?.rxHealth ?? null,
    stale,
  });
  const updatedAt = badge?.updatedAt || tr069UpdatedAt(sub?.acs_device_id) || null;
  const readingAgeSec = readingAgeSeconds(updatedAt);
  return {
    rxDbm,
    rxHealth: badge?.rxHealth ?? null,
    health,
    healthLabel: OPTICAL_HEALTH_LABEL[health],
    onuOnline,
    sessionOnline,
    source: badge?.source ?? null,
    updatedAt,
    readingAgeSec,
    readingAgeLabel: formatReadingAge(readingAgeSec),
    stale,
    cached: true,
  };
}

export function formatPortalConnectionSnapshot(summary: PortalOpticalHealth): string {
  const session = summary.sessionOnline ? 'online' : 'offline';
  const onu =
    summary.onuOnline == null ? 'unknown' : summary.onuOnline ? 'online' : 'offline';
  const rx = summary.rxDbm == null ? 'n/a' : `${summary.rxDbm.toFixed(1)} dBm`;
  return [
    'Connection snapshot (cached, not a live OLT poll):',
    `Session: ${session}`,
    `ONU: ${onu}`,
    `Optical RX: ${rx}`,
    `Health: ${summary.healthLabel}`,
    `Reading age: ${summary.readingAgeLabel}`,
  ].join('\n');
}

export function subscriberLineBlocksSelfReboot(status: unknown): boolean {
  const st = String(status || '')
    .trim()
    .toLowerCase();
  if (!st) return false;
  if (st === 'disabled' || st === 'suspended' || st === 'inactive') return true;
  if (st === 'expired' || st.includes('non')) return true;
  return false;
}

export function portalSelfOnuRebootEnabled(): boolean {
  try {
    const row = db
      .prepare(`SELECT portal_self_onu_reboot AS enabled FROM app_settings WHERE id = 1`)
      .get() as { enabled?: number } | undefined;
    return Number(row?.enabled) === 1;
  } catch {
    return false;
  }
}
