/**
 * Offline queue for merchant collect / deposit POSTs.
 * Prefers IndexedDB; falls back to localStorage when IDB is unavailable.
 * Items are scoped by merchant account so switching logins never leaks
 * or flushes another merchant's queued collections.
 */

export type MerchantOfflineItem = {
  id: string;
  type: 'collect' | 'deposit';
  payload: Record<string, unknown>;
  createdAt: string;
  merchantId?: number;
};

const DB_NAME = 'mt-merchant-offline';
const STORE = 'queue';
const LS_KEY = 'mt_merchant_offline_queue';
const LOCK_KEY = 'mt_merchant_offline_flush_lock';
const LOCK_TTL_MS = 45_000;

let memoryFlushLock: Promise<unknown> | null = null;

function uid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function idbAvailable() {
  try {
    return typeof indexedDB !== 'undefined';
  } catch {
    return false;
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

function lsRead(): MerchantOfflineItem[] {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function lsWrite(items: MerchantOfflineItem[]) {
  localStorage.setItem(LS_KEY, JSON.stringify(items));
}

function sortItems(rows: MerchantOfflineItem[]) {
  return [...rows].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

function mergeById(a: MerchantOfflineItem[], b: MerchantOfflineItem[]) {
  const map = new Map<string, MerchantOfflineItem>();
  for (const item of [...a, ...b]) {
    if (!item?.id) continue;
    const prev = map.get(item.id);
    if (!prev) {
      map.set(item.id, item);
      continue;
    }
    map.set(item.id, {
      ...prev,
      ...item,
      payload: { ...(prev.payload || {}), ...(item.payload || {}) },
      merchantId: item.merchantId ?? prev.merchantId,
    });
  }
  return sortItems([...map.values()]);
}

async function idbList(): Promise<MerchantOfflineItem[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => {
      db.close();
      resolve(sortItems((req.result || []) as MerchantOfflineItem[]));
    };
    req.onerror = () => {
      db.close();
      reject(req.error || new Error('list failed'));
    };
  });
}

async function idbReplaceAll(items: MerchantOfflineItem[]) {
  const db = await openDb();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    store.clear();
    for (const item of items) store.put(item);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('replace failed'));
    };
  });
}

async function idbRemove(id: string) {
  const db = await openDb();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('remove failed'));
    };
  });
}

/** Read IndexedDB and localStorage together so nothing is split or lost. */
async function readAll(): Promise<MerchantOfflineItem[]> {
  const ls = lsRead();
  if (!idbAvailable()) return sortItems(ls);
  try {
    const idb = await idbList();
    const merged = mergeById(idb, ls);
    if (ls.length) {
      try {
        await idbReplaceAll(merged);
        lsWrite([]);
      } catch {
        /* keep both copies until the next successful merge */
      }
    }
    return merged;
  } catch {
    return sortItems(ls);
  }
}

async function writeAll(items: MerchantOfflineItem[]) {
  const next = sortItems(items);
  if (idbAvailable()) {
    try {
      await idbReplaceAll(next);
      lsWrite([]);
      return;
    } catch {
      /* fall through */
    }
  }
  lsWrite(next);
}

function scoped(items: MerchantOfflineItem[], merchantId?: number | null) {
  if (merchantId == null || !Number.isFinite(Number(merchantId))) return items;
  const id = Number(merchantId);
  return items.filter((item) => item.merchantId == null || Number(item.merchantId) === id);
}

async function claimLegacy(items: MerchantOfflineItem[], merchantId?: number | null) {
  if (merchantId == null || !Number.isFinite(Number(merchantId))) return items;
  const id = Number(merchantId);
  let changed = false;
  const next = items.map((item) => {
    if (item.merchantId != null) return item;
    changed = true;
    return { ...item, merchantId: id };
  });
  if (changed) await writeAll(next);
  return next;
}

export async function enqueue(opts: {
  type: 'collect' | 'deposit';
  payload: Record<string, unknown>;
  createdAt?: string;
  merchantId?: number | null;
}): Promise<MerchantOfflineItem> {
  const item: MerchantOfflineItem = {
    id: uid(),
    type: opts.type,
    payload: opts.payload,
    createdAt: opts.createdAt || new Date().toISOString(),
    merchantId: opts.merchantId != null ? Number(opts.merchantId) : undefined,
  };
  const all = await readAll();
  all.push(item);
  await writeAll(all);
  return item;
}

export async function listPending(merchantId?: number | null): Promise<MerchantOfflineItem[]> {
  const claimed = await claimLegacy(await readAll(), merchantId);
  return scoped(claimed, merchantId);
}

export async function remove(id: string): Promise<void> {
  if (idbAvailable()) {
    try {
      await idbRemove(id);
    } catch {
      /* still drop from localStorage / merged store */
    }
  }
  const next = (await readAll()).filter((x) => x.id !== id);
  await writeAll(next);
}

type ApiLike = {
  post: (url: string, body?: unknown, config?: { headers?: Record<string, string> }) => Promise<unknown>;
};

export function newMerchantIdempotencyKey(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through */
  }
  return `mc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function lockOwner() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function acquireStorageLock(): string | null {
  try {
    const raw = localStorage.getItem(LOCK_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { owner?: string; until?: number };
      if (parsed?.until && parsed.until > Date.now()) return null;
    }
    const owner = lockOwner();
    localStorage.setItem(LOCK_KEY, JSON.stringify({ owner, until: Date.now() + LOCK_TTL_MS }));
    const check = JSON.parse(localStorage.getItem(LOCK_KEY) || '{}') as { owner?: string };
    return check.owner === owner ? owner : null;
  } catch {
    return lockOwner();
  }
}

function releaseStorageLock(owner: string) {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCK_KEY) || '{}') as { owner?: string };
    if (!parsed.owner || parsed.owner === owner) localStorage.removeItem(LOCK_KEY);
  } catch {
    localStorage.removeItem(LOCK_KEY);
  }
}

async function flushUnlocked(
  api: ApiLike,
  merchantId?: number | null,
  onlyId?: string
): Promise<{ synced: number; failed: number; remaining: number; skipped?: boolean }> {
  const pending = (await listPending(merchantId)).filter((item) => (onlyId ? item.id === onlyId : true));
  let synced = 0;
  let failed = 0;
  for (const item of pending) {
    const url = item.type === 'collect' ? '/merchant/collect' : '/merchant/deposits';
    try {
      const key = item.type === 'collect' ? String(item.payload?.idempotencyKey || item.id || '') : '';
      const body = { ...(item.payload || {}) };
      if (item.type === 'collect' && body.amount == null && item.payload?.collectedAmount != null) {
        body.amount = item.payload.collectedAmount;
      }
      await api.post(url, body, key ? { headers: { 'Idempotency-Key': key } } : undefined);
      await remove(item.id);
      synced += 1;
    } catch {
      failed += 1;
      break;
    }
  }
  const remaining = (await listPending(merchantId)).length;
  return { synced, failed, remaining };
}

/** POST pending items for this merchant. Concurrent callers share one flush. */
export async function flush(
  api: ApiLike,
  merchantId?: number | null
): Promise<{ synced: number; failed: number; remaining: number; skipped?: boolean }> {
  if (memoryFlushLock) {
    await memoryFlushLock.catch(() => undefined);
    return { synced: 0, failed: 0, remaining: (await listPending(merchantId)).length, skipped: true };
  }
  const owner = acquireStorageLock();
  if (!owner) {
    return { synced: 0, failed: 0, remaining: (await listPending(merchantId)).length, skipped: true };
  }
  const run = flushUnlocked(api, merchantId);
  memoryFlushLock = run;
  try {
    return await run;
  } finally {
    memoryFlushLock = null;
    releaseStorageLock(owner);
  }
}

export async function retryItem(
  api: ApiLike,
  id: string,
  merchantId?: number | null
): Promise<{ synced: number; failed: number; remaining: number; skipped?: boolean }> {
  if (memoryFlushLock) {
    await memoryFlushLock.catch(() => undefined);
  }
  const owner = acquireStorageLock();
  if (!owner) {
    return { synced: 0, failed: 0, remaining: (await listPending(merchantId)).length, skipped: true };
  }
  const run = flushUnlocked(api, merchantId, id);
  memoryFlushLock = run;
  try {
    return await run;
  } finally {
    memoryFlushLock = null;
    releaseStorageLock(owner);
  }
}

/** True when the error looks like a network / offline failure (not a 4xx business error). */
export function isNetworkFailure(err: any): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!err?.response) return true;
  return false;
}

/** Test helper: wipe queue + lock without touching other storage. */
export async function resetMerchantOfflineQueueForTests() {
  memoryFlushLock = null;
  try {
    localStorage.removeItem(LS_KEY);
    localStorage.removeItem(LOCK_KEY);
  } catch {
    /* ignore */
  }
  if (idbAvailable()) {
    try {
      await idbReplaceAll([]);
    } catch {
      /* ignore */
    }
  }
}
