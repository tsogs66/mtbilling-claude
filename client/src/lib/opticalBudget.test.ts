/**
 * Optical budget chain math.
 *
 * Run by the server's test runner (it owns the only tsx binary in the repo)
 * but kept next to the module it covers, where the client's `tsc -b` also
 * type-checks it. Pure logic — no database, no network.
 */
import assert from 'node:assert/strict';
import {
  computeNapChainDbm,
  lookupSplitterLoss,
  resolveSplitterInputDbm,
  type ChainNapLike,
  type SplitterLike,
  type SplitterRefLike,
} from './opticalBudget';

/** Mirrors the shape (and the seeded figures) of splitter_loss_reference. */
const REF: SplitterRefLike[] = [
  { type: 'PLC', ratio: '1:2', ports: 2, throughLossDb: 3.7, tapLossDb: null },
  { type: 'PLC', ratio: '1:4', ports: 4, throughLossDb: 7.3, tapLossDb: null },
  { type: 'PLC', ratio: '1:8', ports: 8, throughLossDb: 10.5, tapLossDb: null },
  { type: 'PLC', ratio: '1:16', ports: 16, throughLossDb: 13.6, tapLossDb: null },
  { type: 'PLC', ratio: '1:32', ports: 32, throughLossDb: 17.6, tapLossDb: null },
  { type: 'FBT', ratio: '95:5', ports: null, throughLossDb: 0.3, tapLossDb: 13.2 },
  { type: 'FBT', ratio: '90:10', ports: null, throughLossDb: 0.6, tapLossDb: 10.3 },
  { type: 'FBT', ratio: '50:50', ports: null, throughLossDb: 3.6, tapLossDb: 3.6 },
  { type: 'FBTC', ratio: '90:10', ports: 8, throughLossDb: 0.6, tapLossDb: 20.8 },
  { type: 'FBTC', ratio: '90:10', ports: 16, throughLossDb: 0.6, tapLossDb: 23.9 },
  { type: 'FBTC', ratio: '90:10', ports: 32, throughLossDb: 0.6, tapLossDb: 27.9 },
];

const OLT: ChainNapLike = { id: 100, name: 'OLT-1', kind: 'olt', parentId: null, txDbm: 4 };

/** One NAP hanging directly off the OLT. */
function single(nap: Partial<ChainNapLike>) {
  const naps = new Map<number, ChainNapLike>([
    [100, OLT],
    [1, { id: 1, name: 'NAP-1', kind: 'nap', parentId: 100, ...nap }],
  ]);
  return computeNapChainDbm(1, naps, REF, new Map());
}

const near = (a: number | null, b: number, msg: string) => {
  assert.notEqual(a, null, `${msg} (got null)`);
  assert.ok(Math.abs((a as number) - b) < 0.001, `${msg}: expected ~${b}, got ${a}`);
};

// ── A changed ratio must change the answer ──────────────────────────────────
// The whole complaint was that editing a box left the figure sitting where it
// was, so this is the baseline contract.
near(single({ splitterType: 'PLC', splitterRatio: '1:2', ports: 8 })!.receivedDbm, 0.3, 'PLC 1:2');
near(single({ splitterType: 'PLC', splitterRatio: '1:8', ports: 8 })!.receivedDbm, -6.5, 'PLC 1:8');
near(single({ splitterType: 'PLC', splitterRatio: '1:32', ports: 8 })!.receivedDbm, -13.6, 'PLC 1:32');

// PLC loss follows the split ratio, not the box's port capacity — a 1:8
// splitter in a 16-port enclosure still loses 10.5 dB.
for (const ports of [2, 8, 16, 64]) {
  near(single({ splitterType: 'PLC', splitterRatio: '1:8', ports })!.receivedDbm, -6.5, `PLC 1:8 ports=${ports}`);
}

// ── Asymmetric couplers draw their tap leg at the terminal box ──────────────
near(single({ splitterType: 'FBT', splitterRatio: '95:5' })!.receivedDbm, -9.2, 'FBT 95:5 tap');
near(single({ splitterType: 'FBT', splitterRatio: '90:10' })!.receivedDbm, -6.3, 'FBT 90:10 tap');
assert.equal(single({ splitterType: 'FBT', splitterRatio: '95:5' })!.stages[0].leg, 'tap', 'terminal box uses its tap leg');

// FBTC tap loss scales with cassette size, so changing it must move the number.
near(single({ splitterType: 'FBTC', splitterRatio: '90:10', ports: 8 })!.receivedDbm, -16.8, 'FBTC 8-port');
near(single({ splitterType: 'FBTC', splitterRatio: '90:10', ports: 16 })!.receivedDbm, -19.9, 'FBTC 16-port');
near(single({ splitterType: 'FBTC', splitterRatio: '90:10', ports: 32 })!.receivedDbm, -23.9, 'FBTC 32-port');

// ── An uncostable hop yields no figure, NOT the origin power ────────────────
// This was the defect: a reference miss subtracted nothing, so the chain read
// back the OLT's own Tx power (+4) and never budged however the box was
// edited, which looks exactly like a stuck reading.
for (const [label, nap] of [
  ['FBTC with an unknown cassette size', { splitterType: 'FBTC', splitterRatio: '90:10', ports: 24 }],
  ['FBTC with no cassette size', { splitterType: 'FBTC', splitterRatio: '90:10', ports: null }],
  ['a ratio that does not exist', { splitterType: 'PLC', splitterRatio: '1:128', ports: 8 }],
  ['an FBT ratio on a PLC box', { splitterType: 'PLC', splitterRatio: '95:5', ports: 8 }],
  ['no ratio at all', { splitterType: 'PLC', splitterRatio: '', ports: 8 }],
  ['no splitter configured', { splitterType: null, splitterRatio: null, ports: 8 }],
] as const) {
  const r = single(nap)!;
  assert.equal(r.receivedDbm, null, `${label}: received power must be unknown, not a number`);
  assert.notEqual(r.receivedDbm, r.originDbm, `${label}: must not read back the OLT Tx power`);
  assert.ok(r.missing.length > 0, `${label}: must say why`);
  assert.equal(r.stages[0].after, null, `${label}: the running figure stops at the bad hop`);
}

// The reason names the box and is specific enough to act on.
const noSize = single({ splitterType: 'FBTC', splitterRatio: '90:10', ports: 24 })!;
assert.match(noSize.missing[0], /NAP-1/, 'the reason names the box');
assert.match(noSize.missing[0], /8, 16, 32/, 'and lists the cassette sizes that do exist');

// ── A mistyped record is costed, and flagged ────────────────────────────────
// Older builds seeded FBT with PLC-style ratios and those reference rows were
// later removed, orphaning every box configured back then. An N-way ratio is
// an N-way splitter whatever the type says, so it is costed as PLC and the
// record is reported as needing its type fixed.
const mistyped = single({ splitterType: 'FBT', splitterRatio: '1:8', ports: 8 })!;
near(mistyped.receivedDbm, -6.5, 'FBT 1:8 costed as PLC 1:8');
assert.equal(mistyped.stages[0].source, 'ratio-fallback', 'and marked as a fallback, not a direct hit');
assert.equal(mistyped.missing.length, 0, 'a costed fallback is not a missing reference');
assert.match(mistyped.notes[0], /correct this box's type/, 'and says what to fix');

// A genuine percentage ratio is never diverted through the fallback.
assert.equal(single({ splitterType: 'FBT', splitterRatio: '90:10' })!.stages[0].source, 'exact', 'exact stays exact');

// ── Cumulative chains ───────────────────────────────────────────────────────
// OLT -> NAP-A (PLC 1:8, trunk) -> NAP-B (PLC 1:8, subscriber port).
const twoHop = new Map<number, ChainNapLike>([
  [100, OLT],
  [1, { id: 1, name: 'NAP-A', kind: 'nap', parentId: 100, splitterType: 'PLC', splitterRatio: '1:8', ports: 8 }],
  [2, { id: 2, name: 'NAP-B', kind: 'nap', parentId: 1, splitterType: 'PLC', splitterRatio: '1:8', ports: 8 }],
]);
const chained = computeNapChainDbm(2, twoHop, REF, new Map())!;
assert.equal(chained.stages.length, 2, 'both hops are costed');
near(chained.receivedDbm, -17, '4 - 10.5 - 10.5');

// An upstream FBT feeding the trunk uses its through leg, not its tap leg —
// only the box the question is about draws from a tap.
const trunk = new Map<number, ChainNapLike>([
  [100, OLT],
  [1, { id: 1, name: 'FBT-A', kind: 'nap', parentId: 100, splitterType: 'FBT', splitterRatio: '95:5' }],
  [2, { id: 2, name: 'NAP-B', kind: 'nap', parentId: 1, splitterType: 'PLC', splitterRatio: '1:8', ports: 8, fbtcLeg: 'through' }],
]);
const viaTrunk = computeNapChainDbm(2, trunk, REF, new Map())!;
assert.equal(viaTrunk.stages[0].leg, 'through', 'the upstream coupler continues the trunk');
near(viaTrunk.receivedDbm, -6.8, '4 - 0.3 through - 10.5');

// One bad hop upstream makes the whole chain unknown, not partially costed.
const brokenUpstream = new Map<number, ChainNapLike>([
  [100, OLT],
  [1, { id: 1, name: 'BAD', kind: 'nap', parentId: 100, splitterType: 'FBTC', splitterRatio: '90:10', ports: 24 }],
  [2, { id: 2, name: 'NAP-B', kind: 'nap', parentId: 1, splitterType: 'PLC', splitterRatio: '1:8', ports: 8 }],
]);
const broken = computeNapChainDbm(2, brokenUpstream, REF, new Map())!;
assert.equal(broken.receivedDbm, null, 'an unknown upstream hop poisons the result');
assert.equal(broken.stages[1].lossDb, 10.5, 'the good hop still reports its own loss');
assert.equal(broken.stages[1].after, null, 'but has no running figure to add it to');

// ── Standalone splitter origins ─────────────────────────────────────────────
const splitters = new Map<number, SplitterLike>([
  [5, { id: 5, name: 'S-main', type: 'PLC', ratio: '1:4', ports: 4, originKind: 'olt', originId: 100 }],
  [6, { id: 6, name: 'S-bad', type: 'FBTC', ratio: '90:10', ports: 24, originKind: 'olt', originId: 100 }],
]);
const napsOffSplitter = new Map<number, ChainNapLike>([
  [100, OLT],
  [1, { id: 1, name: 'NAP-S', kind: 'nap', parentId: null, originSplitterId: 5, splitterType: 'PLC', splitterRatio: '1:8', ports: 8 }],
  [2, { id: 2, name: 'NAP-X', kind: 'nap', parentId: null, originSplitterId: 6, splitterType: 'PLC', splitterRatio: '1:8', ports: 8 }],
]);
near(resolveSplitterInputDbm(5, splitters, napsOffSplitter, REF), 4, 'splitter input is the OLT Tx');
const offSplitter = computeNapChainDbm(1, napsOffSplitter, REF, splitters)!;
near(offSplitter.receivedDbm, -13.8, '4 - 7.3 splitter - 10.5 nap');

// A splitter whose own loss is unknown must not fall back to the default
// origin power — that silently presented +5 dBm as if it were real.
const offBad = computeNapChainDbm(2, napsOffSplitter, REF, splitters)!;
assert.equal(offBad.originDbm, null, 'an uncostable splitter yields no origin power');
assert.equal(offBad.receivedDbm, null, 'and no received power');
assert.ok(
  offBad.missing.some((m) => m.includes('S-bad')),
  'and names the splitter at fault'
);

// A NAP pointing at a splitter that has been deleted says so.
const orphan = computeNapChainDbm(
  1,
  new Map<number, ChainNapLike>([
    [1, { id: 1, name: 'NAP-O', kind: 'nap', parentId: null, originSplitterId: 99, splitterType: 'PLC', splitterRatio: '1:8' }],
  ]),
  REF,
  new Map()
)!;
assert.equal(orphan.receivedDbm, null, 'a dangling splitter origin is not costed');
assert.ok(orphan.missing.some((m) => /no longer exists/.test(m)), 'and is reported');

// A splitter cycle terminates instead of recursing forever.
const cyclic = new Map<number, SplitterLike>([
  [7, { id: 7, name: 'A', type: 'PLC', ratio: '1:2', originKind: 'splitter', originId: 8 }],
  [8, { id: 8, name: 'B', type: 'PLC', ratio: '1:2', originKind: 'splitter', originId: 7 }],
]);
assert.equal(resolveSplitterInputDbm(7, cyclic, new Map(), REF), null, 'a splitter loop resolves to unknown');

// ── The lookup itself ───────────────────────────────────────────────────────
assert.equal(lookupSplitterLoss('PLC', '1:8', null, 'through', REF).lossDb, 10.5, 'direct hit');
assert.equal(lookupSplitterLoss('PLC', '1:8', null, 'tap', REF).lossDb, 10.5, 'PLC has no separate tap leg');
assert.equal(lookupSplitterLoss('FBT', '95:5', null, 'through', REF).lossDb, 0.3, 'FBT through');
assert.equal(lookupSplitterLoss('FBT', '95:5', null, 'tap', REF).lossDb, 13.2, 'FBT tap');
assert.match(lookupSplitterLoss(null, '1:8', null, 'through', REF).missing!, /type/, 'no type is explained');
assert.match(lookupSplitterLoss('PLC', '  ', null, 'through', REF).missing!, /ratio/, 'blank ratio is explained');

// An assumed OLT launch power is stated, not passed off as measured.
const assumed = computeNapChainDbm(
  1,
  new Map<number, ChainNapLike>([
    [100, { id: 100, name: 'OLT-NoTx', kind: 'olt', parentId: null }],
    [1, { id: 1, name: 'NAP-1', kind: 'nap', parentId: 100, splitterType: 'PLC', splitterRatio: '1:8', ports: 8 }],
  ]),
  REF,
  new Map()
)!;
near(assumed.receivedDbm, -5.5, 'assumed 5 dBm launch minus 10.5');
assert.ok(
  assumed.notes.some((n) => /no Tx power set/.test(n)),
  'and the assumption is disclosed'
);

console.log('opticalBudget.test.ts: ok');
