/**
 * One splitter line carries one unit.
 *
 * Before this, capacity was only a count: two subscribers could sit on port 3
 * of the same box, a child NAP could take a port a subscriber already held,
 * and any number of boxes could all claim the single through leg of one tap
 * coupler. These assertions pin each of those shut.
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

const { assertPortFree, unitLines, unitPortMap, splitCountFromRatio } = await import('./topologyPorts.js');

// ── What lines a unit has ───────────────────────────────────────────────────
assert.equal(splitCountFromRatio('1:8'), 8, 'parses an N-way ratio');
assert.equal(splitCountFromRatio('90:10'), null, 'a tap percentage is not an N-way ratio');

assert.equal(unitLines('PLC', '1:8', 8).length, 8, 'PLC 1:8 has 8 equivalent ports');
assert.ok(
  unitLines('PLC', '1:8', 8).every((l) => l.leg === 'port'),
  'and no through/tap distinction'
);
// A PLC's capacity field must not invent ports the ratio does not have.
assert.equal(unitLines('PLC', '1:4', 32).length, 4, 'PLC lines come from the ratio, not the enclosure size');

const fbt = unitLines('FBT', '90:10', null);
assert.deepEqual(
  fbt.map((l) => l.leg),
  ['through', 'tap'],
  'a bare FBT coupler is one through leg and one tap leg'
);

const fbtc = unitLines('FBTC', '90:10', 8);
assert.equal(fbtc.length, 9, 'an 8-port FBTC cassette is 1 through leg + 8 tap ports');
assert.equal(fbtc.filter((l) => l.leg === 'through').length, 1, 'exactly one trunk-continue line');
assert.equal(fbtc.filter((l) => l.leg === 'tap').length, 8, 'and 8 drops');
assert.equal(unitLines('FBTC', '90:10', 32).filter((l) => l.leg === 'tap').length, 32, 'cassette size drives tap ports');
assert.equal(unitLines('FBTC', '90:10', null).length, 0, 'no cassette size means no known lines');
assert.equal(unitLines('PLC', '', null).length, 0, 'no ratio means no known lines');

// ── Fixtures ────────────────────────────────────────────────────────────────
const napId = Number(
  db
    .prepare(
      `INSERT INTO naps (name, kind, ports, splitter_type, splitter_ratio) VALUES ('NAP-PLC', 'nap', 8, 'PLC', '1:8')`
    )
    .run().lastInsertRowid
);
const tapNapId = Number(
  db
    .prepare(
      `INSERT INTO naps (name, kind, ports, splitter_type, splitter_ratio) VALUES ('NAP-FBT', 'nap', 2, 'FBT', '90:10')`
    )
    .run().lastInsertRowid
);
const addSub = (username: string, name: string, nap: number, port: string | null) =>
  Number(
    db
      .prepare(
        `INSERT INTO pppoe_users (username, password, customer_name, profile, status, service, nap_id, plc_port)
         VALUES (?, 'x', ?, 'UNLI50', 'Active', 'pppoe', ?, ?)`
      )
      .run(username, name, nap, port).lastInsertRowid
  );

const free = (c: Parameters<typeof assertPortFree>[0]) => assertPortFree(c);

// ── A subscriber holds its drop port against everything ─────────────────────
const juan = addSub('juan', 'Juan Dela Cruz', napId, '3');

let err = free({ originKind: 'nap', originId: napId, port: 3, claimant: { kind: 'subscriber', id: null } });
assert.ok(err, 'a second subscriber cannot take port 3');
assert.match(err!, /Juan Dela Cruz/, 'and the refusal names who holds it');
assert.match(err!, /One line carries one unit/, 'and says why');

assert.equal(
  free({ originKind: 'nap', originId: napId, port: 4, claimant: { kind: 'subscriber', id: null } }),
  null,
  'a free port is allowed'
);
assert.equal(
  free({ originKind: 'nap', originId: napId, port: 3, claimant: { kind: 'subscriber', id: juan } }),
  null,
  're-saving the holder itself is not a clash'
);

// A child NAP box cannot be wired into a port a subscriber already occupies —
// the collision these two tables could not previously see.
assert.ok(
  free({ originKind: 'nap', originId: napId, port: 3, claimant: { kind: 'nap', id: null } }),
  'a child box cannot take a subscriber-held port'
);
// Nor can a cascaded splitter.
assert.ok(
  free({ originKind: 'nap', originId: napId, port: 3, claimant: { kind: 'splitter', id: null } }),
  'a cascaded splitter cannot take a subscriber-held port'
);

// ── Ports that do not exist ─────────────────────────────────────────────────
err = free({ originKind: 'nap', originId: napId, port: 9, claimant: { kind: 'subscriber', id: null } });
assert.ok(err, 'port 9 of a 1:8 splitter is refused');
assert.match(err!, /does not exist/, 'and says so plainly');

// ── The through leg is a single line ────────────────────────────────────────
const childA = Number(
  db
    .prepare(
      `INSERT INTO naps (name, kind, ports, parent_id, fbtc_leg, splitter_type, splitter_ratio)
       VALUES ('CHILD-A', 'nap', 8, ?, 'through', 'PLC', '1:8')`
    )
    .run(tapNapId).lastInsertRowid
);
err = free({ originKind: 'nap', originId: tapNapId, leg: 'through', claimant: { kind: 'nap', id: null } });
assert.ok(err, 'a second box cannot also claim the through leg');
assert.match(err!, /through leg/, 'and the message says which line');
assert.match(err!, /CHILD-A/, 'and who has it');
assert.equal(
  free({ originKind: 'nap', originId: tapNapId, leg: 'through', claimant: { kind: 'nap', id: childA } }),
  null,
  'the box already on it may be re-saved'
);
// The tap leg of the same coupler is a different line and still free.
assert.equal(
  free({ originKind: 'nap', originId: tapNapId, leg: 'tap', port: 1, claimant: { kind: 'nap', id: null } }),
  null,
  'the tap leg is independent of the through leg'
);

// ── Standalone splitters ────────────────────────────────────────────────────
const splId = Number(
  db
    .prepare(
      `INSERT INTO splitters (name, type, ratio, ports, origin_kind, origin_id, fbtc_leg)
       VALUES ('S-1', 'PLC', '1:4', 4, 'nap', ?, 'through')`
    )
    .run(napId).lastInsertRowid
);
db.prepare('UPDATE splitters SET origin_port = 6 WHERE id = ?').run(splId);
const grandchild = Number(
  db
    .prepare(
      `INSERT INTO naps (name, kind, ports, origin_splitter_id, origin_port, splitter_type, splitter_ratio)
       VALUES ('GC-1', 'nap', 8, ?, 2, 'PLC', '1:8')`
    )
    .run(splId).lastInsertRowid
);
err = free({ originKind: 'splitter', originId: splId, port: 2, claimant: { kind: 'nap', id: null } });
assert.ok(err, 'port 2 of the standalone splitter is taken');
assert.match(err!, /GC-1/, 'by the box wired into it');
assert.equal(
  free({ originKind: 'splitter', originId: splId, port: 3, claimant: { kind: 'nap', id: null } }),
  null,
  'port 3 of it is free'
);
assert.equal(
  free({ originKind: 'splitter', originId: splId, port: 2, claimant: { kind: 'nap', id: grandchild } }),
  null,
  'the occupant may be re-saved on its own port'
);

// ── The port map an editor reads ────────────────────────────────────────────
const map = unitPortMap('nap', napId)!;
assert.equal(map.lines.length, 8, 'eight lines on a 1:8 box');
assert.equal(map.lines.filter((l) => l.occupant).length, 2, 'two are taken: a subscriber and a splitter');
assert.equal(map.lines.find((l) => l.port === 6)?.occupant?.kind, 'splitter', 'port 6 reads back as the cascaded splitter');
const p3 = map.lines.find((l) => l.port === 3)!;
assert.equal(p3.occupant?.kind, 'subscriber', 'port 3 reads back as the subscriber');
assert.equal(p3.occupant?.name, 'Juan Dela Cruz', 'by name');
assert.equal(map.lines.find((l) => l.port === 5)?.occupant, null, 'port 5 is free');

// Excluding the row being edited frees its own line in the map.
const edited = unitPortMap('nap', napId, { kind: 'subscriber', id: juan })!;
assert.equal(edited.lines.find((l) => l.port === 3)?.occupant, null, 'its own port shows free while editing it');

// Something left on a line the unit no longer has is surfaced, not hidden.
db.prepare(`UPDATE naps SET splitter_ratio = '1:2' WHERE id = ?`).run(napId);
const shrunk = unitPortMap('nap', napId)!;
assert.equal(shrunk.lines.length, 2, 'the box now has two lines');
assert.ok(shrunk.strays.length > 0, 'and the occupants of the removed lines are reported as strays');
assert.ok(
  shrunk.strays.some((s) => s.occupant.name === 'Juan Dela Cruz'),
  'naming who is stranded'
);

// ── Rows with no port recorded are not blocked ──────────────────────────────
// Real databases are full of these; refusing to save them would make the
// panel unusable, so only a stated port is held exclusively.
db.prepare(`UPDATE naps SET splitter_ratio = '1:8' WHERE id = ?`).run(napId);
addSub('nora', 'Nora Reyes', napId, null);
assert.equal(
  free({ originKind: 'nap', originId: napId, port: null, claimant: { kind: 'subscriber', id: null } }),
  null,
  'a blank port does not collide with another blank port'
);
// It is still reported, so the gap can be closed rather than sitting unseen.
const withBlank = unitPortMap('nap', napId)!;
assert.ok(
  withBlank.unassigned.some((u) => u.name === 'Nora Reyes'),
  'an occupant with no port recorded is listed as unassigned'
);
assert.ok(
  !withBlank.strays.some((u) => u.occupant.name === 'Nora Reyes'),
  'and is not mislabelled as a stray'
);

// An origin that does not exist is left to the other validation.
assert.equal(
  free({ originKind: 'nap', originId: 999999, port: 1, claimant: { kind: 'nap', id: null } }),
  null,
  'a missing origin is not this check’s business'
);

console.log('topologyPorts.test.ts: ok');
