/**
 * One fetch per status feed, shared by the monitoring subsystems.
 *
 * uptime.ts, statusHub.ts and outageMonitor.ts each had their own private
 * `fetchJson` — functionally identical: GET, AbortController timeout, the
 * same Accept and User-Agent headers, `!res.ok` to null, catch to null — and
 * each polls on its own schedule over overlapping lists of the same services.
 * Measured on the current catalogues, 22 hosts are probed by all three,
 * 32 by uptime and Status Hub, 26 by uptime and Outage Monitor.
 *
 * At the configured intervals (uptime 90s, outage 3min, Status Hub 5min)
 * that is about 72 passes an hour across those 22 shared hosts — roughly
 * 1,580 requests an hour, near 38,000 a day, to the same handful of status
 * endpoints from one panel. Three costs, in rising order of seriousness:
 * pointless outbound traffic, a decent chance of being rate-limited or
 * blocked by those endpoints, and three pages in one product that can give
 * three different answers to "is Facebook down right now".
 *
 * So the fetch happens once per URL per window and the three share the
 * result. Nothing about how each module interprets a feed changes — this is
 * the transport only.
 */
import { TtlCache } from './ttlCache.js';

/**
 * How long one fetched feed is reused.
 *
 * Shorter than every poller's own interval, so no module ever sees data
 * staler than it would have fetched for itself: the fastest (uptime, 90s)
 * mostly does the real fetch, and the slower two get something far newer
 * than their own 3- and 5-minute cadence would have given them. This makes
 * them fresher, not staler.
 */
const FEED_TTL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 10_000;

type FeedResult = { json: any | null };

const feeds = new TtlCache<string, FeedResult>(FEED_TTL_MS);

/** Requests served from the window rather than refetched, for the health view. */
let served = 0;
let fetched = 0;

export function feedCacheStats() {
  return { served, fetched, ttlMs: FEED_TTL_MS };
}

/**
 * GET a status feed as JSON, reusing a recent fetch of the same URL.
 *
 * Returns null exactly as the three private copies did — on a non-2xx, a
 * timeout, a transport error or unparseable JSON — so callers keep their
 * existing "null means fall back to last known state" handling.
 *
 * A null is cached for the same window as a success. That is deliberate: if a
 * status endpoint is refusing or unreachable, asking it three more times
 * inside a minute helps nobody, and each module already keeps its own
 * last-known state. The cost is that a recovery can go unnoticed for up to
 * the window, which against a 90-second poll is noise.
 */
export async function fetchFeedJson(
  url: string,
  opts: { timeoutMs?: number; userAgent?: string } = {}
): Promise<any | null> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const userAgent = opts.userAgent ?? 'MT-Billing-Monitor/1.0';

  // Keyed by URL alone: the same feed is the same feed whichever module asks,
  // and the headers below are the same in every caller.
  const read = await feeds.read(url, async () => {
    fetched += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        headers: { Accept: 'application/json', 'User-Agent': userAgent },
      });
      if (!res.ok) return { json: null };
      return { json: await res.json() };
    } catch {
      return { json: null };
    } finally {
      clearTimeout(timer);
    }
  });
  if (read.cached) served += 1;
  return read.value.json;
}

/** Drop a feed so the next read refetches it — for a manual "check now". */
export function invalidateFeed(url: string): void {
  feeds.invalidate(url);
}
