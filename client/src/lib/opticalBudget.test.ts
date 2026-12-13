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
  fbtFieldRatio,
  lookupSplitterLoss,
  resolveSplitterInputDbm,
  signalHealth,
  simulateOpticalTree,
  topologyToBranches,
  type ChainNapLike,
  type SimBranch,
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
  { type: 'PLC', ratio: '1:64', ports: 64, throughLossDb: 21.5, tapLossDb: null },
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
const emptyType = lookupSplitterLoss(null, '1:8', null, 'through', REF);
assert.equal(emptyType.lossDb, 0, 'an empty splitter type is a direct passthrough, not an error');
assert.equal(emptyType.source, 'passthrough');
assert.equal(emptyType.missing, null);
assert.equal(lookupSplitterLoss('none', null, null, 'tap', REF).lossDb, 0, 'explicit none is 0 dB');
assert.equal(lookupSplitterLoss('direct', '', null, 'through', REF).lossDb, 0, 'explicit direct is 0 dB');
assert.match(lookupSplitterLoss('PLC', '  ', null, 'through', REF).missing!, /ratio/, 'blank ratio on a real splitter is explained');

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

// ── Direct OLT → NAP (no splitter) ──────────────────────────────────────────
// An empty, "none", or "direct" splitter is a passthrough. It must not invent
// a splitter loss, return NaN, or fail the chain.
for (const [label, nap] of [
  ['null splitter', { splitterType: null, splitterRatio: null }],
  ['blank type', { splitterType: '', splitterRatio: '' }],
  ['none', { splitterType: 'none', splitterRatio: null }],
  ['direct', { splitterType: 'direct', splitterRatio: '1:8' }],
] as const) {
  const r = single(nap)!;
  near(r.receivedDbm, 4, `${label}: launch reaches the NAP unchanged`);
  assert.equal(r.missing.length, 0, `${label}: not an error`);
  assert.equal(r.stages[0].leg, 'direct', `${label}: marked direct`);
  assert.equal(r.stages[0].lossDb, 0, `${label}: splitter loss is 0`);
  assert.equal(r.stages[0].source, 'passthrough');
  assert.ok(Number.isFinite(r.receivedDbm as number), `${label}: finite`);
  assert.ok(!Number.isNaN(r.receivedDbm as number), `${label}: not NaN`);
}

// Span loss is added once, on top of a 0 dB splitter — not instead of it, and
// not doubled. 10 km @ 1490 nm (0.25 dB/km) + 2 connectors (0.3) + 1 fusion (0.05).
const directSpan = single({
  splitterType: null,
  splitterRatio: null,
  fiberKm: 10,
  connectors: 2,
  fusionSplices: 1,
  mechanicalSplices: 0,
})!;
near(directSpan.receivedDbm, 4 - 2.5 - 0.6 - 0.05, 'direct NAP with fiber, connectors and a fusion splice');
near(directSpan.received1310Dbm, 4 - 3.5 - 0.6 - 0.05, 'same span at 1310 nm uses 0.35 dB/km');
assert.equal(directSpan.stages[0].lossDb, 0, 'span does not get folded into the splitter figure');
assert.equal(directSpan.stages[0].fiberLossDb, 2.5);
assert.equal(directSpan.stages[0].connectorLossDb, 0.6);
const directUp = computeNapChainDbm(
  1,
  new Map<number, ChainNapLike>([
    [100, OLT],
    [1, { id: 1, name: 'NAP-1', kind: 'nap', parentId: 100, splitterType: null, fiberKm: 10, connectors: 2, fusionSplices: 1 }],
  ]),
  REF,
  new Map(),
  { onuTxDbm: 2 }
)!;
near(directUp.upstreamDbm, 2 - (3.5 + 0.6 + 0.05), 'upstream is ONU Tx minus the 1310 nm passive loss');

// ── PLC cassette only ───────────────────────────────────────────────────────
near(single({ splitterType: 'PLC', splitterRatio: '1:64', ports: 64 })!.receivedDbm, 4 - 21.5, 'PLC 1:64 only');
assert.equal(single({ splitterType: 'PLC', splitterRatio: '1:8', ports: 8 })!.stages[0].leg, 'port', 'PLC is a port, not a trunk or tap');
// Connectors are the span's, counted once. They are not added again inside the PLC insertion loss.
const plcConn = single({ splitterType: 'PLC', splitterRatio: '1:8', ports: 8, connectors: 2 })!;
near(plcConn.receivedDbm, 4 - 10.5 - 0.6, 'PLC IL plus two connectors, each once');
assert.equal(plcConn.stages[0].lossDb, 10.5, 'reference IL is not inflated');

// ── Cascaded FBT (trunk and tap) ending in a PLC cassette ───────────────────
const cascade = new Map<number, ChainNapLike>([
  [100, OLT],
  [1, { id: 1, name: 'FBT-A', kind: 'nap', parentId: 100, splitterType: 'FBT', splitterRatio: '90:10' }],
  [2, { id: 2, name: 'FBT-B', kind: 'nap', parentId: 1, splitterType: 'FBT', splitterRatio: '90:10', fbtcLeg: 'through' }],
  [3, { id: 3, name: 'PLC-END', kind: 'nap', parentId: 2, splitterType: 'PLC', splitterRatio: '1:8', ports: 8, fbtcLeg: 'through' }],
]);
const onTrunk = computeNapChainDbm(3, cascade, REF, new Map())!;
assert.equal(onTrunk.stages.length, 3, 'OLT is not a loss stage; all three splitters are');
assert.equal(onTrunk.stages[0].leg, 'through', 'first FBT continues on the trunk');
assert.equal(onTrunk.stages[1].leg, 'through', 'second FBT continues on the trunk');
assert.equal(onTrunk.stages[2].leg, 'port', 'end-of-line PLC is a balanced port');
near(onTrunk.receivedDbm, 4 - 0.6 - 0.6 - 10.5, 'trunk 0.6 + trunk 0.6 + PLC 10.5, tap not applied');
assert.ok(Number.isFinite(onTrunk.receivedDbm as number) && !Number.isNaN(onTrunk.receivedDbm as number));

const tapCascade = new Map<number, ChainNapLike>([
  [100, OLT],
  [1, { id: 1, name: 'FBT-A', kind: 'nap', parentId: 100, splitterType: 'FBT', splitterRatio: '90:10' }],
  [3, { id: 3, name: 'PLC-TAP', kind: 'nap', parentId: 1, splitterType: 'PLC', splitterRatio: '1:8', ports: 8, fbtcLeg: 'tap' }],
]);
const onTap = computeNapChainDbm(3, tapCascade, REF, new Map())!;
assert.equal(onTap.stages[0].leg, 'tap', 'the child selected the tap');
near(onTap.receivedDbm, 4 - 10.3 - 10.5, 'tap 10.3 then PLC 10.5');
assert.ok(onTap.receivedDbm !== onTrunk.receivedDbm, 'trunk and tap are different powers');

// A direct hop in the middle must not poison the PLC after it.
const viaDirect = new Map<number, ChainNapLike>([
  [100, OLT],
  [1, { id: 1, name: 'CLOSURE', kind: 'nap', parentId: 100, splitterType: null, fiberKm: 4 }],
  [2, { id: 2, name: 'PLC-ONLY', kind: 'nap', parentId: 1, splitterType: 'PLC', splitterRatio: '1:4', ports: 4 }],
]);
const throughClosure = computeNapChainDbm(2, viaDirect, REF, new Map())!;
assert.equal(throughClosure.missing.length, 0, 'a closure with no splitter is not a broken chain');
near(throughClosure.receivedDbm, 4 - 4 * 0.25 - 7.3, '4 km of fiber, then one PLC 1:4');

// ── Simulator: every branch, including an end-of-line PLC ───────────────────
const zeros = { fiberKm: 0, connectors: 0, fusionSplices: 0, mechanicalSplices: 0 };
const fbtThenPlc: SimBranch[] = [
  { id: 'fbt', name: 'FBT 10/90', parentId: null, parentLeg: 'port', equip: 'FBT', ratio: '90:10', ports: null, ...zeros },
  { id: 'plc', name: 'End PLC', parentId: 'fbt', parentLeg: 'through', equip: 'PLC', ratio: '1:8', ports: 8, fiberKm: 0, connectors: 2, fusionSplices: 0, mechanicalSplices: 0 },
];
const sim = simulateOpticalTree({ txDbm: 4, onuTxDbm: 2, branches: fbtThenPlc, refs: REF, minDbm: -28, maxDbm: -8 });
assert.equal(sim.missing.length, 0);
const fbtBranch = sim.branches[0];
const plcBranch = sim.branches[1];
const trunkOut = fbtBranch.outputs.find((o) => o.leg === 'through')!;
const tapOut = fbtBranch.outputs.find((o) => o.leg === 'tap')!;
near(trunkOut.outDbm, 4 - 0.6, 'simulator trunk side');
near(tapOut.outDbm, 4 - 10.3, 'simulator tap side');
assert.equal(trunkOut.role, 'continue');
assert.equal(tapOut.role, 'drop');
assert.match(trunkOut.label, /Trunk 90%/);
assert.match(tapOut.label, /Tap 10%/);
assert.match(tapOut.label, /10\/90/);
near(fbtBranch.onuDbm, 4 - 10.3, 'a subscriber on the FBT tap');
near(plcBranch.inputDbm, 4 - 0.6, 'end PLC is fed from the trunk, not the tap');
near(plcBranch.onuDbm, 4 - 0.6 - 0.6 - 10.5, 'end PLC: trunk, then two connectors, then PLC once');
assert.equal(plcBranch.outputs.length, 1, 'a PLC cassette has one balanced port level');
assert.equal(plcBranch.outputs[0].leg, 'port');
assert.match(plcBranch.onuLabel, /PLC cassette/);
assert.equal(plcBranch.health, 'marginal', '−7.7 dBm is just above the −8 dBm ceiling');
assert.ok(Number.isFinite(plcBranch.onuDbm as number) && !Number.isNaN(plcBranch.onuDbm as number));
near(plcBranch.upstreamDbm, 2 - (0.6 + 0.6 + 10.5), 'upstream uses the same passive loss when fiber is 0');

// End-of-line PLC with an empty ratio, and a direct branch: no throw, no NaN.
const edge = simulateOpticalTree({
  txDbm: 5,
  branches: [
    { id: 'bad', name: 'Bare PLC', parentId: null, parentLeg: 'port', equip: 'PLC', ratio: '', ports: 8, ...zeros },
    { id: 'dir', name: 'Direct NAP', parentId: null, parentLeg: 'port', equip: 'direct', ratio: '', ports: null, fiberKm: 10, connectors: 0, fusionSplices: 0, mechanicalSplices: 0 },
    { id: 'none', name: 'None', parentId: null, parentLeg: 'port', equip: 'direct', ratio: 'none', ports: null, ...zeros },
  ],
  refs: REF,
});
assert.equal(edge.branches[0].onuDbm, null, 'PLC with no ratio has no invented loss');
assert.ok(edge.branches[0].missing.length > 0, 'and says why');
assert.equal(edge.branches[0].health, 'unknown');
near(edge.branches[1].onuDbm, 5 - 2.5, 'direct 10 km @ 1490 nm');
assert.equal(edge.branches[1].fiberLoss1310Db, 3.5, '1310 nm fiber on the same 10 km');
assert.equal(edge.branches[1].outputs[0].lossDb, 0);
near(edge.branches[2].onuDbm, 5, 'direct with a stray ratio still has 0 splitter loss');
for (const b of edge.branches) {
  for (const o of b.outputs) {
    assert.ok(o.outDbm == null || Number.isFinite(o.outDbm), `${b.name} output is finite or unknown`);
  }
}

// A child hung off a PLC "tap" uses the single port level — it does not add a second splitter.
const plcChild = simulateOpticalTree({
  txDbm: 5,
  branches: [
    { id: 'p', name: 'PLC 1:4', parentId: null, parentLeg: 'port', equip: 'PLC', ratio: '1:4', ports: 4, ...zeros },
    { id: 'c', name: 'Drop', parentId: 'p', parentLeg: 'tap', equip: 'direct', ratio: '', ports: null, ...zeros },
  ],
  refs: REF,
});
near(plcChild.branches[1].onuDbm, 5 - 7.3, 'child of a PLC sees the port power once');
assert.ok(plcChild.branches[1].notes.some((n) => /PLC cassette/.test(n)), 'and the tap request is explained');

// FBTC end of line: tap loss already includes the internal PLC, applied once.
const fbtcEnd = simulateOpticalTree({
  txDbm: 4,
  branches: [{ id: 'c', name: 'FBTC', parentId: null, parentLeg: 'port', equip: 'FBTC', ratio: '90:10', ports: 8, ...zeros }],
  refs: REF,
});
near(fbtcEnd.branches[0].onuDbm, 4 - 20.8, 'FBTC tap includes internal PLC once');
near(fbtcEnd.branches[0].outputs.find((o) => o.leg === 'through')!.outDbm, 4 - 0.6, 'FBTC trunk is the coupler through leg only');
assert.match(fbtcEnd.branches[0].outputs.find((o) => o.leg === 'tap')!.label, /internal PLC/);

// Non-numeric launch and a loop do not throw.
assert.doesNotThrow(() => simulateOpticalTree({ txDbm: Number.NaN, branches: fbtThenPlc, refs: REF }));
const nanTx = simulateOpticalTree({ txDbm: Number.NaN, branches: fbtThenPlc, refs: REF });
assert.equal(nanTx.txDbm, null);
assert.ok(nanTx.branches.every((b) => b.onuDbm == null));
const loop = simulateOpticalTree({
  txDbm: 4,
  branches: [
    { id: 'a', name: 'A', parentId: 'b', parentLeg: 'through', equip: 'PLC', ratio: '1:2', ports: 2, ...zeros },
    { id: 'b', name: 'B', parentId: 'a', parentLeg: 'port', equip: 'direct', ratio: '', ports: null, ...zeros },
  ],
  refs: REF,
});
assert.ok(loop.branches.every((b) => b.onuDbm == null), 'a loop yields no power');
assert.ok(loop.branches.some((b) => b.missing.some((m) => /loop/i.test(m))), 'and says it looped');

// Saved topology: direct NAP, PLC-only NAP, and an FBT whose trunk feeds an end PLC.
const savedNaps: ChainNapLike[] = [
  { id: 100, name: 'OLT-1', kind: 'olt', parentId: null, txDbm: 4 },
  { id: 1, name: 'NAP-DIRECT', kind: 'nap', parentId: 100, splitterType: null, fiberKm: 2, connectors: 1 },
  { id: 2, name: 'NAP-PLC', kind: 'nap', parentId: 100, splitterType: 'PLC', splitterRatio: '1:8', ports: 8 },
  { id: 3, name: 'NAP-FBT', kind: 'nap', parentId: 100, splitterType: 'FBT', splitterRatio: '90:10' },
  { id: 4, name: 'NAP-END', kind: 'nap', parentId: 3, splitterType: 'PLC', splitterRatio: '1:16', ports: 16, fbtcLeg: 'through' },
];
const loaded = topologyToBranches(savedNaps, [], 100);
assert.equal(loaded.length, 4, 'four downstream boxes');
assert.equal(loaded.find((b) => b.name === 'NAP-DIRECT')?.equip, 'direct');
assert.equal(loaded.find((b) => b.name === 'NAP-DIRECT')?.fiberKm, 2);
assert.equal(loaded.find((b) => b.name === 'NAP-PLC')?.equip, 'PLC');
assert.equal(loaded.find((b) => b.name === 'NAP-END')?.parentLeg, 'through');
assert.equal(loaded.find((b) => b.name === 'NAP-END')?.parentId, 'nap-3');
const loadedSim = simulateOpticalTree({ txDbm: 4, branches: loaded, refs: REF, minDbm: -28, maxDbm: -8 });
const loadedEnd = loadedSim.branches.find((b) => b.name === 'NAP-END')!;
near(loadedEnd.onuDbm, 4 - 0.6 - 13.6, 'loaded end PLC is trunk loss plus 1:16');
assert.equal(loadedEnd.health === 'unknown', false);
assert.doesNotThrow(() => topologyToBranches(savedNaps, [], 999));
assert.equal(topologyToBranches(savedNaps, [], 999).length, 0, 'an unknown OLT loads nothing');

assert.equal(fbtFieldRatio('90:10'), '10/90');
assert.equal(fbtFieldRatio('50:50'), '50/50');
assert.equal(fbtFieldRatio('1:8'), null, 'a PLC ratio is not an FBT field marking');
assert.equal(signalHealth(-18, -28, -8), 'optimal');
assert.equal(signalHealth(-7, -28, -8), 'marginal');
assert.equal(signalHealth(-29.5, -28, -8), 'marginal');
assert.equal(signalHealth(-31, -28, -8), 'critical');
assert.equal(signalHealth(3, -28, -8), 'critical');
assert.equal(signalHealth(null, -28, -8), 'unknown');
assert.equal(signalHealth(Number.NaN, -28, -8), 'unknown');

console.log('opticalBudget.test.ts: ok');
