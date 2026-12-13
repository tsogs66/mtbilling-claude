import assert from 'node:assert/strict';
import { initSchema, migrate, seed } from './db.js';
import {
  flattenAcsParameters,
  pickFirstParam,
  readAcsParam,
  normalizeAcsDeviceId,
  huaweiEncodedAcsDeviceId,
  acsDeviceIdLookupVariants,
  acsDeviceIdsEquivalent,
  canonicalAcsDeviceId,
  acsDataModel,
  acsDocumentIsSparse,
  acsRefreshObjectNames,
  extractAcsTelemetry,
  getAcsDevice,
  initGenieacs,
  opticalRawToDbm,
  queueSparseAcsRefresh,
  refreshAcsDevice,
  rememberAcsDeviceDocs,
  saveAcsConfig,
  setAcsParameterValues,
} from './genieacs.js';
import {
  buildProvisionTags,
  extractDeviceMatchKeys,
  normalizeMac,
  normalizeUsername,
} from './acsAutolink.js';

const sample = {
  _id: 'TEST-DEVICE',
  InternetGatewayDevice: {
    DeviceInfo: {
      SerialNumber: { _value: 'SN123', _type: 'xsd:string', _timestamp: 1 },
    },
    LANDevice: {
      '1': {
        WLANConfiguration: {
          '1': {
            SSID: { _value: 'MyWifi', _type: 'xsd:string' },
          },
        },
      },
    },
  },
};

const flat = flattenAcsParameters(sample);
assert(flat.some((p) => p.path.endsWith('SerialNumber') && p.value === 'SN123'), 'serial flattened');
assert(flat.some((p) => p.path.includes('SSID') && p.value === 'MyWifi'), 'ssid flattened');

const picked = pickFirstParam(flat, [
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID',
  'missing.path',
]);
assert(picked?.value === 'MyWifi', 'pickFirstParam');
assert(
  readAcsParam(sample, 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID')?.value === 'MyWifi',
  'readAcsParam nested path'
);

assert(normalizeUsername('  Juan.Doe  ') === 'juan.doe', 'username norm');
assert(normalizeMac('AA:BB:CC:11:22:33') === 'aabbcc112233', 'mac norm');

const tags = buildProvisionTags({
  id: 42,
  username: 'juan',
  account_number: '123456789012',
  profile: 'UNLI500',
  status: 'Active',
});
assert(tags.some((t) => t === 'mtbilling:sub:42'), 'sub tag');
assert(tags.some((t) => t === 'mtbilling:username:juan'), 'user tag');

const keys = extractDeviceMatchKeys({
  _tags: ['mtbilling:username:juan', 'mtbilling:account:123456789012'],
  InternetGatewayDevice: {
    WANDevice: {
      '1': {
        WANConnectionDevice: {
          '1': {
            WANPPPConnection: {
              '1': { Username: { _value: 'otheruser', _type: 'xsd:string' } },
            },
          },
        },
      },
    },
  },
});
assert(keys.usernames.includes('juan'), 'tag username parsed');
assert(keys.pppUsernames.includes('otheruser'), 'ppp username parsed');

assert(
  normalizeAcsDeviceId('00259E-HG8145X6%2D10-48575443075EF0B2') === '00259E-HG8145X6-10-48575443075EF0B2',
  'decode %2D in device id'
);
const variants = acsDeviceIdLookupVariants('00259E-HG8145X6%2D10-48575443075EF0B2');
assert(variants.includes('00259E-HG8145X6-10-48575443075EF0B2'), 'variant decoded');
assert(
  acsDeviceIdsEquivalent('00259E-HG8145X6%2D10-48575443075EF0B2', '00259E-HG8145X6-10-48575443075EF0B2'),
  'ids equivalent'
);
assert(
  huaweiEncodedAcsDeviceId('00259E-HG8145X6-10-48575443075EF0B2') === '00259E-HG8145X6%2D10-48575443075EF0B2',
  'huawei encode model revision dash'
);
const decodedVariants = acsDeviceIdLookupVariants('00259E-HG8145X6-10-48575443075EF0B2');
assert(
  decodedVariants.includes('00259E-HG8145X6%2D10-48575443075EF0B2'),
  'lookup variants include GenieACS-encoded Huawei id'
);
assert(
  !decodedVariants.includes('00259E-HG8145X6%2D10%2D48575443075EF0B2'),
  'lookup variants do not encode every hyphen'
);

// Manual linking and autolink must store the SAME form, or the duplicate-link
// guard compares a decoded id against GenieACS's encoded one and never matches.
assert.equal(
  canonicalAcsDeviceId('00259E-HG8145X6%2D10-48575443075EF0B2'),
  canonicalAcsDeviceId('00259E-HG8145X6-10-48575443075EF0B2'),
  'canonical id is stable across encodings'
);
assert.equal(canonicalAcsDeviceId('  TEST-DEVICE  '), 'TEST-DEVICE', 'canonical id trims');
assert.equal(canonicalAcsDeviceId(''), '', 'canonical id of blank');

// Wi-Fi pushes pick paths per data model instead of assuming TR-098.
assert.equal(acsDataModel(sample), 'tr098', 'IGD document is TR-098');
assert.equal(acsDataModel({ Device: { WiFi: {} } }), 'tr181', 'Device document is TR-181');
assert.equal(acsDataModel(null), null, 'no document, no model');
assert.equal(acsDataModel({ _id: 'x' }), null, 'bare document has no model');

function leaf(value: string | number) {
  return { _value: value, _type: 'xsd:string' };
}

const huaweiDoc = {
  _id: '00259E-HG8145X6-10-48575443TEST',
  _lastInform: '2026-12-13T05:00:00.000Z',
  InternetGatewayDevice: {
    DeviceInfo: {
      Manufacturer: leaf('Huawei'),
      ModelName: leaf('HG8145X6'),
      SerialNumber: leaf('48575443TEST'),
      SoftwareVersion: leaf('V5R020C10S135'),
      HardwareVersion: leaf('21C7.A'),
      UpTime: leaf('90061'),
    },
    WANDevice: {
      '1': {
        X_HW_GponInterfaceConfig: {
          RXPower: leaf('-2345'),
          TXPower: leaf('235'),
          TransceiverTemperature: leaf('46'),
          SupplyVoltage: leaf('3320'),
          BiasCurrent: leaf('12000'),
        },
        WANConnectionDevice: {
          '1': {
            WANIPConnection: {
              '1': {
                Enable: leaf('0'),
                ConnectionStatus: leaf('Disconnected'),
                ExternalIPAddress: leaf('0.0.0.0'),
              },
            },
          },
          '2': {
            WANPPPConnection: {
              '1': {
                Enable: leaf('1'),
                ConnectionStatus: leaf('Connected'),
                ExternalIPAddress: leaf('100.64.1.20'),
                Username: leaf('juan.doe'),
                MACAddress: leaf('AA:BB:CC:DD:EE:FF'),
                Uptime: leaf('3600'),
              },
            },
          },
        },
      },
    },
    LANDevice: {
      '1': {
        WLANConfiguration: {
          '1': {
            SSID: leaf('Home-2G'),
            Enable: leaf('1'),
            Channel: leaf('6'),
            PreSharedKey: {
              '1': {
                KeyPassphrase: leaf(''),
                PreSharedKey: leaf('should-not-surface'),
              },
            },
          },
          '5': {
            SSID: leaf('Home-5G'),
            Enable: leaf('1'),
            Channel: leaf('36'),
            PreSharedKey: { '1': { PreSharedKey: leaf('') } },
          },
        },
        Hosts: {
          Host: {
            '1': {
              HostName: leaf('phone'),
              IPAddress: leaf('192.168.1.23'),
              MACAddress: leaf('11:22:33:44:55:66'),
              InterfaceType: leaf('802.11'),
              Active: leaf('1'),
            },
            '2': {
              HostName: leaf('old-laptop'),
              IPAddress: leaf('192.168.1.50'),
              MACAddress: leaf('11:22:33:44:55:77'),
              InterfaceType: leaf('Ethernet'),
              Active: leaf('0'),
            },
          },
        },
      },
    },
  },
};

const huawei = extractAcsTelemetry(huaweiDoc);
assert.equal(huawei.dataModelLabel, 'TR-098');
assert.equal(huawei.sparse, false);
assert.equal(huawei.device.manufacturer, 'Huawei');
assert.equal(huawei.device.model, 'HG8145X6');
assert.equal(huawei.device.serialNumber, '48575443TEST');
assert.equal(huawei.device.softwareVersion, 'V5R020C10S135');
assert.equal(huawei.device.hardwareVersion, '21C7.A');
assert.equal(huawei.device.uptime, '1d 1h 1m');
assert.equal(huawei.optical.rxDbm, -23.45, 'Huawei RX 0.01 dBm');
assert.equal(huawei.optical.txDbm, 2.35, 'Huawei TX 0.01 dBm');
assert.equal(huawei.optical.temperature, '46 °C');
assert.equal(huawei.optical.voltage, '3.32 V');
assert.equal(huawei.optical.biasCurrent, '12 mA');
assert.ok(huawei.optical.rxPath?.includes('X_HW_GponInterfaceConfig.RXPower'));

const ppp = huawei.wan.find((w) => w.username === 'juan.doe');
assert.ok(ppp, 'PPPoE on WANConnectionDevice.2 is visible');
assert.ok(ppp.id.includes('WANConnectionDevice.2'), ppp.id);
assert.equal(ppp.externalIp, '100.64.1.20');
assert.equal(ppp.status, 'Connected');
assert.equal(ppp.mac, 'AA:BB:CC:DD:EE:FF');
assert.equal(ppp.uptime, '1h 0m');
assert.equal(ppp.kind, 'pppoe');
assert.ok(!huawei.wan.some((w) => w.externalIp === '0.0.0.0'), 'empty WAN IP is not a session');

const wifi24 = huawei.wifi.find((w) => w.instance === '1');
const wifi5 = huawei.wifi.find((w) => w.instance === '5');
assert.equal(wifi24?.band, '2.4 GHz');
assert.equal(wifi24?.ssid, 'Home-2G');
assert.equal(wifi24?.passwordWriteOnly, true);
assert.equal(wifi24?.passwordValue, null, 'empty KeyPassphrase stays hidden');
assert.ok(wifi24?.passwordPath?.endsWith('KeyPassphrase'), wifi24?.passwordPath || 'missing 2.4 GHz password path');
assert.equal(wifi5?.band, '5 GHz');
assert.equal(wifi5?.ssid, 'Home-5G');
assert.equal(wifi5?.channel, '36');
assert.equal(wifi5?.passwordWriteOnly, true);
assert.ok(wifi5?.passwordPath?.endsWith('PreSharedKey'), wifi5?.passwordPath || 'missing 5 GHz password path');
assert.equal(huawei.hosts.length, 1, 'inactive host is omitted');
assert.equal(huawei.hosts[0].hostname, 'phone');
assert.equal(huawei.hosts[0].ip, '192.168.1.23');
assert.equal(huawei.hosts[0].mac, '11:22:33:44:55:66');
assert.equal(huawei.hosts[0].interfaceType, '802.11');

const bandOnly = extractAcsTelemetry({
  InternetGatewayDevice: {
    LANDevice: {
      '1': {
        WLANConfiguration: {
          '1': { SSID: leaf('g24') },
          '2': { SSID: leaf('guest') },
          '5': { SSID: leaf('g5') },
        },
      },
    },
  },
});
assert.equal(bandOnly.wifi.find((w) => w.instance === '1')?.band, '2.4 GHz');
assert.equal(bandOnly.wifi.find((w) => w.instance === '5')?.band, '5 GHz', 'Huawei .5 is 5 GHz');
assert.equal(bandOnly.wifi.find((w) => w.instance === '2')?.band, '2.4 GHz', 'Huawei .2 stays 2.4 when .5 exists');

const dualBand = extractAcsTelemetry({
  InternetGatewayDevice: {
    LANDevice: {
      '1': {
        WLANConfiguration: {
          '1': { SSID: leaf('two') },
          '2': { SSID: leaf('five') },
        },
      },
    },
  },
});
assert.equal(dualBand.wifi.find((w) => w.instance === '2')?.band, '5 GHz');

const writeOnlyFallback = extractAcsTelemetry({
  InternetGatewayDevice: {
    LANDevice: { '1': { WLANConfiguration: { '1': { SSID: leaf('Open'), Enable: leaf('1') } } } },
  },
});
assert.equal(writeOnlyFallback.wifi[0].passwordValue, null);
assert.equal(writeOnlyFallback.wifi[0].passwordWriteOnly, true);
assert.ok(writeOnlyFallback.wifi[0].passwordPath?.endsWith('PreSharedKey.1.KeyPassphrase'));

const typoOptical = extractAcsTelemetry({
  InternetGatewayDevice: {
    WANDevice: { '1': { X_GPonInterafceConfig: { RXPower: leaf('-2010') } } },
  },
});
assert.equal(typoOptical.optical.rxDbm, -20.1, 'Huawei typo path X_GPonInterafceConfig');

const zte = extractAcsTelemetry({
  InternetGatewayDevice: {
    WANDevice: {
      '1': {
        'X_ZTE-COM_Optical': { RXPower: leaf('-22.3'), TXPower: leaf('2.1') },
      },
    },
  },
});
assert.equal(zte.optical.rxDbm, -22.3, 'ZTE string dBm');
assert.equal(zte.optical.txDbm, 2.1);

const fiberhome = extractAcsTelemetry({
  InternetGatewayDevice: {
    WANDevice: { '1': { X_FH_GponInterfaceConfig: { RXPower: leaf('-19.25 dBm') } } },
  },
});
assert.equal(fiberhome.optical.rxDbm, -19.25, 'FiberHome labeled dBm');

const linearRx = opticalRawToDbm('158', { role: 'rx' });
const tenthUw = opticalRawToDbm('158', { unit: 'tenth-uw' });
assert.equal(linearRx, tenthUw, 'positive RX uses 0.1 µW');
assert.ok(linearRx != null && Math.abs(linearRx - 10 * Math.log10(158 / 10000)) < 0.01);
assert.equal(opticalRawToDbm('1000', { unit: 'milli-mw' }), 0, '0.001 mW scale: 1000 = 0 dBm');
assert.equal(opticalRawToDbm('-18.50 dBm'), -18.5);
assert.ok(Math.abs((opticalRawToDbm('0.0158 mW') ?? 99) - 10 * Math.log10(0.0158)) < 0.01);

const tr181Doc = {
  _id: 'TR181-CPE',
  _lastInform: '2026-12-13T06:00:00.000Z',
  Device: {
    DeviceInfo: {
      Manufacturer: leaf('Example'),
      ModelName: leaf('AX3000'),
      SerialNumber: leaf('SN181'),
      SoftwareVersion: leaf('1.2.3'),
      HardwareVersion: leaf('A1'),
      UpTime: leaf('120'),
    },
    Optical: {
      Interface: {
        '1': {
          OpticalSignalLevel: leaf('-18500'),
          TransmitOpticalLevel: leaf('2500'),
          Temperature: leaf('41000'),
        },
      },
    },
    PPP: {
      Interface: {
        '1': {
          Username: leaf('tr181user'),
          ConnectionStatus: leaf('Connected'),
          IPCP: { LocalIPAddress: leaf('203.0.113.10') },
        },
      },
    },
    IP: {
      Interface: {
        '1': {
          Name: leaf('lan'),
          Status: leaf('Up'),
          IPv4Address: { '1': { IPAddress: leaf('192.168.1.1'), AddressingType: leaf('Static') } },
        },
        '2': {
          Name: leaf('wan'),
          Status: leaf('Up'),
          IPv4Address: { '1': { IPAddress: leaf('203.0.113.10'), AddressingType: leaf('IPCP') } },
        },
      },
    },
    WiFi: {
      Radio: {
        '1': { OperatingFrequencyBand: leaf('2.4GHz'), Channel: leaf('11') },
        '2': { OperatingFrequencyBand: leaf('5GHz'), Channel: leaf('44') },
      },
      SSID: {
        '1': { SSID: leaf('Net-2G'), Enable: leaf('true'), LowerLayers: leaf('Device.WiFi.Radio.1') },
        '2': { SSID: leaf('Net-5G'), Enable: leaf('true'), LowerLayers: leaf('Device.WiFi.Radio.2') },
      },
      AccessPoint: {
        '1': { SSIDReference: leaf('Device.WiFi.SSID.1'), Security: { KeyPassphrase: leaf('') } },
        '2': { SSIDReference: leaf('Device.WiFi.SSID.2'), Security: { KeyPassphrase: leaf('') } },
      },
    },
    Hosts: {
      Host: {
        '1': {
          HostName: leaf('laptop'),
          IPAddress: leaf('192.168.1.40'),
          PhysAddress: leaf('AA:AA:AA:AA:AA:AA'),
          InterfaceType: leaf('Wi-Fi'),
          Active: leaf('true'),
        },
      },
    },
  },
};

const tr181 = extractAcsTelemetry(tr181Doc);
assert.equal(tr181.dataModelLabel, 'TR-181');
assert.equal(tr181.device.model, 'AX3000');
assert.equal(tr181.device.uptime, '2m 0s');
assert.equal(tr181.optical.rxDbm, -18.5, 'TR-181 thousandths of a dBm');
assert.equal(tr181.optical.txDbm, 2.5);
assert.equal(tr181.optical.temperature, '41 °C');
const tr181ppp = tr181.wan.find((w) => w.username === 'tr181user');
assert.ok(tr181ppp, 'TR-181 PPP username');
assert.equal(tr181ppp.externalIp, '203.0.113.10');
assert.ok(!tr181.wan.some((w) => w.externalIp === '192.168.1.1'), 'LAN address is not a WAN');
assert.equal(tr181.wifi.find((w) => w.ssid === 'Net-2G')?.band, '2.4 GHz');
assert.equal(tr181.wifi.find((w) => w.ssid === 'Net-5G')?.band, '5 GHz');
assert.equal(tr181.wifi.find((w) => w.ssid === 'Net-2G')?.passwordWriteOnly, true);
assert.ok(tr181.wifi.find((w) => w.ssid === 'Net-2G')?.passwordPath?.endsWith('Security.KeyPassphrase'));
assert.equal(tr181.hosts.length, 1);
assert.equal(tr181.hosts[0].hostname, 'laptop');
assert.equal(tr181.hosts[0].mac, 'AA:AA:AA:AA:AA:AA');

assert.deepEqual(acsRefreshObjectNames(huaweiDoc), ['InternetGatewayDevice.']);
assert.deepEqual(acsRefreshObjectNames(tr181Doc), ['Device.']);
assert.deepEqual(acsRefreshObjectNames({ _id: 'bare' }), ['InternetGatewayDevice.', 'Device.']);
assert.equal(acsDocumentIsSparse({ _id: 'bare' }), true);
assert.equal(
  acsDocumentIsSparse({
    _lastInform: '2026-12-13T00:00:00.000Z',
    InternetGatewayDevice: { DeviceInfo: { SerialNumber: leaf('SN-ONLY') } },
  }),
  true,
  'inform-only TR-098 tree is sparse'
);
assert.equal(acsDocumentIsSparse(huaweiDoc), false);
assert.equal(acsDocumentIsSparse(tr181Doc), false);

initSchema();
migrate();
seed();
initGenieacs();
saveAcsConfig({ enabled: true, nbiUrl: 'http://127.0.0.1:7557', autolinkEnabled: false });

type FetchCall = { url: string; method: string; body?: string };
const calls: FetchCall[] = [];
let catalog: Record<string, unknown>[] = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = String(init?.method || 'GET').toUpperCase();
  const body = init?.body == null ? undefined : String(init.body);
  calls.push({ url, method, body });
  if (method === 'GET' && url.includes('/devices')) {
    return new Response(JSON.stringify(catalog), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (method === 'POST' && url.includes('/tasks')) {
    return new Response(JSON.stringify({ status: 'queued' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response(JSON.stringify({ message: 'not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
}) as typeof fetch;

function taskBodies() {
  return calls.filter((c) => c.method === 'POST' && c.url.includes('/tasks')).map((c) => c.body || '');
}

try {
  const live098 = structuredClone(huaweiDoc) as typeof huaweiDoc;
  live098._id = 'CACHE-TR098';
  catalog = [live098];
  rememberAcsDeviceDocs([structuredClone(live098)]);
  calls.length = 0;
  const refreshed = await refreshAcsDevice('CACHE-TR098');
  assert.deepEqual(refreshed.objectNames, ['InternetGatewayDevice.']);
  const bodies098 = taskBodies();
  assert.ok(bodies098.some((b) => b.includes('"objectName":"InternetGatewayDevice."')), bodies098.join('\n'));
  assert.ok(!bodies098.some((b) => b.includes('"objectName":"Device."')), 'TR-098 refresh does not target Device.');
  live098._lastInform = '2026-12-13T09:00:00.000Z';
  const afterRefresh = (await getAcsDevice('CACHE-TR098')) as { _lastInform?: string };
  assert.equal(afterRefresh._lastInform, '2026-12-13T09:00:00.000Z', 'refresh drops the 10-minute cache');

  rememberAcsDeviceDocs([structuredClone(live098)]);
  calls.length = 0;
  await setAcsParameterValues('CACHE-TR098', [
    ['InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.KeyPassphrase', 'new-secret-88', 'xsd:string'],
  ]);
  assert.ok(taskBodies().some((b) => b.includes('setParameterValues')));
  live098.InternetGatewayDevice.DeviceInfo.SerialNumber = leaf('AFTER-SET');
  const afterSet = (await getAcsDevice('CACHE-TR098')) as {
    InternetGatewayDevice: { DeviceInfo: { SerialNumber: { _value: string } } };
  };
  assert.equal(afterSet.InternetGatewayDevice.DeviceInfo.SerialNumber._value, 'AFTER-SET', 'set-parameter drops the cache');

  const live181 = structuredClone(tr181Doc);
  catalog = [live181];
  rememberAcsDeviceDocs([structuredClone(live181)]);
  calls.length = 0;
  const refreshed181 = await refreshAcsDevice('TR181-CPE');
  assert.deepEqual(refreshed181.objectNames, ['Device.']);
  const bodies181 = taskBodies();
  assert.ok(bodies181.some((b) => b.includes('"objectName":"Device."')));
  assert.ok(!bodies181.some((b) => b.includes('InternetGatewayDevice')), 'TR-181 refresh does not target InternetGatewayDevice');

  calls.length = 0;
  const explicit = await refreshAcsDevice('TR181-CPE', 'Device.WiFi.');
  assert.deepEqual(explicit.objectNames, ['Device.WiFi.']);
  assert.ok(taskBodies().some((b) => b.includes('"objectName":"Device.WiFi."')));

  const bare = { _id: 'BARE-CPE', _lastInform: '2026-12-13T00:00:00.000Z' };
  catalog = [bare];
  rememberAcsDeviceDocs([structuredClone(bare)]);
  calls.length = 0;
  const both = await refreshAcsDevice('BARE-CPE');
  assert.deepEqual(both.objectNames, ['InternetGatewayDevice.', 'Device.']);
  const bothBodies = taskBodies();
  assert.ok(bothBodies.some((b) => b.includes('"objectName":"InternetGatewayDevice."')));
  assert.ok(bothBodies.some((b) => b.includes('"objectName":"Device."')));

  const sparse = {
    _id: 'SPARSE-CPE',
    _lastInform: '2026-12-13T00:00:00.000Z',
    InternetGatewayDevice: { DeviceInfo: { SerialNumber: leaf('SN-ONLY') } },
  };
  catalog = [sparse];
  calls.length = 0;
  assert.equal(await queueSparseAcsRefresh('SPARSE-CPE', sparse), true);
  const sparseBodies = taskBodies();
  assert.ok(sparseBodies.some((b) => b.includes('InternetGatewayDevice.WANDevice.')));
  assert.ok(sparseBodies.some((b) => b.includes('InternetGatewayDevice.LANDevice.')));
  const posted = sparseBodies.length;
  assert.equal(await queueSparseAcsRefresh('SPARSE-CPE', sparse), false, 'sparse refresh is not repeated immediately');
  assert.equal(taskBodies().length, posted);
} finally {
  globalThis.fetch = originalFetch;
}

console.log('genieacs.test.ts: ok');
