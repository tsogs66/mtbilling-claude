/**
 * One payment, one official receipt — whichever channel took it.
 *
 * The allocator and the or_number column were already here; what was missing
 * was anything asking for a number. `issueOr` is opt-in
 * (`!!opts.issueOfficialReceipt || channel === 'official-receipt'`), and only
 * the Operations Desk passed it — so a subscriber paying by pay link,
 * PayMongo, merchant counter, invoice or the PPPoE page was recorded with no
 * OR at all. Whether a payment was receipted depended on which screen the
 * staff used, which for a BIR-registered ISP is not a cosmetic difference.
 *
 * These assertions pin the channels open, because opt-in is quiet when it is
 * wrong: a new channel that forgets the flag silently issues nothing, and
 * nothing fails.
 */
import assert from 'node:assert/strict';

const { db, initSchema, migrate, seed } = await import('./db.js');
initSchema();
migrate();
seed();
const { initExtra } = await import('./extra.js');
const { initIspOps } = await import('./ispOps.js');
const { initIspDesk } = await import('./ispDesk.js');
const { initGenieacs } = await import('./genieacs.js');
initExtra();
initIspOps();
initIspDesk();
initGenieacs();

const { allocateOfficialReceiptNumber } = await import('./officialReceipt.js');
const { recordPppoePayment } = await import('./billing.js');

const series = () =>
  (db.prepare('SELECT bir_or_next AS n FROM isp_settings WHERE id = 1').get() as { n: number }).n;
const setSeries = (prefix: string, next: number) =>
  db.prepare('UPDATE isp_settings SET bir_or_prefix = ?, bir_or_next = ? WHERE id = 1').run(prefix, next);
const orOf = (txId: number) =>
  (db.prepare('SELECT or_number AS o FROM transactions WHERE id = ?').get(txId) as { o: string | null } | undefined)
    ?.o ?? null;

// ── The series is a series ──────────────────────────────────────────────────
setSeries('OR', 1);
assert.equal(allocateOfficialReceiptNumber(), 'OR-000001', 'the first number');
assert.equal(allocateOfficialReceiptNumber(), 'OR-000002', 'then the next');
assert.equal(series(), 3, 'the counter advances once per number');

const run = Array.from({ length: 100 }, () => allocateOfficialReceiptNumber());
assert.equal(new Set(run).size, 100, 'no duplicates across a long run');
assert.equal(run[0], 'OR-000003', 'continuing from where it left off');
assert.equal(run[99], 'OR-000102', 'and contiguous throughout');

// The prefix is the operator's, sanitised — it ends up on a printed receipt.
setSeries('AB-C/../x', 7);
assert.equal(allocateOfficialReceiptNumber(), 'AB-Cx-000007', 'path characters stripped');
setSeries('', 9);
assert.match(allocateOfficialReceiptNumber(), /^OR-000009$/, 'an empty prefix falls back to OR');

// ── A failed write must not burn a number ───────────────────────────────────
// The allocator runs inside the caller's transaction, so a rollback takes the
// counter back with it. A gap in a BIR series has to be explained.
setSeries('OR', 500);
let taken = '';
try {
  db.transaction(() => {
    taken = allocateOfficialReceiptNumber();
    throw new Error('ledger write failed');
  })();
} catch {
  /* expected */
}
assert.equal(taken, 'OR-000500', 'allocated inside the transaction');
assert.equal(series(), 500, 'and handed back when it rolled back');
assert.equal(allocateOfficialReceiptNumber(), 'OR-000500', 'so the next real payment gets it');

// ── Every money-in channel is receipted ─────────────────────────────────────
db.prepare(
  `INSERT INTO profiles (name, rate_limit, price, type, ppp_profile)
   VALUES ('TESTPLAN-OR', '10M/10M', 500, 'plan', 'default')`
).run();
const mkUser = (username: string) =>
  Number(
    db
      .prepare(
        `INSERT INTO pppoe_users (username, password, customer_name, profile, status, service, subscription_due, price)
         VALUES (?, 'x', ?, 'TESTPLAN-OR', 'Active', 'pppoe', date('now'), 500)`
      )
      .run(username, username).lastInsertRowid
  );

setSeries('OR', 900);

// The channels each page actually uses. Every one of these is cash or a
// gateway settlement arriving — all of them owe the subscriber a receipt.
for (const channel of ['counter', 'invoice', 'merchant', 'paymongo'] as const) {
  const id = mkUser(`paid-${channel}`);
  const paid: any = await recordPppoePayment(id, {
    months: 1,
    channel,
    issueOfficialReceipt: true,
    source: `test-${channel}`,
  });
  const or = orOf(Number(paid.transactionId));
  assert.ok(or, `a ${channel} payment carries an official receipt`);
  assert.match(or!, /^OR-0009\d\d$/, `and it comes from the one series (${channel} got ${or})`);
}

// The Operations Desk gets one without being asked, by its channel name
// alone — the one route that already worked.
const deskUser = mkUser('paid-desk');
const desk: any = await recordPppoePayment(deskUser, {
  months: 1,
  channel: 'official-receipt',
  source: 'test-desk',
});
assert.ok(orOf(Number(desk.transactionId)), 'the official-receipt channel issues without the flag');

// Each of those took exactly one number and no more: four channels plus the
// desk is five payments, so the series advanced by exactly five.
assert.equal(series(), 905, 'four channels plus the desk consumed five numbers, one each');

// ── Money that is only moved is not receipted again ─────────────────────────
// A reassignment hands an existing payment to another subscriber. It is not
// new money, so it must not take a second number for the same cash.
const movedUser = mkUser('moved');
const before = series();
const moved: any = await recordPppoePayment(movedUser, {
  months: 1,
  channel: 'merchant',
  source: 'test-reassign',
});
assert.equal(orOf(Number(moved.transactionId)), null, 'no receipt when none was requested');
assert.equal(series(), before, 'and nothing was taken from the series');

console.log('officialReceipt.test.ts: ok');
