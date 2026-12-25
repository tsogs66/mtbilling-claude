/**
 * One fetch per status feed, shared by the three monitoring subsystems.
 *
 * Served by a real HTTP server that counts requests, because the whole point
 * of this change is how many requests actually leave the box — asserting
 * against a mock would prove nothing about that.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { fetchFeedJson, invalidateFeed, feedCacheStats } from './feedCache.js';

let hits: Record<string, number> = {};
let failNext = false;

const server = http.createServer((req, res) => {
  const path = String(req.url || '/');
  hits[path] = (hits[path] || 0) + 1;
  if (path === '/slow') {
    // Never answers, to exercise the timeout.
    return;
  }
  if (path === '/bad' || failNext) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    return res.end('{}');
  }
  if (path === '/notjson') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end('this is not json');
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ path, ua: req.headers['user-agent'], accept: req.headers.accept }));
});

await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as any).port;
const url = (p: string) => `http://127.0.0.1:${port}${p}`;

// ── The same feed is fetched once and shared ────────────────────────────────
// This is the uptime / Status Hub / Outage Monitor case: three modules, one
// feed, three polls inside the window.
const a = await fetchFeedJson(url('/discord'), { userAgent: 'uptime' });
const b = await fetchFeedJson(url('/discord'), { userAgent: 'statushub' });
const c = await fetchFeedJson(url('/discord'), { userAgent: 'outage' });
assert.equal(hits['/discord'], 1, 'three callers, one request left the box');
assert.deepEqual(a, b, 'and they all got the same answer');
assert.deepEqual(b, c, 'so the three pages cannot disagree');
assert.equal(a.path, '/discord', 'the body is the feed, unchanged');

// The first caller's headers are the ones sent; every real caller sends the
// same Accept, and the UA only names which subsystem asked first.
assert.equal(a.accept, 'application/json', 'Accept is preserved');
assert.equal(a.ua, 'uptime', 'the first caller did the fetch');

// ── Callers arriving together still produce one request ─────────────────────
const [d, e, f] = await Promise.all([
  fetchFeedJson(url('/concurrent')),
  fetchFeedJson(url('/concurrent')),
  fetchFeedJson(url('/concurrent')),
]);
assert.equal(hits['/concurrent'], 1, 'three simultaneous callers, one request');
assert.deepEqual(d, e);
assert.deepEqual(e, f);

// ── Different feeds are independent ─────────────────────────────────────────
await fetchFeedJson(url('/aws'));
await fetchFeedJson(url('/github'));
assert.equal(hits['/aws'], 1, 'aws fetched');
assert.equal(hits['/github'], 1, 'github fetched');
assert.equal(hits['/discord'], 1, 'and neither evicted discord');

// ── A refused feed answers null, exactly as the old private copies did ──────
assert.equal(await fetchFeedJson(url('/bad')), null, 'a non-2xx is null, not a throw');
// And is not re-asked inside the window: a status endpoint that is refusing
// does not need three more requests a minute.
await fetchFeedJson(url('/bad'));
await fetchFeedJson(url('/bad'));
assert.equal(hits['/bad'], 1, 'a refusing endpoint is asked once per window');

// Unparseable JSON is also null rather than an exception escaping into a poll.
assert.equal(await fetchFeedJson(url('/notjson')), null, 'bad JSON is null');

// A timeout is null too, and bounded by the caller's own timeout.
const started = Date.now();
assert.equal(await fetchFeedJson(url('/slow'), { timeoutMs: 300 }), null, 'a hanging feed times out to null');
assert.ok(Date.now() - started < 3000, 'and does not hold the poll open');

// ── A manual "check now" can bypass the window ──────────────────────────────
invalidateFeed(url('/discord'));
await fetchFeedJson(url('/discord'));
assert.equal(hits['/discord'], 2, 'invalidate forces a real refetch');

// ── The saving is counted ───────────────────────────────────────────────────
const stats = feedCacheStats();
assert.ok(stats.fetched > 0, 'fetches are counted');
assert.ok(stats.served > 0, 'and so are the ones served from the window');
assert.ok(
  stats.served >= 5,
  `expected several reuses across the cases above, got ${stats.served}`
);
assert.equal(stats.ttlMs, 60_000, 'the window is a minute — under every poller interval');

await new Promise<void>((r) => server.close(() => r()));
console.log('feedCache.test.ts: ok');
