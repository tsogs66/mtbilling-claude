/**
 * Read-through cache with a time window and in-flight sharing.
 *
 * Built for the ONU table, which the panel now shows on page load instead of
 * behind a button. One read is a list call plus a detail call per ONU — about
 * ninety requests against live production plant — so repeating it on every
 * page view, tab switch or background poll is not acceptable.
 *
 * Two separate jobs, and the second is the one that is easy to get wrong:
 *   - a result inside the window is returned without calling the loader
 *   - a load already running is awaited rather than started again, so N
 *     callers arriving together produce one call, not N
 *
 * A rejected load is never cached, so one blip does not blank the data for
 * the whole window, and it is cleared from the in-flight map so the next
 * caller retries.
 */
export interface CacheRead<T> {
  value: T;
  /** False when the loader ran for this caller. */
  cached: boolean;
  /** Age of the cached value in whole seconds; 0 for a fresh load. */
  ageSec: number;
}

export class TtlCache<K, T> {
  private entries = new Map<K, { at: number; value: T; stale: boolean }>();
  private inFlight = new Map<K, Promise<T>>();

  constructor(private ttlMs: number, private now: () => number = Date.now) {}

  /** Cached value if it is still inside the window, else undefined. */
  peek(key: K): CacheRead<T> | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    const age = this.now() - hit.at;
    if (age >= this.ttlMs) return undefined;
    return { value: hit.value, cached: true, ageSec: Math.round(age / 1000) };
  }

  /**
   * Last stored value even after the window expired. List badges and the
   * subscriber drawer read this so they never start a live OLT poll.
   */
  peekLast(key: K): (CacheRead<T> & { stale: boolean; updatedAt: number }) | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    const age = this.now() - hit.at;
    return {
      value: hit.value,
      cached: true,
      ageSec: Math.round(age / 1000),
      stale: hit.stale,
      updatedAt: hit.at,
    };
  }

  /** Store a value immediately, replacing any previous reading. */
  put(key: K, value: T): void {
    this.entries.set(key, { at: this.now(), value, stale: false });
  }

  /**
   * Keep the last reading visible, but flag it so badges can show it as stale
   * instead of going blank until the next poll.
   */
  markStale(key: K): void {
    const hit = this.entries.get(key);
    if (hit) hit.stale = true;
  }

  isStale(key: K): boolean {
    return !!this.entries.get(key)?.stale;
  }

  async read(key: K, loader: () => Promise<T>): Promise<CacheRead<T>> {
    const hit = this.peek(key);
    if (hit) return hit;

    const flying = this.inFlight.get(key);
    // Someone else is already asking; wait for their answer instead of asking
    // again. Reported as cached because this caller did not run the loader.
    if (flying) return { value: await flying, cached: true, ageSec: 0 };

    const work = loader();
    this.inFlight.set(key, work);
    try {
      const value = await work;
      this.entries.set(key, { at: this.now(), value, stale: false });
      return { value, cached: false, ageSec: 0 };
    } finally {
      this.inFlight.delete(key);
    }
  }

  /** Drop a key so the next read reloads it. */
  invalidate(key: K): void {
    this.entries.delete(key);
  }
}
