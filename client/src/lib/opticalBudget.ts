// Shared optical-budget math for the topology map, Tech Tools → Topology Lookup,
// and Tech Tools → Optical Budget.
//
// Loss model (each term is applied once, on the hop it belongs to):
//   OLT launch (dBm)
//     − fiber span into the next device (km × dB/km)
//     − connector pairs on that span
//     − fusion and mechanical splices on that span
//     − that device's splitter insertion loss, on the leg that is actually used
//   and so on, until the subscriber-facing output.
//
// Splitter insertion loss comes only from the loss reference (the device
// itself). It is not also counted as connectors. A hop with no splitter —
// empty, "none", or "direct" — contributes 0 dB of splitter loss and still
// counts its span. Fiber uses 1490 nm downstream and 1310 nm upstream; only
// the fiber term changes with wavelength.

export interface SpanFields {
  /** Cable length into this device, kilometres. */
  fiberKm?: number | null;
  /** Mated connector pairs on that span. */
  connectors?: number | null;
  fusionSplices?: number | null;
  mechanicalSplices?: number | null;
}

export interface ChainNapLike extends SpanFields {
  id: number;
  name: string;
  kind: string;
  parentId: number | null;
  splitterType?: string | null;
  splitterRatio?: string | null;
  /** Cassette/split port count — only affects the lookup for FBTC (see refKey). */
  ports?: number | null;
  /**
   * Which leg this NAP draws from — of its parent NAP's splitter (default
   * path), or of its origin splitter when `originSplitterId` is set. 'through'
   * (trunk continue, the default) or 'tap' (subscriber drop). Only meaningful
   * when that origin is an asymmetric coupler; ignored for PLC and direct hops.
   */
  fbtcLeg?: 'through' | 'tap' | null;
  /**
   * When set, this NAP's origin is a standalone splitter (see SplitterLike)
   * instead of its OLT/NAP parent (parentId).
   */
  originSplitterId?: number | null;
  txDbm?: number | null;
}

export interface SplitterRefLike {
  type: string;
  ratio: string;
  /** Cassette tray size — only meaningful (and only part of the lookup key) for FBTC. */
  ports?: number | null;
  throughLossDb: number;
  tapLossDb?: number | null;
}

/** A standalone splitter unit — its own origin (OLT/NAP/another splitter). */
export interface SplitterLike extends SpanFields {
  id: number;
  name: string;
  type: 'FBT' | 'PLC' | 'FBTC' | string;
  ratio: string;
  ports?: number | null;
  originKind: 'olt' | 'nap' | 'splitter';
  originId: number | null;
  /** Which leg of ITS OWN origin (if that origin is an asymmetric coupler) this splitter draws from. */
  fbtcLeg?: 'through' | 'tap' | null;
}

/**
 * FBT and FBTC are asymmetric couplers (95:5, 90:10, ..., 50:50) with a trunk
 * (through) leg and a tap (drop) leg. FBTC is that coupler with the tap leg
 * feeding an internal 1:N PLC, so the reference tap loss already includes the
 * cassette fan-out. PLC is a balanced splitter: every port has the same loss.
 */
export function isAsymmetricType(type?: string | null): boolean {
  return type === 'FBTC' || type === 'FBT';
}

const PASSTHROUGH_TYPES = new Set([
  '',
  'none',
  'direct',
  'passthrough',
  'pass-through',
  'pass through',
  'no splitter',
  'n/a',
  'na',
]);

/**
 * A hop that does not split: no type, or an explicit direct/none/passthrough.
 * A real splitter type with a blank ratio is NOT a passthrough — that is a
 * missing reference, not a 0 dB device.
 */
export function isPassthroughSplitter(type?: string | null, _ratio?: string | null): boolean {
  return PASSTHROUGH_TYPES.has(String(type ?? '').trim().toLowerCase());
}

export type OpticalLeg = 'through' | 'tap' | 'port' | 'direct';

/**
 * "95:5" is stored as through:tap. Field hardware is often marked tap/through
 * ("5/95"). Returns that field marking, or null when the ratio isn't NN:MM.
 */
export function fbtFieldRatio(ratio: string | null | undefined): string | null {
  const parts = String(ratio ?? '').split(':').map((s) => s.trim());
  if (parts.length !== 2 || !/^\d+(\.\d+)?$/.test(parts[0]) || !/^\d+(\.\d+)?$/.test(parts[1])) return null;
  // 1:N is a balanced PLC ratio, not a through:tap coupler.
  if (parts[0] === '1') return null;
  return `${parts[1]}/${parts[0]}`;
}

/**
 * Label a through/tap leg from the ratio printed as through:tap
 * ("95:5" → trunk 95, tap 5). PLC and direct hops have their own labels.
 */
export function ratioLegLabel(ratio: string | null | undefined, leg: OpticalLeg): string {
  if (leg === 'port') return 'PLC port';
  if (leg === 'direct') return 'Direct';
  const parts = String(ratio ?? '').split(':').map((s) => s.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return leg === 'through' ? 'Trunk (through)' : 'Tap (drop)';
  }
  return leg === 'through' ? `Trunk ${parts[0]}%` : `Tap ${parts[1]}%`;
}

/** Full side label, including the tap/through field marking for an FBT ratio. */
export function legLabel(ratio: string | null | undefined, leg: OpticalLeg, type?: string | null): string {
  if (leg === 'direct') return 'Direct / passthrough (no splitter)';
  if (leg === 'port') {
    const ratioText = String(ratio ?? '').trim();
    return ratioText ? `PLC cassette port (${ratioText}, all ports equal)` : 'PLC cassette port (all ports equal)';
  }
  const base = ratioLegLabel(ratio, leg);
  const field = fbtFieldRatio(ratio);
  const internal = type === 'FBTC' && leg === 'tap' ? ', includes internal PLC' : '';
  return field ? `${base} (${field} coupler${internal})` : `${base}${internal}`;
}

export const DEFAULT_ORIGIN_DBM = 5;
export const DEFAULT_ONU_TX_DBM = 2;
/** ITU-T G.652 planning values. */
export const DEFAULT_DB_PER_KM_1490 = 0.25;
export const DEFAULT_DB_PER_KM_1310 = 0.35;
/** Typical SC/APC mated pair. Not added on top of a splitter's reference insertion loss. */
export const DEFAULT_CONNECTOR_DB = 0.3;
export const DEFAULT_FUSION_SPLICE_DB = 0.05;
export const DEFAULT_MECHANICAL_SPLICE_DB = 0.3;

export type WavelengthNm = 1310 | 1490;

export interface LossConstants {
  dbPerKm1490?: number;
  dbPerKm1310?: number;
  connectorDb?: number;
  fusionSpliceDb?: number;
  mechanicalSpliceDb?: number;
}

export interface SpanLoss {
  fiberKm: number;
  connectors: number;
  fusionSplices: number;
  mechanicalSplices: number;
  dbPerKm: number;
  fiberLossDb: number;
  connectorLossDb: number;
  fusionSpliceLossDb: number;
  mechanicalSpliceLossDb: number;
  spliceLossDb: number;
  totalDb: number;
}

function nonNeg(value: number | null | undefined): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

function constOr(value: number | undefined, fallback: number): number {
  if (value == null || !Number.isFinite(value) || value < 0) return fallback;
  return value;
}

export function finiteNum(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function sub(power: number | null, loss: number | null): number | null {
  if (power == null || loss == null) return null;
  if (!Number.isFinite(power) || !Number.isFinite(loss)) return null;
  return power - loss;
}

/** Span loss only — fiber, connectors, splices. Splitter insertion loss is separate. */
export function spanLossDb(
  span: SpanFields | null | undefined,
  wavelength: WavelengthNm,
  constants?: LossConstants
): SpanLoss {
  const fiberKm = nonNeg(span?.fiberKm);
  const connectors = nonNeg(span?.connectors);
  const fusionSplices = nonNeg(span?.fusionSplices);
  const mechanicalSplices = nonNeg(span?.mechanicalSplices);
  const dbPerKm =
    wavelength === 1310
      ? constOr(constants?.dbPerKm1310, DEFAULT_DB_PER_KM_1310)
      : constOr(constants?.dbPerKm1490, DEFAULT_DB_PER_KM_1490);
  const connectorEach = constOr(constants?.connectorDb, DEFAULT_CONNECTOR_DB);
  const fusionEach = constOr(constants?.fusionSpliceDb, DEFAULT_FUSION_SPLICE_DB);
  const mechEach = constOr(constants?.mechanicalSpliceDb, DEFAULT_MECHANICAL_SPLICE_DB);
  const fiberLossDb = fiberKm * dbPerKm;
  const connectorLossDb = connectors * connectorEach;
  const fusionSpliceLossDb = fusionSplices * fusionEach;
  const mechanicalSpliceLossDb = mechanicalSplices * mechEach;
  const spliceLossDb = fusionSpliceLossDb + mechanicalSpliceLossDb;
  return {
    fiberKm,
    connectors,
    fusionSplices,
    mechanicalSplices,
    dbPerKm,
    fiberLossDb,
    connectorLossDb,
    fusionSpliceLossDb,
    mechanicalSpliceLossDb,
    spliceLossDb,
    totalDb: fiberLossDb + connectorLossDb + spliceLossDb,
  };
}

export type SignalHealth = 'optimal' | 'marginal' | 'critical' | 'unknown';

/** ONU receive window. Inside [min, max] is optimal; within `marginDb` outside it is marginal; beyond that is critical. */
export function signalHealth(
  dbm: number | null | undefined,
  minDbm: number,
  maxDbm: number,
  marginDb = 2
): SignalHealth {
  if (dbm == null || !Number.isFinite(dbm) || !Number.isFinite(minDbm) || !Number.isFinite(maxDbm)) return 'unknown';
  const lo = Math.min(minDbm, maxDbm);
  const hi = Math.max(minDbm, maxDbm);
  if (dbm >= lo && dbm <= hi) return 'optimal';
  const outside = dbm > hi ? dbm - hi : lo - dbm;
  const margin = Number.isFinite(marginDb) && marginDb > 0 ? marginDb : 0;
  return outside <= margin ? 'marginal' : 'critical';
}

export function formatDbm(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)} dBm`;
}

export function formatDb(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)} dB`;
}

/**
 * FBTC loss scales with cassette size — so its lookup key includes ports.
 * FBT is a bare coupler and PLC is a symmetric splitter where ratio alone
 * determines the loss (a NAP's capacity is not the split count).
 */
function refKey(type?: string | null, ratio?: string | null, ports?: number | null): string {
  if (!type || !ratio) return '';
  return type === 'FBTC' ? `${type}|${ratio}|${ports ?? ''}` : `${type}|${ratio}`;
}

function buildLossMaps(splitterRows: SplitterRefLike[]) {
  const throughMap = new Map(splitterRows.map((r) => [refKey(r.type, r.ratio, r.ports), r.throughLossDb]));
  const tapMap = new Map(
    splitterRows.filter((r) => r.tapLossDb != null).map((r) => [refKey(r.type, r.ratio, r.ports), r.tapLossDb as number])
  );
  return { throughMap, tapMap };
}

/** How a loss figure was obtained, so the UI can flag anything that isn't a direct hit. */
export type LossSource = 'exact' | 'ratio-fallback' | 'passthrough';

export interface LossLookup {
  lossDb: number | null;
  source: LossSource | null;
  /** Set when lossDb is null: why, in words a tech can act on. */
  missing: string | null;
  /** Set when the figure needs an explanation (fallback, or a direct hop). */
  note: string | null;
}

const UNKNOWN = (missing: string): LossLookup => ({ lossDb: null, source: null, missing, note: null });

function describeSplitter(type?: string | null, ratio?: string | null, ports?: number | null): string {
  const base = `${type || 'untyped'} ${ratio || '(no ratio)'}`;
  return type === 'FBTC' ? `${base}, ${ports ?? 'unset'}-port cassette` : base;
}

/**
 * Loss for one leg of a splitter.
 *
 * A miss returns null with a reason — never a fabricated loss, and never NaN.
 * A direct/empty splitter returns 0 dB. That is a real topology (OLT or trunk
 * straight into a NAP), not a missing reference.
 *
 * One fallback is allowed. A device recorded with an N-way ratio ("1:8") is
 * an N-way splitter whatever the type field says — FBT and FBTC are specified
 * by a tap percentage ("90:10"), so a 1:N ratio on either is a mistyped
 * record. The PLC row for the same ratio is used and the result is marked.
 */
export function lookupSplitterLoss(
  type: string | null | undefined,
  ratio: string | null | undefined,
  ports: number | null | undefined,
  leg: 'through' | 'tap',
  splitterRows: SplitterRefLike[]
): LossLookup {
  if (isPassthroughSplitter(type, ratio)) {
    return {
      lossDb: 0,
      source: 'passthrough',
      missing: null,
      note: 'Direct connection — no splitter insertion loss.',
    };
  }
  if (!ratio || !ratio.trim()) return UNKNOWN(`No split ratio set on this ${type} box.`);

  const { throughMap, tapMap } = buildLossMaps(splitterRows);
  const key = refKey(type, ratio.trim(), ports);
  const wantTap = isAsymmetricType(type) && leg === 'tap';

  if (key) {
    const loss = wantTap ? tapMap.get(key) : throughMap.get(key);
    if (loss != null && Number.isFinite(loss)) return { lossDb: loss, source: 'exact', missing: null, note: null };
  }

  if (isAsymmetricType(type) && /^1:\d+$/.test(ratio.trim())) {
    const plc = throughMap.get(refKey('PLC', ratio.trim(), null));
    if (plc != null && Number.isFinite(plc)) {
      return {
        lossDb: plc,
        source: 'ratio-fallback',
        missing: null,
        note: `Typed ${type} but "${ratio}" is an N-way ratio, so it was costed as PLC ${ratio}. ${type} splitters are specified by tap percentage (e.g. 90:10) — correct this box's type.`,
      };
    }
  }

  if (type === 'FBTC' && !ports) {
    return UNKNOWN(`This FBTC box has no cassette size set, and tap loss depends on it. Set 8, 16 or 32 ports.`);
  }
  const sizes = [
    ...new Set(splitterRows.filter((r) => r.type === 'FBTC' && r.ports != null).map((r) => r.ports)),
  ].sort((a, b) => Number(a) - Number(b));
  if (type === 'FBTC' && sizes.length && !sizes.includes(ports ?? null)) {
    return UNKNOWN(
      `No loss reference for ${describeSplitter(type, ratio, ports)}. Known cassette sizes: ${sizes.join(', ')}. Add the row in Tech Tools or pick a known size.`
    );
  }
  return UNKNOWN(
    `No loss reference for ${describeSplitter(type, ratio, ports)}${wantTap ? ' (tap leg)' : ''}. Add it in Tech Tools → splitter loss reference.`
  );
}

/** The dBm at one output leg, given the power arriving at the splitter input. */
function splitterLegOutput(
  s: { type: string; ratio: string; ports?: number | null },
  inputDbm: number | null,
  leg: 'through' | 'tap' | null | undefined,
  splitterRows: SplitterRefLike[]
): LossLookup & { outDbm: number | null } {
  const wantTap = isAsymmetricType(s.type) && leg === 'tap' ? 'tap' : 'through';
  const hit = lookupSplitterLoss(s.type, s.ratio, s.ports, wantTap, splitterRows);
  return { ...hit, outDbm: sub(inputDbm, hit.lossDb) };
}

interface WalkCtx {
  splitterVisited: Set<number>;
  napVisited: Set<number>;
  constants?: LossConstants;
}

interface SplitterArrival {
  atInput1490: number | null;
  atInput1310: number | null;
  beforeSpan1490: number | null;
  beforeSpan1310: number | null;
  launchDbm: number | null;
  launchName: string;
  assumedLaunch: boolean;
  span1490: SpanLoss;
  span1310: SpanLoss;
}

function nullArrival(span1490: SpanLoss, span1310: SpanLoss): SplitterArrival {
  return {
    atInput1490: null,
    atInput1310: null,
    beforeSpan1490: null,
    beforeSpan1310: null,
    launchDbm: null,
    launchName: 'OLT',
    assumedLaunch: false,
    span1490,
    span1310,
  };
}

export interface ChainStage {
  napId: number;
  name: string;
  splitterType?: string | null;
  splitterRatio?: string | null;
  /** Which output was costed. 'port' is a balanced PLC; 'direct' is no splitter. */
  leg: OpticalLeg;
  /** Splitter insertion loss only. 0 on a direct hop. Null when the splitter cannot be costed. */
  lossDb: number | null;
  inputDbm: number | null;
  fiberKm: number;
  fiberLossDb: number;
  fiberLoss1310Db: number;
  connectorLossDb: number;
  spliceLossDb: number;
  spanLossDb: number;
  /** Span + splitter. Null when the splitter loss is unknown. */
  totalLossDb: number | null;
  missing: string | null;
  note: string | null;
  source: LossSource | null;
  /** Running downstream power after this hop (1490 nm fiber). */
  after: number | null;
  /** Same hop with 1310 nm fiber, from the same launch. */
  after1310: number | null;
}

export interface FeederHop {
  name: string;
  inputDbm: number | null;
  fiberKm: number;
  fiberLossDb: number;
  fiberLoss1310Db: number;
  connectorLossDb: number;
  spliceLossDb: number;
  spanLossDb: number;
  leg: OpticalLeg;
  splitterType?: string | null;
  splitterRatio?: string | null;
  splitterLossDb: number | null;
  outputDbm: number | null;
  missing: string | null;
  note: string | null;
  source: LossSource | null;
}

export interface ChainResult {
  oltId: number | null;
  oltName: string | null;
  /** OLT launch the whole path was subtracted from. */
  launchDbm: number | null;
  /** Power entering the first NAP hop (after a feeder splitter, when there is one). */
  originDbm: number | null;
  feeder: FeederHop | null;
  stages: ChainStage[];
  /**
   * Downstream power at a subscriber port of the terminal NAP (1490 nm fiber).
   * Null when any splitter hop could not be costed — never a NaN, and never
   * the OLT launch standing in for an unknown splitter.
   */
  receivedDbm: number | null;
  /** Same path with 1310 nm fiber attenuation, still from the OLT launch. */
  received1310Dbm: number | null;
  /** Power arriving back at the OLT on 1310 nm, when an ONU Tx was supplied. */
  upstreamDbm: number | null;
  missing: string[];
  notes: string[];
}

export interface ChainOptions {
  constants?: LossConstants;
  /** ONU transmit power used only for the upstream (1310 nm) figure. */
  onuTxDbm?: number | null;
}

function emptyChain(name: string, missing: string): ChainResult {
  return {
    oltId: null,
    oltName: null,
    launchDbm: null,
    originDbm: null,
    feeder: null,
    stages: [],
    receivedDbm: null,
    received1310Dbm: null,
    upstreamDbm: null,
    missing: [`${name}: ${missing}`],
    notes: [],
  };
}

function resolveSplitterArrival(
  splitterId: number,
  splittersById: Map<number, SplitterLike>,
  napsById: Map<number, ChainNapLike>,
  splitterRows: SplitterRefLike[],
  ctx: WalkCtx
): SplitterArrival {
  const s = splittersById.get(splitterId);
  const span1490 = spanLossDb(s, 1490, ctx.constants);
  const span1310 = spanLossDb(s, 1310, ctx.constants);
  if (!s || ctx.splitterVisited.has(splitterId)) return nullArrival(span1490, span1310);
  ctx.splitterVisited.add(splitterId);

  if (s.originKind === 'olt') {
    const olt = s.originId != null ? napsById.get(s.originId) : undefined;
    const tx = finiteNum(olt?.txDbm);
    const assumed = tx == null;
    const launch = tx ?? DEFAULT_ORIGIN_DBM;
    return {
      beforeSpan1490: launch,
      beforeSpan1310: launch,
      atInput1490: launch - span1490.totalDb,
      atInput1310: launch - span1310.totalDb,
      launchDbm: launch,
      launchName: olt?.name || 'OLT',
      assumedLaunch: assumed,
      span1490,
      span1310,
    };
  }

  if (s.originKind === 'nap') {
    if (s.originId == null) return nullArrival(span1490, span1310);
    const result = walkNap(s.originId, napsById, splitterRows, splittersById, ctx, null);
    const before1490 = result?.receivedDbm ?? null;
    const before1310 = result?.received1310Dbm ?? null;
    return {
      beforeSpan1490: before1490,
      beforeSpan1310: before1310,
      atInput1490: sub(before1490, span1490.totalDb),
      atInput1310: sub(before1310, span1310.totalDb),
      launchDbm: result?.launchDbm ?? null,
      launchName: result?.oltName || 'OLT',
      assumedLaunch: false,
      span1490,
      span1310,
    };
  }

  if (s.originKind === 'splitter') {
    if (s.originId == null) return nullArrival(span1490, span1310);
    const parent = splittersById.get(s.originId);
    const parentArrival = resolveSplitterArrival(s.originId, splittersById, napsById, splitterRows, ctx);
    if (!parent) return nullArrival(span1490, span1310);
    const out1490 = splitterLegOutput(parent, parentArrival.atInput1490, s.fbtcLeg, splitterRows).outDbm;
    const out1310 = splitterLegOutput(parent, parentArrival.atInput1310, s.fbtcLeg, splitterRows).outDbm;
    return {
      beforeSpan1490: out1490,
      beforeSpan1310: out1310,
      atInput1490: sub(out1490, span1490.totalDb),
      atInput1310: sub(out1310, span1310.totalDb),
      launchDbm: parentArrival.launchDbm,
      launchName: parentArrival.launchName,
      assumedLaunch: false,
      span1490,
      span1310,
    };
  }

  return nullArrival(span1490, span1310);
}

/** Power arriving at a splitter's input (after its own span, before its split), downstream. */
export function resolveSplitterInputDbm(
  splitterId: number,
  splittersById: Map<number, SplitterLike>,
  napsById: Map<number, ChainNapLike>,
  splitterRows: SplitterRefLike[],
  visited: Set<number> = new Set()
): number | null {
  const arrival = resolveSplitterArrival(splitterId, splittersById, napsById, splitterRows, {
    splitterVisited: visited,
    napVisited: new Set(),
  });
  return arrival.atInput1490;
}

function subscriberLeg(type: string | null | undefined, wantsTap: boolean): OpticalLeg {
  if (isPassthroughSplitter(type)) return 'direct';
  if (isAsymmetricType(type)) return wantsTap ? 'tap' : 'through';
  return 'port';
}

/**
 * Walks a NAP's parent chain up to its OLT (or up to a standalone splitter
 * origin). Each hop subtracts the span into that device, then the splitter
 * leg that actually feeds the next hop. The terminal NAP answers "what does
 * a subscriber on it receive": the tap leg of an FBT/FBTC, any port of a PLC
 * cassette, or the span itself when the box has no splitter.
 */
function walkNap(
  napId: number,
  napsById: Map<number, ChainNapLike>,
  splitterRows: SplitterRefLike[],
  splittersById: Map<number, SplitterLike> | undefined,
  ctx: WalkCtx,
  onuTxDbm: number | null
): ChainResult | null {
  const cur = napsById.get(napId);
  if (!cur) return null;
  if (ctx.napVisited.has(napId)) return emptyChain(cur.name, 'this box is part of a topology loop.');
  ctx.napVisited.add(napId);

  const chain: ChainNapLike[] = [];
  const missing: string[] = [];
  const notes: string[] = [];

  let origin1490: number | null = DEFAULT_ORIGIN_DBM;
  let origin1310: number | null = DEFAULT_ORIGIN_DBM;
  let launchDbm: number | null = DEFAULT_ORIGIN_DBM;
  let oltId: number | null = null;
  let oltName: string | null = null;
  let feeder: FeederHop | null = null;
  let root: ChainNapLike | undefined = cur;

  while (root && root.kind === 'nap') {
    chain.unshift(root);
    if (root.originSplitterId != null && splittersById) {
      const splitter = splittersById.get(root.originSplitterId);
      if (splitter) {
        const arrival = resolveSplitterArrival(splitter.id, splittersById, napsById, splitterRows, ctx);
        const leg = subscriberLeg(splitter.type, isAsymmetricType(splitter.type) && root.fbtcLeg === 'tap');
        const hit = lookupSplitterLoss(
          splitter.type,
          splitter.ratio,
          splitter.ports,
          leg === 'tap' ? 'tap' : 'through',
          splitterRows
        );
        const out1490 = sub(arrival.atInput1490, hit.lossDb);
        const out1310 = sub(arrival.atInput1310, hit.lossDb);
        oltName = `${splitter.name} (splitter)`;
        launchDbm = arrival.launchDbm;
        origin1490 = out1490;
        origin1310 = out1310;
        if (arrival.assumedLaunch) {
          notes.push(`${arrival.launchName} has no Tx power set, so ${DEFAULT_ORIGIN_DBM} dBm was assumed for it.`);
        }
        if (arrival.atInput1490 == null && !hit.missing) {
          missing.push(`Power reaching splitter "${splitter.name}" is unknown — check its own origin chain.`);
        }
        if (hit.missing) missing.push(`Splitter "${splitter.name}": ${hit.missing}`);
        if (hit.note) notes.push(`Splitter "${splitter.name}": ${hit.note}`);
        feeder = {
          name: splitter.name,
          inputDbm: arrival.beforeSpan1490,
          fiberKm: arrival.span1490.fiberKm,
          fiberLossDb: arrival.span1490.fiberLossDb,
          fiberLoss1310Db: arrival.span1310.fiberLossDb,
          connectorLossDb: arrival.span1490.connectorLossDb,
          spliceLossDb: arrival.span1490.spliceLossDb,
          spanLossDb: arrival.span1490.totalDb,
          leg,
          splitterType: splitter.type,
          splitterRatio: splitter.ratio,
          splitterLossDb: hit.lossDb,
          outputDbm: out1490,
          missing: hit.missing,
          note: hit.note,
          source: hit.source,
        };
      } else {
        origin1490 = null;
        origin1310 = null;
        launchDbm = null;
        missing.push('This box draws from a splitter that no longer exists.');
      }
      root = undefined;
      break;
    }
    root = root.parentId != null ? napsById.get(root.parentId) : undefined;
  }

  if (root && root.kind === 'olt') {
    oltId = root.id;
    oltName = root.name;
    const tx = finiteNum(root.txDbm);
    const launch = tx ?? DEFAULT_ORIGIN_DBM;
    launchDbm = launch;
    origin1490 = launch;
    origin1310 = launch;
    if (tx == null) {
      notes.push(`${root.name} has no Tx power set, so ${DEFAULT_ORIGIN_DBM} dBm was assumed for it.`);
    }
  }

  let running1490 = origin1490;
  let running1310 = origin1310;
  const stages: ChainStage[] = chain.map((n, i) => {
    const isTerminal = i === chain.length - 1;
    const child = isTerminal ? null : chain[i + 1];
    const wantsTap = isTerminal ? true : (child?.fbtcLeg ?? 'through') === 'tap';
    const leg = subscriberLeg(n.splitterType, wantsTap);
    const span1490 = spanLossDb(n, 1490, ctx.constants);
    const span1310 = spanLossDb(n, 1310, ctx.constants);
    const hit = lookupSplitterLoss(
      n.splitterType,
      n.splitterRatio,
      n.ports,
      leg === 'tap' ? 'tap' : 'through',
      splitterRows
    );
    if (hit.missing) missing.push(`${n.name}: ${hit.missing}`);
    if (hit.note) notes.push(`${n.name}: ${hit.note}`);
    const inputDbm = running1490;
    const total = hit.lossDb != null ? span1490.totalDb + hit.lossDb : null;
    running1490 = sub(sub(running1490, span1490.totalDb), hit.lossDb);
    running1310 = sub(sub(running1310, span1310.totalDb), hit.lossDb);
    return {
      napId: n.id,
      name: n.name,
      splitterType: n.splitterType,
      splitterRatio: n.splitterRatio,
      leg,
      lossDb: hit.lossDb,
      inputDbm,
      fiberKm: span1490.fiberKm,
      fiberLossDb: span1490.fiberLossDb,
      fiberLoss1310Db: span1310.fiberLossDb,
      connectorLossDb: span1490.connectorLossDb,
      spliceLossDb: span1490.spliceLossDb,
      spanLossDb: span1490.totalDb,
      totalLossDb: total,
      missing: hit.missing,
      note: hit.note,
      source: hit.source,
      after: running1490,
      after1310: running1310,
    };
  });

  const receivedDbm = running1490;
  const received1310Dbm = running1310;
  const onuTx = finiteNum(onuTxDbm);
  const upstreamDbm =
    onuTx != null && launchDbm != null && received1310Dbm != null ? onuTx - (launchDbm - received1310Dbm) : null;

  return {
    oltId,
    oltName,
    launchDbm,
    originDbm: origin1490,
    feeder,
    stages,
    receivedDbm,
    received1310Dbm,
    upstreamDbm,
    missing,
    notes,
  };
}

export function computeNapChainDbm(
  napId: number,
  napsById: Map<number, ChainNapLike>,
  splitterRows: SplitterRefLike[],
  splittersById?: Map<number, SplitterLike>,
  options?: ChainOptions
): ChainResult | null {
  return walkNap(
    napId,
    napsById,
    splitterRows,
    splittersById,
    { splitterVisited: new Set(), napVisited: new Set(), constants: options?.constants },
    options?.onuTxDbm ?? null
  );
}

// ── Interactive tree (Optical Budget page) ──────────────────────────────────

export type SimEquip = 'direct' | 'PLC' | 'FBT' | 'FBTC';

export interface SimBranch extends SpanFields {
  id: string;
  name: string;
  parentId: string | null;
  /** Which output of the parent this branch is wired to. Ignored when parentId is null (fed from the OLT PON). */
  parentLeg: 'through' | 'tap' | 'port';
  equip: SimEquip;
  ratio: string;
  ports: number | null;
  sourceKind?: 'nap' | 'splitter';
  sourceId?: number;
}

export interface BranchOutput {
  leg: OpticalLeg;
  role: 'continue' | 'drop';
  label: string;
  lossDb: number | null;
  outDbm: number | null;
  out1310Dbm: number | null;
  cumulativeLossDb: number | null;
  missing: string | null;
  note: string | null;
  source: LossSource | null;
}

export interface SimBranchResult {
  id: string;
  name: string;
  parentId: string | null;
  parentLeg: 'through' | 'tap' | 'port';
  equip: SimEquip;
  ratio: string;
  /** Power at the parent output (or the OLT), before this branch's span. */
  inputDbm: number | null;
  fiberKm: number;
  fiberLossDb: number;
  fiberLoss1310Db: number;
  connectorLossDb: number;
  spliceLossDb: number;
  spanLossDb: number;
  /** Power at the equipment input, after the span, downstream. */
  atEquipmentDbm: number | null;
  outputs: BranchOutput[];
  onuDbm: number | null;
  onuLabel: string;
  cumulativeLossDb: number | null;
  upstreamDbm: number | null;
  health: SignalHealth;
  missing: string[];
  notes: string[];
}

export interface SimInput {
  txDbm: number;
  onuTxDbm?: number | null;
  branches: SimBranch[];
  refs: SplitterRefLike[];
  constants?: LossConstants;
  minDbm?: number;
  maxDbm?: number;
}

export interface OpticalSimResult {
  txDbm: number | null;
  onuTxDbm: number | null;
  branches: SimBranchResult[];
  missing: string[];
}

function onuFacingLabel(equip: SimEquip): string {
  if (equip === 'direct') return 'Expected user/ONU Rx (direct passthrough)';
  if (equip === 'PLC') return 'Expected user/ONU Rx (PLC cassette port)';
  if (equip === 'FBTC') return 'Expected user/ONU Rx (tap side, internal PLC included once)';
  return 'Expected user/ONU Rx (tap side)';
}

function buildOutputs(
  branch: SimBranch,
  at1490: number | null,
  at1310: number | null,
  refs: SplitterRefLike[]
): BranchOutput[] {
  const finish = (
    leg: OpticalLeg,
    role: 'continue' | 'drop',
    hit: LossLookup,
    type?: string | null
  ): BranchOutput => ({
    leg,
    role,
    label: legLabel(branch.ratio, leg, type),
    lossDb: hit.lossDb,
    outDbm: sub(at1490, hit.lossDb),
    out1310Dbm: sub(at1310, hit.lossDb),
    cumulativeLossDb: null,
    missing: hit.missing,
    note: hit.note,
    source: hit.source,
  });

  if (branch.equip === 'direct') {
    return [finish('direct', 'drop', lookupSplitterLoss(null, null, null, 'through', refs))];
  }
  if (branch.equip === 'PLC') {
    return [finish('port', 'drop', lookupSplitterLoss('PLC', branch.ratio, branch.ports, 'through', refs), 'PLC')];
  }
  const through = finish(
    'through',
    'continue',
    lookupSplitterLoss(branch.equip, branch.ratio, branch.ports, 'through', refs),
    branch.equip
  );
  const tap = finish(
    'tap',
    'drop',
    lookupSplitterLoss(branch.equip, branch.ratio, branch.ports, 'tap', refs),
    branch.equip
  );
  return [through, tap];
}

function blankBranch(branch: SimBranch, missing: string[]): SimBranchResult {
  return {
    id: branch.id,
    name: branch.name,
    parentId: branch.parentId,
    parentLeg: branch.parentLeg,
    equip: branch.equip,
    ratio: branch.ratio,
    inputDbm: null,
    fiberKm: 0,
    fiberLossDb: 0,
    fiberLoss1310Db: 0,
    connectorLossDb: 0,
    spliceLossDb: 0,
    spanLossDb: 0,
    atEquipmentDbm: null,
    outputs: [],
    onuDbm: null,
    onuLabel: onuFacingLabel(branch.equip),
    cumulativeLossDb: null,
    upstreamDbm: null,
    health: 'unknown',
    missing,
    notes: [],
  };
}

/**
 * Simulate an OLT PON → spans → splitters/NAPs tree.
 * Every FBT/FBTC branch reports trunk and tap. Every PLC branch reports the
 * balanced port level (an end-of-line cassette is just a PLC with no children).
 * Never throws: a missing ratio, an empty splitter, or a loop becomes a null
 * power and a message.
 */
export function simulateOpticalTree(input: SimInput): OpticalSimResult {
  const tx = finiteNum(input.txDbm);
  const onuTx = input.onuTxDbm == null ? null : finiteNum(input.onuTxDbm);
  const minDbm = finiteNum(input.minDbm) ?? -28;
  const maxDbm = finiteNum(input.maxDbm) ?? -8;
  const byId = new Map(input.branches.map((b) => [b.id, b]));
  const memo = new Map<string, SimBranchResult>();
  const stack = new Set<string>();
  const topMissing: string[] = [];
  if (tx == null) topMissing.push('OLT Tx power is not a number.');

  const resolve = (branch: SimBranch): SimBranchResult => {
    const cached = memo.get(branch.id);
    if (cached) return cached;
    if (stack.has(branch.id) || stack.size > 64) {
      return blankBranch(branch, ['This branch loops back on itself, so its power was not calculated.']);
    }
    stack.add(branch.id);

    const missing: string[] = [];
    const notes: string[] = [];
    if (tx == null) missing.push('OLT Tx power is not a number.');

    let input1490: number | null = tx;
    let input1310: number | null = tx;
    if (branch.parentId) {
      const parent = byId.get(branch.parentId);
      if (!parent) {
        missing.push(`"${branch.name}" is fed from a branch that is not in this tree.`);
        input1490 = null;
        input1310 = null;
      } else {
        const parentResult = resolve(parent);
        const feed = pickFeed(parent, parentResult, branch.parentLeg);
        input1490 = feed.dbm1490;
        input1310 = feed.dbm1310;
        if (feed.note) notes.push(feed.note);
        if (input1490 == null) {
          for (const m of parentResult.missing) {
            if (!missing.includes(m)) missing.push(m);
          }
          if (!parentResult.missing.length) {
            missing.push(`No power on the selected output of "${parent.name}".`);
          }
        }
      }
    }

    const span1490 = spanLossDb(branch, 1490, input.constants);
    const span1310 = spanLossDb(branch, 1310, input.constants);
    const at1490 = sub(input1490, span1490.totalDb);
    const at1310 = sub(input1310, span1310.totalDb);
    const outputs = buildOutputs(branch, at1490, at1310, input.refs);
    for (const o of outputs) {
      if (o.missing && !missing.includes(o.missing)) missing.push(o.missing);
      if (o.note && !notes.includes(o.note)) notes.push(o.note);
      o.cumulativeLossDb = tx != null && o.outDbm != null ? tx - o.outDbm : null;
    }
    const drop = outputs.find((o) => o.role === 'drop') ?? null;
    const onuDbm = drop?.outDbm ?? null;
    const onu1310 = drop?.out1310Dbm ?? null;
    const cumulativeLossDb = tx != null && onuDbm != null ? tx - onuDbm : null;
    const upstreamDbm = onuTx != null && tx != null && onu1310 != null ? onuTx - (tx - onu1310) : null;

    stack.delete(branch.id);
    const result: SimBranchResult = {
      id: branch.id,
      name: branch.name || 'Branch',
      parentId: branch.parentId,
      parentLeg: branch.parentLeg,
      equip: branch.equip,
      ratio: branch.ratio,
      inputDbm: input1490,
      fiberKm: span1490.fiberKm,
      fiberLossDb: span1490.fiberLossDb,
      fiberLoss1310Db: span1310.fiberLossDb,
      connectorLossDb: span1490.connectorLossDb,
      spliceLossDb: span1490.spliceLossDb,
      spanLossDb: span1490.totalDb,
      atEquipmentDbm: at1490,
      outputs,
      onuDbm,
      onuLabel: onuFacingLabel(branch.equip),
      cumulativeLossDb,
      upstreamDbm,
      health: signalHealth(onuDbm, minDbm, maxDbm),
      missing,
      notes,
    };
    memo.set(branch.id, result);
    return result;
  };

  return {
    txDbm: tx,
    onuTxDbm: onuTx,
    branches: input.branches.map((b) => resolve(b)),
    missing: topMissing,
  };
}

function pickFeed(
  parent: SimBranch,
  parentResult: SimBranchResult,
  parentLeg: 'through' | 'tap' | 'port'
): { dbm1490: number | null; dbm1310: number | null; note: string | null } {
  const outputs = parentResult.outputs;
  if (parent.equip === 'FBT' || parent.equip === 'FBTC') {
    const want = parentLeg === 'tap' ? 'tap' : 'through';
    const hit = outputs.find((o) => o.leg === want);
    return { dbm1490: hit?.outDbm ?? null, dbm1310: hit?.out1310Dbm ?? null, note: null };
  }
  const only = outputs[0];
  let note: string | null = null;
  if (parent.equip === 'PLC' && parentLeg !== 'port') {
    note = `"${parent.name}" is a PLC cassette — every port is equal, so this branch uses that port level.`;
  } else if (parent.equip === 'direct' && parentLeg !== 'port') {
    note = `"${parent.name}" is a direct passthrough, so this branch takes its full output.`;
  }
  return { dbm1490: only?.outDbm ?? null, dbm1310: only?.out1310Dbm ?? null, note };
}

function numOr0(value: number | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function equipOf(type?: string | null, ratio?: string | null): SimEquip {
  if (isPassthroughSplitter(type, ratio)) return 'direct';
  const t = String(type || '').trim().toUpperCase();
  if (t === 'PLC' || t === 'FBT' || t === 'FBTC') return t;
  return 'direct';
}

/**
 * Turn a saved OLT's NAP / splitter tree into simulator branches.
 * Span fields travel with each device (the cable into it). A NAP with no
 * splitter becomes a direct branch. Children of an FBT/FBTC keep the trunk
 * or tap leg stored on the child.
 */
export function topologyToBranches(naps: ChainNapLike[], splitters: SplitterLike[], oltId: number): SimBranch[] {
  const olt = naps.find((n) => n.id === oltId);
  if (!olt || olt.kind !== 'olt') return [];

  const childNaps = new Map<number, ChainNapLike[]>();
  const napsOnSplitter = new Map<number, ChainNapLike[]>();
  for (const n of naps) {
    if (n.kind !== 'nap') continue;
    if (n.originSplitterId != null) {
      const list = napsOnSplitter.get(n.originSplitterId) ?? [];
      list.push(n);
      napsOnSplitter.set(n.originSplitterId, list);
      continue;
    }
    if (n.parentId != null) {
      const list = childNaps.get(n.parentId) ?? [];
      list.push(n);
      childNaps.set(n.parentId, list);
    }
  }
  const splittersOn = new Map<string, SplitterLike[]>();
  for (const s of splitters) {
    const key = `${s.originKind}:${s.originId ?? ''}`;
    const list = splittersOn.get(key) ?? [];
    list.push(s);
    splittersOn.set(key, list);
  }

  const out: SimBranch[] = [];
  const seen = new Set<string>();

  const legFor = (parentEquip: SimEquip, fbtcLeg?: string | null): SimBranch['parentLeg'] => {
    if (parentEquip === 'FBT' || parentEquip === 'FBTC') return fbtcLeg === 'tap' ? 'tap' : 'through';
    return 'port';
  };

  const spanOf = (row: SpanFields) => ({
    fiberKm: numOr0(row.fiberKm),
    connectors: numOr0(row.connectors),
    fusionSplices: numOr0(row.fusionSplices),
    mechanicalSplices: numOr0(row.mechanicalSplices),
  });

  const addSplitter = (s: SplitterLike, parentId: string | null, parentEquip: SimEquip) => {
    const id = `spl-${s.id}`;
    if (seen.has(id)) return;
    seen.add(id);
    const equip = equipOf(s.type, s.ratio);
    out.push({
      id,
      name: s.name,
      parentId,
      parentLeg: parentId ? legFor(parentEquip, s.fbtcLeg) : 'port',
      ...spanOf(s),
      equip,
      ratio: s.ratio || '',
      ports: s.ports ?? null,
      sourceKind: 'splitter',
      sourceId: s.id,
    });
    for (const nap of napsOnSplitter.get(s.id) ?? []) addNap(nap, id, equip);
    for (const child of splittersOn.get(`splitter:${s.id}`) ?? []) addSplitter(child, id, equip);
  };

  const addNap = (n: ChainNapLike, parentId: string | null, parentEquip: SimEquip) => {
    const id = `nap-${n.id}`;
    if (seen.has(id)) return;
    seen.add(id);
    const equip = equipOf(n.splitterType, n.splitterRatio);
    out.push({
      id,
      name: n.name,
      parentId,
      parentLeg: parentId ? legFor(parentEquip, n.fbtcLeg) : 'port',
      ...spanOf(n),
      equip,
      ratio: n.splitterRatio || '',
      ports: n.ports ?? null,
      sourceKind: 'nap',
      sourceId: n.id,
    });
    for (const child of childNaps.get(n.id) ?? []) addNap(child, id, equip);
    for (const spl of splittersOn.get(`nap:${n.id}`) ?? []) addSplitter(spl, id, equip);
  };

  for (const spl of splittersOn.get(`olt:${oltId}`) ?? []) addSplitter(spl, null, 'direct');
  for (const nap of childNaps.get(oltId) ?? []) addNap(nap, null, 'direct');
  return out;
}
