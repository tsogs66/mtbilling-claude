/**
 * Shared in-memory cache of per-OLT ONU polls.
 *
 * The ONU table, subscriber drawer and list badges all read this. A live poll
 * is expensive (one CGI call per ONU), so list endpoints and a drawer open
 * without `?refresh=1` only peek — they never start a conversation with plant.
 */
import { db } from './db.js';
import { listLinkedOlts, readOltAccess } from './oltLink.js';
import { pollOltOnus, type OnuPollResult, type OltWebConn } from './oltOnu.js';
import { TtlCache } from './ttlCache.js';

export const ONU_CACHE_TTL_MS = 60_000;
export const onuCache = new TtlCache<number, OnuPollResult>(ONU_CACHE_TTL_MS);

export type OltAccessRow = NonNullable<ReturnType<typeof readOltAccess>>;

export function oltWebConn(row: OltAccessRow): OltWebConn | null {
  const baseUrl = String(row.webBaseUrl || row.host || '').trim();
  if (!baseUrl) return null;
  return {
    baseUrl,
    cookie: row.webCookie || null,
    cfAccessClientId: row.webCfClientId || null,
    cfAccessClientSecret: row.webCfClientSecret || null,
    basicUser: row.webBasicUser || null,
    basicPass: row.webBasicPass || null,
  };
}

export function oltCgiConfigured(row: OltAccessRow | null | undefined): boolean {
  return !!row && !!oltWebConn(row);
}

/** Cache keys an OLT may have been stored under (inventory id or map pin id). */
export function onuCacheKeysFor(oltId: number): number[] {
  const keys = new Set<number>([oltId]);
  const row = readOltAccess(db, oltId);
  if (row?.id != null) keys.add(Number(row.id));
  if (row?.napId != null) keys.add(Number(row.napId));
  return [...keys].filter((n) => Number.isFinite(n) && n > 0);
}

export function peekCachedOnuPoll(oltId: number): { value: OnuPollResult; ageSec: number } | undefined {
  for (const key of onuCacheKeysFor(oltId)) {
    const hit = onuCache.peekLast(key);
    if (hit) return { value: hit.value, ageSec: hit.ageSec };
  }
  return undefined;
}

export function invalidateOnuCache(oltId: number): void {
  for (const key of onuCacheKeysFor(oltId)) onuCache.invalidate(key);
}

async function callerIdsForPoll(): Promise<Map<string, string> | undefined> {
  try {
    const { buildCallerIdMapFromMikrotik } = await import('./acsAutolink.js');
    return await buildCallerIdMapFromMikrotik();
  } catch {
    return undefined;
  }
}

export async function pollAndCacheOltOnus(
  oltId: number,
  opts?: { refresh?: boolean; limit?: number; macTolerance?: number; callerIds?: boolean }
): Promise<{ value: OnuPollResult; cached: boolean; ageSec: number }> {
  const row = readOltAccess(db, oltId);
  if (!row) throw new Error('OLT not found');
  const conn = oltWebConn(row);
  if (!conn) throw new Error('Set the OLT web address (or host) before reading ONUs.');

  const cacheKey = Number(row.id || oltId);
  if (opts?.refresh) invalidateOnuCache(oltId);

  const poll = async () => {
    const callerIds = opts?.callerIds === false ? undefined : await callerIdsForPoll();
    return pollOltOnus(conn, {
      limit: opts?.limit,
      callerIds,
      macTolerance: opts?.macTolerance,
    });
  };

  const cacheable = !opts?.refresh && opts?.limit == null && opts?.macTolerance == null;
  if (!cacheable) {
    const value = await poll();
    if (opts?.limit == null && opts?.macTolerance == null) {
      // Store a refresh so later cache-only readers see it.
      await onuCache.read(cacheKey, async () => value);
    }
    return { value, cached: false, ageSec: 0 };
  }
  return onuCache.read(cacheKey, poll);
}

export type CachedOltPoll = {
  oltId: number;
  oltName: string;
  cgiConfigured: boolean;
  poll: OnuPollResult;
  ageSec: number;
};

/** Every configured OLT that currently has a cached ONU poll. Never polls. */
export function listCachedOltPolls(): CachedOltPoll[] {
  const out: CachedOltPoll[] = [];
  for (const olt of listLinkedOlts(db)) {
    const oltId = Number(olt.oltId || olt.id);
    if (!oltId) continue;
    const hit = peekCachedOnuPoll(oltId);
    if (!hit) continue;
    const access = readOltAccess(db, oltId);
    out.push({
      oltId,
      oltName: String(olt.name || `OLT ${oltId}`),
      cgiConfigured: oltCgiConfigured(access),
      poll: hit.value,
      ageSec: hit.ageSec,
    });
  }
  return out;
}

/** Poll every CGI-configured OLT. Used only when the caller asked to refresh. */
export async function refreshAllOltOnuCaches(): Promise<void> {
  for (const olt of listLinkedOlts(db)) {
    const oltId = Number(olt.oltId || olt.id);
    if (!oltId) continue;
    const access = readOltAccess(db, oltId);
    if (!oltCgiConfigured(access)) continue;
    try {
      await pollAndCacheOltOnus(oltId, { refresh: true });
    } catch {
      /* one unreachable OLT must not blank the others */
    }
  }
}
