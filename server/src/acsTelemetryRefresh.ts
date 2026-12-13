/**
 * Keep ONU/CPE telemetry fresh with a GenieACS provision, not a connection request.
 *
 * GenieACS v1.2 runs the provision on the CPE's own inform. `Date.now(step)` is
 * the engine's interval clock (stable for the whole session, and shifted per
 * device), so a value is re-read only when its cached timestamp falls outside
 * the current bucket. A 300-second inform does not open extra CWMP work while
 * the copy is still fresh, and nothing here sends a connection request.
 *
 * A missing path is not remembered after CWMP 9005: GenieACS clears it and
 * tries again until the session faults with too_many_commits. The script
 * therefore never names a vendor optical object. It learns children with a
 * wildcard and only refreshes objects that are already on the device.
 * TR-098 and TR-181 are separate presets gated by a tag, so a Huawei ONU is
 * never asked for `Device.*` (that missing root is discovered from the ACS
 * root and can stall the session).
 */

import * as vm from 'node:vm';
import { acsDataModel, acsRequest, publicAcsConfig } from './genieacs.js';

export const ACS_TELEMETRY_SCRIPT_REVISION = 1;
export const ACS_TELEMETRY_CHANNEL = 'mtbilling-telemetry';
export const ACS_TELEMETRY_TAG_TR098 = 'mtbilling_dm_tr098';
export const ACS_TELEMETRY_TAG_TR181 = 'mtbilling_dm_tr181';
export const ACS_TELEMETRY_PROVISION_TR098 = 'mtbilling-telemetry-tr098';
export const ACS_TELEMETRY_PROVISION_TR181 = 'mtbilling-telemetry-tr181';

/** GenieACS preset events are AND-ed, so each inform event gets its own preset. */
const ACS_TELEMETRY_EVENTS = ['2 PERIODIC', '1 BOOT'] as const;

const TR098_REFRESH_PATHS = [
  'InternetGatewayDevice.DeviceInfo.*',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.*',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.*',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.*',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.PreSharedKey.*.*',
  'InternetGatewayDevice.LANDevice.*.Hosts.Host.*.*',
];

const TR181_REFRESH_PATHS = [
  'Device.DeviceInfo.*',
  'Device.PPP.Interface.*.*',
  'Device.PPP.Interface.*.IPCP.*',
  'Device.IP.Interface.*.*',
  'Device.IP.Interface.*.IPv4Address.*.*',
  'Device.WiFi.SSID.*.*',
  'Device.WiFi.Radio.*.*',
  'Device.WiFi.AccessPoint.*.*',
  'Device.WiFi.AccessPoint.*.Security.*',
  'Device.Hosts.Host.*.*',
];

export type AcsTelemetryModel = 'tr098' | 'tr181';

export type AcsTelemetryPreset = {
  weight: number;
  channel: string;
  events: Record<string, boolean>;
  precondition: string;
  configurations: { type: 'provision'; name: string }[];
};

export type AcsTelemetryInstallState = 'installed' | 'not_installed' | 'out_of_date' | 'unavailable';

export type AcsTelemetryStatus = {
  status: AcsTelemetryInstallState;
  enabled: boolean;
  hours: number;
  error?: string;
  provisions: string[];
  presets: string[];
};

export type AcsTelemetrySyncResult = AcsTelemetryStatus & {
  ok: boolean;
  tagging?: 'started' | 'skipped';
};

type StoredProvision = { _id?: string; script?: string };
type StoredPreset = AcsTelemetryPreset & { _id?: string };

/** True for an optical object name, not for a normal WAN or Wi-Fi child. */
export function isAcsOpticalObjectName(name: string): boolean {
  if (/^optical$/i.test(name)) return true;
  if (!/^X_/i.test(name)) return false;
  return /gpon|epon|optical|poninterface|wanpon|interafceconfig/i.test(name);
}

export function acsTelemetryRefreshPaths(model: AcsTelemetryModel): string[] {
  return model === 'tr098' ? [...TR098_REFRESH_PATHS] : [...TR181_REFRESH_PATHS];
}

export function acsTelemetryDiscoveryPath(model: AcsTelemetryModel): string {
  return model === 'tr098' ? 'InternetGatewayDevice.WANDevice.*.*' : 'Device.*';
}

export function acsTelemetryIntervalMs(hours: number): number {
  return hours * 60 * 60 * 1000;
}

function provisionName(model: AcsTelemetryModel): string {
  return model === 'tr098' ? ACS_TELEMETRY_PROVISION_TR098 : ACS_TELEMETRY_PROVISION_TR181;
}

function tagForModel(model: AcsTelemetryModel): string {
  return model === 'tr098' ? ACS_TELEMETRY_TAG_TR098 : ACS_TELEMETRY_TAG_TR181;
}

/**
 * Provision source for one data model.
 * `Date.now(step)` is GenieACS's own "refresh every step milliseconds" clock.
 * It stays constant across the commit iterations of one session, and the
 * engine offsets it per device so the fleet does not re-read on the same inform.
 */
export function buildAcsTelemetryProvisionScript(model: AcsTelemetryModel, hours: number): string {
  const ms = acsTelemetryIntervalMs(hours);
  const paths = acsTelemetryRefreshPaths(model)
    .map((path) => `refresh(${JSON.stringify(path)});`)
    .join('\n');
  const discovery = JSON.stringify(acsTelemetryDiscoveryPath(model));
  return `// mt-billing-telemetry ${ACS_TELEMETRY_SCRIPT_REVISION} ${model} ${ms}
// Age-based telemetry refresh. Runs on the CPE inform. Date.now(step) re-reads
// a value only when the cached timestamp is outside this device's interval
// bucket, so a 5-minute inform does not fetch fresh data. Optical objects are
// taken from names already discovered on the device.
const refreshAt = Date.now(${ms});
function refresh(path) {
  declare(path, { path: refreshAt, value: refreshAt });
}
function isOpticalName(name) {
  if (/^optical$/i.test(name)) return true;
  if (!/^X_/i.test(name)) return false;
  return /gpon|epon|optical|poninterface|wanpon|interafceconfig/i.test(name);
}
${paths}
const discovered = declare(${discovery}, { path: refreshAt });
for (const child of discovered) {
  const path = child.path;
  if (!path || path.charAt(path.length - 1) === "." || path.indexOf("*") !== -1) continue;
  const name = path.split(".").pop();
  if (!isOpticalName(name)) continue;
  refresh(path + ".*");
  if (/^optical$/i.test(name)) refresh(path + ".Interface.*.*");
}
`;
}

/** Compile the way GenieACS v1.2 compiles a provision (strict, wrapped function). */
export function assertAcsTelemetryScriptCompiles(script: string): void {
  new vm.Script(`"use strict";(function(){\n${script}\n})();`, { filename: 'mtbilling-telemetry.js' });
}

export function acsTelemetryPresetNames(): string[] {
  const names: string[] = [];
  for (const model of ['tr098', 'tr181'] as const) {
    for (const event of ACS_TELEMETRY_EVENTS) {
      const slug = event === '2 PERIODIC' ? 'periodic' : 'boot';
      names.push(`mtbilling-telemetry-${model}-${slug}`);
    }
  }
  return names;
}

export function buildAcsTelemetryPreset(name: string): AcsTelemetryPreset | null {
  const match = name.match(/^mtbilling-telemetry-(tr098|tr181)-(periodic|boot)$/);
  if (!match) return null;
  const model = match[1] as AcsTelemetryModel;
  const event = match[2] === 'periodic' ? '2 PERIODIC' : '1 BOOT';
  return {
    weight: 0,
    channel: ACS_TELEMETRY_CHANNEL,
    events: { [event]: true },
    precondition: `Tags.${tagForModel(model)} = true`,
    configurations: [{ type: 'provision', name: provisionName(model) }],
  };
}

export function acsTelemetryPresets(): { name: string; preset: AcsTelemetryPreset }[] {
  return acsTelemetryPresetNames().map((name) => {
    const preset = buildAcsTelemetryPreset(name);
    if (!preset) throw new Error(`unknown telemetry preset ${name}`);
    return { name, preset };
  });
}

function eventsEqual(a: Record<string, boolean> | undefined, b: Record<string, boolean>): boolean {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b)]);
  for (const key of keys) {
    if (Boolean(a?.[key]) !== Boolean(b[key])) return false;
  }
  return true;
}

export function acsTelemetryPresetMatches(actual: unknown, expected: AcsTelemetryPreset): boolean {
  if (!actual || typeof actual !== 'object') return false;
  const doc = actual as StoredPreset;
  const configs = Array.isArray(doc.configurations) ? doc.configurations : [];
  if (Number(doc.weight || 0) !== expected.weight) return false;
  if (String(doc.channel || '') !== expected.channel) return false;
  if (String(doc.precondition || '') !== expected.precondition) return false;
  if (!eventsEqual(doc.events, expected.events)) return false;
  if (configs.length !== expected.configurations.length) return false;
  return expected.configurations.every((want, i) => {
    const got = configs[i] as { type?: string; name?: string; args?: unknown[] };
    if (!got || got.type !== want.type || got.name !== want.name) return false;
    return !got.args || got.args.length === 0;
  });
}

export function acsTelemetryScriptHeader(
  script: string
): { revision: number; model: AcsTelemetryModel; intervalMs: number } | null {
  const line = String(script || '').split('\n')[0] || '';
  const m = line.match(/^\/\/ mt-billing-telemetry (\d+) (tr098|tr181) (\d+)\s*$/);
  if (!m) return null;
  return { revision: Number(m[1]), model: m[2] as AcsTelemetryModel, intervalMs: Number(m[3]) };
}

export function acsTelemetryScriptMatches(actual: string, model: AcsTelemetryModel, hours: number): boolean {
  return actual.replace(/\r\n/g, '\n') === buildAcsTelemetryProvisionScript(model, hours);
}

function nbiError(error: string): string {
  const text = String(error || '').trim();
  return text || 'GenieACS request failed';
}

async function nbiList(collection: 'provisions' | 'presets', id: string): Promise<
  { ok: true; rows: Record<string, unknown>[] } | { ok: false; error: string }
> {
  const r = await acsRequest('GET', `/${collection}/`, undefined, {
    query: JSON.stringify({ _id: id }),
  });
  if (!r.ok) return { ok: false, error: nbiError(r.error) };
  const rows = Array.isArray(r.data) ? (r.data as Record<string, unknown>[]) : [];
  return { ok: true, rows: rows.filter((row) => String(row._id || '') === id) };
}

async function putProvision(name: string, script: string): Promise<string | null> {
  const r = await acsRequest('PUT', `/provisions/${encodeURIComponent(name)}`, script);
  return r.ok ? null : nbiError(r.error);
}

async function putPreset(name: string, preset: AcsTelemetryPreset): Promise<string | null> {
  const r = await acsRequest('PUT', `/presets/${encodeURIComponent(name)}`, preset);
  return r.ok ? null : nbiError(r.error);
}

async function deleteResource(collection: 'provisions' | 'presets', name: string): Promise<string | null> {
  const r = await acsRequest('DELETE', `/${collection}/${encodeURIComponent(name)}`);
  if (r.ok || r.status === 404) return null;
  return nbiError(r.error);
}

export async function acsTelemetryRefreshStatus(): Promise<AcsTelemetryStatus> {
  const cfg = publicAcsConfig();
  const base = {
    enabled: cfg.telemetryRefreshEnabled,
    hours: cfg.telemetryRefreshHours,
    provisions: [] as string[],
    presets: [] as string[],
  };
  if (!cfg.enabled) {
    return { ...base, status: 'unavailable', error: 'Enable TR-069 / GenieACS in settings first.' };
  }
  const hours = cfg.telemetryRefreshHours;
  const wantedProvisions: AcsTelemetryModel[] = ['tr098', 'tr181'];
  const foundProvisions: string[] = [];
  let sawAny = false;
  let current = true;
  for (const model of wantedProvisions) {
    const name = provisionName(model);
    const listed = await nbiList('provisions', name);
    if (!listed.ok) return { ...base, status: 'unavailable', error: listed.error };
    const row = listed.rows[0] as StoredProvision | undefined;
    if (!row) {
      current = false;
      continue;
    }
    sawAny = true;
    foundProvisions.push(name);
    const script = String(row.script || '');
    if (!acsTelemetryScriptMatches(script, model, hours)) current = false;
  }
  const foundPresets: string[] = [];
  for (const { name, preset } of acsTelemetryPresets()) {
    const listed = await nbiList('presets', name);
    if (!listed.ok) return { ...base, status: 'unavailable', error: listed.error, provisions: foundProvisions };
    const row = listed.rows[0];
    if (!row) {
      current = false;
      continue;
    }
    sawAny = true;
    foundPresets.push(name);
    if (!acsTelemetryPresetMatches(row, preset)) current = false;
  }
  const status: AcsTelemetryInstallState = !sawAny ? 'not_installed' : current ? 'installed' : 'out_of_date';
  return { ...base, status, provisions: foundProvisions, presets: foundPresets };
}

async function removeAcsTelemetryResources(): Promise<string | null> {
  for (const name of acsTelemetryPresetNames()) {
    const err = await deleteResource('presets', name);
    if (err) return err;
  }
  for (const name of [ACS_TELEMETRY_PROVISION_TR098, ACS_TELEMETRY_PROVISION_TR181]) {
    const err = await deleteResource('provisions', name);
    if (err) return err;
  }
  return null;
}

async function installAcsTelemetryResources(hours: number): Promise<string | null> {
  for (const model of ['tr098', 'tr181'] as const) {
    const script = buildAcsTelemetryProvisionScript(model, hours);
    assertAcsTelemetryScriptCompiles(script);
    const err = await putProvision(provisionName(model), script);
    if (err) return err;
  }
  for (const { name, preset } of acsTelemetryPresets()) {
    const err = await putPreset(name, preset);
    if (err) return err;
  }
  return null;
}

/**
 * Install, update, or remove the provision and presets to match saved settings.
 * Tagging runs afterwards and does not fail the install: a tag only selects
 * which preset applies, and the next inform is what re-reads the CPE.
 */
export async function syncAcsTelemetryRefresh(): Promise<AcsTelemetrySyncResult> {
  try {
    return await syncAcsTelemetryRefreshBody();
  } catch (e: unknown) {
    const cfg = publicAcsConfig();
    return {
      ok: false,
      status: 'unavailable',
      enabled: cfg.telemetryRefreshEnabled,
      hours: cfg.telemetryRefreshHours,
      provisions: [],
      presets: [],
      error: e instanceof Error ? e.message : 'telemetry sync failed',
      tagging: 'skipped',
    };
  }
}

async function syncAcsTelemetryRefreshBody(): Promise<AcsTelemetrySyncResult> {
  const cfg = publicAcsConfig();
  if (!cfg.enabled) {
    return {
      ok: false,
      status: 'unavailable',
      enabled: cfg.telemetryRefreshEnabled,
      hours: cfg.telemetryRefreshHours,
      provisions: [],
      presets: [],
      error: 'Enable TR-069 / GenieACS in settings first.',
      tagging: 'skipped',
    };
  }
  const err = cfg.telemetryRefreshEnabled
    ? await installAcsTelemetryResources(cfg.telemetryRefreshHours)
    : await removeAcsTelemetryResources();
  if (err) {
    const status = await acsTelemetryRefreshStatus().catch(() => null);
    return {
      ok: false,
      status: status?.status || 'unavailable',
      enabled: cfg.telemetryRefreshEnabled,
      hours: cfg.telemetryRefreshHours,
      provisions: status?.provisions || [],
      presets: status?.presets || [],
      error: err,
      tagging: 'skipped',
    };
  }
  if (cfg.telemetryRefreshEnabled) tagAcsTelemetryDevicesSoon();
  const status = await acsTelemetryRefreshStatus();
  return {
    ...status,
    ok: cfg.telemetryRefreshEnabled ? status.status === 'installed' : status.status === 'not_installed',
    error: status.error,
    tagging: cfg.telemetryRefreshEnabled ? 'started' : 'skipped',
  };
}

export function telemetryModelForDocument(doc: unknown): AcsTelemetryModel | null {
  const model = acsDataModel(doc);
  if (model === 'tr098' || model === 'tr181') return model;
  if (!doc || typeof doc !== 'object') return null;
  // A projection can come back as flat parameter names instead of a nested tree.
  const keys = Object.keys(doc as Record<string, unknown>);
  if (keys.some((key) => key === 'InternetGatewayDevice' || key.startsWith('InternetGatewayDevice.'))) return 'tr098';
  if (keys.some((key) => key === 'Device' || key.startsWith('Device.'))) return 'tr181';
  return null;
}

function documentTags(doc: unknown): Set<string> {
  if (!doc || typeof doc !== 'object') return new Set();
  const raw = (doc as { _tags?: unknown })._tags;
  const list = Array.isArray(raw)
    ? raw.map(String)
    : typeof raw === 'string'
      ? raw.split(',').map((tag) => tag.trim())
      : [];
  return new Set(list.filter(Boolean));
}

function storedDeviceId(doc: unknown): string {
  if (!doc || typeof doc !== 'object') return '';
  return String((doc as { _id?: unknown })._id || '').trim();
}

async function setDeviceTag(storedId: string, tag: string, present: boolean): Promise<boolean> {
  const path = `/devices/${encodeURIComponent(storedId)}/tags/${encodeURIComponent(tag)}`;
  const r = await acsRequest(present ? 'POST' : 'DELETE', path);
  return r.ok || (!present && r.status === 404);
}

/**
 * Tag each device with the data model its document already shows.
 * The preset precondition reads this tag and does not query the other root,
 * so the provision never declares a tree the CPE does not have.
 */
export async function ensureTelemetryModelTags(devices: unknown[]): Promise<{ tagged: number; cleared: number }> {
  let tagged = 0;
  let cleared = 0;
  for (const doc of devices) {
    const id = storedDeviceId(doc);
    const model = telemetryModelForDocument(doc);
    if (!id || !model) continue;
    const want = tagForModel(model);
    const other = model === 'tr098' ? ACS_TELEMETRY_TAG_TR181 : ACS_TELEMETRY_TAG_TR098;
    const tags = documentTags(doc);
    if (!tags.has(want)) {
      if (await setDeviceTag(id, want, true)) tagged += 1;
    }
    if (tags.has(other)) {
      if (await setDeviceTag(id, other, false)) cleared += 1;
    }
  }
  return { tagged, cleared };
}

const TAG_PAGE = 200;
const TAG_PAGE_CAP = 25;

async function listDevicesForTagging(skip: number): Promise<unknown[] | null> {
  const projection = [
    '_id',
    '_tags',
    'InternetGatewayDevice.ManagementServer.ConnectionRequestURL',
    'Device.ManagementServer.ConnectionRequestURL',
  ].join(',');
  const projected = await acsRequest('GET', '/devices/', undefined, {
    limit: String(TAG_PAGE),
    skip: String(skip),
    projection,
  });
  if (projected.ok && Array.isArray(projected.data)) return projected.data;
  const full = await acsRequest('GET', '/devices/', undefined, {
    limit: String(TAG_PAGE),
    skip: String(skip),
  });
  if (!full.ok || !Array.isArray(full.data)) return null;
  return full.data;
}

let tagPass: Promise<{ tagged: number; cleared: number }> | null = null;

/** Page through the NBI and tag untagged CPEs. Overlapping calls share one pass. */
export function tagAcsTelemetryDevices(): Promise<{ tagged: number; cleared: number }> {
  if (tagPass) return tagPass;
  tagPass = (async () => {
    let tagged = 0;
    let cleared = 0;
    try {
      if (!publicAcsConfig().enabled || !publicAcsConfig().telemetryRefreshEnabled) {
        return { tagged, cleared };
      }
      for (let page = 0; page < TAG_PAGE_CAP; page += 1) {
        if (!publicAcsConfig().telemetryRefreshEnabled) break;
        const devices = await listDevicesForTagging(page * TAG_PAGE);
        if (!devices) break;
        const result = await ensureTelemetryModelTags(devices);
        tagged += result.tagged;
        cleared += result.cleared;
        if (devices.length < TAG_PAGE) break;
      }
    } catch (e: unknown) {
      console.error('[acs] telemetry tags', e);
    }
    return { tagged, cleared };
  })().finally(() => {
    tagPass = null;
  });
  return tagPass;
}

export function tagAcsTelemetryDevicesSoon(): void {
  void tagAcsTelemetryDevices();
}

let tagTimer: ReturnType<typeof setInterval> | null = null;
let tagStartup: ReturnType<typeof setTimeout> | null = null;

/** Re-tag new ONUs on a slow cadence. Presets stay in GenieACS either way. */
export function restartAcsTelemetryTagScheduler(): void {
  if (tagTimer) {
    clearInterval(tagTimer);
    tagTimer = null;
  }
  if (tagStartup) {
    clearTimeout(tagStartup);
    tagStartup = null;
  }
  const cfg = publicAcsConfig();
  if (!cfg.enabled || !cfg.telemetryRefreshEnabled) return;
  tagStartup = setTimeout(() => {
    tagAcsTelemetryDevicesSoon();
  }, 20_000);
  if (typeof tagStartup.unref === 'function') tagStartup.unref();
  tagTimer = setInterval(() => {
    tagAcsTelemetryDevicesSoon();
  }, 15 * 60 * 1000);
  if (typeof tagTimer.unref === 'function') tagTimer.unref();
}

export function acsTelemetryScriptDeclares(script: string): string[] {
  const out: string[] = [];
  for (const match of script.matchAll(/refresh\("([^"]+)"\)|declare\("([^"]+)"/g)) {
    const path = match[1] || match[2];
    if (path) out.push(path);
  }
  return out;
}
