import assert from 'node:assert/strict';
import { requiredPermissionsForApiPath } from './apiPermissions.js';

const need = (p: string, m = 'GET') => requiredPermissionsForApiPath(p, m);

// TR-069 / GenieACS must not be reachable by every authenticated role.
assert.deepEqual(need('/acs/config'), ['network'], 'acs config read');
assert.deepEqual(need('/acs/config', 'PUT'), ['network'], 'acs config write');
assert.deepEqual(need('/acs/devices'), ['network'], 'acs device list');
assert.deepEqual(
  need('/acs/devices/00259E-HG8145X6%2D10-ABC/set-parameter', 'POST'),
  ['network'],
  'acs parameter push'
);
assert.deepEqual(need('/api/acs/devices/x/reboot', 'POST'), ['network'], 'acs reboot via /api prefix');

// OLT management and the SNMP scan are network work, like TR-069.
assert.deepEqual(need('/olts'), ['network'], 'olt list');
assert.deepEqual(need('/olts/discover', 'POST'), ['network'], 'onu mib scan');
assert.deepEqual(need('/olts/3', 'PUT'), ['network'], 'olt edit');

// Cleartext PPPoE secrets are a settings-level export, not a billing read.
assert.deepEqual(need('/isp/radius-users'), ['settings'], 'radius export');

// Specific operations-desk rules must win over the generic /isp catch-all.
assert.deepEqual(need('/isp/payments', 'POST'), ['sales', 'invoices', 'finance'], 'take payment');
assert.deepEqual(need('/isp/payments/4/reverse', 'POST'), ['sales', 'invoices', 'finance'], 'reverse');
assert.deepEqual(
  need('/sales/transactions/9/reverse', 'POST'),
  ['sales', 'invoices', 'finance'],
  'ledger reversal'
);
assert.deepEqual(need('/isp/cashier-close', 'POST'), ['sales', 'invoices', 'finance'], 'drawer close');
assert.deepEqual(need('/isp/finance'), ['sales', 'invoices', 'finance'], 'collections');
assert.deepEqual(need('/isp/subscribers/12/cpe', 'POST'), ['network', 'tech-tools'], 'cpe push');
assert.deepEqual(need('/isp/subscribers/12/onu-reboot', 'POST'), ['network', 'tech-tools'], 'onu reboot');
assert.deepEqual(
  need('/isp/subscribers/12/network'),
  ['pppoe', 'ipoe', 'network', 'tech-tools', 'map', 'dashboard', 'job-orders', 'invoices', 'portal'],
  'subscriber network drawer'
);
assert.deepEqual(need('/olts/3/onus/reboot', 'POST'), ['network', 'tech-tools'], 'olt panel onu reboot');
assert.deepEqual(need('/olts/poll-all', 'POST'), ['network', 'tech-tools'], 'on-demand OLT optical poll');
assert.deepEqual(
  need('/olts/optical-health'),
  ['pppoe', 'network', 'tech-tools', 'map'],
  'cross-OLT optical health page'
);
assert.deepEqual(
  need('/naps/grouped'),
  ['pppoe', 'network', 'tech-tools', 'map'],
  'grouped NAP boxes page'
);
assert.deepEqual(need('/naps/4/subscribers'), ['pppoe', 'network', 'tech-tools'], 'per-NAP subscriber list');
assert.deepEqual(need('/isp/settings', 'PUT'), ['settings'], 'isp policy write');
assert.equal(need('/isp/settings', 'GET'), null, 'isp policy read is writeOnly-gated');

// Everything else on the desk stays on the sidebar permission.
assert.deepEqual(need('/isp/aging'), ['pppoe'], 'aging');
assert.deepEqual(need('/isp/subscribers/12'), ['pppoe'], 'subscriber hub');
assert.deepEqual(need('/isp/outages', 'POST'), ['pppoe', 'uptime'], 'publish area outage');
assert.deepEqual(need('/isp/outages/4/clear', 'POST'), ['pppoe', 'uptime'], 'clear area outage');
assert.deepEqual(need('/isp/outages'), ['pppoe', 'uptime'], 'list area outages');

// The generic /isp rule must no longer grant the desk to seven unrelated roles.
assert.ok(!need('/isp/aging')!.includes('notifications'), 'notifications no longer opens the desk');
assert.ok(!need('/isp/aging')!.includes('noc'), 'noc no longer opens the desk');

// Pre-existing rules still behave.
assert.deepEqual(
  need('/notifications/send', 'POST'),
  ['notifications', 'dashboard', 'uptime'],
  'bulk reminders from command center and outage monitor'
);
assert.deepEqual(need('/notifications/templates'), ['notifications', 'dashboard', 'uptime'], 'template catalog');
assert.deepEqual(need('/notifications/templates/4', 'PUT'), ['notifications', 'dashboard', 'uptime'], 'template edit');
assert.deepEqual(need('/notifications/merge-fields'), ['notifications', 'dashboard', 'uptime'], 'merge fields');
assert.deepEqual(need('/notifications/audience'), ['notifications', 'dashboard', 'uptime'], 'nap audience');
assert.deepEqual(need('/notifications/settings'), ['notifications'], 'gateway settings stay on notifications');
assert.deepEqual(need('/notifications'), ['notifications'], 'notification log');

assert.deepEqual(need('/pppoe/1', 'PUT'), ['pppoe'], 'pppoe');
assert.deepEqual(need('/roles'), ['roles'], 'roles');
assert.equal(need('/settings'), null, 'settings read is writeOnly-gated');
assert.deepEqual(need('/settings', 'POST'), ['settings'], 'settings write');
assert.equal(need('/merchant/foo', 'POST'), null, 'merchant portal bypasses the staff gate');
assert.deepEqual(need('/merchant-settlement'), ['sales', 'invoices', 'finance'], 'merchant settlement');
assert.deepEqual(need('/payment-merchants'), ['sales'], 'payment merchant catalog');
assert.deepEqual(need('/payment-merchants/4', 'PUT'), ['sales'], 'payment merchant edit');
assert.equal(need('/health'), null, 'unmatched path');

// Step 6: page permissions that were missing on the API, with the cross-page reads kept open.
assert.deepEqual(need('/rogue-macs'), ['rogue'], 'rogue list');
assert.deepEqual(need('/portal-requests/extensions/3/decide', 'POST'), ['portal'], 'extension decide');
assert.deepEqual(need('/client-portal/accounts'), ['portal'], 'portal accounts');
assert.equal(need('/client-portal/events'), null, 'portal events stay shared with the top bar and job orders');
assert.deepEqual(need('/ai/generate', 'POST'), ['ai'], 'ai generate');
assert.deepEqual(need('/terminal/routers/2'), ['terminal'], 'terminal router info');
assert.deepEqual(need('/cloudflare-tunnel/apply', 'POST'), ['settings'], 'cloudflare apply');
assert.deepEqual(need('/network/multiwan'), ['network'], 'multi-wan script data');
assert.deepEqual(need('/noc/summary'), ['noc', 'dashboard'], 'dashboard noc widget');
assert.deepEqual(need('/noc'), ['noc', 'terminal'], 'terminal device list');
assert.deepEqual(need('/noc/devices/4/info'), ['noc', 'terminal'], 'terminal device info');
assert.deepEqual(need('/noc/scan', 'POST'), ['noc'], 'noc scan stays on the noc permission');
assert.deepEqual(need('/twingate/apply', 'POST'), ['twingate'], 'twingate');
assert.deepEqual(need('/zerotier/settings', 'PUT'), ['zerotier'], 'zerotier');
assert.deepEqual(need('/files', 'DELETE'), ['files'], 'files');
assert.deepEqual(need('/uptime'), ['uptime'], 'uptime');
assert.deepEqual(need('/status-hub'), ['uptime'], 'status hub');
assert.deepEqual(need('/outage-monitor'), ['uptime'], 'outage monitor');
assert.deepEqual(need('/logs/nginx'), ['logs'], 'logs');
assert.deepEqual(need('/audit-log'), ['logs'], 'audit log');
assert.deepEqual(need('/sales'), ['sales', 'finance', 'dashboard'], 'sales chart readers');
assert.deepEqual(need('/dashboard/command'), ['dashboard'], 'command center');
assert.equal(need('/map/default-center'), null, 'pppoe location picker can read the map center');
assert.deepEqual(need('/map/default-center', 'PUT'), ['map'], 'saving the map center');
assert.deepEqual(need('/geocode'), ['map', 'pppoe'], 'geocode');
assert.deepEqual(need('/map'), ['map'], 'topology');

console.log('apiPermissions.test.ts: ok');
