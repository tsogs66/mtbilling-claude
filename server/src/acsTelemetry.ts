/**
 * Pure TR-069 / GenieACS document parsing.
 *
 * GenieACS stores a device as a nested tree of `{ _value }` leaves. This module
 * turns that tree into the ONU/router summary the CPE page shows: identity,
 * optical levels, every WAN/PPPoE instance, both Wi-Fi bands, and LAN hosts.
 * No database and no HTTP — the router and the refresh helpers call in.
 */

export type OpticalUnit = 'auto' | 'dbm' | 'centi-dbm' | 'milli-dbm' | 'milli-mw' | 'tenth-uw';

export type AcsParam = { path: string; value: string };

export type AcsOptical = {
  rxDbm: number | null;
  txDbm: number | null;
  rxDisplay: string | null;
  txDisplay: string | null;
  temperature: string | null;
  voltage: string | null;
  biasCurrent: string | null;
  rxPath: string | null;
  txPath: string | null;
};

export type AcsWanLink = {
  id: string;
  kind: 'pppoe' | 'ip';
  name: string | null;
  status: string | null;
  externalIp: string | null;
  username: string | null;
  mac: string | null;
  uptime: string | null;
};

export type AcsWifiRadio = {
  id: string;
  instance: string;
  band: '2.4 GHz' | '5 GHz' | 'Unknown';
  ssid: string | null;
  ssidPath: string | null;
  enabled: string | null;
  channel: string | null;
  passwordPath: string | null;
  passwordValue: string | null;
  /** True when the CPE did not reveal a passphrase (normal for TR-069). */
  passwordWriteOnly: boolean;
};

export type AcsLanHost = {
  hostname: string | null;
  ip: string | null;
  mac: string | null;
  interfaceType: string | null;
  active: boolean;
};

export type AcsTelemetry = {
  dataModel: 'tr098' | 'tr181' | null;
  dataModelLabel: 'TR-098' | 'TR-181' | 'Unknown';
  sparse: boolean;
  lastInform: string | null;
  device: {
    manufacturer: string | null;
    model: string | null;
    serialNumber: string | null;
    softwareVersion: string | null;
    hardwareVersion: string | null;
    uptime: string | null;
  };
  optical: AcsOptical;
  wan: AcsWanLink[];
  wifi: AcsWifiRadio[];
  hosts: AcsLanHost[];
};

const OPTICAL_MIN = -45;
const OPTICAL_MAX = 15;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function inOpticalRange(n: number): boolean {
  return Number.isFinite(n) && n >= OPTICAL_MIN && n <= OPTICAL_MAX;
}

function dbmFromMilliwatts(mw: number): number | null {
  if (!(mw > 0)) return null;
  const dbm = 10 * Math.log10(mw);
  return inOpticalRange(dbm) ? round2(dbm) : null;
}

function trimNum(n: number, digits: number): string {
  return n
    .toFixed(digits)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
}

/**
 * Turn a vendor optical reading into dBm.
 *
 * CPEs do not agree on units. Handled here:
 * - already dBm (`-21.5`, `-21.50 dBm`, small integers -40..10)
 * - 0.01 dBm (`-2345` → -23.45, TX `235` → 2.35)
 * - 0.001 dBm / TR-181 thousandths (`-18500` → -18.50, `2500` → 2.50)
 * - 0.1 µW, which is the same scale as 0.0001 mW (`158` → about -18.01)
 * - 0.001 mW when asked explicitly (`1000` → 0 dBm) or via a `mW` / `uW` suffix
 *
 * Positive RX values are treated as linear power. A PON receive level is not
 * +1.58 dBm; that integer is a microwatt-scale reading.
 */
export function opticalRawToDbm(
  raw: unknown,
  opts?: { unit?: OpticalUnit; role?: 'rx' | 'tx' | 'other' }
): number | null {
  const unit = opts?.unit ?? 'auto';
  const role = opts?.role ?? 'other';
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!text || /^(n\/a|na|null|none|unknown|--)$/i.test(text)) return null;

  if (unit === 'auto') {
    const dbmLabeled = text.match(/(-?\d+(?:\.\d+)?)\s*dbm\b/i);
    if (dbmLabeled) {
      const n = Number(dbmLabeled[1]);
      return Number.isFinite(n) ? round2(n) : null;
    }
    const mwLabeled = text.match(/(-?\d+(?:\.\d+)?)\s*mw\b/i);
    if (mwLabeled) return dbmFromMilliwatts(Number(mwLabeled[1]));
    const uwLabeled = text.match(/(-?\d+(?:\.\d+)?)\s*(?:µw|uw)\b/i);
    if (uwLabeled) return dbmFromMilliwatts(Number(uwLabeled[1]) / 1000);
  }

  const numeric = text.match(/-?\d+(?:\.\d+)?/);
  if (!numeric) return null;
  const n = Number(numeric[0]);
  if (!Number.isFinite(n)) return null;

  if (unit === 'dbm') return inOpticalRange(n) ? round2(n) : null;
  if (unit === 'centi-dbm') return inOpticalRange(n / 100) ? round2(n / 100) : null;
  if (unit === 'milli-dbm') return inOpticalRange(n / 1000) ? round2(n / 1000) : null;
  if (unit === 'milli-mw') return dbmFromMilliwatts(n / 1000);
  if (unit === 'tenth-uw') return dbmFromMilliwatts(n / 10000);

  if (!Number.isInteger(n) && inOpticalRange(n)) return round2(n);
  if (Number.isInteger(n) && n >= -40 && n <= 10) return n;

  const abs = Math.abs(n);
  if (Number.isInteger(n) && abs >= 10000) {
    const milli = n / 1000;
    if (inOpticalRange(milli)) return round2(milli);
  }
  if (Number.isInteger(n) && abs >= 100 && abs < 10000 && !(n > 0 && role === 'rx')) {
    const centi = n / 100;
    if (inOpticalRange(centi)) return round2(centi);
    const milli = n / 1000;
    if (inOpticalRange(milli)) return round2(milli);
  }
  if (n > 0) {
    const tenthUw = dbmFromMilliwatts(n / 10000);
    const milliMw = dbmFromMilliwatts(n / 1000);
    if (role === 'tx') {
      if (tenthUw == null) return milliMw;
      if (milliMw == null) return tenthUw;
      return Math.abs(tenthUw - 2) <= Math.abs(milliMw - 2) ? tenthUw : milliMw;
    }
    if (tenthUw != null) return tenthUw;
    return milliMw;
  }
  return null;
}

export function formatAcsUptime(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  if (!/^\d+(\.\d+)?$/.test(text)) return text;
  const total = Math.floor(Number(text));
  if (!Number.isFinite(total) || total < 0) return text;
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function formatTemperature(raw: string | null, mode: 'auto' | 'dom256' = 'auto'): string | null {
  if (raw == null || raw.trim() === '') return null;
  if (/[a-z]/i.test(raw)) return raw.trim();
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw.trim();
  // Huawei's misspelled X_GponInterafceConfig reports transceiver temperature
  // in 1/256 °C. Values that already look like Celsius (<= 200) stay as-is.
  // A 1/256 reading that is not a real module temperature falls through to
  // milli-celsius. Other objects keep the auto scale so 46 °C and TR-181's
  // 41000 → 41 °C do not move.
  if (mode === 'dom256' && Math.abs(n) > 200) {
    const dom = n / 256;
    if (dom >= -40 && dom <= 125) return `${trimNum(round2(dom), 2)} °C`;
  }
  const celsius = Math.abs(n) > 200 ? n / 1000 : n;
  if (celsius >= -40 && celsius <= 125) return `${trimNum(round2(celsius), 2)} °C`;
  return raw.trim();
}

function formatVoltage(raw: string | null, leafName = ''): string | null {
  if (raw == null || raw.trim() === '') return null;
  if (/[a-z]/i.test(raw)) return raw.trim();
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw.trim();
  let volts = n;
  // SupplyVottage (Huawei's spelling) is 100 µV in the SFP window
  // (33000 → 3.30 V) and millivolts when the integer is a few thousand
  // (3310 → 3.31 V). SupplyVoltage on X_HW_GponInterfaceConfig stays millivolts.
  if (/vottage/i.test(leafName) && n >= 20000 && n <= 80000) volts = n / 10000;
  else if (n >= 100000) volts = n / 1_000_000;
  else if (n > 1000) volts = n / 1000;
  else if (n > 20) volts = n / 100;
  if (volts > 0 && volts < 20) return `${trimNum(round2(volts), 2)} V`;
  return raw.trim();
}

function formatBias(raw: string | null): string | null {
  if (raw == null || raw.trim() === '') return null;
  if (/[a-z]/i.test(raw)) return raw.trim();
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw.trim();
  const ma = n > 200 ? n / 1000 : n;
  if (ma >= 0 && ma < 200) return `${trimNum(round2(ma), 2)} mA`;
  return raw.trim();
}

function formatDbm(n: number | null): string | null {
  if (n == null) return null;
  return `${trimNum(round2(n), 2)} dBm`;
}

/** Which TR-069 data model a device document speaks. */
export function acsDataModel(doc: unknown): 'tr098' | 'tr181' | null {
  if (!doc || typeof doc !== 'object') return null;
  const o = doc as Record<string, unknown>;
  if (o.InternetGatewayDevice && typeof o.InternetGatewayDevice === 'object') return 'tr098';
  if (o.Device && typeof o.Device === 'object') return 'tr181';
  return null;
}

export function dataModelLabel(model: 'tr098' | 'tr181' | null): 'TR-098' | 'TR-181' | 'Unknown' {
  if (model === 'tr098') return 'TR-098';
  if (model === 'tr181') return 'TR-181';
  return 'Unknown';
}

/**
 * GenieACS v1.2 `Path.parse` rejects a `refreshObject` objectName that ends
 * with ".". The empty segment never consumes the trailing dot, so the task
 * faults with `script.Error` / "Invalid parameter path" and stays in the
 * queue. Object paths are sent without that dot. The whole-device refresh
 * is "" (no name at all), not "InternetGatewayDevice." or "Device.".
 */
export function normalizeRefreshObjectName(objectName: string): string {
  let name = String(objectName ?? '').trim();
  while (name.endsWith('.')) name = name.slice(0, -1).trimEnd();
  return name;
}

/**
 * Data-model roots for fetch-all, appended after the telemetry subtrees.
 * These are object names, not the absolute root (`""`). A TR-098 ONU is
 * asked for InternetGatewayDevice and is not also walked as Device.
 */
export function acsRefreshObjectNames(doc: unknown): string[] {
  const model = acsDataModel(doc);
  if (model === 'tr181') return ['Device'];
  if (model === 'tr098') return ['InternetGatewayDevice'];
  return ['InternetGatewayDevice', 'Device'];
}

const TR098_TELEMETRY_OBJECTS = [
  'InternetGatewayDevice.DeviceInfo',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration',
  'InternetGatewayDevice.LANDevice.1.Hosts',
  'InternetGatewayDevice.ManagementServer',
];

const TR181_TELEMETRY_OBJECTS = [
  'Device.DeviceInfo',
  'Device.Optical',
  'Device.PPP',
  'Device.IP',
  'Device.WiFi',
  'Device.Hosts',
];

/**
 * Vendor optical objects, most likely path first.
 * One Huawei path only: HG8145X6-10 implements X_GponInterafceConfig.
 * X_HW_GponInterfaceConfig and X_HW_EponInterfaceConfig are not on that ONU.
 * GenieACS answers a missing object with CWMP 9005 and rediscovers the path,
 * which can use up the session before WAN, Wi-Fi, and hosts are read.
 */
const OPTICAL_OBJECTS_BY_VENDOR: Record<string, string[]> = {
  huawei: ['InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig'],
  zte: [
    'InternetGatewayDevice.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_ZTE-COM_Optical',
    'InternetGatewayDevice.WANDevice.1.X_ZTE-COM_GponInterfaceConfig',
  ],
  fiberhome: [
    'InternetGatewayDevice.WANDevice.1.X_FH_GponInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_FH_EponInterfaceConfig',
  ],
  // VSOL clones the Huawei typo path and the China Telecom / Mobile names.
  vsol: [
    'InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig',
    'InternetGatewayDevice.WANDevice.1.X_CT-COM_GponInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_CT-COM_EponInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_CMCC_GponInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_CMCC_EponInterfaceConfig',
  ],
  ctcom: [
    'InternetGatewayDevice.WANDevice.1.X_CT-COM_GponInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_CT-COM_EponInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_CMCC_GponInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_CMCC_EponInterfaceConfig',
  ],
  unknown: [
    'InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig',
    'InternetGatewayDevice.WANDevice.1.X_HW_GponInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_CT-COM_GponInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_CT-COM_EponInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_CMCC_GponInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig',
    'InternetGatewayDevice.WANDevice.1.X_FH_GponInterfaceConfig',
  ],
};

/** Huawei EPON ONUs do not implement the GPON typo object. */
function huaweiEponOnly(doc: unknown): boolean {
  const blob = deviceTextBlob(doc);
  return /\bepon\b/.test(blob) && !/\bgpon\b/.test(blob);
}

function guessedOpticalObjects(doc: unknown): string[] {
  const vendor = opticalVendor(doc);
  if (vendor === 'huawei' && huaweiEponOnly(doc)) {
    return ['InternetGatewayDevice.WANDevice.1.X_HW_EponInterfaceConfig'];
  }
  return OPTICAL_OBJECTS_BY_VENDOR[vendor] || OPTICAL_OBJECTS_BY_VENDOR.unknown;
}

function uniqueObjectNames(names: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = normalizeRefreshObjectName(raw);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function isOpticalObjectKey(key: string): boolean {
  if (/^Optical$/i.test(key)) return true;
  if (!/^X_/i.test(key)) return false;
  return /gpon|epon|optical|poninterface|wanpon|(?:^|_)pon(?:_|$)/i.test(key);
}

/** Optical object paths already present in the cached document. */
function discoverOpticalObjects(root: unknown): string[] {
  const out: string[] = [];
  const walk = (node: unknown, prefix: string) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      if (key.startsWith('_')) continue;
      const path = prefix ? `${prefix}${key}` : key;
      if (isOpticalObjectKey(key)) {
        out.push(path);
        continue;
      }
      if (val && typeof val === 'object' && !Array.isArray(val) && !('_value' in (val as object))) {
        walk(val, `${path}.`);
      }
    }
  };
  walk(root, '');
  return out;
}

function deviceInfoValue(doc: unknown, leaf: string): string {
  if (!doc || typeof doc !== 'object') return '';
  for (const rootName of ['InternetGatewayDevice', 'Device']) {
    const root = (doc as Record<string, unknown>)[rootName];
    if (!root || typeof root !== 'object') continue;
    const info = (root as Record<string, unknown>).DeviceInfo;
    if (!info || typeof info !== 'object') continue;
    const node = (info as Record<string, unknown>)[leaf];
    if (node && typeof node === 'object' && '_value' in (node as object)) {
      const v = (node as { _value?: unknown })._value;
      if (v != null && String(v).trim() !== '') return String(v);
    }
  }
  return '';
}

function deviceTextBlob(doc: unknown): string {
  if (!doc || typeof doc !== 'object') return '';
  const o = doc as Record<string, unknown>;
  const idBox = o._deviceId && typeof o._deviceId === 'object' ? (o._deviceId as Record<string, unknown>) : {};
  return [
    o._id,
    idBox._Manufacturer,
    idBox._OUI,
    idBox._ProductClass,
    deviceInfoValue(doc, 'Manufacturer'),
    deviceInfoValue(doc, 'ModelName'),
    deviceInfoValue(doc, 'ProductClass'),
    deviceInfoValue(doc, 'HardwareVersion'),
  ]
    .filter((v) => v != null && String(v).trim() !== '')
    .join(' ')
    .toLowerCase();
}

export type OpticalVendor = 'huawei' | 'zte' | 'fiberhome' | 'vsol' | 'ctcom' | 'unknown';

/** Huawei / ZTE / FiberHome / VSOL / CT-COM from the device id, inform identity, or model. */
export function opticalVendor(doc: unknown): OpticalVendor {
  const blob = deviceTextBlob(doc);
  if (/vsol|v-sol/.test(blob)) return 'vsol';
  if (/fiberhome|fiber home|an5506/.test(blob)) return 'fiberhome';
  if (/\bzte\b|zxhn|zxa10/.test(blob)) return 'zte';
  if (/huawei|echolife|\bhg\d{3,}|\beg\d{3,}|00259e|00e0fc/.test(blob)) return 'huawei';
  if (/cmcc|china ?mobile|china ?telecom|\bct-com\b/.test(blob)) return 'ctcom';
  return 'unknown';
}

/**
 * Optical subtrees to refreshObject. A path already in the cache wins, so a
 * second refresh does not guess vendor objects the CPE does not have.
 */
export function acsOpticalRefreshObjects(doc: unknown): string[] {
  const model = acsDataModel(doc);
  if (model === 'tr181') {
    const found = discoverOpticalObjects(doc).filter((p) => p.startsWith('Device.'));
    return uniqueObjectNames(found.length ? found : ['Device.Optical']);
  }
  const found = discoverOpticalObjects(doc).filter((p) => p.startsWith('InternetGatewayDevice.'));
  if (found.length) return uniqueObjectNames(found);
  if (model === 'tr098' || model == null) return uniqueObjectNames(guessedOpticalObjects(doc));
  return [];
}

/**
 * Subtrees for the Refresh button. The data-model root is intentionally absent:
 * walking InternetGatewayDevice on a Huawei ONU times out before the vendor
 * optical object is read.
 */
export function acsTelemetryRefreshObjects(doc: unknown): string[] {
  const model = acsDataModel(doc);
  const optical = acsOpticalRefreshObjects(doc);
  if (model === 'tr181') return uniqueObjectNames([...optical, ...TR181_TELEMETRY_OBJECTS]);
  if (model === 'tr098') return uniqueObjectNames([...optical, ...TR098_TELEMETRY_OBJECTS]);
  return uniqueObjectNames([...optical, ...TR098_TELEMETRY_OBJECTS, ...TR181_TELEMETRY_OBJECTS]);
}

/** Subtrees worth pulling when an inform only filled DeviceInfo. */
export function lightweightAcsRefreshObjects(doc: unknown): string[] {
  return acsTelemetryRefreshObjects(doc);
}

/**
 * True when this looks like a PON CPE and GenieACS has no RX or TX reading yet.
 * Used to queue an optical refresh on page open. A Wi-Fi router is left alone.
 */
export function acsNeedsOpticalRefresh(doc: unknown): boolean {
  if (!acsDataModel(doc)) return false;
  const optical = extractAcsTelemetry(doc).optical;
  if (optical.rxDbm != null || optical.txDbm != null) return false;
  if (opticalVendor(doc) !== 'unknown') return true;
  return /gpon|epon|\bont\b|\bonu\b/.test(deviceTextBlob(doc));
}

const RICH_PARAM =
  /WLANConfiguration\.|WANPPPConnection\.|WANIPConnection\.|\.WiFi\.|\.Optical\.|Hosts\.Host\.|Gpon|GPON|PONInterface|InterafceConfig|X_ZTE|X_FH_|X_CT-COM|X_CMCC|PPP\.Interface\./i;

/** True when the cached tree has no WAN, Wi-Fi, optical, or host data. */
export function paramsLookSparse(params: AcsParam[]): boolean {
  return !params.some((p) => p.value !== '' && RICH_PARAM.test(p.path));
}

function collectParams(root: unknown, prefix = '', depth = 0, out: AcsParam[] = []): AcsParam[] {
  if (depth > 64 || out.length >= 12000) return out;
  if (root == null || typeof root !== 'object') return out;
  for (const [key, val] of Object.entries(root as Record<string, unknown>)) {
    if (key.startsWith('_')) continue;
    if (out.length >= 12000) break;
    const path = prefix ? `${prefix}${key}` : key;
    if (val != null && typeof val === 'object' && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>;
      if ('_value' in rec) {
        out.push({ path, value: rec._value == null ? '' : String(rec._value) });
      } else {
        collectParams(val, `${path}.`, depth + 1, out);
      }
    }
  }
  return out;
}

function firstValue(params: AcsParam[], paths: string[]): string | null {
  for (const path of paths) {
    const hit = params.find((p) => p.path === path);
    if (hit && hit.value !== '') return hit.value;
  }
  return null;
}

function deviceIdMeta(doc: unknown, key: string): string | null {
  if (!doc || typeof doc !== 'object') return null;
  const box = (doc as { _deviceId?: unknown })._deviceId;
  if (!box || typeof box !== 'object') return null;
  const v = (box as Record<string, unknown>)[key];
  if (v == null || String(v).trim() === '') return null;
  return String(v);
}

function lastInformOf(doc: unknown): string | null {
  if (!doc || typeof doc !== 'object') return null;
  const v = (doc as { _lastInform?: unknown })._lastInform;
  if (v == null || String(v).trim() === '') return null;
  return String(v);
}

function groupBy(params: AcsParam[], re: RegExp): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const p of params) {
    const m = p.path.match(re);
    if (!m) continue;
    let leaves = out.get(m[1]);
    if (!leaves) {
      leaves = new Map();
      out.set(m[1], leaves);
    }
    if (!leaves.has(m[2])) leaves.set(m[2], p.value);
  }
  return out;
}

function leaf(leaves: Map<string, string> | undefined, key: string): string | null {
  if (!leaves) return null;
  const v = leaves.get(key);
  if (v == null || v.trim() === '') return null;
  return v;
}

function usefulIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const s = ip.trim();
  if (!s || s === '0.0.0.0' || s === '::' || s === '0.0.0.0/0') return null;
  return s;
}

function isUpStatus(status: string | null): boolean {
  return !!status && /^(connected|up|online)$/i.test(status.trim());
}

function enabledLabel(raw: string | null): string | null {
  if (raw == null) return null;
  if (/^(1|true|enabled|up)$/i.test(raw)) return 'Enabled';
  if (/^(0|false|disabled|down)$/i.test(raw)) return 'Disabled';
  return raw;
}

function instanceOf(prefix: string): string {
  const m = prefix.match(/(\d+)$/);
  return m ? m[1] : prefix;
}

function refsSsid(ref: string, prefix: string): boolean {
  return ref.split(',').some((part) => part.trim().replace(/\.$/, '') === prefix);
}

function channelLabel(leaves: Map<string, string> | undefined): string | null {
  if (!leaves) return null;
  const auto = leaves.get('AutoChannelEnable');
  const ch = leaves.get('Channel');
  if (ch && ch !== '0') return ch;
  if (auto && /^(1|true)$/i.test(auto)) return 'Auto';
  return ch && ch !== '' ? ch : null;
}

const PASSWORD_LEAVES = [
  'PreSharedKey.1.KeyPassphrase',
  'KeyPassphrase',
  'Security.KeyPassphrase',
  'PreSharedKey.1.PreSharedKey',
];

/**
 * Prefer KeyPassphrase when that node exists, even if the router left it
 * blank. PreSharedKey is only the fallback when KeyPassphrase was not reported.
 */
function passwordField(
  prefix: string,
  leaves: Map<string, string> | undefined,
  fallbackLeaf: string
): { path: string; value: string | null; writeOnly: boolean } {
  if (leaves) {
    for (const name of PASSWORD_LEAVES) {
      if (!leaves.has(name)) continue;
      const raw = leaves.get(name) ?? '';
      const empty = raw.trim() === '';
      return { path: `${prefix}.${name}`, value: empty ? null : raw, writeOnly: empty };
    }
  }
  return { path: `${prefix}.${fallbackLeaf}`, value: null, writeOnly: true };
}

function bandFromRf(rf: string | null, channel: string | null): '2.4 GHz' | '5 GHz' | null {
  if (rf) {
    if (/5/.test(rf) && /g|hz|band/i.test(rf)) return '5 GHz';
    if (/2\.?4/.test(rf)) return '2.4 GHz';
  }
  const ch = Number(channel);
  if (Number.isFinite(ch) && ch >= 36) return '5 GHz';
  if (Number.isFinite(ch) && ch >= 1 && ch <= 14) return '2.4 GHz';
  return null;
}

function bandForTr098(instance: string, leaves: Map<string, string>, instances: string[]): AcsWifiRadio['band'] {
  const fromRadio = bandFromRf(
    leaf(leaves, 'X_HW_RFBand') ||
      leaf(leaves, 'OperatingFrequencyBand') ||
      leaf(leaves, 'X_ZTE-COM_RFBand') ||
      leaf(leaves, 'X_FH_RFBand'),
    leaf(leaves, 'Channel')
  );
  if (fromRadio) return fromRadio;
  if (instance === '5') return '5 GHz';
  if (instance === '1') return '2.4 GHz';
  // Huawei uses .5 for 5 GHz and .2–.4 as extra 2.4 GHz SSIDs.
  // Other CPEs put 5 GHz on .2 or .3.
  if (instances.includes('5')) {
    if (instance === '2' || instance === '3' || instance === '4') return '2.4 GHz';
  } else if (instance === '2' || instance === '3') {
    return '5 GHz';
  }
  return 'Unknown';
}

function compareInstance(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a.localeCompare(b);
}

function collectOptical(params: AcsParam[]): AcsOptical {
  const optical: AcsOptical = {
    rxDbm: null,
    txDbm: null,
    rxDisplay: null,
    txDisplay: null,
    temperature: null,
    voltage: null,
    biasCurrent: null,
    rxPath: null,
    txPath: null,
  };
  const looksOptical = /optical|gpon|epon|poninterface|x_zte|x_fh_|x_hw_|x_gpon|x_ct-com|x_cmcc|wanpon|transceiver|interafceconfig/i;
  for (const p of params) {
    if (!looksOptical.test(p.path) || p.value === '') continue;
    const leafName = p.path.split('.').pop() || '';
    if (optical.rxDbm == null && /^(RXPower|RxPower|RxOpticalPower|OpticalSignalLevel|ReceivedOpticalPower|ReceivedPower|OpticalRxPower)$/i.test(leafName)) {
      const dbm = opticalRawToDbm(p.value, { role: 'rx' });
      if (dbm != null) {
        optical.rxDbm = dbm;
        optical.rxDisplay = formatDbm(dbm);
        optical.rxPath = p.path;
      }
    } else if (optical.txDbm == null && /^(TXPower|TxPower|TxOpticalPower|TransmitOpticalLevel|TransmitOpticalPower|TransmitPower|OpticalTxPower)$/i.test(leafName)) {
      const dbm = opticalRawToDbm(p.value, { role: 'tx' });
      if (dbm != null) {
        optical.txDbm = dbm;
        optical.txDisplay = formatDbm(dbm);
        optical.txPath = p.path;
      }
    } else if (optical.temperature == null && /temperature/i.test(leafName)) {
      const mode = /InterafceConfig/i.test(p.path) ? 'dom256' : 'auto';
      optical.temperature = formatTemperature(p.value, mode);
    } else if (optical.voltage == null && /volt(?:age|tage)|vottage/i.test(leafName)) {
      optical.voltage = formatVoltage(p.value, leafName);
    } else if (optical.biasCurrent == null && /bias/i.test(leafName)) {
      // Bias above 200 is treated as µA (12000 → 12 mA), matching
      // X_HW_GponInterfaceConfig. 2 µA DOM units are not applied: they would
      // double readings the rest of the fleet already shows correctly.
      optical.biasCurrent = formatBias(p.value);
    }
  }
  return optical;
}

function pushWan(rows: AcsWanLink[], row: AcsWanLink) {
  const ip = usefulIp(row.externalIp);
  const username = row.username;
  if (!username && !ip && !isUpStatus(row.status)) return;
  if (rows.some((r) => r.id === row.id)) return;
  if (ip && username && rows.some((r) => r.username === username && usefulIp(r.externalIp) === ip)) return;
  if (ip && !username && rows.some((r) => usefulIp(r.externalIp) === ip)) return;
  rows.push({ ...row, externalIp: ip });
}

function collectWan(params: AcsParam[]): AcsWanLink[] {
  const rows: AcsWanLink[] = [];
  const tr098 = groupBy(
    params,
    /^(InternetGatewayDevice\.WANDevice\.\d+\.WANConnectionDevice\.\d+\.WAN(?:PPP|IP)Connection\.\d+)\.(.+)$/
  );
  for (const [prefix, leaves] of tr098) {
    const kind: AcsWanLink['kind'] = prefix.includes('WANPPPConnection') ? 'pppoe' : 'ip';
    pushWan(rows, {
      id: prefix,
      kind,
      name: leaf(leaves, 'Name') || leaf(leaves, 'ConnectionType'),
      status: leaf(leaves, 'ConnectionStatus') || leaf(leaves, 'Status'),
      externalIp: leaf(leaves, 'ExternalIPAddress'),
      username: kind === 'pppoe' ? leaf(leaves, 'Username') : null,
      mac: leaf(leaves, 'MACAddress'),
      uptime: formatAcsUptime(leaf(leaves, 'Uptime')),
    });
  }

  const ppp = groupBy(params, /^(Device\.PPP\.Interface\.\d+)\.(.+)$/);
  for (const [prefix, leaves] of ppp) {
    pushWan(rows, {
      id: prefix,
      kind: 'pppoe',
      name: leaf(leaves, 'Name') || leaf(leaves, 'Alias'),
      status: leaf(leaves, 'ConnectionStatus') || leaf(leaves, 'Status'),
      externalIp: leaf(leaves, 'IPCP.LocalIPAddress'),
      username: leaf(leaves, 'Username'),
      mac: leaf(leaves, 'MACAddress'),
      uptime: formatAcsUptime(leaf(leaves, 'Uptime')),
    });
  }

  const ipIf = groupBy(params, /^(Device\.IP\.Interface\.\d+)\.(.+)$/);
  for (const [prefix, leaves] of ipIf) {
    const name = leaf(leaves, 'Name') || leaf(leaves, 'Alias');
    const status = leaf(leaves, 'Status');
    for (const [nameLeaf, value] of leaves) {
      const m = nameLeaf.match(/^IPv4Address\.(\d+)\.IPAddress$/);
      if (!m || !usefulIp(value)) continue;
      const type = leaf(leaves, `IPv4Address.${m[1]}.AddressingType`);
      const ip = usefulIp(value);
      const wanNamed = !!name && /wan|ppp|internet|pon/i.test(name);
      const lanNamed = !!name && /^(lan|br-?lan|bridge|loopback|lo)(\d+)?$/i.test(name.trim());
      const privateIp = !!ip && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.|127\.)/.test(ip);
      if (lanNamed) continue;
      if (!wanNamed && type !== 'IPCP' && privateIp) continue;
      if (!wanNamed && !isUpStatus(status) && type !== 'IPCP') continue;
      pushWan(rows, {
        id: `${prefix}.IPv4Address.${m[1]}`,
        kind: type === 'IPCP' ? 'pppoe' : 'ip',
        name,
        status,
        externalIp: ip,
        username: null,
        mac: leaf(leaves, 'MACAddress'),
        uptime: null,
      });
    }
  }

  rows.sort((a, b) => Number(isUpStatus(b.status)) - Number(isUpStatus(a.status)));
  return rows;
}

function collectWifi(params: AcsParam[]): AcsWifiRadio[] {
  const radios: AcsWifiRadio[] = [];
  const wlans = groupBy(params, /^(InternetGatewayDevice\.LANDevice\.\d+\.WLANConfiguration\.\d+)\.(.+)$/);
  const instances = [...wlans.keys()].map(instanceOf);
  for (const [prefix, leaves] of wlans) {
    const ssid = leaf(leaves, 'SSID');
    const enabled = enabledLabel(leaf(leaves, 'Enable'));
    if (!ssid && !enabled) continue;
    const instance = instanceOf(prefix);
    const pass = passwordField(prefix, leaves, 'PreSharedKey.1.KeyPassphrase');
    radios.push({
      id: prefix,
      instance,
      band: bandForTr098(instance, leaves, instances),
      ssid,
      ssidPath: leaves.has('SSID') ? `${prefix}.SSID` : null,
      enabled,
      channel: channelLabel(leaves),
      passwordPath: pass.path,
      passwordValue: pass.value,
      passwordWriteOnly: pass.writeOnly,
    });
  }

  const ssids = groupBy(params, /^(Device\.WiFi\.SSID\.\d+)\.(.+)$/);
  const aps = groupBy(params, /^(Device\.WiFi\.AccessPoint\.\d+)\.(.+)$/);
  const radioNodes = groupBy(params, /^(Device\.WiFi\.Radio\.\d+)\.(.+)$/);
  for (const [prefix, leaves] of ssids) {
    const ssid = leaf(leaves, 'SSID');
    const enabled = enabledLabel(leaf(leaves, 'Enable'));
    if (!ssid && !enabled) continue;
    const instance = instanceOf(prefix);
    const lower = leaf(leaves, 'LowerLayers') || '';
    const radioPrefix =
      lower
        .split(',')
        .map((s) => s.trim().replace(/\.$/, ''))
        .find((s) => /^Device\.WiFi\.Radio\.\d+$/.test(s)) || null;
    const radioLeaves = radioPrefix ? radioNodes.get(radioPrefix) : radioNodes.get(`Device.WiFi.Radio.${instance}`);
    const apEntry =
      [...aps.entries()].find(([, apLeaves]) => refsSsid(apLeaves.get('SSIDReference') || '', prefix)) ||
      [...aps.entries()].find(([apPrefix]) => instanceOf(apPrefix) === instance);
    const apPrefix = apEntry?.[0] || `Device.WiFi.AccessPoint.${instance}`;
    const apLeaves = apEntry?.[1];
    const pass = passwordField(apPrefix, apLeaves, 'Security.KeyPassphrase');
    const channel = channelLabel(radioLeaves);
    const band =
      bandFromRf(leaf(radioLeaves, 'OperatingFrequencyBand'), channel) ||
      (instance === '1' ? '2.4 GHz' : instance === '2' || instance === '5' ? '5 GHz' : 'Unknown');
    radios.push({
      id: prefix,
      instance,
      band,
      ssid,
      ssidPath: leaves.has('SSID') ? `${prefix}.SSID` : null,
      enabled: enabled || enabledLabel(leaf(apLeaves, 'Enable')),
      channel,
      passwordPath: pass.path,
      passwordValue: pass.value,
      passwordWriteOnly: pass.writeOnly,
    });
  }

  radios.sort((a, b) => compareInstance(a.instance, b.instance) || a.band.localeCompare(b.band));
  return radios;
}

function hostIsActive(raw: string | undefined): boolean {
  if (raw == null || raw.trim() === '') return true;
  return /^(1|true|active|online)$/i.test(raw.trim());
}

function collectHosts(params: AcsParam[]): AcsLanHost[] {
  const hosts: AcsLanHost[] = [];
  const groups = [
    ...groupBy(params, /^(InternetGatewayDevice\.LANDevice\.\d+\.Hosts\.Host\.\d+)\.(.+)$/),
    ...groupBy(params, /^(Device\.Hosts\.Host\.\d+)\.(.+)$/),
  ];
  for (const [, leaves] of groups) {
    if (!hostIsActive(leaves.get('Active'))) continue;
    const hostname = leaf(leaves, 'HostName') || leaf(leaves, 'Name');
    const ip = leaf(leaves, 'IPAddress');
    const mac = leaf(leaves, 'MACAddress') || leaf(leaves, 'PhysAddress');
    if (!hostname && !ip && !mac) continue;
    hosts.push({
      hostname,
      ip,
      mac,
      interfaceType: leaf(leaves, 'InterfaceType') || leaf(leaves, 'Layer2Interface') || leaf(leaves, 'Layer1Interface'),
      active: true,
    });
  }
  return hosts;
}

export function extractAcsTelemetry(doc: unknown): AcsTelemetry {
  const params = collectParams(doc);
  const model = acsDataModel(doc);
  const uptimeRaw = firstValue(params, [
    'InternetGatewayDevice.DeviceInfo.UpTime',
    'Device.DeviceInfo.UpTime',
  ]);
  return {
    dataModel: model,
    dataModelLabel: dataModelLabel(model),
    sparse: model == null || paramsLookSparse(params),
    lastInform: lastInformOf(doc),
    device: {
      manufacturer:
        firstValue(params, [
          'InternetGatewayDevice.DeviceInfo.Manufacturer',
          'Device.DeviceInfo.Manufacturer',
        ]) || deviceIdMeta(doc, '_Manufacturer'),
      model:
        firstValue(params, [
          'InternetGatewayDevice.DeviceInfo.ModelName',
          'InternetGatewayDevice.DeviceInfo.ProductClass',
          'Device.DeviceInfo.ModelName',
          'Device.DeviceInfo.ProductClass',
        ]) || deviceIdMeta(doc, '_ProductClass'),
      serialNumber:
        firstValue(params, [
          'InternetGatewayDevice.DeviceInfo.SerialNumber',
          'Device.DeviceInfo.SerialNumber',
        ]) || deviceIdMeta(doc, '_SerialNumber'),
      softwareVersion: firstValue(params, [
        'InternetGatewayDevice.DeviceInfo.SoftwareVersion',
        'Device.DeviceInfo.SoftwareVersion',
      ]),
      hardwareVersion: firstValue(params, [
        'InternetGatewayDevice.DeviceInfo.HardwareVersion',
        'Device.DeviceInfo.HardwareVersion',
      ]),
      uptime: formatAcsUptime(uptimeRaw),
    },
    optical: collectOptical(params),
    wan: collectWan(params),
    wifi: collectWifi(params),
    hosts: collectHosts(params),
  };
}
