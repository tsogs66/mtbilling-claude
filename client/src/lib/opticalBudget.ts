// Shared optical-budget chain math for the topology map (ClientsMap) and the
// Tech Tools "Topology dBm Lookup" — kept in one place so both views compute
// received power the same way.

export interface ChainNapLike {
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
   * when that origin is FBTC-typed; ignored otherwise.
   */
  fbtcLeg?: 'through' | 'tap' | null;
  /**
   * When set, this NAP's origin is a standalone splitter (see SplitterLike)
   * instead of its OLT/NAP parent (parentId) — a splitter can sit between an
   * OLT/NAP and several downstream NAP boxes, dividing the signal before any
   * of them see it.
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

/** A standalone splitter unit — its own origin (OLT/NAP/another splitter), managed independently of any NAP box. */
export interface SplitterLike {
  id: number;
  name: string;
  type: 'FBT' | 'PLC' | 'FBTC';
  ratio: string;
  ports?: number | null;
  originKind: 'olt' | 'nap' | 'splitter';
  originId: number | null;
  /** Which leg of ITS OWN origin (if that origin is FBTC-typed) this splitter draws from. */
  fbtcLeg?: 'through' | 'tap' | null;
}

/**
 * FBT and FBTC are both asymmetric tap-percentage couplers (95:5, 90:10, ...,
 * 50:50) with a through leg (trunk continue) and a tap leg (subscriber drop)
 * — FBTC is just a cassette cascading several FBT couplers in one tray. PLC
 * is the only symmetric type (equal N-way split, no tap leg).
 */
export function isAsymmetricType(type?: string | null): boolean {
  return type === 'FBTC' || type === 'FBT';
}

/**
 * Label a through/tap leg choice by the splitter's own ratio numbers (e.g.
 * ratio "95:5" -> "95" for through, "5" for tap) instead of generic
 * trunk/subscriber wording, since that's what's printed on the hardware.
 * Falls back to the generic label if the ratio isn't in "NN:MM" form.
 */
export function ratioLegLabel(ratio: string | null | undefined, leg: 'through' | 'tap'): string {
  const parts = (ratio || '').split(':');
  if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) {
    return leg === 'through' ? 'Through (trunk continue)' : 'Tap (subscriber drop)';
  }
  const [throughPct, tapPct] = parts;
  return leg === 'through' ? `${throughPct.trim()} (through)` : `${tapPct.trim()} (tap)`;
}

/**
 * FBTC loss scales with cassette size (an 8/16/32-port tray cascades that many
 * individual tap couplers internally, so the cumulative through-loss and the
 * worst-case tap-loss both grow with port count) — so its lookup key includes
 * ports. FBT is a bare/single coupler (no cassette to scale by) and PLC is a
 * symmetric splitter where ratio alone determines the loss, so both keep a
 * type+ratio key (a NAP's "capacity" field isn't necessarily the same number
 * as the split count, and shouldn't affect the lookup for those types).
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
export type LossSource = 'exact' | 'ratio-fallback';

export interface LossLookup {
  lossDb: number | null;
  source: LossSource | null;
  /** Set when lossDb is null: why, in words a tech can act on. */
  missing: string | null;
  /** Set when source is 'ratio-fallback': what was used instead, and why. */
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
 * A miss returns null with a reason — never 0. Treating an unresolved
 * reference as no loss made the whole chain read back the OLT's own Tx power
 * and sit there unchanged however the splitter was edited, which looks like
 * a frozen reading rather than a configuration gap.
 *
 * One fallback is allowed. A device recorded with an N-way ratio ("1:8") is
 * an N-way splitter whatever the type field says — FBT and FBTC are specified
 * by a tap percentage ("90:10"), so a 1:N ratio on either is a mistyped
 * record, not a different device. Older builds seeded FBT with PLC-style
 * ratios and the reference rows for those were later removed, which orphaned
 * every box configured back then. Rather than leave those unresolvable, the
 * PLC row for the same ratio is used and the result is marked so the UI can
 * say the type needs correcting.
 */
export function lookupSplitterLoss(
  type: string | null | undefined,
  ratio: string | null | undefined,
  ports: number | null | undefined,
  leg: 'through' | 'tap',
  splitterRows: SplitterRefLike[]
): LossLookup {
  if (!type) return UNKNOWN('No splitter type set on this box.');
  if (!ratio || !ratio.trim()) return UNKNOWN(`No split ratio set on this ${type} box.`);

  const { throughMap, tapMap } = buildLossMaps(splitterRows);
  const key = refKey(type, ratio, ports);
  const wantTap = isAsymmetricType(type) && leg === 'tap';

  if (key) {
    const loss = wantTap ? tapMap.get(key) : throughMap.get(key);
    if (loss != null) return { lossDb: loss, source: 'exact', missing: null, note: null };
  }

  // Mistyped record: an N-way ratio on an asymmetric type.
  if (isAsymmetricType(type) && /^1:\d+$/.test(ratio.trim())) {
    const plc = throughMap.get(refKey('PLC', ratio.trim(), null));
    if (plc != null) {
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

/** The dBm at one output leg of a splitter, given the power arriving at its input. */
function splitterLegOutput(
  s: SplitterLike,
  inputDbm: number,
  leg: 'through' | 'tap' | null | undefined,
  splitterRows: SplitterRefLike[]
): LossLookup & { outDbm: number | null } {
  const wantTap = isAsymmetricType(s.type) && leg === 'tap' ? 'tap' : 'through';
  const hit = lookupSplitterLoss(s.type, s.ratio, s.ports, wantTap, splitterRows);
  return { ...hit, outDbm: hit.lossDb != null ? inputDbm - hit.lossDb : null };
}

/** Power arriving at a splitter's own input, resolved recursively through its origin (OLT / NAP / another splitter). */
export function resolveSplitterInputDbm(
  splitterId: number,
  splittersById: Map<number, SplitterLike>,
  napsById: Map<number, ChainNapLike>,
  splitterRows: SplitterRefLike[],
  visited: Set<number> = new Set()
): number | null {
  const s = splittersById.get(splitterId);
  if (!s || visited.has(splitterId)) return null; // missing or cyclic origin chain
  visited.add(splitterId);
  if (s.originKind === 'olt') {
    const olt = s.originId != null ? napsById.get(s.originId) : undefined;
    return olt?.txDbm != null ? Number(olt.txDbm) : DEFAULT_ORIGIN_DBM;
  }
  if (s.originKind === 'nap') {
    if (s.originId == null) return null;
    const result = computeNapChainDbm(s.originId, napsById, splitterRows, splittersById);
    return result ? result.receivedDbm : null;
  }
  if (s.originKind === 'splitter') {
    if (s.originId == null) return null;
    const parent = splittersById.get(s.originId);
    const parentInput = resolveSplitterInputDbm(s.originId, splittersById, napsById, splitterRows, visited);
    if (!parent || parentInput == null) return null;
    return splitterLegOutput(parent, parentInput, s.fbtcLeg, splitterRows).outDbm;
  }
  return null;
}

export interface ChainStage {
  napId: number;
  name: string;
  splitterType?: string | null;
  splitterRatio?: string | null;
  /** Which leg's loss was applied — only meaningful for FBT/FBTC (asymmetric tap couplers). */
  leg: 'through' | 'tap';
  lossDb: number | null;
  /** Null when lossDb is null: why this hop could not be costed. */
  missing: string | null;
  /** Set when the loss came from a fallback rather than a direct reference hit. */
  note: string | null;
  source: LossSource | null;
  /** Running power after this hop, or null once the chain has an uncostable hop. */
  after: number | null;
}

export interface ChainResult {
  oltId: number | null;
  oltName: string | null;
  /** Power entering the first hop. Null when a standalone-splitter origin cannot be costed. */
  originDbm: number | null;
  stages: ChainStage[];
  /**
   * Power at a subscriber port of the terminal NAP, or null when any hop in
   * the chain could not be costed. Null means "not known" — it must not be
   * rendered as a number, because an uncosted chain would otherwise read back
   * the OLT's own Tx power and look like a live measurement.
   */
  receivedDbm: number | null;
  /** Everything blocking a complete figure, for the UI to show verbatim. */
  missing: string[];
  /** Fallbacks and mistyped records that were costed anyway. */
  notes: string[];
}

export const DEFAULT_ORIGIN_DBM = 5;

/**
 * Walks a NAP's parent chain up to its OLT (or up to a standalone splitter
 * origin, if `originSplitterId` is set on the bottom-most NAP), subtracting
 * each hop's splitter loss. For an FBT/FBTC (asymmetric tap coupler) ancestor
 * that feeds the next NAP in the chain, the loss applied is whichever leg
 * *that child* selects via its own `fbtcLeg` — 'through' (trunk continue, the
 * default) or 'tap' (subscriber drop, for a NAP deliberately cascaded off a
 * tap port instead). The terminal NAP itself — i.e. whichever NAP's own
 * directly-attached clients this call is answering "what do they receive"
 * for — always draws from its own tap leg when it's FBT/FBTC, since that's
 * what a subscriber port is. PLC (symmetric splitter) always uses its single
 * per-leg loss value regardless of position.
 */
export function computeNapChainDbm(
  napId: number,
  napsById: Map<number, ChainNapLike>,
  splitterRows: SplitterRefLike[],
  splittersById?: Map<number, SplitterLike>
): ChainResult | null {
  const chain: ChainNapLike[] = [];
  const cur: ChainNapLike | undefined = napsById.get(napId);
  if (!cur) return null;

  const missing: string[] = [];
  const notes: string[] = [];

  let originDbm: number | null = DEFAULT_ORIGIN_DBM;
  let oltId: number | null = null;
  let oltName: string | null = null;
  let root: ChainNapLike | undefined = cur;
  while (root && root.kind === 'nap') {
    chain.unshift(root);
    if (root.originSplitterId != null && splittersById) {
      const splitter = splittersById.get(root.originSplitterId);
      if (splitter) {
        const inputDbm = resolveSplitterInputDbm(splitter.id, splittersById, napsById, splitterRows);
        oltName = `${splitter.name} (splitter)`;
        if (inputDbm == null) {
          originDbm = null;
          missing.push(`Power reaching splitter "${splitter.name}" is unknown — check its own origin chain.`);
        } else {
          const out = splitterLegOutput(splitter, inputDbm, root.fbtcLeg, splitterRows);
          originDbm = out.outDbm;
          if (out.missing) missing.push(`Splitter "${splitter.name}": ${out.missing}`);
          if (out.note) notes.push(`Splitter "${splitter.name}": ${out.note}`);
        }
      } else {
        originDbm = null;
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
    originDbm = root.txDbm != null ? Number(root.txDbm) : DEFAULT_ORIGIN_DBM;
    if (root.txDbm == null) {
      // Every figure below rests on this, so say so rather than let an
      // assumed launch power read like a measured one.
      notes.push(`${root.name} has no Tx power set, so ${DEFAULT_ORIGIN_DBM} dBm was assumed for it.`);
    }
  }

  let running: number | null = originDbm;
  const stages: ChainStage[] = chain.map((n, i) => {
    const isTerminal = i === chain.length - 1;
    const child = isTerminal ? null : chain[i + 1];
    // The terminal box answers "what does a subscriber on it receive", which
    // is always its tap leg when it is an asymmetric coupler.
    const wantsTap = isTerminal ? true : (child?.fbtcLeg ?? 'through') === 'tap';
    const leg: 'through' | 'tap' = isAsymmetricType(n.splitterType) && wantsTap ? 'tap' : 'through';
    const hit = lookupSplitterLoss(n.splitterType, n.splitterRatio, n.ports, leg, splitterRows);
    if (hit.missing) missing.push(`${n.name}: ${hit.missing}`);
    if (hit.note) notes.push(`${n.name}: ${hit.note}`);
    // One unknown hop makes everything downstream unknown too.
    running = hit.lossDb != null && running != null ? running - hit.lossDb : null;
    return {
      napId: n.id,
      name: n.name,
      splitterType: n.splitterType,
      splitterRatio: n.splitterRatio,
      leg,
      lossDb: hit.lossDb,
      missing: hit.missing,
      note: hit.note,
      source: hit.source,
      after: running,
    };
  });

  return { oltId, oltName, originDbm, stages, receivedDbm: running, missing, notes };
}
