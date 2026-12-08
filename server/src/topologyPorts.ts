/**
 * Which physical lines a splitting unit has, and what is wired to each.
 *
 * A NAP box's own splitter and a standalone splitter are both "units" here:
 * each has a fixed set of output lines, and a line carries exactly one thing.
 * Before this existed the panel only counted occupants against a capacity
 * number, so two subscribers could sit on port 3 of the same box, a child NAP
 * could be wired to a port a subscriber already held, and any number of
 * downstream boxes could all claim the single through leg of one tap coupler.
 * None of that is physically possible, and none of it was caught.
 */
import { db } from './db.js';

export type UnitKind = 'nap' | 'splitter';
/** Which side of the unit a line is on. PLC has only 'port'; FBT/FBTC add a trunk-continue leg. */
export type LineLeg = 'through' | 'tap' | 'port';

export interface UnitLine {
  leg: LineLeg;
  /** 1-based index within its leg, or null for the single through leg. */
  port: number | null;
  label: string;
}

export interface LineOccupant {
  kind: 'nap' | 'splitter' | 'subscriber';
  id: number;
  name: string;
}

export interface UnitPortMap {
  kind: UnitKind;
  id: number;
  name: string;
  type: string | null;
  ratio: string | null;
  lines: (UnitLine & { occupant: LineOccupant | null })[];
  /** Wired to this unit with no port recorded — common in older data, and fixable by assigning one. */
  unassigned: LineOccupant[];
  /** Wired to a port this unit no longer has, e.g. after its ratio or cassette size was reduced. */
  strays: { leg: LineLeg; port: number | null; occupant: LineOccupant }[];
}

const isAsymmetric = (type?: string | null) => type === 'FBT' || type === 'FBTC';

/** Outputs of a 1:N ratio, or null when the ratio is not in that form. */
export function splitCountFromRatio(ratio?: string | null): number | null {
  const m = /^1:(\d+)$/.exec(String(ratio || '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * The lines a unit physically has.
 *
 *   PLC 1:N   N equivalent output ports.
 *   FBT       one through leg (trunk continue) and one tap leg.
 *   FBTC      one through leg, plus N tap ports — the cassette's tap leg feeds
 *             an internal 1:N splitter, so the tap side is a port set.
 *
 * An unparseable or unset ratio yields no lines, which is reported rather
 * than guessed at.
 */
export function unitLines(type?: string | null, ratio?: string | null, ports?: number | null): UnitLine[] {
  if (!type) return [];
  if (type === 'PLC') {
    const n = splitCountFromRatio(ratio);
    if (!n) return [];
    return Array.from({ length: n }, (_, i) => ({ leg: 'port' as const, port: i + 1, label: `Port ${i + 1}` }));
  }
  if (type === 'FBT') {
    const [thr, tap] = String(ratio || '').split(':');
    return [
      { leg: 'through', port: null, label: thr ? `Through ${thr.trim()}` : 'Through (trunk continue)' },
      { leg: 'tap', port: 1, label: tap ? `Tap ${tap.trim()}` : 'Tap (drop)' },
    ];
  }
  if (type === 'FBTC') {
    const [thr] = String(ratio || '').split(':');
    const n = Number(ports) > 0 ? Number(ports) : 0;
    if (!n) return [];
    return [
      { leg: 'through', port: null, label: thr ? `Through ${thr.trim()}` : 'Through (trunk continue)' },
      ...Array.from({ length: n }, (_, i) => ({ leg: 'tap' as const, port: i + 1, label: `Tap port ${i + 1}` })),
    ];
  }
  return [];
}

type UnitRow = { id: number; name: string; type: string | null; ratio: string | null; ports: number | null };

/** A NAP's own splitter, or a standalone splitter, read into one shape. */
export function loadUnit(kind: UnitKind, id: number): UnitRow | null {
  if (kind === 'nap') {
    const r = db
      .prepare(
        `SELECT id, name, splitter_type AS type, splitter_ratio AS ratio, ports FROM naps WHERE id = ? AND kind = 'nap'`
      )
      .get(id) as UnitRow | undefined;
    return r ?? null;
  }
  const r = db.prepare(`SELECT id, name, type, ratio, ports FROM splitters WHERE id = ?`).get(id) as UnitRow | undefined;
  return r ?? null;
}

/** Everything wired to a unit, keyed by leg and port. */
function occupantsOf(
  kind: UnitKind,
  id: number,
  exclude?: { kind: 'nap' | 'splitter' | 'subscriber'; id: number }
): Map<string, LineOccupant> {
  const out = new Map<string, LineOccupant>();
  const skip = (k: LineOccupant['kind'], rowId: number) => exclude && exclude.kind === k && exclude.id === rowId;
  const key = (leg: LineLeg, port: number | null) => `${leg}:${port ?? 0}`;

  // The leg a child claims only means anything if the origin actually has
  // legs. fbtc_leg defaults to 'through' on every row, so against a PLC — which
  // has none — every child must collapse onto its plain port, or occupancy is
  // filed under a leg no claim ever looks up and nothing collides.
  const unit = loadUnit(kind, id);
  const asym = isAsymmetric(unit?.type);
  const legOf = (stored?: string | null): LineLeg => (asym ? normaliseLeg(stored) : 'port');

  // Child NAP boxes.
  const childNaps = (
    kind === 'nap'
      ? db.prepare(
          `SELECT id, name, fbtc_leg AS leg, origin_port AS port FROM naps
           WHERE parent_id = ? AND origin_splitter_id IS NULL`
        )
      : db.prepare(`SELECT id, name, fbtc_leg AS leg, origin_port AS port FROM naps WHERE origin_splitter_id = ?`)
  ).all(id) as { id: number; name: string; leg: string | null; port: number | null }[];
  for (const r of childNaps) {
    if (skip('nap', r.id)) continue;
    out.set(key(legOf(r.leg), r.port), { kind: 'nap', id: r.id, name: r.name });
  }

  // Cascaded standalone splitters.
  const childSplitters = db
    .prepare(
      `SELECT id, name, fbtc_leg AS leg, origin_port AS port FROM splitters WHERE origin_kind = ? AND origin_id = ?`
    )
    .all(kind, id) as { id: number; name: string; leg: string | null; port: number | null }[];
  for (const r of childSplitters) {
    if (skip('splitter', r.id)) continue;
    out.set(key(legOf(r.leg), r.port), { kind: 'splitter', id: r.id, name: r.name });
  }

  // Subscribers, which only ever hang off a NAP box.
  if (kind === 'nap') {
    const subs = db
      .prepare(
        `SELECT id, COALESCE(NULLIF(customer_name, ''), username) AS name, plc_port AS port
         FROM pppoe_users WHERE nap_id = ?`
      )
      .all(id) as { id: number; name: string; port: string | null }[];
    for (const r of subs) {
      if (skip('subscriber', r.id)) continue;
      const port = portNumber(r.port);
      // A subscriber is always a drop, so it sits on the tap side of an
      // asymmetric unit and on a plain port of a PLC.
      out.set(key(asym ? 'tap' : 'port', port), { kind: 'subscriber', id: r.id, name: r.name });
    }
  }
  return out;
}

/** 'through' and 'tap' are stored on the child; anything else means a plain port. */
function normaliseLeg(leg?: string | null): LineLeg {
  return leg === 'through' ? 'through' : leg === 'tap' ? 'tap' : 'port';
}

function portNumber(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

/**
 * The unit's lines with their occupants, plus anything wired to a line the
 * unit does not have (a leftover from a ratio or cassette size being changed
 * under it, which would otherwise be invisible).
 */
export function unitPortMap(
  kind: UnitKind,
  id: number,
  exclude?: { kind: LineOccupant['kind']; id: number }
): UnitPortMap | null {
  const unit = loadUnit(kind, id);
  if (!unit) return null;
  const lines = unitLines(unit.type, unit.ratio, unit.ports);
  const taken = occupantsOf(kind, id, exclude);
  const seen = new Set<string>();
  const withOccupants = lines.map((l) => {
    const k = `${l.leg}:${l.port ?? 0}`;
    seen.add(k);
    return { ...l, occupant: taken.get(k) ?? null };
  });
  const strays: UnitPortMap['strays'] = [];
  const unassigned: LineOccupant[] = [];
  for (const [k, occupant] of taken) {
    if (seen.has(k)) continue;
    const [leg, rawPort] = k.split(':');
    const port = Number(rawPort) || null;
    // No port recorded at all is a gap to fill, not a contradiction; a port
    // the unit does not have is a leftover from it being reconfigured.
    if (port == null) unassigned.push(occupant);
    else strays.push({ leg: leg as LineLeg, port, occupant });
  }
  return {
    kind,
    id: unit.id,
    name: unit.name,
    type: unit.type,
    ratio: unit.ratio,
    lines: withOccupants,
    unassigned,
    strays,
  };
}

export interface PortClaim {
  originKind: UnitKind;
  originId: number;
  /** 'through' or 'tap' for an asymmetric unit; ignored for PLC. */
  leg?: string | null;
  port?: number | string | null;
  /** The row making the claim, so re-saving it does not collide with itself. */
  claimant: { kind: LineOccupant['kind']; id: number | null };
}

/**
 * Whether a line is free for this claimant. Returns an error string naming
 * the current occupant, or null when the claim is allowed.
 *
 * A null port is permitted — plenty of existing rows have no port recorded,
 * and refusing to save them would make the panel unusable on real data. It is
 * only a *stated* port that is held exclusively, except on the through leg of
 * a tap coupler, which is one physical line whether or not a number is given.
 */
export function assertPortFree(claim: PortClaim): string | null {
  const unit = loadUnit(claim.originKind, claim.originId);
  if (!unit) return null; // origin does not exist yet; other validation covers it
  const asym = isAsymmetric(unit.type);
  const leg: LineLeg = asym ? (claim.leg === 'tap' ? 'tap' : 'through') : 'port';
  const port = portNumber(claim.port);

  // Nothing claimed, and not the single through line: nothing to collide with.
  if (port == null && leg !== 'through') return null;

  const lines = unitLines(unit.type, unit.ratio, unit.ports);
  if (port != null && lines.length) {
    const exists = lines.some((l) => l.leg === leg && l.port === port);
    if (!exists) {
      const available = lines.filter((l) => l.leg === leg).length;
      return available
        ? `${unit.name} has ${available} ${leg === 'port' ? '' : `${leg} `}port(s), so port ${port} does not exist on it.`
        : `${unit.name} (${unit.type || 'untyped'} ${unit.ratio || '—'}) has no ${leg} port to wire into.`;
    }
  }

  const taken = occupantsOf(
    claim.originKind,
    claim.originId,
    claim.claimant.id != null ? { kind: claim.claimant.kind, id: claim.claimant.id } : undefined
  );
  const hit = taken.get(`${leg}:${port ?? 0}`);
  if (!hit) return null;
  const where = leg === 'through' ? 'the through leg' : `${leg === 'tap' ? 'tap port' : 'port'} ${port}`;
  const what = hit.kind === 'subscriber' ? 'subscriber' : hit.kind === 'nap' ? 'NAP box' : 'splitter';
  return `${where} of ${unit.name} is already wired to ${what} "${hit.name}". One line carries one unit — pick a free port.`;
}
