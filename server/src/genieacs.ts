import { db } from './db.js';
import {
  acsDataModel,
  acsNeedsOpticalRefresh,
  acsOpticalRefreshObjects,
  acsRefreshObjectNames,
  acsTelemetryRefreshObjects,
  extractAcsTelemetry,
  normalizeRefreshObjectName,
  paramsLookSparse,
} from './acsTelemetry.js';

export {
  acsDataModel,
  acsNeedsOpticalRefresh,
  acsOpticalRefreshObjects,
  acsRefreshObjectNames,
  acsTelemetryRefreshObjects,
  dataModelLabel,
  extractAcsTelemetry,
  formatAcsUptime,
  lightweightAcsRefreshObjects,
  normalizeRefreshObjectName,
  opticalRawToDbm,
  opticalVendor,
  paramsLookSparse,
} from './acsTelemetry.js';
export type {
  AcsLanHost,
  AcsOptical,
  AcsTelemetry,
  AcsWanLink,
  AcsWifiRadio,
  OpticalUnit,
} from './acsTelemetry.js';

export type AcsSettings = {
  acs_enabled: number;
  acs_nbi_url: string | null;
  acs_ui_url: string | null;
  acs_username: string | null;
  acs_password: string | null;
  acs_autolink_enabled: number | null;
  acs_autolink_interval_min: number | null;
  acs_provision_tags: number | null;
  acs_provision_on_install: number | null;
  acs_cwmp_url: string | null;
  acs_telemetry_refresh_enabled: number | null;
  acs_telemetry_refresh_hours: number | null;
};

export type FlatParam = {
  path: string;
  value: string;
  type?: string;
  timestamp?: number;
};

function columnExists(table: string, col: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return cols.some((c) => c.name === col);
}

export function initGenieacs() {
  for (const [col, type] of [
    ['acs_enabled', 'INTEGER DEFAULT 0'],
    ['acs_nbi_url', "TEXT DEFAULT 'http://127.0.0.1:7557'"],
    ['acs_ui_url', 'TEXT'],
    ['acs_username', 'TEXT'],
    ['acs_password', 'TEXT'],
    ['acs_autolink_enabled', 'INTEGER DEFAULT 1'],
    ['acs_autolink_interval_min', 'INTEGER DEFAULT 15'],
    ['acs_provision_tags', 'INTEGER DEFAULT 1'],
    ['acs_provision_on_install', 'INTEGER DEFAULT 1'],
    ['acs_cwmp_url', 'TEXT'],
    ['acs_telemetry_refresh_enabled', 'INTEGER DEFAULT 0'],
    ['acs_telemetry_refresh_hours', 'INTEGER DEFAULT 12'],
  ] as [string, string][]) {
    if (!columnExists('app_settings', col)) db.exec(`ALTER TABLE app_settings ADD COLUMN ${col} ${type}`);
  }
  if (!columnExists('pppoe_users', 'acs_device_id')) {
    db.exec('ALTER TABLE pppoe_users ADD COLUMN acs_device_id TEXT');
  }
  if (!columnExists('pppoe_users', 'cpe_mac')) {
    db.exec('ALTER TABLE pppoe_users ADD COLUMN cpe_mac TEXT');
  }
  if (db.prepare('SELECT id FROM app_settings WHERE id = 1').get() == null) {
    db.prepare('INSERT INTO app_settings (id) VALUES (1)').run();
  }
}

function getSettingsRow(): AcsSettings {
  initGenieacs();
  return db
    .prepare(
      `SELECT acs_enabled, acs_nbi_url, acs_ui_url, acs_username, acs_password,
              acs_autolink_enabled, acs_autolink_interval_min, acs_provision_tags,
              acs_provision_on_install, acs_cwmp_url,
              acs_telemetry_refresh_enabled, acs_telemetry_refresh_hours
       FROM app_settings WHERE id = 1`
    )
    .get() as AcsSettings;
}

export function publicAcsConfig() {
  const s = getSettingsRow();
  return {
    enabled: !!s.acs_enabled,
    nbiUrl: s.acs_nbi_url || 'http://127.0.0.1:7557',
    uiUrl: s.acs_ui_url || '',
    username: s.acs_username || '',
    passwordSet: !!s.acs_password,
    autolinkEnabled: s.acs_autolink_enabled == null ? true : !!s.acs_autolink_enabled,
    autolinkIntervalMin: Number(s.acs_autolink_interval_min) || 15,
    provisionTags: s.acs_provision_tags == null ? true : !!s.acs_provision_tags,
    provisionOnInstall: s.acs_provision_on_install == null ? true : !!s.acs_provision_on_install,
    cwmpUrl: s.acs_cwmp_url || '',
    telemetryRefreshEnabled: !!s.acs_telemetry_refresh_enabled,
    telemetryRefreshHours: clampTelemetryRefreshHours(s.acs_telemetry_refresh_hours),
  };
}

/** Hours between GenieACS telemetry re-reads. Default 12, clamped to 1–168. */
export function clampTelemetryRefreshHours(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 12;
  return Math.max(1, Math.min(168, Math.round(n)));
}

export function saveAcsConfig(body: Record<string, unknown>) {
  const cur = getSettingsRow();
  const enabled = body.enabled != null ? (body.enabled ? 1 : 0) : cur.acs_enabled;
  const nbiUrl =
    body.nbiUrl != null ? String(body.nbiUrl || '').trim() || null : cur.acs_nbi_url;
  const uiUrl = body.uiUrl != null ? String(body.uiUrl || '').trim() || null : cur.acs_ui_url;
  const username =
    body.username != null ? String(body.username || '').trim() || null : cur.acs_username;
  let password = cur.acs_password;
  if (body.password != null && String(body.password).trim() !== '') {
    password = String(body.password);
  }
  const autolinkEnabled =
    body.autolinkEnabled != null ? (body.autolinkEnabled ? 1 : 0) : cur.acs_autolink_enabled ?? 1;
  const autolinkIntervalMin =
    body.autolinkIntervalMin != null
      ? Math.max(5, Math.min(240, Number(body.autolinkIntervalMin) || 15))
      : cur.acs_autolink_interval_min ?? 15;
  const provisionTags =
    body.provisionTags != null ? (body.provisionTags ? 1 : 0) : cur.acs_provision_tags ?? 1;
  const provisionOnInstall =
    body.provisionOnInstall != null
      ? body.provisionOnInstall
        ? 1
        : 0
      : cur.acs_provision_on_install ?? 1;
  const cwmpUrl =
    body.cwmpUrl != null ? String(body.cwmpUrl || '').trim() || null : cur.acs_cwmp_url;
  const telemetryRefreshEnabled =
    body.telemetryRefreshEnabled != null
      ? body.telemetryRefreshEnabled
        ? 1
        : 0
      : cur.acs_telemetry_refresh_enabled ?? 0;
  const telemetryRefreshHours =
    body.telemetryRefreshHours != null
      ? clampTelemetryRefreshHours(body.telemetryRefreshHours)
      : clampTelemetryRefreshHours(cur.acs_telemetry_refresh_hours);

  db.prepare(
    `UPDATE app_settings SET
       acs_enabled = @acs_enabled,
       acs_nbi_url = @acs_nbi_url,
       acs_ui_url = @acs_ui_url,
       acs_username = @acs_username,
       acs_password = @acs_password,
       acs_autolink_enabled = @acs_autolink_enabled,
       acs_autolink_interval_min = @acs_autolink_interval_min,
       acs_provision_tags = @acs_provision_tags,
       acs_provision_on_install = @acs_provision_on_install,
       acs_cwmp_url = @acs_cwmp_url,
       acs_telemetry_refresh_enabled = @acs_telemetry_refresh_enabled,
       acs_telemetry_refresh_hours = @acs_telemetry_refresh_hours
     WHERE id = 1`
  ).run({
    acs_enabled: enabled,
    acs_nbi_url: nbiUrl,
    acs_ui_url: uiUrl,
    acs_username: username,
    acs_password: password,
    acs_autolink_enabled: autolinkEnabled,
    acs_autolink_interval_min: autolinkIntervalMin,
    acs_provision_tags: provisionTags,
    acs_provision_on_install: provisionOnInstall,
    acs_cwmp_url: cwmpUrl,
    acs_telemetry_refresh_enabled: telemetryRefreshEnabled,
    acs_telemetry_refresh_hours: telemetryRefreshHours,
  });
  restartAcsScheduler();
  return publicAcsConfig();
}

function resolveNbiBase(): string {
  const s = getSettingsRow();
  if (!s.acs_enabled) throw new Error('acs-disabled');
  const base = String(s.acs_nbi_url || '').replace(/\/+$/, '');
  if (!base) throw new Error('acs-nbi-url-missing');
  return base;
}

function authHeaders(): Record<string, string> {
  const s = getSettingsRow();
  const h: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'MT-Billing-ACS',
  };
  if (s.acs_username && s.acs_password) {
    const token = Buffer.from(`${s.acs_username}:${s.acs_password}`).toString('base64');
    h.Authorization = `Basic ${token}`;
  }
  return h;
}

export async function acsRequest(
  method: string,
  path: string,
  body?: unknown,
  query?: Record<string, string>,
  opts?: { contentType?: string }
): Promise<{ ok: true; data: unknown; status: number } | { ok: false; status: number; error: string }> {
  const base = resolveNbiBase();
  const qs = query ? `?${new URLSearchParams(query).toString()}` : '';
  const url = `${base}${path.startsWith('/') ? path : `/${path}`}${qs}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  // GenieACS v1.2 stores a provision as the raw request body. JSON-encoding
  // that script would save a quoted string and the preset would not run.
  const rawBody = typeof body === 'string' ? body : body != null ? JSON.stringify(body) : undefined;
  const contentType =
    opts?.contentType || (typeof body === 'string' ? 'text/plain; charset=utf-8' : body != null ? 'application/json' : '');
  try {
    const res = await fetch(url, {
      method,
      headers: {
        ...authHeaders(),
        ...(contentType ? { 'Content-Type': contentType } : {}),
      },
      body: rawBody,
      signal: controller.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!res.ok) {
      const msg =
        typeof data === 'object' && data && 'message' in (data as object)
          ? String((data as { message: string }).message)
          : typeof data === 'string'
            ? data.slice(0, 500)
            : `HTTP ${res.status}`;
      return { ok: false, status: res.status, error: msg };
    }
    return { ok: true, data, status: res.status };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/abort/i.test(msg)) return { ok: false, status: 0, error: 'ACS request timed out' };
    return { ok: false, status: 0, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

export async function testAcsConnection(): Promise<{ ok: boolean; message: string; deviceCount?: number }> {
  const cfg = publicAcsConfig();
  if (!cfg.enabled) return { ok: false, message: 'Enable TR-069 / GenieACS in settings first.' };
  const r = await acsRequest('GET', '/devices/', undefined, { limit: '1' });
  if (!r.ok) {
    return {
      ok: false,
      message: `Cannot reach GenieACS NBI at ${cfg.nbiUrl}: ${r.error}`,
    };
  }
  const list = await acsRequest('GET', '/devices/', undefined, { limit: '500' });
  const count = list.ok && Array.isArray(list.data) ? list.data.length : undefined;
  return {
    ok: true,
    message: `Connected to GenieACS NBI (${cfg.nbiUrl}).`,
    deviceCount: count,
  };
}

const ACS_DOC_CACHE_MS = 10 * 60 * 1000;
/** Cap the cache: 3 key variants per device, full GenieACS documents each. */
const ACS_DOC_CACHE_MAX = 4_000;
const acsDocCache = new Map<string, { doc: unknown; at: number }>();

/** Drop expired entries, then oldest-first until back under the cap. */
function pruneAcsDocCache(): void {
  const now = Date.now();
  for (const [key, hit] of acsDocCache) {
    if (now - hit.at >= ACS_DOC_CACHE_MS) acsDocCache.delete(key);
  }
  if (acsDocCache.size <= ACS_DOC_CACHE_MAX) return;
  // Map iterates in insertion order, so this evicts the least recently stored.
  for (const key of acsDocCache.keys()) {
    if (acsDocCache.size <= ACS_DOC_CACHE_MAX) break;
    acsDocCache.delete(key);
  }
}

/** Keep full GenieACS documents from a successful device list so detail is instant. */
export function rememberAcsDeviceDocs(devices: unknown[]): void {
  const now = Date.now();
  for (const doc of devices) {
    if (!doc || typeof doc !== 'object') continue;
    const id = String((doc as { _id?: string })._id || '').trim();
    if (!id) continue;
    for (const key of acsDeviceIdLookupVariants(id)) {
      acsDocCache.delete(key);
      acsDocCache.set(key, { doc, at: now });
    }
  }
  pruneAcsDocCache();
}

/**
 * Forget a device's cached document so the next read goes back to GenieACS.
 * Refresh, fetch-all, and set-parameter all clear this. A Wi-Fi push used to
 * be the only writer, so Refresh could keep serving a 10-minute-old tree.
 */
export function forgetAcsDeviceDoc(deviceId: string): void {
  for (const key of acsDeviceIdLookupVariants(deviceId)) acsDocCache.delete(key);
}

function cachedAcsDeviceDoc(deviceId: string): unknown | null {
  const now = Date.now();
  for (const key of acsDeviceIdLookupVariants(deviceId)) {
    const hit = acsDocCache.get(key);
    if (hit && now - hit.at < ACS_DOC_CACHE_MS) return hit.doc;
  }
  return null;
}

/** Cache-only ACS document. Never talks to GenieACS — list endpoints use this. */
export function peekCachedAcsDeviceDoc(deviceId: string): unknown | null {
  return cachedAcsDeviceDoc(deviceId);
}

export async function listAcsDevices(opts?: { query?: string; limit?: number }) {
  const q: Record<string, string> = { limit: String(opts?.limit ?? 200) };
  if (opts?.query?.trim()) q.query = opts.query.trim();
  const r = await acsRequest('GET', '/devices/', undefined, q);
  if (!r.ok) throw new Error(r.error);
  const rows = Array.isArray(r.data) ? r.data : [];
  rememberAcsDeviceDocs(rows);
  return rows;
}

/** GenieACS NBI device id encoding (path segment). */
export function encodeAcsDeviceId(deviceId: string): string {
  return encodeURIComponent(deviceId);
}

/**
 * Huawei TR-069 serials in GenieACS often use `%2D` only between model and revision
 * (e.g. `00259E-HG8145X6%2D10-48575443075EF0B2`), not every hyphen.
 */
export function huaweiEncodedAcsDeviceId(deviceId: string): string | null {
  const norm = normalizeAcsDeviceId(deviceId);
  const m = norm.match(/^([0-9A-Fa-f]{6})-([A-Za-z0-9]+)-(\d+)-(.+)$/);
  if (!m) return null;
  const [, oui, model, revision, serial] = m;
  return `${oui}-${model}%2D${revision}-${serial}`;
}

/** Decode percent-sequences in device IDs (e.g. HG8145X6%2D10 → HG8145X6-10). */
export function normalizeAcsDeviceId(deviceId: string): string {
  let s = String(deviceId ?? '').trim();
  if (!s) return s;
  for (let i = 0; i < 4; i++) {
    if (!/%[0-9A-Fa-f]{2}/.test(s)) break;
    try {
      const decoded = decodeURIComponent(s);
      if (decoded === s) break;
      s = decoded;
    } catch {
      break;
    }
  }
  return s;
}

/** Distinct _id strings to try against GenieACS NBI (encoded vs decoded Huawei IDs). */
export function acsDeviceIdLookupVariants(deviceId: string): string[] {
  const raw = String(deviceId ?? '').trim();
  if (!raw) return [];
  const norm = normalizeAcsDeviceId(raw);
  const out = new Set<string>([raw, norm]);
  const huawei = huaweiEncodedAcsDeviceId(norm);
  if (huawei) out.add(huawei);
  return [...out].filter(Boolean);
}

/**
 * The single form a device id is stored in on `pppoe_users.acs_device_id`.
 * Manual linking and autolink must agree, or equality checks against the
 * stored value silently miss Huawei ids (`HG8145X6%2D10` vs `HG8145X6-10`).
 */
export function canonicalAcsDeviceId(deviceId: string): string {
  const raw = String(deviceId ?? '').trim();
  return normalizeAcsDeviceId(raw) || raw;
}

export function acsDeviceIdsEquivalent(a: string, b: string): boolean {
  const va = acsDeviceIdLookupVariants(a);
  const vb = acsDeviceIdLookupVariants(b);
  return va.some((x) => vb.includes(x));
}

const ACS_DETAIL_PROJECTION = [
  '_id',
  '_lastInform',
  '_deviceId',
  '_tags',
  'InternetGatewayDevice.DeviceInfo.',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.',
  'InternetGatewayDevice.LANDevice.1.Hosts.',
  'InternetGatewayDevice.WANDevice.',
  'Device.DeviceInfo.',
  'Device.WiFi.',
  'Device.Optical.',
  'Device.PPP.',
  'Device.IP.',
  'Device.Hosts.',
].join(',');

function pickDeviceFromList(data: unknown, variants: string[]): unknown | null {
  if (!Array.isArray(data) || !data.length) return null;
  for (const d of data) {
    if (!d || typeof d !== 'object') continue;
    const id = String((d as { _id?: string })._id || '');
    if (variants.some((v) => acsDeviceIdsEquivalent(id, v))) return d;
  }
  return data.length === 1 ? data[0] : null;
}

function pathEncodingsForAcsDeviceId(idVariant: string): string[] {
  const out = new Set<string>();
  out.add(encodeAcsDeviceId(idVariant));
  const norm = normalizeAcsDeviceId(idVariant);
  if (norm !== idVariant) out.add(encodeAcsDeviceId(norm));
  const huawei = huaweiEncodedAcsDeviceId(idVariant);
  if (huawei) out.add(encodeAcsDeviceId(huawei));
  return [...out];
}

async function fetchAcsDeviceDocumentAttempt(
  idVariant: string,
  variants: string[],
  useProjection: boolean
): Promise<unknown | null> {
  const query = JSON.stringify({ _id: idVariant });
  const listQuery: Record<string, string> = { query, limit: '1' };
  if (useProjection) listQuery.projection = ACS_DETAIL_PROJECTION;

  const byQuery = await acsRequest('GET', '/devices/', undefined, listQuery);
  if (byQuery.ok) {
    const doc = pickDeviceFromList(byQuery.data, variants);
    if (doc) return doc;
  }

  const pathQuery = useProjection ? { projection: ACS_DETAIL_PROJECTION } : undefined;
  for (const enc of pathEncodingsForAcsDeviceId(idVariant)) {
    const byPath = await acsRequest('GET', `/devices/${enc}`, undefined, pathQuery);
    if (byPath.ok && byPath.data != null && !Array.isArray(byPath.data)) return byPath.data;
    if (byPath.ok && Array.isArray(byPath.data) && byPath.data.length) {
      const doc = pickDeviceFromList(byPath.data, variants);
      if (doc) return doc;
    }
  }
  return null;
}

async function fetchAcsDeviceDocument(idVariant: string, variants: string[]): Promise<unknown | null> {
  const projected = await fetchAcsDeviceDocumentAttempt(idVariant, variants, true);
  // A projection that only caught the inform leaves hides WAN instance 2,
  // 5 GHz WLAN, optical, and hosts. Pull the full document in that case.
  if (projected && !acsDocumentIsSparse(projected)) return projected;
  const full = await fetchAcsDeviceDocumentAttempt(idVariant, variants, false);
  return full ?? projected;
}

/** Resolve canonical `_id` from a lightweight device list (projection `_id` only). */
async function findAcsCanonicalIdInList(variants: string[]): Promise<string | null> {
  const r = await acsRequest('GET', '/devices/', undefined, { limit: '500', projection: '_id' });
  if (!r.ok || !Array.isArray(r.data)) return null;
  for (const d of r.data) {
    if (!d || typeof d !== 'object') continue;
    const id = String((d as { _id?: string })._id || '');
    if (variants.some((v) => acsDeviceIdsEquivalent(id, v))) return id;
  }
  return null;
}

async function fetchAcsDeviceByOrQuery(variants: string[]): Promise<unknown | null> {
  if (!variants.length) return null;
  const orQuery = JSON.stringify({ $or: variants.map((_id) => ({ _id })) });
  for (const useProjection of [true, false]) {
    const q: Record<string, string> = { query: orQuery, limit: String(Math.max(10, variants.length)) };
    if (useProjection) q.projection = ACS_DETAIL_PROJECTION;
    const r = await acsRequest('GET', '/devices/', undefined, q);
    if (r.ok) {
      const doc = pickDeviceFromList(r.data, variants);
      if (doc) return doc;
    }
  }
  return null;
}

export async function getAcsDevice(deviceId: string, opts?: { fresh?: boolean }) {
  const variants = acsDeviceIdLookupVariants(deviceId);
  if (!variants.length) throw new Error('device-id-required');

  if (opts?.fresh) forgetAcsDeviceDoc(deviceId);
  else {
    const cached = cachedAcsDeviceDoc(deviceId);
    if (cached) return cached;
  }

  // The device list already succeeds in the UI. Reuse that same NBI call
  // instead of many per-id queries that time out on large Huawei documents.
  await listAcsDevices({ limit: 300 });
  const fromList = cachedAcsDeviceDoc(deviceId);
  if (fromList) return fromList;

  const byOr = await fetchAcsDeviceByOrQuery(variants);
  if (byOr) {
    rememberAcsDeviceDocs([byOr]);
    return byOr;
  }

  let lastError = 'Device not found in GenieACS';
  for (const variant of variants) {
    try {
      const doc = await fetchAcsDeviceDocument(variant, variants);
      if (doc) {
        rememberAcsDeviceDocs([doc]);
        return doc;
      }
    } catch (e: unknown) {
      lastError = e instanceof Error ? e.message : String(e);
    }
  }
  throw new Error(lastError);
}

/** Canonical `_id` from GenieACS for tasks/tags (falls back to normalized input). */
export async function resolveAcsDeviceCanonicalId(deviceId: string): Promise<string> {
  try {
    const doc = (await getAcsDevice(deviceId)) as { _id?: string };
    const fromDoc = doc._id != null ? String(doc._id).trim() : '';
    if (fromDoc) return fromDoc;
  } catch {
    /* use normalized input */
  }
  return normalizeAcsDeviceId(deviceId) || String(deviceId).trim();
}

/**
 * Last line of defense before the NBI. GenieACS v1.2 rejects a refreshObject
 * objectName that ends with "."; every other task body is posted unchanged.
 */
export function acsTaskForNbi(task: Record<string, unknown>): Record<string, unknown> {
  if (task.name !== 'refreshObject' || typeof task.objectName !== 'string') return task;
  const objectName = normalizeRefreshObjectName(task.objectName);
  if (objectName === task.objectName) return task;
  return { ...task, objectName };
}

export async function postAcsTask(deviceId: string, task: Record<string, unknown>, connectionRequest = true) {
  const canonical = await resolveAcsDeviceCanonicalId(deviceId);
  const variants = acsDeviceIdLookupVariants(canonical);
  const q = connectionRequest ? { connection_request: 'true' } : undefined;
  const body = acsTaskForNbi(task);
  let lastError = 'ACS task failed';
  for (const raw of variants) {
    const id = encodeAcsDeviceId(raw);
    const r = await acsRequest('POST', `/devices/${id}/tasks`, body, q);
    if (r.ok) return r.data;
    lastError = r.error;
  }
  throw new Error(lastError);
}

export type AcsFaultView = {
  id: string;
  device: string;
  channel: string | null;
  code: string | null;
  message: string | null;
  detail: string | null;
  timestamp: string | null;
};

export function isScriptErrorFault(fault: { code?: string | null }): boolean {
  return String(fault.code ?? '').trim().toLowerCase() === 'script.error';
}

/** A refreshObject still carrying the trailing dot GenieACS v1.2 will reject. */
export function isTrailingDotRefreshTask(task: { name?: unknown; objectName?: unknown }): boolean {
  if (String(task.name ?? '') !== 'refreshObject') return false;
  return String(task.objectName ?? '').trim().endsWith('.');
}

function formatFaultDetail(detail: unknown): string | null {
  if (detail == null || detail === '') return null;
  if (typeof detail === 'string') {
    const text = detail.trim();
    return text || null;
  }
  if (typeof detail !== 'object') return String(detail);
  const d = detail as Record<string, unknown>;
  const name = d.name != null ? String(d.name).trim() : '';
  const message = d.message != null ? String(d.message).trim() : '';
  if (name && message) return `name: ${name} message: ${message}`;
  if (message) return message;
  if (name) return `name: ${name}`;
  const faultString = d.faultString != null ? String(d.faultString).trim() : '';
  return faultString || null;
}

function asFaultView(row: unknown): AcsFaultView | null {
  if (!row || typeof row !== 'object') return null;
  const o = row as Record<string, unknown>;
  const id = o._id != null ? String(o._id).trim() : '';
  if (!id) return null;
  const timestamp = o.timestamp == null || o.timestamp === '' ? null : String(o.timestamp);
  return {
    id,
    device: o.device != null ? String(o.device) : '',
    channel: o.channel != null && String(o.channel).trim() !== '' ? String(o.channel) : null,
    code: o.code != null && String(o.code).trim() !== '' ? String(o.code) : null,
    message: o.message != null && String(o.message).trim() !== '' ? String(o.message) : null,
    detail: formatFaultDetail(o.detail),
    timestamp,
  };
}

function taskIdFromFaultChannel(channel: string | null): string | null {
  if (!channel || !channel.startsWith('task_')) return null;
  const id = channel.slice('task_'.length).trim();
  return id || null;
}

async function acsIdVariants(deviceId: string): Promise<string[]> {
  const canonical = await resolveAcsDeviceCanonicalId(deviceId);
  const variants = acsDeviceIdLookupVariants(canonical || deviceId);
  return variants.length ? variants : [String(deviceId).trim()].filter(Boolean);
}

function rowBelongsToDevice(
  deviceField: unknown,
  idField: unknown,
  variants: string[],
  kind: 'fault' | 'task'
): boolean {
  const device = deviceField != null ? String(deviceField) : '';
  if (device && variants.some((v) => acsDeviceIdsEquivalent(device, v))) return true;
  if (kind !== 'fault') return false;
  const id = idField != null ? String(idField) : '';
  const prefix = id.split(':')[0] || '';
  return !!prefix && variants.some((v) => acsDeviceIdsEquivalent(prefix, v));
}

/** null when the NBI does not support the collection or the call fails. */
async function fetchAcsCollection(collection: 'faults' | 'tasks', deviceId: string): Promise<unknown[] | null> {
  try {
    const variants = await acsIdVariants(deviceId);
    if (!variants.length) return [];
    const query = JSON.stringify({ $or: variants.map((device) => ({ device })) });
    const r = await acsRequest('GET', `/${collection}/`, undefined, { query });
    if (!r.ok) return null;
    const rows = Array.isArray(r.data) ? r.data : [];
    return rows.filter((row) => {
      if (!row || typeof row !== 'object') return false;
      const o = row as Record<string, unknown>;
      return rowBelongsToDevice(o.device, o._id, variants, collection === 'faults' ? 'fault' : 'task');
    });
  } catch {
    return null;
  }
}

async function deleteAcsResource(collection: 'faults' | 'tasks', id: string): Promise<boolean> {
  try {
    const r = await acsRequest('DELETE', `/${collection}/${encodeURIComponent(id)}`);
    return r.ok || r.status === 404;
  } catch {
    return false;
  }
}

export async function listAcsDeviceFaults(deviceId: string): Promise<AcsFaultView[]> {
  const rows = await fetchAcsCollection('faults', deviceId);
  if (!rows) return [];
  const out: AcsFaultView[] = [];
  for (const row of rows) {
    const fault = asFaultView(row);
    if (fault) out.push(fault);
  }
  return out;
}

/**
 * Drop faults that block the next CWMP session.
 * Refresh passes onlyBlocking so a provision fault (cwmp.9005 on another
 * channel) is left alone. The CPE page clears every fault for the device.
 * A GenieACS that has no /faults or /tasks endpoint returns no deletions
 * when onlyBlocking is set, and throws when the admin asked to clear.
 */
export async function clearAcsDeviceFaults(
  deviceId: string,
  opts?: { onlyBlocking?: boolean }
): Promise<{ deletedFaults: number; deletedTasks: number; faults: AcsFaultView[] }> {
  const onlyBlocking = opts?.onlyBlocking === true;
  const [faultRows, taskRows] = await Promise.all([
    fetchAcsCollection('faults', deviceId),
    fetchAcsCollection('tasks', deviceId),
  ]);
  if (faultRows == null && taskRows == null) {
    if (onlyBlocking) return { deletedFaults: 0, deletedTasks: 0, faults: [] };
    throw new Error('GenieACS faults could not be read');
  }

  const faults = (faultRows ?? []).map(asFaultView).filter((f): f is AcsFaultView => !!f);
  const tasks = (taskRows ?? []).filter((row): row is Record<string, unknown> => !!row && typeof row === 'object');
  const faultsToDelete = faults.filter((f) => !onlyBlocking || isScriptErrorFault(f));
  const faultIds = new Set(faultsToDelete.map((f) => f.id));
  const taskIdsFromFaults = new Set(
    faultsToDelete.map((f) => taskIdFromFaultChannel(f.channel)).filter((id): id is string => !!id)
  );
  const taskIdsToDelete = new Set<string>();
  for (const task of tasks) {
    const id = task._id != null ? String(task._id).trim() : '';
    if (!id) continue;
    if (taskIdsFromFaults.has(id) || isTrailingDotRefreshTask(task)) taskIdsToDelete.add(id);
  }
  for (const fault of faults) {
    const taskId = taskIdFromFaultChannel(fault.channel);
    if (taskId && taskIdsToDelete.has(taskId)) faultIds.add(fault.id);
  }

  const [faultResults, taskResults] = await Promise.all([
    Promise.all([...faultIds].map((id) => deleteAcsResource('faults', id))),
    Promise.all([...taskIdsToDelete].map((id) => deleteAcsResource('tasks', id))),
  ]);
  const deletedFaults = faultResults.filter(Boolean).length;
  const deletedTasks = taskResults.filter(Boolean).length;
  if (!onlyBlocking && faultIds.size + taskIdsToDelete.size > 0 && deletedFaults + deletedTasks === 0) {
    throw new Error('GenieACS did not accept the fault delete');
  }
  const remaining = onlyBlocking ? faults.filter((f) => !faultIds.has(f.id)) : await listAcsDeviceFaults(deviceId);
  return { deletedFaults, deletedTasks, faults: remaining };
}

async function docForRefresh(deviceId: string): Promise<unknown> {
  const cached = cachedAcsDeviceDoc(deviceId);
  if (cached) return cached;
  try {
    return await getAcsDevice(deviceId);
  } catch {
    return null;
  }
}

/**
 * Queue refreshObject tasks, then wake the CPE once.
 *
 * A connection request on the first task starts the CWMP session before the
 * other objects are queued, so a root walk of InternetGatewayDevice times out
 * on a Huawei ONU before X_GponInterafceConfig is ever asked. Every object is
 * posted first; only the last post sets connection_request. Tasks already in
 * the queue run in that session, and anything still pending rides the next inform.
 *
 * Stuck script.Error faults (the trailing-dot refreshObject failures) and any
 * refreshObject task whose objectName still ends with "." are deleted first.
 * Those tasks are retried at the front of the next session and the new
 * refresh never runs. A GenieACS that does not expose /faults or /tasks is
 * left alone and the refresh is still queued.
 *
 * The cache is dropped after the tasks are accepted so the next read cannot
 * return the pre-refresh snapshot for ten minutes. postAcsTask itself re-reads
 * the device to learn the canonical id, which fills the cache again — forget
 * after the posts, not before.
 */
async function runAcsRefreshTasks(deviceId: string, objectNames: string[]) {
  try {
    await clearAcsDeviceFaults(deviceId, { onlyBlocking: true });
  } catch (e: unknown) {
    console.error('[acs] clear stuck faults', deviceId, e);
  }
  const names: string[] = [];
  const seen = new Set<string>();
  for (const raw of objectNames) {
    const name = normalizeRefreshObjectName(String(raw ?? ''));
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  const tasks: unknown[] = [];
  const errors: string[] = [];
  for (let i = 0; i < names.length; i++) {
    try {
      tasks.push(
        await postAcsTask(deviceId, { name: 'refreshObject', objectName: names[i] }, i === names.length - 1)
      );
    } catch (e: unknown) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  forgetAcsDeviceDoc(deviceId);
  if (!tasks.length) throw new Error(errors[0] || 'refresh failed');
  return { ok: true as const, objectNames: names, tasks, errors };
}

export async function refreshAcsDevice(deviceId: string, objectName?: string) {
  const explicit = normalizeRefreshObjectName(objectName == null ? '' : String(objectName));
  const names = explicit ? [explicit] : acsTelemetryRefreshObjects(await docForRefresh(deviceId));
  return runAcsRefreshTasks(deviceId, names);
}

/**
 * Fetch-all asks for the same telemetry subtrees, then the data-model root.
 * The root is last, so the optical object is already queued when the session
 * starts and is read before a full InternetGatewayDevice walk can time out.
 */
export async function fetchAllAcsParameters(deviceId: string) {
  const doc = await docForRefresh(deviceId);
  return runAcsRefreshTasks(deviceId, [...acsTelemetryRefreshObjects(doc), ...acsRefreshObjectNames(doc)]);
}

const sparseRefreshAt = new Map<string, number>();
const SPARSE_REFRESH_COOLDOWN_MS = 60_000;

/**
 * When GenieACS only stored the inform, ask for WAN, Wi-Fi, optical, and hosts.
 * When a PON CPE already has those but no RX/TX, ask only for the optical
 * objects. Cooldown keeps a page reload from connection-requesting the ONU
 * on every poll.
 */
export async function queueSparseAcsRefresh(deviceId: string, doc: unknown): Promise<boolean> {
  const sparse = acsDocumentIsSparse(doc);
  const opticalGap = !sparse && acsNeedsOpticalRefresh(doc);
  if (!sparse && !opticalGap) return false;
  const key = canonicalAcsDeviceId(deviceId) || String(deviceId);
  const now = Date.now();
  const prev = sparseRefreshAt.get(key) || 0;
  if (now - prev < SPARSE_REFRESH_COOLDOWN_MS) return false;
  sparseRefreshAt.set(key, now);
  const names = sparse ? acsTelemetryRefreshObjects(doc) : acsOpticalRefreshObjects(doc);
  if (!names.length) return false;
  try {
    const result = await runAcsRefreshTasks(deviceId, names);
    return result.tasks.length > 0;
  } catch {
    return false;
  }
}

export async function rebootAcsDevice(deviceId: string) {
  return postAcsTask(deviceId, { name: 'reboot' });
}

export async function getAcsParameterValues(deviceId: string, parameterNames: string[]) {
  return postAcsTask(deviceId, { name: 'getParameterValues', parameterNames });
}

export async function setAcsParameterValues(
  deviceId: string,
  parameterValues: [string, string, string][]
) {
  const out = await postAcsTask(deviceId, { name: 'setParameterValues', parameterValues });
  forgetAcsDeviceDoc(deviceId);
  return out;
}

/** Inform-only trees have a data-model root but no WAN, Wi-Fi, optical, or hosts. */
export function acsDocumentIsSparse(doc: unknown): boolean {
  if (!acsDataModel(doc)) return true;
  return paramsLookSparse(flattenAcsParameters(doc, '', 0, [], 4000));
}

export async function addAcsDeviceTag(deviceId: string, tag: string) {
  const canonical = await resolveAcsDeviceCanonicalId(deviceId);
  const t = encodeURIComponent(tag);
  let lastError = 'ACS tag failed';
  for (const raw of acsDeviceIdLookupVariants(canonical)) {
    const id = encodeAcsDeviceId(raw);
    const r = await acsRequest('POST', `/devices/${id}/tags/${t}`);
    if (r.ok) return r.data;
    lastError = r.error;
  }
  throw new Error(lastError);
}

/** Tags already present on a cached device document, if we have one. */
export function cachedAcsDeviceTags(deviceId: string): Set<string> {
  const doc = cachedAcsDeviceDoc(deviceId) as { _tags?: unknown } | null;
  const raw = doc?._tags;
  const list = Array.isArray(raw)
    ? raw.map(String)
    : typeof raw === 'string'
      ? raw.split(',').map((t) => t.trim())
      : [];
  return new Set(list.filter(Boolean));
}

/**
 * Apply tags that are missing. The autolink scheduler calls this for every
 * linked subscriber on every cycle, so re-POSTing tags the device already
 * carries costs one HTTP round trip per tag per subscriber for nothing —
 * the cached document already tells us which ones are there.
 */
export async function addAcsDeviceTags(deviceId: string, tags: string[]) {
  const present = cachedAcsDeviceTags(deviceId);
  for (const tag of tags) {
    if (present.has(tag)) continue;
    try {
      await addAcsDeviceTag(deviceId, tag);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/exist|duplicate|409/i.test(msg)) throw e;
    }
  }
}

const CWMP_URL_PATHS = [
  'InternetGatewayDevice.ManagementServer.URL',
  'Device.ManagementServer.URL',
];

export async function pushCwmpUrlToDevice(deviceId: string, url: string) {
  if (!url.trim()) return;
  const parameterValues: [string, string, string][] = CWMP_URL_PATHS.map((p) => [p, url.trim(), 'xsd:string']);
  await setAcsParameterValues(deviceId, parameterValues);
}

let acsSchedulerTimer: ReturnType<typeof setInterval> | null = null;

export function restartAcsScheduler() {
  if (acsSchedulerTimer) {
    clearInterval(acsSchedulerTimer);
    acsSchedulerTimer = null;
  }
  startAcsAutolinkScheduler();
  void import('./acsTelemetryRefresh.js')
    .then((m) => m.restartAcsTelemetryTagScheduler())
    .catch((e) => console.error('[acs] telemetry scheduler', e));
}

export function startAcsAutolinkScheduler() {
  const cfg = publicAcsConfig();
  if (!cfg.enabled || !cfg.autolinkEnabled) return;
  const ms = Math.max(5, cfg.autolinkIntervalMin) * 60 * 1000;
  acsSchedulerTimer = setInterval(() => {
    void import('./acsAutolink.js')
      .then((m) => m.runAcsAutolink({ syncTagsOnly: false }))
      .catch((e) => console.error('[acs] autolink scheduler', e));
  }, ms);
  if (typeof acsSchedulerTimer.unref === 'function') acsSchedulerTimer.unref();
  console.info(`[acs] autolink scheduler every ${cfg.autolinkIntervalMin} min`);
}

/** After subscriber create/update or install job — link, tag, optional CWMP push. */
export async function acsAfterSubscriberUpsert(row: Record<string, unknown>, opts?: { install?: boolean }) {
  const cfg = publicAcsConfig();
  if (!cfg.enabled) return;

  const { runAcsAutolink, buildProvisionTags } = await import('./acsAutolink.js');
  const subId = Number(row.id);
  if (!subId) return;

  if (cfg.autolinkEnabled && !row.acs_device_id) {
    try {
      await runAcsAutolink({ subscriberId: subId });
    } catch {
      /* ignore */
    }
  }

  const fresh = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(subId) as Record<string, unknown> | undefined;
  const deviceId = fresh?.acs_device_id ? String(fresh.acs_device_id) : '';
  if (!deviceId) return;

  if (cfg.provisionTags && fresh) {
    try {
      await addAcsDeviceTags(deviceId, buildProvisionTags(fresh as import('./acsAutolink.js').SubscriberLinkRow));
    } catch (e) {
      console.error('[acs] provision tags', e);
    }
  }

  const onInstall = opts?.install && cfg.provisionOnInstall;
  if (onInstall && cfg.cwmpUrl) {
    try {
      await pushCwmpUrlToDevice(deviceId, cfg.cwmpUrl);
    } catch (e) {
      console.error('[acs] CWMP URL push', e);
    }
  }

  if (onInstall) {
    try {
      await refreshAcsDevice(deviceId);
    } catch {
      /* ignore */
    }
  }
}

export async function acsOnInstallComplete(pppoeUserId: number) {
  const row = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(pppoeUserId);
  if (!row) return;
  await acsAfterSubscriberUpsert(row as Record<string, unknown>, { install: true });
}

const FLATTEN_MAX_DEPTH = 64;
const FLATTEN_MAX_PARAMS = 12_000;

/** Walk GenieACS device document and collect TR-069 parameter paths. */
export function flattenAcsParameters(
  root: unknown,
  prefix = '',
  depth = 0,
  out: FlatParam[] = [],
  max = FLATTEN_MAX_PARAMS
): FlatParam[] {
  if (depth > FLATTEN_MAX_DEPTH || out.length >= max) return out;
  if (root == null || typeof root !== 'object') return out;
  const obj = root as Record<string, unknown>;
  for (const [key, val] of Object.entries(obj)) {
    if (key.startsWith('_')) continue;
    if (out.length >= max) break;
    const path = prefix ? `${prefix}${key}` : key;
    if (val != null && typeof val === 'object' && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>;
      if ('_value' in rec) {
        out.push({
          path,
          value: rec._value == null ? '' : String(rec._value),
          type: rec._type != null ? String(rec._type) : undefined,
          timestamp: typeof rec._timestamp === 'number' ? rec._timestamp : undefined,
        });
      } else {
        flattenAcsParameters(val, `${path}.`, depth + 1, out, max);
      }
    }
  }
  return out;
}

function childByName(node: Record<string, unknown>, part: string): { key: string; value: unknown } | undefined {
  if (Object.prototype.hasOwnProperty.call(node, part)) return { key: part, value: node[part] };
  const want = part.toLowerCase();
  for (const key of Object.keys(node)) {
    if (key.toLowerCase() === want) return { key, value: node[key] };
  }
  return undefined;
}

/**
 * Read one TR-069 path from a GenieACS document (nested objects, not a flat map).
 * Exact key first, then a case-insensitive match so X_GPonInterafceConfig still
 * finds Huawei's X_GponInterafceConfig.
 */
export function readAcsParam(root: unknown, dotted: string): FlatParam | undefined {
  const parts = dotted.split('.').filter(Boolean);
  let cur: unknown = root;
  const resolved: string[] = [];
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    const next = childByName(cur as Record<string, unknown>, part);
    if (!next) return undefined;
    resolved.push(next.key);
    cur = next.value;
  }
  if (cur == null || typeof cur !== 'object' || !('_value' in (cur as object))) return undefined;
  const rec = cur as Record<string, unknown>;
  return {
    path: resolved.join('.'),
    value: rec._value == null ? '' : String(rec._value),
    type: rec._type != null ? String(rec._type) : undefined,
    timestamp: typeof rec._timestamp === 'number' ? rec._timestamp : undefined,
  };
}

export const ACS_PARAMETER_PRESETS: {
  id: string;
  label: string;
  paths: string[];
  writable?: boolean;
  /** Password nodes are usually blank: the CPE accepts a write and hides the value. */
  writeOnly?: boolean;
}[] = [
  {
    id: 'wifi-ssid-igd',
    label: 'Wi‑Fi SSID 2.4 GHz (TR-098)',
    paths: ['InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID'],
    writable: true,
  },
  {
    id: 'wifi-pass-igd',
    label: 'Wi‑Fi password 2.4 GHz (TR-098)',
    paths: [
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.KeyPassphrase',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.KeyPassphrase',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.PreSharedKey',
    ],
    writable: true,
    writeOnly: true,
  },
  {
    id: 'wifi-ssid-igd-5',
    label: 'Wi‑Fi SSID 5 GHz (TR-098)',
    paths: [
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.SSID',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.SSID',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.3.SSID',
    ],
    writable: true,
  },
  {
    id: 'wifi-pass-igd-5',
    label: 'Wi‑Fi password 5 GHz (TR-098)',
    paths: [
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.PreSharedKey.1.KeyPassphrase',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.KeyPassphrase',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.PreSharedKey.1.PreSharedKey',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.PreSharedKey.1.KeyPassphrase',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.KeyPassphrase',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.PreSharedKey.1.PreSharedKey',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.3.PreSharedKey.1.KeyPassphrase',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.3.KeyPassphrase',
    ],
    writable: true,
    writeOnly: true,
  },
  {
    id: 'wifi-ssid-tr181',
    label: 'Wi‑Fi SSID (TR-181)',
    paths: ['Device.WiFi.SSID.1.SSID', 'Device.WiFi.SSID.2.SSID'],
    writable: true,
  },
  {
    id: 'wifi-pass-tr181',
    label: 'Wi‑Fi password (TR-181)',
    paths: [
      'Device.WiFi.AccessPoint.1.Security.KeyPassphrase',
      'Device.WiFi.AccessPoint.2.Security.KeyPassphrase',
    ],
    writable: true,
    writeOnly: true,
  },
  {
    id: 'manufacturer',
    label: 'Manufacturer',
    paths: ['InternetGatewayDevice.DeviceInfo.Manufacturer', 'Device.DeviceInfo.Manufacturer'],
  },
  {
    id: 'serial',
    label: 'Serial number',
    paths: [
      'InternetGatewayDevice.DeviceInfo.SerialNumber',
      'Device.DeviceInfo.SerialNumber',
    ],
  },
  {
    id: 'model',
    label: 'Model',
    paths: ['InternetGatewayDevice.DeviceInfo.ModelName', 'Device.DeviceInfo.ModelName'],
  },
  {
    id: 'software',
    label: 'Firmware / software version',
    paths: [
      'InternetGatewayDevice.DeviceInfo.SoftwareVersion',
      'Device.DeviceInfo.SoftwareVersion',
    ],
  },
  {
    id: 'hardware',
    label: 'Hardware version',
    paths: [
      'InternetGatewayDevice.DeviceInfo.HardwareVersion',
      'Device.DeviceInfo.HardwareVersion',
    ],
  },
  {
    id: 'uptime',
    label: 'Uptime',
    paths: ['InternetGatewayDevice.DeviceInfo.UpTime', 'Device.DeviceInfo.UpTime'],
  },
  {
    id: 'wan-ip',
    label: 'WAN IP',
    paths: [
      'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.ExternalIPAddress',
      'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.ExternalIPAddress',
      'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANIPConnection.1.ExternalIPAddress',
      'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANIPConnection.1.ExternalIPAddress',
      'Device.PPP.Interface.1.IPCP.LocalIPAddress',
      'Device.IP.Interface.1.IPv4Address.1.IPAddress',
      'Device.IP.Interface.2.IPv4Address.1.IPAddress',
    ],
  },
  {
    id: 'pppoe-user',
    label: 'PPPoE username',
    paths: [
      'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Username',
      'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.Username',
      'Device.PPP.Interface.1.Username',
      'Device.PPP.Interface.2.Username',
    ],
  },
  {
    id: 'optical-rx',
    label: 'Optical Rx power',
    paths: [
      'InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_GPonInterafceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_HW_GponInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_HW_WANPONInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_CT-COM_GponInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_CT-COM_EponInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_CMCC_GponInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_CMCC_EponInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_ZTE-COM_Optical.RXPower',
      'InternetGatewayDevice.WANDevice.1.X_FH_GponInterfaceConfig.RXPower',
      'Device.Optical.Interface.1.OpticalSignalLevel',
    ],
  },
];

export function pickFirstParam(params: FlatParam[], paths: string[]): FlatParam | undefined {
  const map = new Map(params.map((p) => [p.path, p]));
  const lower = new Map(params.map((p) => [p.path.toLowerCase(), p]));
  for (const path of paths) {
    const hit = map.get(path) || lower.get(path.toLowerCase());
    if (hit && hit.value !== '') return hit;
  }
  return undefined;
}

/**
 * Push SSID / passphrase using the paths the device actually speaks.
 *
 * Huawei GPON ONTs are TR-098 (`InternetGatewayDevice.…`) but plenty of CPEs
 * are TR-181 (`Device.WiFi.…`), so hardcoding one family makes the push fail
 * silently on the other half of the fleet. Resolve from the cached document
 * and fall back to TR-098, which is what the ONTs in the field use.
 */
export async function setAcsWifiCredentials(
  deviceId: string,
  opts: { ssid?: string; password?: string }
) {
  const ssid = String(opts.ssid || '').trim();
  const password = String(opts.password || '');
  if (!ssid && !password) throw new Error('ssid-or-password-required');

  let doc: unknown = null;
  try {
    doc = await getAcsDevice(deviceId);
  } catch {
    /* unreadable device — fall through to the TR-098 default */
  }
  const model = acsDataModel(doc) ?? 'tr098';
  const telemetry = doc ? extractAcsTelemetry(doc) : null;
  const radio =
    telemetry?.wifi.find((r) => r.band === '2.4 GHz') ||
    telemetry?.wifi.find((r) => r.instance === '1') ||
    telemetry?.wifi[0];
  const presetFor = (id: string) => ACS_PARAMETER_PRESETS.find((p) => p.id === id);
  const pickPath = (presetId: string): string | undefined => {
    const preset = presetFor(presetId);
    if (!preset?.paths.length) return undefined;
    // Prefer a path the device has actually reported (PreSharedKey.1.KeyPassphrase
    // or the direct WLANConfiguration.{i}.KeyPassphrase on HG8145X6).
    const seen = preset.paths.find((path) => doc && readAcsParam(doc, path));
    return seen || preset.paths[0];
  };

  const values: [string, string, string][] = [];
  if (ssid) {
    const path = radio?.ssidPath || pickPath(model === 'tr181' ? 'wifi-ssid-tr181' : 'wifi-ssid-igd');
    if (path) values.push([path, ssid, 'xsd:string']);
  }
  if (password) {
    const path = radio?.passwordPath || pickPath(model === 'tr181' ? 'wifi-pass-tr181' : 'wifi-pass-igd');
    if (path) values.push([path, password, 'xsd:string']);
  }
  if (!values.length) throw new Error('ssid-or-password-required');
  const out = await setAcsParameterValues(deviceId, values);
  forgetAcsDeviceDoc(deviceId);
  return out;
}

export function listSubscriberAcsLinks() {
  return db
    .prepare(
      `SELECT id, username, customer_name, account_number, acs_device_id, service, status
       FROM pppoe_users
       WHERE acs_device_id IS NOT NULL AND trim(acs_device_id) != ''
       ORDER BY customer_name`
    )
    .all();
}

export function linkSubscriberDevice(pppoeUserId: number, deviceId: string | null) {
  const id = Number(pppoeUserId);
  const row = db.prepare('SELECT id FROM pppoe_users WHERE id = ?').get(id);
  if (!row) throw new Error('subscriber-not-found');
  let dev = deviceId != null ? String(deviceId).trim() || null : null;
  if (dev) dev = canonicalAcsDeviceId(dev);
  db.prepare('UPDATE pppoe_users SET acs_device_id = ? WHERE id = ?').run(dev, id);
  const out = db.prepare('SELECT * FROM pppoe_users WHERE id = ?').get(id) as Record<string, unknown>;
  if (dev) void acsAfterSubscriberUpsert(out).catch(() => undefined);
  return db.prepare('SELECT id, username, customer_name, acs_device_id FROM pppoe_users WHERE id = ?').get(id);
}
