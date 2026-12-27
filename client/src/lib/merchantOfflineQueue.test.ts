/**
 * Per-merchant offline queue scoping, unified storage reads, amount preserve,
 * and flush lock.
 */
import assert from 'node:assert/strict';

class MemoryStorage {
  private data = new Map<string, string>();
  getItem(key: string) {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value));
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

const store = new MemoryStorage();
(globalThis as any).localStorage = store;
(globalThis as any).indexedDB = undefined;

const queue = await import('./merchantOfflineQueue.ts');

await queue.resetMerchantOfflineQueueForTests();

const a = await queue.enqueue({
  type: 'collect',
  merchantId: 11,
  payload: { userId: 1, months: 1, amount: 500, collectedAmount: 500, idempotencyKey: 'k-a' },
});
const b = await queue.enqueue({
  type: 'collect',
  merchantId: 22,
  payload: { userId: 2, months: 2, amount: 1000, collectedAmount: 1000, idempotencyKey: 'k-b' },
});

const onlyA = await queue.listPending(11);
assert.equal(onlyA.length, 1, 'merchant 11 only sees their own queue');
assert.equal(onlyA[0].id, a.id);
assert.equal(Number(onlyA[0].payload.amount), 500, 'queued collect keeps the exact collected amount');

const onlyB = await queue.listPending(22);
assert.equal(onlyB.length, 1, 'merchant 22 only sees their own queue');
assert.equal(onlyB[0].id, b.id);

const posted: { url: string; body: any }[] = [];
const api = {
  post: async (url: string, body?: unknown) => {
    posted.push({ url, body });
    return { data: { ok: true } };
  },
};

const flushA = await queue.flush(api, 11);
assert.equal(flushA.synced, 1);
assert.equal(posted.length, 1);
assert.equal((posted[0].body as any).amount, 500, 'flush posts the preserved collected amount');
assert.equal((await queue.listPending(22)).length, 1, 'flushing merchant 11 leaves merchant 22 queued');
assert.equal((await queue.listPending(11)).length, 0);

let inFlight = 0;
let maxInFlight = 0;
const slowApi = {
  post: async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 40));
    inFlight -= 1;
    return { data: { ok: true } };
  },
};
await queue.enqueue({
  type: 'deposit',
  merchantId: 22,
  payload: { collectibleIds: [9], amount: 1000 },
});
const [first, second] = await Promise.all([queue.flush(slowApi, 22), queue.flush(slowApi, 22)]);
assert.equal(maxInFlight, 1, 'flush lock prevents concurrent duplicate posts');
assert.ok(first.synced + second.synced >= 1, 'one of the concurrent flushes syncs the item');
assert.equal((await queue.listPending(22)).length, 0);

await queue.enqueue({
  type: 'collect',
  merchantId: 11,
  payload: { userId: 3, amount: 250, collectedAmount: 250 },
});
const leftover = await queue.listPending(11);
assert.equal(leftover.length, 1);
await queue.remove(leftover[0].id);
assert.equal((await queue.listPending(11)).length, 0, 'discard removes only that item');

console.log('merchantOfflineQueue.test.ts: ok');
