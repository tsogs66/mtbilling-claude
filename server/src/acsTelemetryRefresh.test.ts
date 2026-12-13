import assert from 'node:assert/strict';
import { initSchema, migrate, seed } from './db.js';
import { clampTelemetryRefreshHours, initGenieacs, saveAcsConfig } from './genieacs.js';
import {
  ACS_TELEMETRY_CHANNEL,
  ACS_TELEMETRY_TAG_TR098,
  ACS_TELEMETRY_TAG_TR181,
  acsTelemetryIntervalMs,
  acsTelemetryPresetMatches,
  acsTelemetryPresets,
  acsTelemetryRefreshPaths,
  acsTelemetryRefreshStatus,
  acsTelemetryScriptDeclares,
  acsTelemetryScriptHeader,
  acsTelemetryScriptMatches,
  assertAcsTelemetryScriptCompiles,
  buildAcsTelemetryPreset,
  buildAcsTelemetryProvisionScript,
  ensureTelemetryModelTags,
  isAcsOpticalObjectName,
  restartAcsTelemetryTagScheduler,
  syncAcsTelemetryRefresh,
  tagAcsTelemetryDevices,
  telemetryModelForDocument,
} from './acsTelemetryRefresh.js';

initSchema();
migrate();
seed();
initGenieacs();

assert.equal(clampTelemetryRefreshHours(undefined), 12);
assert.equal(clampTelemetryRefreshHours(0), 12);
assert.equal(clampTelemetryRefreshHours(1.6), 2);
assert.equal(clampTelemetryRefreshHours(999), 168);
assert.equal(clampTelemetryRefreshHours(12), 12);
assert.equal(acsTelemetryIntervalMs(12), 43_200_000);

assert.equal(isAcsOpticalObjectName('X_GponInterafceConfig'), true);
assert.equal(isAcsOpticalObjectName('X_HW_EponInterfaceConfig'), true);
assert.equal(isAcsOpticalObjectName('X_ZTE-COM_WANPONInterfaceConfig'), true);
assert.equal(isAcsOpticalObjectName('X_CT-COM_GponInterfaceConfig'), true);
assert.equal(isAcsOpticalObjectName('Optical'), true);
assert.equal(isAcsOpticalObjectName('WANConnectionDevice'), false);
assert.equal(isAcsOpticalObjectName('X_HW_WLAN'), false);
assert.equal(isAcsOpticalObjectName('DeviceInfo'), false);

assert.equal(
  telemetryModelForDocument({
    'InternetGatewayDevice.ManagementServer.ConnectionRequestURL': { _value: 'http://ont' },
  }),
  'tr098'
);
assert.equal(
  telemetryModelForDocument({ 'Device.ManagementServer.ConnectionRequestURL': { _value: 'http://tr181' } }),
  'tr181'
);
assert.equal(telemetryModelForDocument({ DeviceID: { ID: { _value: 'x' } } }), null);

const VENDOR_OPTICAL = [
  'X_GponInterafceConfig',
  'X_HW_GponInterfaceConfig',
  'X_HW_EponInterfaceConfig',
  'X_ZTE-COM',
  'X_FH_',
  'X_CT-COM',
  'X_CMCC',
];

function assertScriptShape(model: 'tr098' | 'tr181', hours: number) {
  const script = buildAcsTelemetryProvisionScript(model, hours);
  assertAcsTelemetryScriptCompiles(script);
  const header = acsTelemetryScriptHeader(script);
  assert.equal(header?.model, model);
  assert.equal(header?.intervalMs, acsTelemetryIntervalMs(hours));
  assert.match(script, new RegExp(`Date\\.now\\(${acsTelemetryIntervalMs(hours)}\\)`));
  assert.match(script, /function isOpticalName/);
  assert.ok(!script.includes('refreshObject'), script);
  assert.ok(!script.includes('connection_request'), script);
  assert.ok(!/6 CONNECTION REQUEST/.test(script));
  for (const forbidden of VENDOR_OPTICAL) {
    assert.ok(!script.includes(forbidden), `${model} script names ${forbidden}`);
  }
  const declared = acsTelemetryScriptDeclares(script);
  assert.ok(declared.length > 0, script);
  for (const path of declared) {
    assert.ok(!path.endsWith('.'), path);
    assert.ok(!path.includes('..'), path);
  }
  for (const path of acsTelemetryRefreshPaths(model)) {
    assert.ok(script.includes(JSON.stringify(path)), path);
    assert.ok(!path.endsWith('.'), path);
  }
  assert.match(script, /refresh\(path \+ "\.\*"\)/);
  assert.match(script, /path\.charAt\(path\.length - 1\) === "\."/);
  if (model === 'tr098') {
    assert.ok(!script.includes('declare("Device.'), script);
    assert.ok(script.includes('InternetGatewayDevice.WANDevice.*.*'));
  } else {
    assert.ok(!script.includes('InternetGatewayDevice'), script);
    assert.ok(script.includes('declare("Device.*"'));
  }
  return script;
}

const script098 = assertScriptShape('tr098', 12);
const script181 = assertScriptShape('tr181', 24);
assert.ok(acsTelemetryScriptMatches(script098, 'tr098', 12));
assert.ok(!acsTelemetryScriptMatches(script098, 'tr098', 6));
assert.ok(!acsTelemetryScriptMatches(script181, 'tr181', 12));

const presets = acsTelemetryPresets();
assert.equal(presets.length, 4);
const events = new Set<string>();
for (const { name, preset } of presets) {
  assert.equal(preset.channel, ACS_TELEMETRY_CHANNEL);
  assert.equal(preset.weight, 0);
  assert.equal(Object.keys(preset.events).length, 1, name);
  const event = Object.keys(preset.events)[0];
  assert.ok(event === '2 PERIODIC' || event === '1 BOOT', event);
  events.add(`${name}:${event}`);
  assert.ok(!('6 CONNECTION REQUEST' in preset.events));
  assert.match(preset.precondition, /^Tags\.mtbilling_dm_tr(098|181) = true$/);
  assert.equal(preset.configurations.length, 1);
  assert.equal(preset.configurations[0].type, 'provision');
  assert.ok(preset.configurations[0].name.startsWith('mtbilling-telemetry-tr'));
  assert.ok(acsTelemetryPresetMatches({ ...preset, _id: name }, preset));
  assert.ok(!acsTelemetryPresetMatches({ ...preset, channel: 'default' }, preset));
}
assert.ok(events.has('mtbilling-telemetry-tr098-periodic:2 PERIODIC'));
assert.ok(events.has('mtbilling-telemetry-tr098-boot:1 BOOT'));
assert.ok(events.has('mtbilling-telemetry-tr181-periodic:2 PERIODIC'));
assert.ok(events.has('mtbilling-telemetry-tr181-boot:1 BOOT'));
assert.equal(buildAcsTelemetryPreset('other'), null);

saveAcsConfig({
  enabled: true,
  nbiUrl: 'http://127.0.0.1:7557',
  autolinkEnabled: false,
  telemetryRefreshEnabled: false,
  telemetryRefreshHours: 12,
});

type Call = { url: string; method: string; body?: string; contentType?: string };
const calls: Call[] = [];
const provisions = new Map<string, string>();
const presetStore = new Map<string, Record<string, unknown>>();
let devices: Record<string, unknown>[] = [];
let failProvisionPut: string | null = null;
const originalFetch = globalThis.fetch;

function pathOf(url: string): { pathname: string; query: URLSearchParams } {
  const u = new URL(url);
  return { pathname: u.pathname.replace(/\/+$/, '') || '/', query: u.searchParams };
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = String(init?.method || 'GET').toUpperCase();
  const body = init?.body == null ? undefined : String(init.body);
  const contentType = new Headers(init?.headers).get('content-type') || '';
  calls.push({ url, method, body, contentType });
  const { pathname, query } = pathOf(url);

  if (method === 'PUT' && pathname.startsWith('/provisions/')) {
    if (failProvisionPut) {
      return new Response(failProvisionPut, { status: 400, headers: { 'Content-Type': 'text/plain' } });
    }
    const name = decodeURIComponent(pathname.slice('/provisions/'.length));
    provisions.set(name, body || '');
    return new Response('', { status: 200 });
  }
  if (method === 'PUT' && pathname.startsWith('/presets/')) {
    const name = decodeURIComponent(pathname.slice('/presets/'.length));
    presetStore.set(name, JSON.parse(body || '{}') as Record<string, unknown>);
    return new Response('', { status: 200 });
  }
  if (method === 'DELETE' && pathname.startsWith('/provisions/')) {
    const name = decodeURIComponent(pathname.slice('/provisions/'.length));
    const gone = provisions.delete(name);
    return new Response(gone ? '' : 'missing', { status: gone ? 200 : 404 });
  }
  if (method === 'DELETE' && pathname.startsWith('/presets/')) {
    const name = decodeURIComponent(pathname.slice('/presets/'.length));
    const gone = presetStore.delete(name);
    return new Response(gone ? '' : 'missing', { status: gone ? 200 : 404 });
  }
  if (method === 'GET' && (pathname === '/provisions' || pathname === '/presets')) {
    const wanted = JSON.parse(query.get('query') || '{}') as { _id?: string };
    const source = pathname === '/provisions' ? provisions : presetStore;
    const rows = [...source.entries()]
      .filter(([id]) => !wanted._id || id === wanted._id)
      .map(([id, value]) =>
        pathname === '/provisions' ? { _id: id, script: value } : { _id: id, ...(value as object) }
      );
    return new Response(JSON.stringify(rows), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (method === 'GET' && pathname === '/devices') {
    return new Response(JSON.stringify(devices), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  const tag = pathname.match(/^\/devices\/([^/]+)\/tags\/([^/]+)$/);
  if (tag && (method === 'POST' || method === 'DELETE')) {
    const id = decodeURIComponent(tag[1]);
    const name = decodeURIComponent(tag[2]);
    const doc = devices.find((d) => String(d._id) === id);
    if (!doc) return new Response('No such device', { status: 404 });
    const tags = new Set(Array.isArray(doc._tags) ? (doc._tags as string[]) : []);
    if (method === 'POST') tags.add(name);
    else tags.delete(name);
    doc._tags = [...tags];
    return new Response('', { status: 200 });
  }
  return new Response(JSON.stringify({ message: 'not found' }), {
    status: 404,
    headers: { 'Content-Type': 'application/json' },
  });
}) as typeof fetch;

try {
  let status = await acsTelemetryRefreshStatus();
  assert.equal(status.status, 'not_installed');
  assert.equal(status.enabled, false);

  saveAcsConfig({ telemetryRefreshEnabled: true, telemetryRefreshHours: 12 });
  calls.length = 0;
  const installed = await syncAcsTelemetryRefresh();
  assert.equal(installed.ok, true, installed.error);
  assert.equal(installed.status, 'installed');
  assert.equal(installed.tagging, 'started');
  await tagAcsTelemetryDevices();
  const provisionPuts = calls.filter((c) => c.method === 'PUT' && c.url.includes('/provisions/'));
  const presetPuts = calls.filter((c) => c.method === 'PUT' && c.url.includes('/presets/'));
  assert.equal(provisionPuts.length, 2);
  assert.equal(presetPuts.length, 4);
  assert.ok(provisionPuts.every((c) => c.body?.startsWith('// mt-billing-telemetry')));
  assert.ok(provisionPuts.every((c) => c.contentType?.includes('text/plain')));
  assert.ok(!provisionPuts.some((c) => c.body?.startsWith('{')));
  assert.ok(presetPuts.every((c) => c.contentType?.includes('application/json')));
  assert.ok(provisionPuts.some((c) => c.body?.includes('Date.now(43200000)')));
  assert.ok(!calls.some((c) => c.url.includes('/tasks')), 'install does not queue a CPE task');
  status = await acsTelemetryRefreshStatus();
  assert.equal(status.status, 'installed');
  assert.deepEqual(status.provisions.sort(), ['mtbilling-telemetry-tr098', 'mtbilling-telemetry-tr181']);
  assert.equal(status.presets.length, 4);

  const huaweiId = '00259E-HG8145X6%2D10-48575443075EF0B2';
  devices = [
    {
      _id: huaweiId,
      _tags: [ACS_TELEMETRY_TAG_TR181],
      InternetGatewayDevice: { ManagementServer: { ConnectionRequestURL: { _value: 'http://ont' } } },
    },
    {
      _id: 'TR181-CPE',
      Device: { ManagementServer: { ConnectionRequestURL: { _value: 'http://tr181' } } },
    },
    { _id: 'BARE-CPE', _lastInform: '2026-12-13T00:00:00.000Z' },
  ];
  calls.length = 0;
  const tagged = await ensureTelemetryModelTags(devices);
  assert.equal(tagged.tagged, 2);
  assert.equal(tagged.cleared, 1);
  assert.ok((devices[0]._tags as string[]).includes(ACS_TELEMETRY_TAG_TR098));
  assert.ok(!(devices[0]._tags as string[]).includes(ACS_TELEMETRY_TAG_TR181));
  assert.deepEqual(devices[1]._tags, [ACS_TELEMETRY_TAG_TR181]);
  assert.equal(devices[2]._tags, undefined);
  const tagPost = calls.find((c) => c.method === 'POST' && c.url.includes('/tags/'));
  assert.ok(tagPost?.url.includes(encodeURIComponent(huaweiId)), tagPost?.url);
  assert.ok(!calls.some((c) => c.method === 'POST' && c.url.includes('/tasks')));

  provisions.set('mtbilling-telemetry-tr098', buildAcsTelemetryProvisionScript('tr098', 6));
  status = await acsTelemetryRefreshStatus();
  assert.equal(status.status, 'out_of_date');

  saveAcsConfig({ telemetryRefreshHours: 6 });
  const repaired = await syncAcsTelemetryRefresh();
  assert.equal(repaired.ok, true, repaired.error);
  assert.equal(repaired.status, 'installed');
  assert.match(provisions.get('mtbilling-telemetry-tr098') || '', /Date\.now\(21600000\)/);
  await tagAcsTelemetryDevices();

  presetStore.delete('mtbilling-telemetry-tr181-boot');
  assert.equal((await acsTelemetryRefreshStatus()).status, 'out_of_date');
  assert.equal((await syncAcsTelemetryRefresh()).status, 'installed');
  assert.ok(presetStore.has('mtbilling-telemetry-tr181-boot'));

  failProvisionPut = 'SyntaxError: Unexpected token';
  saveAcsConfig({ telemetryRefreshHours: 12 });
  const rejected = await syncAcsTelemetryRefresh();
  assert.equal(rejected.ok, false);
  assert.match(rejected.error || '', /SyntaxError/);
  failProvisionPut = null;

  saveAcsConfig({ telemetryRefreshEnabled: false });
  const removed = await syncAcsTelemetryRefresh();
  assert.equal(removed.ok, true, removed.error);
  assert.equal(removed.status, 'not_installed');
  assert.equal(removed.tagging, 'skipped');
  assert.equal(provisions.size, 0);
  assert.equal(presetStore.size, 0);
  calls.length = 0;
  const removedAgain = await syncAcsTelemetryRefresh();
  assert.equal(removedAgain.ok, true, removedAgain.error);
  assert.ok(calls.filter((c) => c.method === 'DELETE').length >= 6);
  assert.equal((await acsTelemetryRefreshStatus()).status, 'not_installed');

  saveAcsConfig({ enabled: false, telemetryRefreshEnabled: true });
  calls.length = 0;
  const blocked = await syncAcsTelemetryRefresh();
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 'unavailable');
  assert.match(blocked.error || '', /Enable TR-069/);
  assert.equal(calls.length, 0);
} finally {
  saveAcsConfig({ enabled: true, telemetryRefreshEnabled: false, autolinkEnabled: false });
  restartAcsTelemetryTagScheduler();
  await tagAcsTelemetryDevices();
  globalThis.fetch = originalFetch;
}

console.log('acsTelemetryRefresh.test.ts: ok');
