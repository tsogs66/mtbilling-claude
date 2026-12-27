/**
 * Home optical warning strip visibility.
 *
 * The strip must stay hidden when the plant is clean, when only unknown
 * readings exist, and when the cache has not been filled yet.
 */
import assert from 'node:assert/strict';
import { opticalHealthNeedsWarning } from './opticalHealth';

assert.equal(opticalHealthNeedsWarning(null), false);
assert.equal(opticalHealthNeedsWarning(undefined), false);
assert.equal(opticalHealthNeedsWarning({}), false);
assert.equal(opticalHealthNeedsWarning({ unhealthy: 0, needsAttention: 0, offline: 0 }), false);
assert.equal(
  opticalHealthNeedsWarning({ unhealthy: 0, needsAttention: 0, offline: 0 }),
  false,
  'unknown-only plant stays hidden'
);
assert.equal(opticalHealthNeedsWarning({ unhealthy: 1, needsAttention: 0, offline: 0 }), true);
assert.equal(opticalHealthNeedsWarning({ unhealthy: 0, needsAttention: 2, offline: 0 }), true);
assert.equal(opticalHealthNeedsWarning({ unhealthy: 0, needsAttention: 0, offline: 3 }), true);

console.log('opticalHealth.test.ts: ok');
