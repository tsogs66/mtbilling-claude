/**
 * One payment poster for the counter, official receipts, invoices, pay links,
 * PayMongo, and merchant collections. Reversal keeps the original row and
 * posts an offset.
 *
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
    period_start TEXT,
    period_end TEXT,
    due_date TEXT,
    amount REAL NOT NULL DEFAULT 0,
    amount_paid REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'unpaid',
    notes TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    paid_at TEXT
  );
  CREATE TABLE IF NOT EXISTS job_orders (id INTEGER PRIMARY KEY AUTOINCREMENT);
  CREATE TABLE IF NOT EXISTS invoice_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    method TEXT,
    transaction_id INTEGER,
    note TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

const { initIspDesk, recordIspPayment, reverseIspPayment } = await import('./ispDesk.js');
const billing = await import('./billing.js');

initIspDesk();

db.prepare(
  `INSERT INTO profiles (name, rate_limit, price, type, ppp_profile)
   VALUES ('PLAN700', '10M/10M', 700, 'plan', 'default')`
).run();

function addUser(username: string, due = '2026-11-20') {
  const info = db
    .prepare(
      `INSERT INTO pppoe_users (username, password, service, profile, price, status, subscription_due, customer_name, account_number)
       VALUES (?, 'x', 'pppoe', 'PLAN700', 700, 'Active', ?, ?, ?)`
    )
    .run(username, due, username, `ACC-${username}`);
  return Number(info.lastInsertRowid);
}

function addInvoice(userId: number, number: string, amount: number) {
  db.prepare(
    `INSERT INTO invoices (number, pppoe_user_id, customer_name, amount, amount_paid, status, due_date)
     VALUES (?, ?, 'Customer', ?, 0, 'unpaid', '2026-11-20')`
  ).run(number, userId, amount);
}

function channelOf(userId: number) {
  return db
    .prepare(`SELECT channel, amount, type, reversed_at, or_number FROM transactions WHERE pppoe_user_id = ? ORDER BY id DESC LIMIT 1`)
    .get(userId) as { channel: string; amount: number; type: string; reversed_at: string | null; or_number: string | null };
}

const counterUser = addUser('pay.counter');
const counter = await billing.recordPppoePayment(counterUser, { months: 1, channel: 'counter', method: 'cash', source: 'counter' });
assert.equal(counter.channel, 'counter');
assert.equal(counter.receipt.channelLabel, 'Counter');
assert.equal(counter.receipt.official, false);
assert.equal(counter.subscriptionDue, '2026-12-20');
assert.equal(channelOf(counterUser).channel, 'counter');
const counterReprint = billing.getTransactionReceipt(counter.transactionId);
assert.equal(counterReprint.channelLabel, 'Counter');
assert.equal(counterReprint.total, counter.total);

const invoiceUser = addUser('pay.invoice');
addInvoice(invoiceUser, 'INV-PART', 700);
const beforeDue = (db.prepare('SELECT subscription_due FROM pppoe_users WHERE id = ?').get(invoiceUser) as { subscription_due: string }).subscription_due;
const invoiced = await billing.recordInvoicePayment(
  (db.prepare(`SELECT id FROM invoices WHERE number = 'INV-PART'`).get() as { id: number }).id,
  { amount: 200, method: 'gcash' }
);
assert.equal(invoiced.channel, 'invoice');
assert.equal(invoiced.receipt.channelLabel, 'Invoice');
assert.equal(invoiced.receipt.partial, true);
assert.equal(invoiced.months, 0);
assert.equal(
  String((db.prepare('SELECT subscription_due FROM pppoe_users WHERE id = ?').get(invoiceUser) as { subscription_due: string }).subscription_due).slice(0, 10),
  String(beforeDue).slice(0, 10)
);
const invRow = db.prepare(`SELECT status, amount_paid FROM invoices WHERE number = 'INV-PART'`).get() as { status: string; amount_paid: number };
assert.notEqual(invRow.status, 'paid');
assert.equal(Number(invRow.amount_paid), 200);
assert.equal(channelOf(invoiceUser).channel, 'invoice');

const orUser = addUser('pay.or', '2026-10-01');
addInvoice(orUser, 'INV-OR', 500);
const orPay = (await recordIspPayment({
  pppoeUserId: orUser,
  amount: 500,
  method: 'cash',
  cashier: 'maria',
  extendMonths: 1,
})) as { or_number: string; transaction_id: number; receipt: { official: boolean; channelLabel: string; orNumber: string } };
assert.ok(String(orPay.or_number).startsWith('OR-'));
assert.equal(orPay.receipt.official, true);
assert.equal(orPay.receipt.channelLabel, 'Official Receipt');
assert.equal(orPay.receipt.orNumber, orPay.or_number);
const orDue = (db.prepare('SELECT subscription_due FROM pppoe_users WHERE id = ?').get(orUser) as { subscription_due: string }).subscription_due;
assert.equal(String(orDue).slice(0, 10), '2026-11-01');
assert.equal((db.prepare(`SELECT status FROM invoices WHERE number = 'INV-OR'`).get() as { status: string }).status, 'paid');

reverseIspPayment(Number((db.prepare('SELECT id FROM isp_payments WHERE transaction_id = ?').get(orPay.transaction_id) as { id: number }).id), 'keyed twice', 'maria');
const orAfter = db.prepare('SELECT subscription_due FROM pppoe_users WHERE id = ?').get(orUser) as { subscription_due: string };
assert.equal(String(orAfter.subscription_due).slice(0, 10), '2026-10-01');
const orInv = db.prepare(`SELECT status, amount_paid FROM invoices WHERE number = 'INV-OR'`).get() as { status: string; amount_paid: number };
assert.equal(Number(orInv.amount_paid), 0);
assert.notEqual(orInv.status, 'paid');
const orOriginal = db.prepare('SELECT amount, type, reversed_at FROM transactions WHERE id = ?').get(orPay.transaction_id) as {
  amount: number;
  type: string;
  reversed_at: string | null;
};
assert.equal(Number(orOriginal.amount), 500);
assert.equal(orOriginal.type, 'payment');
assert.ok(orOriginal.reversed_at);
const orNet = db.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM transactions WHERE pppoe_user_id = ?').get(orUser) as { n: number };
assert.equal(Number(orNet.n), 0);
assert.throws(() => reverseIspPayment(
  Number((db.prepare('SELECT id FROM isp_payments WHERE transaction_id = ?').get(orPay.transaction_id) as { id: number }).id),
  'again',
  'maria'
), /already-reversed|already reversed/i);

const linkUser = addUser('pay.link');
const link = billing.createPaymentLink({ pppoeUserId: linkUser, months: 1, createdBy: 'admin' });
const linked = await billing.markPaymentLinkPaid(link.token, 'REF-1');
assert.ok(linked.payment);
assert.equal(linked.payment.channel, 'pay-link');
assert.equal(linked.payment.receipt.channelLabel, 'Pay Link');
assert.equal(channelOf(linkUser).channel, 'pay-link');

const mongoUser = addUser('pay.mongo');
const mongoLink = billing.createPaymentLink({ pppoeUserId: mongoUser, months: 1, createdBy: 'portal' });
const mongo = await billing.markPaymentLinkPaid(mongoLink.token, 'pay_123', { channel: 'paymongo' });
assert.ok(mongo.payment);
assert.equal(mongo.payment.channel, 'paymongo');
assert.equal(channelOf(mongoUser).channel, 'paymongo');
await billing.reversePostedPayment(mongo.payment.transactionId, { reason: 'dispute', reversedBy: 'admin' });
const mongoLinkRow = db.prepare('SELECT status FROM payment_links WHERE id = ?').get(mongoLink.id) as { status: string };
assert.equal(mongoLinkRow.status, 'reversed');
const again = await billing.markPaymentLinkPaid(mongoLink.token, 'pay_123', { channel: 'paymongo' });
assert.equal(again.alreadyPaid, true);
assert.equal(
  Number((db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE pppoe_user_id = ? AND type = ?').get(mongoUser, 'payment') as { n: number }).n),
  1
);

const merchantUser = addUser('pay.merchant');
const collected = await billing.cashierCollectPayment({
  pppoeUserId: merchantUser,
  months: 1,
  collectionType: 'cash',
  channel: 'cash',
  cashier: { id: 1, username: 'maria' },
});
assert.equal(collected.payment.channel, 'merchant');
assert.equal(channelOf(merchantUser).channel, 'merchant');

const partialOr = await recordIspPayment({
  pppoeUserId: addUser('pay.partial'),
  amount: 50,
  method: 'cash',
  cashier: 'maria',
  extendMonths: 0,
});
assert.equal((partialOr as { receipt: { partial: boolean; months: number } }).receipt.partial, true);
assert.equal((partialOr as { receipt: { months: number } }).receipt.months, 0);

console.log('paymentPosting.test.ts: ok');
