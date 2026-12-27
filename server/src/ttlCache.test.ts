/**
 * Read-through cache behind the inline ONU table.
 *
 * The table loads on page open now, and one load is roughly ninety requests
 * against live plant, so both halves of this matter: a value inside the
 * window must not re-run the loader, and callers arriving together must share
 * one load rather than each starting their own.
 */
import assert from 'node:assert/strict';
import { TtlCache } from './ttlCache.js';

/** Controllable clock, so the window is tested without sleeping. */
let now = 1_000_000;
const clock = () => now;

// ── Inside the window the loader does not run again ─────────────────────────
{
  const cache = new TtlCache<string, number>(60_000, clock);
  let calls = 0;
  const load = async () => {
    calls += 1;
    return 42;
  };

  const first = await cache.read('a', load);
  assert.equal(first.value, 42, 'the value comes back');
  assert.equal(first.cached, false, 'the first caller ran the loader');
  assert.equal(calls, 1);

  now += 30_000;
  const second = await cache.read('a', load);
  assert.equal(second.value, 42, 'the same value is served');
  assert.equal(second.cached, true, 'and reported as cached');
  assert.equal(second.ageSec, 30, 'with its age in seconds');
  assert.equal(calls, 1, 'the loader did not run again');

  // One second before expiry it is still served.
  now += 29_000;
  assert.equal((await cache.read('a', load)).cached, true, 'still inside the window at 59s');
  assert.equal(calls, 1);

  // At the window it reloads.
  now += 1_000;
  const third = await cache.read('a', load);
  assert.equal(third.cached, false, 'expired, so the loader ran');
  assert.equal(calls, 2);

  now += 61_000;
  assert.equal(cache.peek('a'), undefined, 'peek still hides an expired value');
  assert.equal(cache.peekLast('a')?.value, 42, 'peekLast keeps the last reading for cache-only badges');
}

// ── Keys are independent ────────────────────────────────────────────────────
{
  const cache = new TtlCache<number, string>(60_000, clock);
  const seen: number[] = [];
  const load = (k: number) => async () => {
    seen.push(k);
    return `v${k}`;
  };
  assert.equal((await cache.read(1, load(1))).value, 'v1');
  assert.equal((await cache.read(2, load(2))).value, 'v2');
  assert.equal((await cache.read(1, load(1))).cached, true, 'key 1 is cached');
  assert.deepEqual(seen, [1, 2], 'each key loaded once; neither evicted the other');
}

// ── Callers arriving together share one load ────────────────────────────────
// This is the half that actually protects the OLT: several browsers opening
// the page at once must produce one conversation with it, not several.
{
  const cache = new TtlCache<string, string>(60_000, clock);
  let calls = 0;
  let release: (v: string) => void = () => {};
  const load = () => {
    calls += 1;
    return new Promise<string>((resolve) => {
      release = resolve;
    });
  };

  const a = cache.read('k', load);
  const b = cache.read('k', load);
  const c = cache.read('k', load);
  assert.equal(calls, 1, 'three concurrent callers, one load');

  release('shared');
  const [ra, rb, rc] = await Promise.all([a, b, c]);
  assert.equal(ra.value, 'shared', 'the starter gets the value');
  assert.equal(rb.value, 'shared', 'and so do the followers');
  assert.equal(rc.value, 'shared');
  assert.equal(ra.cached, false, 'the caller that ran the loader is not "cached"');
  assert.equal(rb.cached, true, 'the ones that joined it are');
  assert.equal(calls, 1, 'still one load after all three resolved');

  // Once settled, the value is cached normally.
  assert.equal((await cache.read('k', load)).cached, true, 'the shared result was stored');
  assert.equal(calls, 1);
}

// ── A failed load is not cached, and does not wedge the key ─────────────────
{
  const cache = new TtlCache<string, string>(60_000, clock);
  let calls = 0;
  const failing = async () => {
    calls += 1;
    throw new Error('OLT unreachable');
  };
  await assert.rejects(cache.read('x', failing), /OLT unreachable/, 'the error reaches the caller');
  assert.equal(cache.peek('x'), undefined, 'nothing was cached');

  // The next caller retries rather than being served a stale failure or
  // waiting on a promise that already rejected.
  const ok = await cache.read('x', async () => 'recovered');
  assert.equal(ok.value, 'recovered', 'the key still works after a failure');
  assert.equal(ok.cached, false);
  assert.equal(calls, 1, 'the failing loader ran once');
}

// A rejection shared by followers reaches all of them.
{
  const cache = new TtlCache<string, string>(60_000, clock);
  let reject: (e: Error) => void = () => {};
  const load = () => new Promise<string>((_, rj) => { reject = rj; });
  const a = cache.read('y', load);
  const b = cache.read('y', load);
  reject(new Error('down'));
  await assert.rejects(a, /down/, 'the starter sees the failure');
  await assert.rejects(b, /down/, 'and so does the follower');
  assert.equal(cache.peek('y'), undefined, 'and nothing is cached');
}

// ── peek and invalidate ─────────────────────────────────────────────────────
{
  const cache = new TtlCache<string, number>(10_000, clock);
  assert.equal(cache.peek('none'), undefined, 'peek on an unknown key');
  await cache.read('p', async () => 7);
  assert.equal(cache.peek('p')?.value, 7, 'peek sees a live value');
  cache.invalidate('p');
  assert.equal(cache.peek('p'), undefined, 'invalidate drops it');
  assert.equal((await cache.read('p', async () => 8)).value, 8, 'so the next read reloads');
}

// ── markStale keeps the last reading visible ────────────────────────────────
{
  const cache = new TtlCache<string, number>(10_000, clock);
  cache.put('s', 11);
  assert.equal(cache.peekLast('s')?.value, 11);
  assert.equal(cache.isStale('s'), false);
  cache.markStale('s');
  assert.equal(cache.peekLast('s')?.value, 11, 'stale entries stay readable');
  assert.equal(cache.peekLast('s')?.stale, true);
  cache.put('s', 12);
  assert.equal(cache.isStale('s'), false, 'a fresh write clears the stale flag');
}

console.log('ttlCache.test.ts: ok');
