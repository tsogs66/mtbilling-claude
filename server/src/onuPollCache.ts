/**
 * Shared in-memory cache of per-OLT ONU polls.
 *
 * The ONU table, subscriber drawer and list badges all read this. A live poll
 * is expensive (one CGI call per ONU), so list endpoints and a drawer open
 * without `?refresh=1` only peek — they never start a conversation with plant.
 *
 * A background loop keeps the cache warm after boot. Reboots mark an entry
 * stale instead of deleting it, so list badges keep the last RX reading.
 */
import { db } from './db.js';
import { listLinkedOlts, readOltAccess } from './oltLink.js';
import { pollOltOnus, type OnuPollResult, type OltWebConn } from './oltOnu.js';
import { TtlCache } from './ttlCache.js';

export const ONU_CACHE_TTL_MS = 60_000;
/** Badge readings older than this are reported as stale. */
export const ONU_CACHE_STALE_MS = 15 * 60_000;
export const ONU_POLL_LOOP_MS = 5 * 60_000;
export const ONU_POLL_LOOP_START_MS = 8_000;
export const ONU_POLL_ALL_COOLDOWN_MS = 30_000;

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

export type CachedOnuPeek = {
  value: OnuPollResult;
  ageSec: number;
  stale: boolean;
  updatedAt: string | null;
};

function peekMeta(hit: { value: OnuPollResult; ageSec: number; stale: boolean; updatedAt: number }): CachedOnuPeek {
  const fetched = hit.value?.fetchedAt ? String(hit.value.fetchedAt) : null;
  const updatedAt = fetched || (hit.updatedAt ? new Date(hit.updatedAt).toISOString() : null);
  const ageMs = hit.ageSec * 1000;
  return {
    value: hit.value,
    ageSec: hit.ageSec,
    stale: hit.stale || ageMs >= ONU_CACHE_STALE_MS,
    updatedAt,
  };
}

export function peekCachedOnuPoll(oltId: number): CachedOnuPeek | undefined {
  for (const key of onuCacheKeysFor(oltId)) {
    const hit = onuCache.peekLast(key);
    if (hit) return peekMeta(hit);
  }
  return undefined;
}

export function invalidateOnuCache(oltId: number): void {
  for (const key of onuCacheKeysFor(oltId)) onuCache.invalidate(key);
}

/** Keep the last ONU table after a reboot; badges stay readable as stale. */
export function markOnuCacheStale(oltId: number): void {
  for (const key of onuCacheKeysFor(oltId)) onuCache.markStale(key);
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
      // Replace the previous reading only after the new poll lands, so a
      // refresh or reboot never blanks list badges mid-flight.
      onuCache.put(cacheKey, value);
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
  stale: boolean;
  updatedAt: string | null;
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
      stale: hit.stale,
      updatedAt: hit.updatedAt,
    });
  }
  return out;
}

/** Newest cached ONU poll timestamp, or null when the cache is cold. */
export function opticalCacheUpdatedAt(): string | null {
  let newest: string | null = null;
  for (const cached of listCachedOltPolls()) {
    const at = cached.updatedAt;
    if (!at) continue;
    if (!newest || at > newest) newest = at;
  }
  return newest;
}

export type OltPollSummary = {
  oltId: number;
  oltName: string;
  ok: boolean;
  total?: number;
  withOptical?: number;
  matched?: number;
  error?: string;
};

function cgiOlts(): { oltId: number; oltName: string }[] {
  const out: { oltId: number; oltName: string }[] = [];
  for (const olt of listLinkedOlts(db)) {
    const oltId = Number(olt.oltId || olt.id);
    if (!oltId) continue;
    const access = readOltAccess(db, oltId);
    if (!oltCgiConfigured(access)) continue;
    out.push({ oltId, oltName: String(olt.name || `OLT ${oltId}`) });
  }
  return out;
}

/** Poll every CGI-configured OLT. Used by refresh, the boot loop, and poll-all. */
export async function refreshAllOltOnuCaches(): Promise<{ polledAt: string; olts: OltPollSummary[] }> {
  const olts: OltPollSummary[] = [];
  for (const olt of cgiOlts()) {
    try {
      const read = await pollAndCacheOltOnus(olt.oltId, { refresh: true });
      olts.push({
        oltId: olt.oltId,
        oltName: olt.oltName,
        ok: true,
        total: read.value.total,
        withOptical: read.value.withOptical,
        matched: read.value.matched,
      });
    } catch (e: unknown) {
      olts.push({
        oltId: olt.oltId,
        oltName: olt.oltName,
        ok: false,
        error: e instanceof Error ? e.message : 'OLT poll failed',
      });
    }
  }
  return { polledAt: new Date().toISOString(), olts };
}

let lastPollAllAt = 0;
let pollAllInFlight: Promise<{ polledAt: string; olts: OltPollSummary[] }> | null = null;

export function pollAllCooldownRemainingSec(now = Date.now()): number {
  if (!lastPollAllAt) return 0;
  const left = ONU_POLL_ALL_COOLDOWN_MS - (now - lastPollAllAt);
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

export async function pollAllOltsOnDemand(): Promise<{ polledAt: string; olts: OltPollSummary[] }> {
  const retryAfterSec = pollAllCooldownRemainingSec();
  if (retryAfterSec > 0) {
    const err = new Error(`OLT poll is cooling down. Retry in ${retryAfterSec}s.`) as Error & {
      status: number;
      code: string;
      retryAfterSec: number;
    };
    err.status = 429;
    err.code = 'poll-cooldown';
    err.retryAfterSec = retryAfterSec;
    throw err;
  }
  if (pollAllInFlight) return pollAllInFlight;
  lastPollAllAt = Date.now();
  pollAllInFlight = refreshAllOltOnuCaches().finally(() => {
    pollAllInFlight = null;
  });
  return pollAllInFlight;
}

let pollLoopTimer: ReturnType<typeof setInterval> | null = null;
let pollLoopStart: ReturnType<typeof setTimeout> | null = null;
let pollLoopRunning = false;

async function runOpticalPollLoopOnce(): Promise<void> {
  if (pollLoopRunning) return;
  if (!cgiOlts().length) return;
  pollLoopRunning = true;
  try {
    await refreshAllOltOnuCaches();
  } catch {
    /* a loop failure must never take the API down */
  } finally {
    pollLoopRunning = false;
  }
}

/**
 * Warm list badges shortly after boot, then refresh every 5 minutes.
 * Disabled in unit tests so the suite never talks to plant.
 */
export function startOnuOpticalPollLoop(opts?: { intervalMs?: number; startDelayMs?: number }): void {
  if (process.env.NODE_ENV === 'test') return;
  if (pollLoopTimer || pollLoopStart) return;
  const intervalMs = opts?.intervalMs ?? ONU_POLL_LOOP_MS;
  const startDelayMs = opts?.startDelayMs ?? ONU_POLL_LOOP_START_MS;
  pollLoopStart = setTimeout(() => {
    pollLoopStart = null;
    void runOpticalPollLoopOnce();
    pollLoopTimer = setInterval(() => void runOpticalPollLoopOnce(), intervalMs);
    pollLoopTimer.unref?.();
  }, startDelayMs);
  pollLoopStart.unref?.();
}

export function stopOnuOpticalPollLoop(): void {
  if (pollLoopStart) clearTimeout(pollLoopStart);
  if (pollLoopTimer) clearInterval(pollLoopTimer);
  pollLoopStart = null;
  pollLoopTimer = null;
  pollLoopRunning = false;
}

/** Test helper: clear poll-all cooldown and in-flight state. */
export function resetOnuPollLoopState(): void {
  lastPollAllAt = 0;
  pollAllInFlight = null;
  stopOnuOpticalPollLoop();
}
