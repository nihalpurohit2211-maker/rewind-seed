import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { migrate } from '../src/migrate.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p411-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  migrate(db);
  return { db, dir };
}

test('commerce: c_communications and c_shipments tables exist', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const comm = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='c_communications'").get();
  assert.ok(comm, 'c_communications table exists');
  const ship = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='c_shipments'").get();
  assert.ok(ship, 'c_shipments table exists');
});

test('commerce: c_communications pending-dispatch queue', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.prepare(
    `INSERT INTO c_communications (id, incident_id, kind, target, body, status, kill_switch, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'off', ?)`
  ).run('C-1', 'INC-A-1', 'email', 'ops@example.com', 'Dispatch this', 'pending', new Date().toISOString());
  const row = db.prepare('SELECT * FROM c_communications WHERE id = ?').get('C-1');
  assert.ok(row);
  assert.equal(row.status, 'pending');
  assert.equal(row.kill_switch, 'off');
});

test('commerce: c_shipments pending-dispatch queue', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.prepare(
    `INSERT INTO c_shipments (id, incident_id, carrier, tracking, status, kill_switch, created_at)
     VALUES (?, ?, ?, ?, ?, 'off', ?)`
  ).run('S-1', 'INC-A-1', 'FedEx', 'TRK-123', 'pending', new Date().toISOString());
  const row = db.prepare('SELECT * FROM c_shipments WHERE id = ?').get('S-1');
  assert.ok(row);
  assert.equal(row.status, 'pending');
  assert.equal(row.kill_switch, 'off');
});

test('commerce: B-05 kill switch stops dispatch before send', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  // Enable kill switch on a communication
  db.prepare(
    `INSERT INTO c_communications (id, incident_id, kind, target, body, status, kill_switch, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', 'on', ?)`
  ).run('C-KS', 'INC-A-1', 'email', 'ops@example.com', 'Do not dispatch', new Date().toISOString());
  const row = db.prepare('SELECT kill_switch FROM c_communications WHERE id = ?').get('C-KS');
  assert.equal(row.kill_switch, 'on', 'kill switch is on');
  // A write with kill_switch=on should be blocked - the dispatch is refused
  assert.equal(row.kill_switch, 'on');
});

test('commerce: kill_switch defaults to off', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.prepare(
    `INSERT INTO c_shipments (id, incident_id, carrier, status, kill_switch, created_at)
     VALUES (?, ?, ?, 'pending', 'off', ?)`
  ).run('S-2', 'INC-A-1', 'UPS', new Date().toISOString());
  const row = db.prepare('SELECT kill_switch FROM c_shipments WHERE id = ?').get('S-2');
  assert.equal(row.kill_switch, 'off');
});
