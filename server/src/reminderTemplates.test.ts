/**
 * Reminder templates and per-subscriber token fill.
 * Run via scripts/run-tests.mjs (throwaway MT_DATA_DIR).
 */
import assert from 'node:assert/strict';
import { db, initSchema, migrate, seed } from './db.js';

initSchema();
migrate();
seed();

db.exec(`
  CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    number TEXT UNIQUE NOT NULL,
    pppoe_user_id INTEGER,
    customer_name TEXT,
    account_number TEXT,
    amount REAL NOT NULL DEFAULT 0,
    amount_paid REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'unpaid'
  );
`);

import {
  builtinReminder,
  createReminderTemplate,
  deleteReminderTemplate,
  ensureReminderTemplates,
  listReminderTemplates,
  resetReminderTemplate,
  updateReminderTemplate,
} from './reminderTemplates.js';
import { fillTemplate, listNotifyAudience, mergeFieldsFor, subscribersOnNaps } from './notify.js';

ensureReminderTemplates();

const required = ['pay_reconnect', 'payment_reminder', 'service_degradation', 'outage', 'service_restored'];
const keys = new Set(listReminderTemplates().map((t) => t.key));
for (const key of required) assert.ok(keys.has(key), `missing builtin ${key}`);
assert.ok(keys.has('maintenance') && keys.has('disconnection_warning') && keys.has('payment_received'));

const before = listReminderTemplates().length;
ensureReminderTemplates();
assert.equal(listReminderTemplates().length, before, 'second ensure does not duplicate');

const pay = listReminderTemplates().find((t) => t.key === 'pay_reconnect')!;
updateReminderTemplate(pay.id, { message: 'Custom pay text for {subscriber_name}' });
ensureReminderTemplates();
const edited = listReminderTemplates().find((t) => t.key === 'pay_reconnect')!;
assert.equal(edited.customized, true);
assert.equal(edited.message, 'Custom pay text for {subscriber_name}');

db.prepare(`UPDATE reminder_templates SET message = 'stale wording' WHERE key = 'outage'`).run();
ensureReminderTemplates();
const outage = listReminderTemplates().find((t) => t.key === 'outage')!;
assert.equal(outage.message, builtinReminder('outage')!.message, 'unmodified builtin wording is refreshed');

db.prepare(`DELETE FROM reminder_templates WHERE key = 'service_restored'`).run();
ensureReminderTemplates();
assert.ok(listReminderTemplates().some((t) => t.key === 'service_restored'), 'missing builtin is reinserted');

resetReminderTemplate(edited.id);
const restored = listReminderTemplates().find((t) => t.key === 'pay_reconnect')!;
assert.equal(restored.customized, false);
assert.equal(restored.message, builtinReminder('pay_reconnect')!.message);

const custom = createReminderTemplate({ label: 'Area notice', subject: 'Hello', message: 'Hi {subscriber_name}' });
assert.equal(custom.builtin, false);
assert.ok(custom.key.startsWith('custom_'));
deleteReminderTemplate(custom.id);
assert.equal(listReminderTemplates().some((t) => t.id === custom.id), false);
assert.throws(() => deleteReminderTemplate(restored.id), /not deleted/);

db.prepare(`UPDATE company SET name = 'North Fiber' WHERE id = 1`).run();
db.prepare(
  `INSERT INTO naps (name, kind, code) VALUES ('NAP-A', 'nap', 'A'), ('NAP-B', 'nap', 'B')`
).run();
const napA = (db.prepare(`SELECT id FROM naps WHERE name = 'NAP-A'`).get() as { id: number }).id;
const napB = (db.prepare(`SELECT id FROM naps WHERE name = 'NAP-B'`).get() as { id: number }).id;

const ana = db
  .prepare(
    `INSERT INTO pppoe_users (username, customer_name, account_number, profile, price, subscription_due, email, contact, nap_id)
     VALUES ('ana', 'Ana Cruz', 'A-100', 'Fiber 25', 500, '2026-12-20', 'ana@example.com', '09170000001', ?)`
  )
  .run(napA);
const ben = db
  .prepare(
    `INSERT INTO pppoe_users (username, customer_name, account_number, profile, price, subscription_due, email, contact, nap_id)
     VALUES ('ben', 'Ben Reyes', 'B-200', 'Fiber 50', 700, '2026-12-01', 'ben@example.com', '09170000002', ?)`
  )
  .run(napB);
db.prepare(
  `INSERT INTO invoices (number, pppoe_user_id, amount, amount_paid, status) VALUES ('INV-BEN', ?, 200, 0, 'unpaid')`
).run(ben.lastInsertRowid);

const template =
  'Hi {subscriber_name} #{account_no} owes {account_balance} due {due_date} via {portal_address} — {isp_name}';
const anaFields = mergeFieldsFor(Number(ana.lastInsertRowid))!;
const benFields = mergeFieldsFor(Number(ben.lastInsertRowid))!;
assert.equal(anaFields.using, 'requested');
assert.equal(anaFields.fields.subscriber_name, 'Ana Cruz');
assert.equal(anaFields.fields.account_balance, anaFields.fields.amount, 'no invoice uses the monthly rate');
assert.ok(anaFields.fields.account_balance.includes('500'));
assert.ok(benFields.fields.account_balance.includes('900'), 'amount due adds open invoices to the monthly rate');
assert.equal(anaFields.fields.isp_name, 'North Fiber');
assert.equal(anaFields.fields.name, anaFields.fields.subscriber_name);
assert.equal(anaFields.fields.portal_url, anaFields.fields.portal_address);
assert.notEqual(fillTemplate(template, {
  id: Number(ana.lastInsertRowid),
  username: 'ana',
  customer_name: 'Ana Cruz',
  email: 'ana@example.com',
  contact: '09170000001',
  subscription_due: '2026-12-20',
  account_number: 'A-100',
  profile: 'Fiber 25',
  price: 500,
  open_balance: 0,
} as any), fillTemplate(template, {
  id: Number(ben.lastInsertRowid),
  username: 'ben',
  customer_name: 'Ben Reyes',
  email: 'ben@example.com',
  contact: '09170000002',
  subscription_due: '2026-12-01',
  account_number: 'B-200',
  profile: 'Fiber 50',
  price: 700,
  open_balance: 200,
} as any));

const legacy = fillTemplate('Hi {name} #{account} {portal_url}', {
  id: Number(ana.lastInsertRowid),
  username: 'ana',
  customer_name: 'Ana Cruz',
  email: null,
  contact: null,
  subscription_due: '2026-12-20',
  account_number: 'A-100',
  price: 500,
  open_balance: 0,
});
assert.match(legacy, /Ana Cruz/);
assert.match(legacy, /A-100/);
assert.equal(fillTemplate('Keep {not_a_token}', {
  id: 1, username: 'x', customer_name: 'X', email: null, contact: null, subscription_due: null,
}), 'Keep {not_a_token}');

const onA = subscribersOnNaps([napA]);
assert.deepEqual(onA.map((u) => u.username), ['ana']);
const onlyBen = subscribersOnNaps([napA, napB], [Number(ben.lastInsertRowid)]);
assert.deepEqual(onlyBen.map((u) => u.username), ['ben']);
assert.equal(subscribersOnNaps([napA], [Number(ben.lastInsertRowid)]).length, 0);

const audience = listNotifyAudience();
const audienceAna = (audience.subscribers as any[]).find((s) => s.username === 'ana');
assert.equal(audienceAna.napId, napA);
assert.equal(audienceAna.napName, 'NAP-A');
assert.ok((audience.naps as any[]).some((n) => n.name === 'NAP-A' && Number(n.subscriberCount) === 1));

console.log('reminderTemplates.test.ts: ok');
