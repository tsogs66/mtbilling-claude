/**
 * Unified enforcement & dunning policy: one-time copy from isp_settings,
 * BIR columns left alone, and both manual triggers share runBillingPolicy.
 */
import assert from 'node:assert/strict';
import { db, initSchema, migrate, seed } from './db.js';
import { getIspSettings, initIspDesk, ispDeskRouter, runIspDunning } from './ispDesk.js';
import {
  getPublicSettings,
  getSettings,
  migrateBillingPolicyFromIspSettings,
  resolveNonPaymentProfile,
  runBillingPolicy,
  runDunningSms,
  updateSettings,
} from './notify.js';

initSchema();
migrate();
seed();

const MESSAGE = 'Hi {name} day {days} cut {disconnect}';
db.exec(`
  CREATE TABLE IF NOT EXISTS job_orders (id INTEGER PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS isp_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    branch_name TEXT DEFAULT 'Main',
    bir_or_prefix TEXT DEFAULT 'OR',
    bir_or_next INTEGER DEFAULT 1,
    radius_nas_ip TEXT,
    dunning_enabled INTEGER DEFAULT 1,
    dunning_warn_days TEXT DEFAULT '0,3',
    dunning_disconnect_day INTEGER DEFAULT 7,
    dunning_message TEXT
  );
`);
db.prepare(
  `INSERT INTO isp_settings
     (id, branch_name, bir_or_prefix, bir_or_next, radius_nas_ip,
      dunning_enabled, dunning_warn_days, dunning_disconnect_day, dunning_message)
   VALUES (1, 'Cubao', 'OR', 42, '10.1.1.8', 0, '1,5', 14, ?)`
).run(MESSAGE);

initIspDesk();

const migrated = getSettings();
assert.equal(migrated.dunning_enabled, 0, 'copied dunning toggle');
assert.equal(migrated.dunning_warn_days, '1,5', 'copied warn days');
assert.equal(migrated.dunning_disconnect_day, 14, 'copied disconnect day');
assert.equal(migrated.dunning_message, MESSAGE, 'copied template');
assert.equal(migrated.non_payment_profile, 'non-payments', 'default non-payment profile');
assert.equal(Number(migrated.billing_policy_migrated), 1, 'migration marker');

const bir = db.prepare('SELECT branch_name, bir_or_prefix, bir_or_next, radius_nas_ip FROM isp_settings WHERE id = 1').get() as {
  branch_name: string;
  bir_or_prefix: string;
  bir_or_next: number;
  radius_nas_ip: string;
};
assert.equal(bir.branch_name, 'Cubao');
assert.equal(bir.bir_or_prefix, 'OR');
assert.equal(bir.bir_or_next, 42);
assert.equal(bir.radius_nas_ip, '10.1.1.8');

db.prepare(`UPDATE isp_settings SET dunning_warn_days = '9,9', dunning_enabled = 1, branch_name = 'Cubao'`).run();
migrateBillingPolicyFromIspSettings();
assert.equal(getSettings().dunning_warn_days, '1,5', 'second boot does not recopy');
assert.equal(getSettings().dunning_enabled, 0, 'second boot keeps the copied toggle');

const today = new Date().toISOString().slice(0, 10);
const later = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
db.prepare(
  `INSERT INTO pppoe_users (username, customer_name, contact, subscription_due, status, service, expiration_profile)
   VALUES ('due-today', 'Ana Cruz', '09171234567', ?, 'Active', 'pppoe', 'default')`
).run(today);
db.prepare(
  `INSERT INTO pppoe_users (username, customer_name, contact, subscription_due, status, service)
   VALUES ('not-due', 'Ben Cruz', '09170000000', ?, 'Active', 'pppoe')`
).run(later);

assert.equal((await runDunningSms()).sent, 0, 'disabled policy sends nothing');

updateSettings({
  dunning_enabled: 1,
  dunning_warn_days: '0',
  dunning_disconnect_day: 14,
  dunning_message: MESSAGE,
  non_payment_profile: 'captive-pool',
});

const mirrored = db.prepare('SELECT dunning_enabled, dunning_warn_days, branch_name, bir_or_next FROM isp_settings WHERE id = 1').get() as {
  dunning_enabled: number;
  dunning_warn_days: string;
  branch_name: string;
  bir_or_next: number;
};
assert.equal(mirrored.dunning_enabled, 1, 'legacy columns follow the policy');
assert.equal(mirrored.dunning_warn_days, '0');
assert.equal(mirrored.branch_name, 'Cubao', 'mirror does not touch BIR');
assert.equal(mirrored.bir_or_next, 42);

assert.equal((await runDunningSms()).sent, 1, 'warn day 0 texts the account due today');
const note = db.prepare(`SELECT message, type FROM notifications WHERE type = 'dunning'`).get() as {
  message: string;
  type: string;
};
assert.equal(note.type, 'dunning');
assert.equal(note.message, 'Hi Ana Cruz day 0 cut 14');
assert.equal((await runDunningSms()).sent, 0, 'same subscriber is not texted twice in one day');
assert.equal(
  (db.prepare(`SELECT COUNT(*) AS c FROM notifications WHERE type = 'dunning'`).get() as { c: number }).c,
  1
);

db.prepare(`UPDATE isp_settings SET dunning_enabled = 0, dunning_warn_days = '9'`).run();
db.prepare(`DELETE FROM notifications WHERE type = 'dunning'`).run();
assert.equal((await runIspDunning()).sent, 1, 'aging trigger reads the unified policy, not isp_settings');

const before = (db.prepare(`SELECT COUNT(*) AS c FROM notifications WHERE type = 'dunning'`).get() as { c: number }).c;
const enforcementOnly = await runBillingPolicy({ scope: 'enforcement' });
assert.equal(enforcementOnly.dunningSent, 0);
const after = (db.prepare(`SELECT COUNT(*) AS c FROM notifications WHERE type = 'dunning'`).get() as { c: number }).c;
assert.equal(after, before, 'enforcement scope does not send dunning SMS');

db.prepare(`DELETE FROM notifications WHERE type = 'dunning'`).run();
const full = await runBillingPolicy({ scope: 'all' });
assert.equal(full.dunningSent, 1, 'run checks uses the same dunning pass');

updateSettings({ dunning_warn_days: '' });
db.prepare(`DELETE FROM notifications WHERE type = 'dunning'`).run();
assert.equal((await runDunningSms()).sent, 0, 'blank warn list sends nobody');

assert.equal(resolveNonPaymentProfile(), 'captive-pool');
assert.equal(resolveNonPaymentProfile('default', ''), 'captive-pool');
assert.equal(resolveNonPaymentProfile('vip-expire'), 'vip-expire');
assert.equal(resolveNonPaymentProfile(null, 'plan-b'), 'plan-b');

const pub = getPublicSettings();
assert.equal(pub.billing_policy_migrated, undefined);
assert.equal(pub.dunning_message, MESSAGE);
assert.equal(pub.smtp_pass, undefined);

const view = getIspSettings();
assert.equal(view.branch_name, 'Cubao');
assert.equal(view.bir_or_next, 42);
assert.equal(view.dunning_warn_days, '', 'GET /isp/settings overlays the unified warn days');

const layer = (ispDeskRouter as unknown as { stack: { route?: { path: string; methods: Record<string, boolean>; stack: { handle: Function }[] } }[] }).stack.find(
  (entry) => entry.route?.path === '/isp/settings' && entry.route?.methods?.put
);
assert.ok(layer?.route, 'PUT /isp/settings is registered');
const saved = await new Promise<Record<string, unknown>>((resolve, reject) => {
  const handler = layer!.route!.stack[layer!.route!.stack.length - 1].handle;
  const res = {
    json(payload: Record<string, unknown>) {
      resolve(payload);
    },
  };
  try {
    handler({ body: { branchName: 'Cubao', birOrPrefix: 'SI', dunningWarnDays: '2,4', dunningEnabled: 0 } }, res);
  } catch (err) {
    reject(err);
  }
});
assert.equal(saved.branch_name, 'Cubao');
assert.equal(saved.bir_or_prefix, 'SI');
assert.equal(saved.dunning_warn_days, '2,4', 'legacy PUT still writes the unified policy');
assert.equal(saved.dunning_enabled, 0);
assert.equal(getSettings().dunning_warn_days, '2,4');
assert.equal(
  (db.prepare('SELECT bir_or_next FROM isp_settings WHERE id = 1').get() as { bir_or_next: number }).bir_or_next,
  42,
  'legacy PUT does not rewind the OR series'
);

console.log('billingPolicy.test.ts: ok');
