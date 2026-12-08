/**
 * Tab-selection precedence.
 *
 * Pages that were one long scroll are now tabbed, so landing on the wrong tab
 * — or on no valid tab at all — is the new way to lose your place. The rules
 * are small but each one has a failure mode worth pinning.
 */
import assert from 'node:assert/strict';
import { pickInitialTab } from './usePageTab';

const KEYS = ['lookup', 'budget', 'naps', 'reference'] as const;

// A link wins, so a shared URL opens where it says.
assert.equal(pickInitialTab(KEYS, 'naps', 'budget', 'lookup'), 'naps', 'the URL beats what was saved');

// Otherwise the page returns to where it was left.
assert.equal(pickInitialTab(KEYS, null, 'budget', 'lookup'), 'budget', 'saved beats the fallback');

// With neither, the named fallback.
assert.equal(pickInitialTab(KEYS, null, null, 'reference'), 'reference', 'the fallback is used');

// With no fallback either, the first tab.
assert.equal(pickInitialTab(KEYS, null, null), 'lookup', 'the first tab is the last resort');

// An unknown key from either source must fall through, not be adopted — a
// stale saved value or a hand-typed URL would otherwise leave the page on a
// tab that renders nothing at all.
assert.equal(pickInitialTab(KEYS, 'nope', 'budget', 'lookup'), 'budget', 'a bad URL key falls through to saved');
assert.equal(pickInitialTab(KEYS, 'nope', 'alsonope', 'lookup'), 'lookup', 'both bad falls through to the fallback');
assert.equal(pickInitialTab(KEYS, 'nope', 'alsonope'), 'lookup', 'and with no fallback, to the first tab');

// A fallback that is not one of the keys — a rename that missed a call site —
// must not strand the page either.
assert.equal(pickInitialTab(KEYS, null, null, 'gone' as any), 'lookup', 'a stale fallback is ignored');

// Empty strings are not keys.
assert.equal(pickInitialTab(KEYS, '', '', 'budget'), 'budget', 'blank values are not treated as a choice');

// Case matters, so a near-miss is not silently accepted.
assert.equal(pickInitialTab(KEYS, 'NAPS', null, 'lookup'), 'lookup', 'keys are compared exactly');

console.log('usePageTab.test.ts: ok');
