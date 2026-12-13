import type Database from 'better-sqlite3';

/**
 * One OLT inventory row (`olts`) shared by Network → OLT, Topology map pins
 * (`naps.kind = 'olt'`), and NOC. Map pins keep their own coordinates and
 * point at the inventory row through `naps.olt_id`.
 *
 * Startup linking is idempotent and does not delete naps or olts rows.
 * Pins that share a management host (or a hostless pin whose name matches
 * exactly one hosted OLT) are attached to that inventory row. Everything
 * else becomes its own inventory row, keeping the pin id when it is free.
 */

const DEVICE_COLS = [
  'host',
  'snmp_port',
  'snmp_community',
  'web_base_url',
  'web_cookie',
  'web_cf_client_id',
  'web_cf_client_secret',
  'web_basic_user',
  'web_basic_pass',
  'vendor',
  'model',
  'sys_name',
  'firmware',
  'status',
  'last_probe_at',
  'probe_error',
  'ports',
  'tx_dbm',
  'code',
] as const;

export type OltWrite = {
  name?: string;
  host?: string | null;
  snmpPort?: number | null;
  snmpCommunity?: string | null;
  webBaseUrl?: string | null;
  webCfClientId?: string | null;
  webCfClientSecret?: string | null;
  webBasicUser?: string | null;
  webBasicPass?: string | null;
  webCookie?: string | null;
  ports?: number | null;
  lat?: number | null;
  lng?: number | null;
  code?: string | null;
  status?: string | null;
  address?: string | null;
  vendor?: string | null;
  model?: string | null;
  sysName?: string | null;
  firmware?: string | null;
  lastProbeAt?: string | null;
  probeError?: string | null;
  txDbm?: number | null;
};

const WRITE_TO_COL: Record<keyof OltWrite, string> = {
  name: 'name',
  host: 'host',
  snmpPort: 'snmp_port',
  snmpCommunity: 'snmp_community',
  webBaseUrl: 'web_base_url',
  webCfClientId: 'web_cf_client_id',
  webCfClientSecret: 'web_cf_client_secret',
  webBasicUser: 'web_basic_user',
  webBasicPass: 'web_basic_pass',
  webCookie: 'web_cookie',
  ports: 'ports',
  lat: 'lat',
  lng: 'lng',
  code: 'code',
  status: 'status',
  address: 'address',
  vendor: 'vendor',
  model: 'model',
  sysName: 'sys_name',
  firmware: 'firmware',
  lastProbeAt: 'last_probe_at',
  probeError: 'probe_error',
  txDbm: 'tx_dbm',
};

function columnExists(database: Database.Database, table: string, col: string): boolean {
  const cols = database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return cols.some((c) => c.name === col);
}

function tableExists(database: Database.Database, table: string): boolean {
  const row = database
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(table) as { ok: number } | undefined;
  return !!row;
}

function empty(v: unknown): boolean {
  return v == null || (typeof v === 'string' && v.trim() === '');
}

function normHost(v: unknown): string {
  return String(v || '').trim().toLowerCase();
}

function normName(v: unknown): string {
  return String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function numOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function strOrNull(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

export function oltWriteFromBody(b: any): OltWrite {
  const src = b || {};
  const out: OltWrite = {};
  if (src.name !== undefined) out.name = String(src.name || '').trim();
  if (src.host !== undefined) out.host = strOrNull(src.host);
  if (src.snmpPort !== undefined) out.snmpPort = numOrNull(src.snmpPort) ?? 161;
  if (src.snmpCommunity !== undefined) out.snmpCommunity = strOrNull(src.snmpCommunity) || 'public';
  if (src.webBaseUrl !== undefined) out.webBaseUrl = strOrNull(src.webBaseUrl);
  if (src.webCfClientId !== undefined) out.webCfClientId = strOrNull(src.webCfClientId);
  if (src.webCfClientSecret !== undefined) out.webCfClientSecret = src.webCfClientSecret ? String(src.webCfClientSecret) : null;
  if (src.webBasicUser !== undefined) out.webBasicUser = strOrNull(src.webBasicUser);
  if (src.webBasicPass !== undefined) out.webBasicPass = src.webBasicPass ? String(src.webBasicPass) : null;
  if (src.webCookie !== undefined) out.webCookie = strOrNull(src.webCookie);
  if (src.ports !== undefined) out.ports = numOrNull(src.ports) ?? 8;
  if (src.lat !== undefined) out.lat = numOrNull(src.lat);
  if (src.lng !== undefined) out.lng = numOrNull(src.lng);
  if (src.code !== undefined) out.code = strOrNull(src.code);
  if (src.status !== undefined) out.status = strOrNull(src.status);
  if (src.address !== undefined) out.address = strOrNull(src.address);
  if (src.vendor !== undefined) out.vendor = strOrNull(src.vendor);
  if (src.model !== undefined) out.model = strOrNull(src.model);
  if (src.sysName !== undefined) out.sysName = strOrNull(src.sysName);
  if (src.firmware !== undefined) out.firmware = strOrNull(src.firmware);
  if (src.lastProbeAt !== undefined) out.lastProbeAt = strOrNull(src.lastProbeAt);
  if (src.probeError !== undefined) out.probeError = src.probeError ? String(src.probeError) : null;
  if (src.txDbm !== undefined) out.txDbm = numOrNull(src.txDbm);
  return out;
}

function ensureOltTable(database: Database.Database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS olts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      host TEXT,
      snmp_port INTEGER DEFAULT 161,
      snmp_community TEXT DEFAULT 'public',
      web_base_url TEXT,
      web_cookie TEXT,
      web_cf_client_id TEXT,
      web_cf_client_secret TEXT,
      web_basic_user TEXT,
      web_basic_pass TEXT,
      vendor TEXT,
      model TEXT,
      sys_name TEXT,
      firmware TEXT,
      status TEXT,
      last_probe_at TEXT,
      probe_error TEXT,
      ports INTEGER DEFAULT 8,
      tx_dbm REAL,
      address TEXT,
      code TEXT,
      lat REAL,
      lng REAL
    );
  `);
  const add: [string, string][] = [
    ['name', 'TEXT'],
    ['host', 'TEXT'],
    ['snmp_port', 'INTEGER DEFAULT 161'],
    ['snmp_community', "TEXT DEFAULT 'public'"],
    ['web_base_url', 'TEXT'],
    ['web_cookie', 'TEXT'],
    ['web_cf_client_id', 'TEXT'],
    ['web_cf_client_secret', 'TEXT'],
    ['web_basic_user', 'TEXT'],
    ['web_basic_pass', 'TEXT'],
    ['vendor', 'TEXT'],
    ['model', 'TEXT'],
    ['sys_name', 'TEXT'],
    ['firmware', 'TEXT'],
    ['status', 'TEXT'],
    ['last_probe_at', 'TEXT'],
    ['probe_error', 'TEXT'],
    ['ports', 'INTEGER DEFAULT 8'],
    ['tx_dbm', 'REAL'],
    ['address', 'TEXT'],
    ['code', 'TEXT'],
    ['lat', 'REAL'],
    ['lng', 'REAL'],
  ];
  for (const [col, type] of add) {
    if (!columnExists(database, 'olts', col)) database.exec(`ALTER TABLE olts ADD COLUMN ${col} ${type}`);
  }
  if (columnExists(database, 'olts', 'latitude')) {
    database.exec(`UPDATE olts SET lat = latitude WHERE lat IS NULL AND latitude IS NOT NULL`);
  }
  if (columnExists(database, 'olts', 'longitude')) {
    database.exec(`UPDATE olts SET lng = longitude WHERE lng IS NULL AND longitude IS NOT NULL`);
  }
  database.exec(`UPDATE olts SET name = 'OLT' WHERE name IS NULL OR trim(name) = ''`);
}

function defaultCenter(database: Database.Database): { lat: number; lng: number } {
  try {
    const row = database
      .prepare(`SELECT map_default_lat AS lat, map_default_lng AS lng FROM app_settings WHERE id = 1`)
      .get() as { lat: number | null; lng: number | null } | undefined;
    const lat = Number(row?.lat);
    const lng = Number(row?.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  } catch {
    /* app_settings may not exist in a fixture */
  }
  return { lat: 13.918665341879885, lng: 120.93887161534413 };
}

function pickOltForNap(nap: any, olts: any[]): any | null {
  const host = normHost(nap.host);
  if (host) {
    const byHost = olts.filter((o) => normHost(o.host) === host);
    if (byHost.length) return byHost.slice().sort((a, b) => a.id - b.id)[0];
  }
  const name = normName(nap.name);
  if (name.length < 4) return null;
  const sameName = olts.filter((o) => normName(o.name) === name);
  if (!sameName.length) return null;
  if (!host) {
    const hosted = sameName.filter((o) => normHost(o.host));
    if (hosted.length === 1) return hosted[0];
    return null;
  }
  const placeholders = sameName.filter((o) => !normHost(o.host));
  if (placeholders.length === 1) return placeholders[0];
  return null;
}

function writeRow(database: Database.Database, table: 'olts' | 'naps', id: number, fields: Record<string, unknown>) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const sql = `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`;
  database.prepare(sql).run(...keys.map((k) => fields[k]), id);
}

function fillEmptyBoth(database: Database.Database, olt: any, nap: any) {
  const toOlt: Record<string, unknown> = {};
  const toNap: Record<string, unknown> = {};
  for (const col of DEVICE_COLS) {
    if (empty(olt[col]) && !empty(nap[col])) toOlt[col] = nap[col];
    else if (empty(nap[col]) && !empty(olt[col])) toNap[col] = olt[col];
  }
  if (empty(olt.name) && !empty(nap.name)) toOlt.name = nap.name;
  if (empty(nap.name) && !empty(olt.name)) toNap.name = olt.name;
  if (empty(olt.address) && !empty(nap.address)) toOlt.address = nap.address;
  if (empty(nap.address) && !empty(olt.address)) toNap.address = olt.address;
  if (olt.lat == null && nap.lat != null) toOlt.lat = nap.lat;
  if (olt.lng == null && nap.lng != null) toOlt.lng = nap.lng;
  if (nap.lat == null && olt.lat != null) toNap.lat = olt.lat;
  if (nap.lng == null && olt.lng != null) toNap.lng = olt.lng;
  writeRow(database, 'olts', olt.id, toOlt);
  writeRow(database, 'naps', nap.id, toNap);
}

function insertOltFromNap(database: Database.Database, nap: any): number {
  const fields: Record<string, unknown> = {
    name: nap.name || 'OLT',
    host: nap.host || null,
    snmp_port: nap.snmp_port ?? 161,
    snmp_community: nap.snmp_community || 'public',
    web_base_url: nap.web_base_url || null,
    web_cookie: nap.web_cookie || null,
    web_cf_client_id: nap.web_cf_client_id || null,
    web_cf_client_secret: nap.web_cf_client_secret || null,
    web_basic_user: nap.web_basic_user || null,
    web_basic_pass: nap.web_basic_pass || null,
    vendor: nap.vendor || null,
    model: nap.model || null,
    sys_name: nap.sys_name || null,
    firmware: nap.firmware || null,
    status: nap.status || null,
    last_probe_at: nap.last_probe_at || null,
    probe_error: nap.probe_error || null,
    ports: nap.ports ?? 8,
    tx_dbm: nap.tx_dbm ?? null,
    address: nap.address || null,
    code: nap.code || null,
    lat: nap.lat ?? null,
    lng: nap.lng ?? null,
  };
  const taken = database.prepare(`SELECT 1 AS ok FROM olts WHERE id = ?`).get(nap.id) as { ok: number } | undefined;
  if (!taken) {
    const cols = ['id', ...Object.keys(fields)];
    database
      .prepare(`INSERT INTO olts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(nap.id, ...Object.values(fields));
    return nap.id;
  }
  const cols = Object.keys(fields);
  const info = database
    .prepare(`INSERT INTO olts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(...Object.values(fields));
  return Number(info.lastInsertRowid);
}

function insertNapFromOlt(database: Database.Database, olt: any): number {
  const center = defaultCenter(database);
  const info = database
    .prepare(
      `INSERT INTO naps (
        name, kind, lat, lng, ports, parent_id, code, status, address, host, snmp_port, snmp_community,
        web_base_url, web_cookie, web_cf_client_id, web_cf_client_secret, web_basic_user, web_basic_pass,
        vendor, model, sys_name, firmware, last_probe_at, probe_error, tx_dbm, olt_id
      ) VALUES (?, 'olt', ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      olt.name || 'OLT',
      olt.lat ?? center.lat,
      olt.lng ?? center.lng,
      olt.ports ?? 8,
      olt.code || null,
      olt.status || 'active',
      olt.address || null,
      olt.host || null,
      olt.snmp_port ?? 161,
      olt.snmp_community || 'public',
      olt.web_base_url || null,
      olt.web_cookie || null,
      olt.web_cf_client_id || null,
      olt.web_cf_client_secret || null,
      olt.web_basic_user || null,
      olt.web_basic_pass || null,
      olt.vendor || null,
      olt.model || null,
      olt.sys_name || null,
      olt.firmware || null,
      olt.last_probe_at || null,
      olt.probe_error || null,
      olt.tx_dbm ?? null,
      olt.id
    );
  return Number(info.lastInsertRowid);
}

export function ensureOltInventory(database: Database.Database): { olts: number; linked: number; mapNodesCreated: number } {
  if (!tableExists(database, 'naps')) return { olts: 0, linked: 0, mapNodesCreated: 0 };
  ensureOltTable(database);
  if (!columnExists(database, 'naps', 'olt_id')) {
    database.exec(`ALTER TABLE naps ADD COLUMN olt_id INTEGER`);
  }
  database.exec(`CREATE INDEX IF NOT EXISTS idx_naps_olt_id ON naps(olt_id)`);

  let linked = 0;
  let mapNodesCreated = 0;
  const tx = database.transaction(() => {
    database
      .prepare(
        `UPDATE naps SET olt_id = NULL
         WHERE kind = 'olt' AND olt_id IS NOT NULL AND olt_id NOT IN (SELECT id FROM olts)`
      )
      .run();

    const unlinked = database.prepare(`SELECT * FROM naps WHERE kind = 'olt' AND olt_id IS NULL`).all() as any[];
    unlinked.sort((a, b) => {
      const ah = normHost(a.host) ? 0 : 1;
      const bh = normHost(b.host) ? 0 : 1;
      return ah - bh || a.id - b.id;
    });
    for (const nap of unlinked) {
      const olts = database.prepare(`SELECT * FROM olts`).all() as any[];
      const match = pickOltForNap(nap, olts);
      const oltId = match ? match.id : insertOltFromNap(database, nap);
      if (match) {
        const fresh = database.prepare(`SELECT * FROM olts WHERE id = ?`).get(oltId);
        fillEmptyBoth(database, fresh, nap);
      }
      database.prepare(`UPDATE naps SET olt_id = ? WHERE id = ?`).run(oltId, nap.id);
      linked += 1;
    }

    const orphans = database
      .prepare(
        `SELECT * FROM olts o
         WHERE NOT EXISTS (SELECT 1 FROM naps n WHERE n.kind = 'olt' AND n.olt_id = o.id)`
      )
      .all() as any[];
    for (const olt of orphans) {
      insertNapFromOlt(database, olt);
      mapNodesCreated += 1;
    }
  });
  tx();
  const olts = (database.prepare(`SELECT COUNT(*) AS c FROM olts`).get() as { c: number }).c;
  return { olts, linked, mapNodesCreated };
}

type Resolved = { olt: any; nap: any };

export function resolveLinkedOlt(database: Database.Database, id: number): Resolved | null {
  if (!Number.isFinite(id)) return null;
  const nap = database.prepare(`SELECT * FROM naps WHERE id = ? AND kind = 'olt'`).get(id) as any;
  if (nap?.olt_id) {
    const olt = database.prepare(`SELECT * FROM olts WHERE id = ?`).get(nap.olt_id) as any;
    if (olt) return { olt, nap };
  }
  const olt = database.prepare(`SELECT * FROM olts WHERE id = ?`).get(id) as any;
  if (olt) {
    const primary = database
      .prepare(
        `SELECT * FROM naps WHERE kind = 'olt' AND olt_id = ?
         ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, id LIMIT 1`
      )
      .get(olt.id, olt.id) as any;
    if (primary) return { olt, nap: primary };
  }
  if (nap) return { olt: null, nap };
  return null;
}

function camelPublic(olt: any, nap: any) {
  const src = olt || nap || {};
  const place = nap || olt || {};
  return {
    id: src.id,
    oltId: olt?.id ?? nap?.olt_id ?? null,
    napId: nap?.id ?? null,
    kind: 'olt',
    name: src.name || nap?.name || '',
    host: src.host || nap?.host || null,
    snmpPort: src.snmp_port ?? nap?.snmp_port ?? 161,
    snmpCommunity: src.snmp_community || nap?.snmp_community || 'public',
    webBaseUrl: src.web_base_url || nap?.web_base_url || null,
    lat: place.lat ?? null,
    lng: place.lng ?? null,
    ports: src.ports ?? nap?.ports ?? 8,
    parentId: nap?.parent_id ?? null,
    code: src.code || nap?.code || null,
    status: src.status || nap?.status || null,
    address: place.address || src.address || null,
    splitterRatio: nap?.splitter_ratio ?? null,
    splitterType: nap?.splitter_type ?? null,
    txDbm: nap?.tx_dbm ?? src.tx_dbm ?? null,
    ponPort: nap?.pon_port ?? null,
    vendor: src.vendor || nap?.vendor || null,
    model: src.model || nap?.model || null,
    sysName: src.sys_name || nap?.sys_name || null,
    firmware: src.firmware || nap?.firmware || null,
    lastProbeAt: src.last_probe_at || nap?.last_probe_at || null,
    probeError: src.probe_error || nap?.probe_error || null,
  };
}

export function readOltPublic(database: Database.Database, id: number) {
  const hit = resolveLinkedOlt(database, id);
  if (!hit) return null;
  return camelPublic(hit.olt, hit.nap);
}

export function listLinkedOlts(database: Database.Database) {
  if (!tableExists(database, 'olts')) return [];
  const olts = database.prepare(`SELECT * FROM olts ORDER BY id`).all() as any[];
  return olts.map((olt) => {
    const nap = database
      .prepare(
        `SELECT * FROM naps WHERE kind = 'olt' AND olt_id = ?
         ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, id LIMIT 1`
      )
      .get(olt.id, olt.id) as any;
    return camelPublic(olt, nap);
  });
}

export function readNapJoined(database: Database.Database, napId: number) {
  const nap = database.prepare(`SELECT * FROM naps WHERE id = ?`).get(napId) as any;
  if (!nap) return null;
  const olt = nap.olt_id ? (database.prepare(`SELECT * FROM olts WHERE id = ?`).get(nap.olt_id) as any) : null;
  const pub = camelPublic(olt, nap);
  return {
    ...pub,
    id: nap.id,
    name: nap.name,
    lat: nap.lat,
    lng: nap.lng,
    address: nap.address,
    fbtcLeg: nap.fbtc_leg ?? null,
    originSplitterId: nap.origin_splitter_id ?? null,
    originPort: nap.origin_port ?? null,
    host: olt?.host || nap.host || null,
    snmpPort: olt?.snmp_port ?? nap.snmp_port ?? 161,
    snmpCommunity: olt?.snmp_community || nap.snmp_community || 'public',
    vendor: olt?.vendor || nap.vendor || null,
    model: olt?.model || nap.model || null,
    sysName: olt?.sys_name || nap.sys_name || null,
    firmware: olt?.firmware || nap.firmware || null,
    lastProbeAt: olt?.last_probe_at || nap.last_probe_at || null,
    probeError: olt?.probe_error || nap.probe_error || null,
  };
}

/** Web/SNMP credentials for ONU reads. Accepts either the inventory id or the map pin id. */
export function readOltAccess(database: Database.Database, id: number) {
  const hit = resolveLinkedOlt(database, id);
  if (!hit) return null;
  const olt = hit.olt || {};
  const nap = hit.nap || {};
  return {
    id: olt.id ?? nap.id,
    napId: nap.id ?? null,
    host: olt.host || nap.host || null,
    snmpPort: olt.snmp_port ?? nap.snmp_port ?? 161,
    snmpCommunity: olt.snmp_community || nap.snmp_community || 'public',
    webBaseUrl: olt.web_base_url || nap.web_base_url || null,
    webCookie: olt.web_cookie || nap.web_cookie || null,
    webCfClientId: olt.web_cf_client_id || nap.web_cf_client_id || null,
    webCfClientSecret: olt.web_cf_client_secret || nap.web_cf_client_secret || null,
    webBasicUser: olt.web_basic_user || nap.web_basic_user || null,
    webBasicPass: olt.web_basic_pass || nap.web_basic_pass || null,
  };
}

function colValuesFromWrite(patch: OltWrite, keys: (keyof OltWrite)[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (patch[key] === undefined) continue;
    out[WRITE_TO_COL[key]] = patch[key];
  }
  return out;
}

const SHARED_WRITE_KEYS: (keyof OltWrite)[] = [
  'host',
  'snmpPort',
  'snmpCommunity',
  'webBaseUrl',
  'webCfClientId',
  'webCfClientSecret',
  'webBasicUser',
  'webBasicPass',
  'webCookie',
  'ports',
  'code',
  'status',
  'vendor',
  'model',
  'sysName',
  'firmware',
  'lastProbeAt',
  'probeError',
  'txDbm',
];

export function createLinkedOlt(database: Database.Database, input: OltWrite): { napId: number; oltId: number } {
  const name = String(input.name || '').trim();
  if (!name) throw new Error('name is required');
  const run = database.transaction(() => {
    const info = database
      .prepare(
        `INSERT INTO naps (name, kind, lat, lng, ports, parent_id, code, status, address, tx_dbm)
         VALUES (?, 'olt', ?, ?, ?, NULL, ?, ?, ?, ?)`
      )
      .run(
        name,
        input.lat ?? null,
        input.lng ?? null,
        input.ports ?? 8,
        input.code ?? null,
        input.status || 'active',
        input.address ?? null,
        input.txDbm ?? null
      );
    const napId = Number(info.lastInsertRowid);
    const oltId = insertOltFromNap(database, {
      id: napId,
      name,
      host: input.host ?? null,
      snmp_port: input.snmpPort ?? 161,
      snmp_community: input.snmpCommunity || 'public',
      web_base_url: input.webBaseUrl ?? null,
      web_cookie: input.webCookie ?? null,
      web_cf_client_id: input.webCfClientId ?? null,
      web_cf_client_secret: input.webCfClientSecret ?? null,
      web_basic_user: input.webBasicUser ?? null,
      web_basic_pass: input.webBasicPass ?? null,
      vendor: input.vendor ?? null,
      model: input.model ?? null,
      sys_name: input.sysName ?? null,
      firmware: input.firmware ?? null,
      status: input.status || 'active',
      last_probe_at: input.lastProbeAt ?? null,
      probe_error: input.probeError ?? null,
      ports: input.ports ?? 8,
      tx_dbm: input.txDbm ?? null,
      address: input.address ?? null,
      code: input.code ?? null,
      lat: input.lat ?? null,
      lng: input.lng ?? null,
    });
    const shared = colValuesFromWrite(input, SHARED_WRITE_KEYS);
    writeRow(database, 'olts', oltId, shared);
    writeRow(database, 'naps', napId, { ...shared, olt_id: oltId, name });
    return { napId, oltId };
  });
  return run();
}

export function updateLinkedOlt(
  database: Database.Database,
  id: number,
  patch: OltWrite
): { napId: number; oltId: number } | null {
  const hit = resolveLinkedOlt(database, id);
  if (!hit?.olt || !hit.nap) return null;
  const run = database.transaction(() => {
    const shared = colValuesFromWrite(patch, SHARED_WRITE_KEYS);
    if (patch.name !== undefined && patch.name) shared.name = patch.name;
    writeRow(database, 'olts', hit.olt.id, shared);
    const naps = database.prepare(`SELECT id FROM naps WHERE kind = 'olt' AND olt_id = ?`).all(hit.olt.id) as { id: number }[];
    for (const n of naps) writeRow(database, 'naps', n.id, shared);
    const place: Record<string, unknown> = {};
    if (patch.lat !== undefined) place.lat = patch.lat;
    if (patch.lng !== undefined) place.lng = patch.lng;
    if (patch.address !== undefined) place.address = patch.address;
    if (Object.keys(place).length) {
      writeRow(database, 'naps', hit.nap.id, place);
      if (hit.nap.id === hit.olt.id || naps.length === 1) writeRow(database, 'olts', hit.olt.id, place);
    }
    return { napId: hit.nap.id, oltId: hit.olt.id };
  });
  return run();
}

export function persistOltProbe(
  database: Database.Database,
  id: number,
  probe: {
    online: boolean;
    vendor?: string | null;
    model?: string | null;
    sysName?: string | null;
    firmware?: string | null;
    error?: string | null;
  }
) {
  const hit = resolveLinkedOlt(database, id);
  const status = probe.online ? 'online' : 'offline';
  const when = new Date().toISOString();
  if (hit?.olt) {
    database
      .prepare(
        `UPDATE olts SET status = ?, vendor = COALESCE(?, vendor), model = COALESCE(?, model),
           sys_name = COALESCE(?, sys_name), firmware = COALESCE(?, firmware),
           last_probe_at = ?, probe_error = ? WHERE id = ?`
      )
      .run(status, probe.vendor || null, probe.model || null, probe.sysName || null, probe.firmware || null, when, probe.error || null, hit.olt.id);
    database
      .prepare(
        `UPDATE naps SET status = ?, vendor = COALESCE(?, vendor), model = COALESCE(?, model),
           sys_name = COALESCE(?, sys_name), firmware = COALESCE(?, firmware),
           last_probe_at = ?, probe_error = ? WHERE olt_id = ?`
      )
      .run(status, probe.vendor || null, probe.model || null, probe.sysName || null, probe.firmware || null, when, probe.error || null, hit.olt.id);
    return;
  }
  if (hit?.nap) {
    database
      .prepare(
        `UPDATE naps SET status = ?, vendor = COALESCE(?, vendor), model = COALESCE(?, model),
           sys_name = COALESCE(?, sys_name), firmware = COALESCE(?, firmware),
           last_probe_at = ?, probe_error = ? WHERE id = ?`
      )
      .run(status, probe.vendor || null, probe.model || null, probe.sysName || null, probe.firmware || null, when, probe.error || null, hit.nap.id);
  }
}

function napHasDependents(database: Database.Database, napId: number): string | null {
  const children = (database.prepare(`SELECT COUNT(*) AS c FROM naps WHERE parent_id = ?`).get(napId) as { c: number }).c;
  if (children > 0) return 'Remove child NAPs first.';
  try {
    const used = (database.prepare(`SELECT COUNT(*) AS c FROM pppoe_users WHERE nap_id = ?`).get(napId) as { c: number }).c;
    if (used > 0) return 'NAP is assigned to clients. Reassign them first.';
  } catch {
    /* subscribers table may be absent in a fixture */
  }
  return null;
}

function deleteConnectors(database: Database.Database, napId: number) {
  if (!tableExists(database, 'map_connectors')) return;
  database
    .prepare(
      `DELETE FROM map_connectors WHERE
         (kind = 'server-olt' AND to_id = ?)
         OR (kind IN ('olt-nap', 'nap-nap', 'nap-client') AND (from_id = ? OR to_id = ?))`
    )
    .run(napId, napId, napId);
}

export function deleteOltMapNode(
  database: Database.Database,
  napId: number
): { ok: true } | { error: string; status: number } {
  const nap = database.prepare(`SELECT * FROM naps WHERE id = ? AND kind = 'olt'`).get(napId) as any;
  if (!nap) return { error: 'not found', status: 404 };
  const blocked = napHasDependents(database, napId);
  if (blocked) return { error: blocked, status: 400 };
  const tx = database.transaction(() => {
    database.prepare(`DELETE FROM naps WHERE id = ?`).run(napId);
    deleteConnectors(database, napId);
    if (nap.olt_id) {
      const left = (database.prepare(`SELECT COUNT(*) AS c FROM naps WHERE olt_id = ?`).get(nap.olt_id) as { c: number }).c;
      if (left === 0) database.prepare(`DELETE FROM olts WHERE id = ?`).run(nap.olt_id);
    }
  });
  tx();
  return { ok: true };
}

export function deleteOltInventory(
  database: Database.Database,
  id: number
): { ok: true } | { error: string; status: number } {
  const hit = resolveLinkedOlt(database, id);
  if (!hit) return { error: 'not found', status: 404 };
  const oltId = hit.olt?.id ?? null;
  const pins = oltId
    ? (database.prepare(`SELECT id FROM naps WHERE kind = 'olt' AND olt_id = ?`).all(oltId) as { id: number }[])
    : hit.nap
      ? [{ id: hit.nap.id }]
      : [];
  for (const pin of pins) {
    const blocked = napHasDependents(database, pin.id);
    if (blocked) return { error: blocked, status: 400 };
  }
  const tx = database.transaction(() => {
    for (const pin of pins) {
      database.prepare(`DELETE FROM naps WHERE id = ?`).run(pin.id);
      deleteConnectors(database, pin.id);
    }
    if (oltId) database.prepare(`DELETE FROM olts WHERE id = ?`).run(oltId);
  });
  tx();
  return { ok: true };
}

export type NocOltRow = {
  id: number;
  name: string;
  host: string | null;
  snmp_port: number;
  snmp_community: string;
  vendor: string | null;
  model: string | null;
  status: string | null;
  last_probe_at: string | null;
  probe_error: string | null;
};

export function listNocOlts(database: Database.Database): NocOltRow[] {
  if (!tableExists(database, 'olts')) {
    return database
      .prepare(
        `SELECT id, name, host, snmp_port, snmp_community, vendor, model, status, last_probe_at, probe_error
         FROM naps WHERE kind = 'olt' ORDER BY name`
      )
      .all() as NocOltRow[];
  }
  const olts = database.prepare(`SELECT * FROM olts ORDER BY name`).all() as any[];
  return olts.map((olt) => {
    const nap = database
      .prepare(
        `SELECT * FROM naps WHERE kind = 'olt' AND olt_id = ?
         ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, id LIMIT 1`
      )
      .get(olt.id, olt.id) as any;
    return {
      id: olt.id,
      name: olt.name || nap?.name || '',
      host: olt.host || nap?.host || null,
      snmp_port: olt.snmp_port ?? nap?.snmp_port ?? 161,
      snmp_community: olt.snmp_community || nap?.snmp_community || 'public',
      vendor: olt.vendor || nap?.vendor || null,
      model: olt.model || nap?.model || null,
      status: olt.status || nap?.status || null,
      last_probe_at: olt.last_probe_at || nap?.last_probe_at || null,
      probe_error: olt.probe_error || nap?.probe_error || null,
    };
  });
}
