/**
 * PayMongo failure reporting.
 *
 * Context: PayMongo answers ANY unrecognised secret key with HTTP 401 and
 * `{"code":"network_error","detail":"Received non-200 response: 404"}`. That
 * wording was passed straight to the pay page, so a subscriber saw
 * "PayMongo: Received non-200 response: 404" while the actual fix was for the
 * operator to re-paste a key. These assertions keep the two messages apart.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.MT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-paymongo-'));
process.env.JWT_SECRET = 'paymongo-test';

const {
  PaymongoError,
  assertPaymongoKeyShape,
  paymongoOperatorMessage,
  paymongoSubscriberMessage,
} = await import('./paymongo.js');

// ── Key shape: catch a mis-paste at save time, not on the subscriber's click ──
assert.equal(
  assertPaymongoKeyShape('sk_live_AbCdEf1234567890', 'secret'),
  'sk_live_AbCdEf1234567890',
  'a live secret key is accepted'
);
assert.equal(assertPaymongoKeyShape('sk_test_abc123', 'secret'), 'sk_test_abc123', 'a test secret key is accepted');
assert.equal(
  assertPaymongoKeyShape('  sk_live_abc123  ', 'secret'),
  'sk_live_abc123',
  'surrounding whitespace from a copy-paste is trimmed, not rejected'
);
assert.throws(
  () => assertPaymongoKeyShape('pk_live_abc123', 'secret'),
  /PUBLIC key/,
  'a public key in the secret field is named as such'
);
assert.throws(
  () => assertPaymongoKeyShape('sk_live_abc123', 'public'),
  /SECRET key/,
  'a secret key in the public field is named as such'
);
assert.throws(
  () => assertPaymongoKeyShape('sk_live_abc 123', 'secret'),
  /space or line break/,
  'interior whitespace is rejected — it survives trim() and breaks auth'
);
assert.throws(
  () => assertPaymongoKeyShape('my paymongo key', 'secret'),
  /space or line break/,
  'free text is rejected'
);
assert.throws(
  () => assertPaymongoKeyShape('notakey', 'secret'),
  /starts with sk_live_ or sk_test_/,
  'anything without the sk_ prefix is rejected'
);
assert.throws(() => assertPaymongoKeyShape('notakey', 'public'), /starts with pk_live_ or pk_test_/, 'public prefix');

// ── Operator detail must never reach the subscriber ──
const authErr = new PaymongoError({
  kind: 'auth',
  status: 401,
  operator: 'PayMongo rejected the secret key (HTTP 401). Re-paste it. PayMongo said "Received non-200 response: 404".',
});
assert.match(paymongoOperatorMessage(authErr), /rejected the secret key/, 'operator sees the cause');
assert.doesNotMatch(
  paymongoSubscriberMessage(authErr),
  /key|401|non-200|404/i,
  'subscriber is never shown keys, status codes or PayMongo internals'
);
assert.match(paymongoSubscriberMessage(authErr), /GCash|Maya|cash/i, 'subscriber is offered another way to pay');

// A caller may override the subscriber copy where it genuinely helps them.
const smallErr = new PaymongoError({
  kind: 'config',
  operator: 'PayMongo needs at least ₱10.00 per checkout; this one is ₱5.00.',
  subscriber: 'The amount due is too small to pay online. Please pay with GCash, Maya or cash.',
});
assert.match(paymongoSubscriberMessage(smallErr), /too small/, 'overridden subscriber copy is used');
assert.match(paymongoOperatorMessage(smallErr), /₱10\.00/, 'operator still gets the threshold');

// A non-PayMongo throw must not leak either.
const plain = new Error('ECONNREFUSED 10.0.0.5:443 while talking to the router');
assert.equal(paymongoOperatorMessage(plain), plain.message, 'plain errors pass through for staff');
assert.doesNotMatch(paymongoSubscriberMessage(plain), /ECONNREFUSED|10\.0\.0\.5/, 'plain errors are not leaked');

assert.equal(new PaymongoError({ kind: 'network', operator: 'x' }).status, 0, 'status defaults to 0');
assert.ok(authErr instanceof Error, 'PaymongoError is an Error');

fs.rmSync(process.env.MT_DATA_DIR!, { recursive: true, force: true });
console.log('paymongo.test.ts: ok');

export {};
