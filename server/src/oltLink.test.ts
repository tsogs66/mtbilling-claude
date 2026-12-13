/**
 * OLT inventory linking: Topology pins (naps.kind = 'olt') and /olts rows
 * become one record, and running the migration again does not duplicate or drop them.
 */
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  createLinkedOlt,
  ensureOltInventory,
  listLinkedOlts,
  listNocOlts,
  readOltAccess,
  updateLinkedOlt,
} from './oltLink.js';

function napTable(database: Database.Database) {
  database.exec(`
    CREATE TABLE naps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      kind TEXT DEFAULT 'nap',
      lat REAL,
      lng REAL,
      ports INTEGER DEFAULT 8,
      parent_id INTEGER,
      code TEXT,
      status TEXT,
      address TEXT,
      host TEXT,
      snmp_port INTEGER,
      snmp_community TEXT,
      web_base_url TEXT,
      web_cookie TEXT,
      web_cf_client_id TEXT,
      web_cf_client_secret TEXT,
      web_basic_user TEXT,
      web_basic_pass TEXT,
      vendor TEXT,
      model TEXT,
      sys_name TEXT,
      firmware TEXT,
      last_probe_at TEXT,
      probe_error TEXT,
      tx_dbm REAL
    );
    CREATE TABLE pppoe_users (id INTEGER PRIMARY KEY, nap_id INTEGER);
  `);
}

function seedPin(database: Database.Database, row: Record<string, unknown>) {
  const cols = Object.keys(row);
  database.prepare(`INSERT INTO naps (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => row[c]));
}

// Existing Topology pin with SNMP/web secrets, plus a child NAP that must keep its parent.
{
  const db = new Database(':memory:');
  napTable(db);
  seedPin(db, {
    id: 4,
    name: 'Central Office OLT',
    kind: 'olt',
    lat: 14.1,
    lng: 121.2,
    ports: 8,
    host: '10.0.0.8',
    snmp_port: 161,
    snmp_community: 'secret',
    web_cookie: 'session=abc',
    web_base_url: 'https://olt.example',
    status: 'online',
  });
  seedPin(db, { id: 9, name: 'NAP-1', kind: 'nap', parent_id: 4, lat: 14.2, lng: 121.3, ports: 8 });

  const first = ensureOltInventory(db);
  assert.equal(first.linked, 1);
  assert.equal(first.mapNodesCreated, 0);
  const olt = db.prepare('SELECT * FROM olts WHERE id = 4').get() as any;
  assert.ok(olt, 'pin id is kept as the inventory id');
  assert.equal(olt.host, '10.0.0.8');
  assert.equal(olt.web_cookie, 'session=abc');
  assert.equal(olt.web_base_url, 'https://olt.example');
  assert.equal((db.prepare('SELECT olt_id FROM naps WHERE id = 4').get() as any).olt_id, 4);
  assert.equal((db.prepare('SELECT parent_id FROM naps WHERE id = 9').get() as any).parent_id, 4, 'child NAP stays attached');

  const again = ensureOltInventory(db);
  assert.equal(again.linked, 0, 'second run links nothing new');
  assert.equal(again.mapNodesCreated, 0);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM olts').get() as any).c, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM naps').get() as any).c, 2);
  assert.equal((db.prepare('SELECT web_cookie FROM olts WHERE id = 4').get() as any).web_cookie, 'session=abc');
  db.close();
}

// Two pins with the same host collapse onto one inventory row; both pins and both coordinates stay.
{
  const db = new Database(':memory:');
  napTable(db);
  seedPin(db, {
    id: 1,
    name: 'CO OLT',
    kind: 'olt',
    lat: 14.5,
    lng: 120.9,
    host: '10.1.1.1',
    web_cookie: 'keep-me',
    snmp_community: 'ops',
  });
  seedPin(db, { id: 2, name: 'CO OLT map', kind: 'olt', lat: 14.55, lng: 120.95, host: '10.1.1.1' });
  ensureOltInventory(db);
  const olts = db.prepare('SELECT id FROM olts').all() as { id: number }[];
  assert.equal(olts.length, 1);
  const pins = db.prepare(`SELECT id, olt_id, lat, name FROM naps WHERE kind = 'olt' ORDER BY id`).all() as any[];
  assert.equal(pins.length, 2);
  assert.equal(pins[0].olt_id, pins[1].olt_id);
  assert.equal(pins[0].lat, 14.5);
  assert.equal(pins[1].lat, 14.55);
  assert.equal(pins[0].name, 'CO OLT');
  assert.equal(pins[1].name, 'CO OLT map');
  assert.equal((db.prepare('SELECT web_cookie FROM olts').get() as any).web_cookie, 'keep-me');
  assert.equal(listLinkedOlts(db).length, 1);
  assert.equal(listNocOlts(db).length, 1);
  assert.equal(listNocOlts(db)[0].host, '10.1.1.1');
  db.close();
}

// A hostless pin whose name matches exactly one hosted OLT is linked, not copied.
{
  const db = new Database(':memory:');
  napTable(db);
  seedPin(db, { id: 3, name: 'Central Office OLT', kind: 'olt', lat: 1, lng: 2, host: '10.9.9.9', web_cookie: 'from-net' });
  seedPin(db, { id: 8, name: 'Central Office OLT', kind: 'olt', lat: 3, lng: 4 });
  ensureOltInventory(db);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM olts').get() as any).c, 1);
  assert.equal((db.prepare('SELECT olt_id FROM naps WHERE id = 8').get() as any).olt_id, 3);
  assert.equal((db.prepare('SELECT lat FROM naps WHERE id = 8').get() as any).lat, 3);
  assert.equal((db.prepare('SELECT host FROM naps WHERE id = 8').get() as any).host, '10.9.9.9');
  db.close();
}

// Short or ambiguous names are not guessed together.
{
  const db = new Database(':memory:');
  napTable(db);
  seedPin(db, { id: 1, name: 'OLT', kind: 'olt', host: '10.0.0.1', lat: 1, lng: 1 });
  seedPin(db, { id: 2, name: 'OLT', kind: 'olt', lat: 2, lng: 2 });
  ensureOltInventory(db);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM olts').get() as any).c, 2);
  db.close();
}

// A legacy olts table (name + latitude/longitude only) is kept and linked, and a row with no pin gets one.
{
  const db = new Database(':memory:');
  napTable(db);
  db.exec(`CREATE TABLE olts (id INTEGER PRIMARY KEY, name TEXT, latitude REAL, longitude REAL)`);
  db.prepare(`INSERT INTO olts (id, name, latitude, longitude) VALUES (7, 'Legacy Hut', 13.5, 120.5)`).run();
  seedPin(db, { id: 11, name: 'Legacy Hut', kind: 'olt', lat: 13.6, lng: 120.6, host: '10.4.4.4', web_cookie: 'legacy-secret' });
  db.prepare(`INSERT INTO olts (id, name, latitude, longitude) VALUES (12, 'Spare OLT', 13.1, 120.1)`).run();
  const result = ensureOltInventory(db);
  assert.equal(result.mapNodesCreated, 1, 'spare inventory row gains a map pin');
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM olts').get() as any).c, 2);
  const linked = db.prepare('SELECT * FROM olts WHERE id = 7').get() as any;
  assert.equal(linked.host, '10.4.4.4');
  assert.equal(linked.web_cookie, 'legacy-secret');
  assert.equal(linked.lat, 13.5, 'legacy latitude is kept on the inventory row');
  assert.equal((db.prepare('SELECT olt_id, lat FROM naps WHERE id = 11').get() as any).olt_id, 7);
  assert.equal((db.prepare('SELECT lat FROM naps WHERE id = 11').get() as any).lat, 13.6, 'map pin coordinates are not overwritten');
  const spare = db.prepare(`SELECT * FROM naps WHERE olt_id = 12 AND kind = 'olt'`).get() as any;
  assert.ok(spare);
  assert.equal(spare.lat, 13.1);
  assert.equal((db.prepare('SELECT name FROM olts WHERE id = 12').get() as any).name, 'Spare OLT');
  db.close();
}

// Editing the map pin updates the inventory row and does not clear a web cookie that the form did not send.
{
  const db = new Database(':memory:');
  napTable(db);
  ensureOltInventory(db);
  const created = createLinkedOlt(db, {
    name: 'Hut OLT',
    host: '10.8.8.8',
    lat: 14,
    lng: 121,
    webCookie: 'do-not-drop',
    snmpCommunity: 'ops',
  });
  assert.equal(created.napId, created.oltId);
  updateLinkedOlt(db, created.napId, { name: 'Hut OLT', host: '10.8.8.9', lat: 14.2, lng: 121.2, snmpCommunity: 'ops' });
  const olt = db.prepare('SELECT host, web_cookie, lat FROM olts WHERE id = ?').get(created.oltId) as any;
  assert.equal(olt.host, '10.8.8.9');
  assert.equal(olt.web_cookie, 'do-not-drop');
  assert.equal(olt.lat, 14.2);
  const access = readOltAccess(db, created.napId);
  assert.equal(access?.webCookie, 'do-not-drop');
  assert.equal(access?.host, '10.8.8.9');
  const listed = listLinkedOlts(db);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].host, '10.8.8.9');
  assert.equal(listNocOlts(db)[0].host, '10.8.8.9');
  db.close();
}

console.log('oltLink tests passed');
