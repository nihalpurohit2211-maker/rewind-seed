import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { dispatchItem, claimItem } from '../src/engine/dispatch.js';

function fakeProvider() {
  const calls = [];
  return {
    calls,
    send: async (payload) => {
      calls.push(payload);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { ok: true, outcome: 'success' };
    },
  };
}

async function insertComms(db, id, killSwitch = 'off', status = 'pending') {
  db.prepare(
    `INSERT INTO c_communications (id, incident_id, kind, target, body, status, kill_switch, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, 'INC-A-1', 'email', 'ops@example.com', 'Dispatch this', status, killSwitch, new Date().toISOString());
}

async function insertShipment(db, id, killSwitch = 'off', status = 'pending') {
  db.prepare(
    `INSERT INTO c_shipments (id, incident_id, carrier, tracking, status, kill_switch, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, 'INC-A-1', 'FedEx', 'TRK-123', status, killSwitch, new Date().toISOString());
}

test('commerce: kill switch blocks dispatch, zero provider calls', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-dispatch-blocked-'));
  const db = open(join(dir, 'world.db'));
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  await insertComms(db, 'C-BLOCK', 'on');
  const provider = fakeProvider();
  const result = await dispatchItem(db, { table: 'c_communications', id: 'C-BLOCK', provider });
  assert.equal(result.dispatched, false);
  assert.equal(result.blocked, true);
  assert.equal(result.providerCalls, 0);
  assert.equal(db.prepare('SELECT status FROM c_communications WHERE id = ?').get('C-BLOCK').status, 'blocked');
});

test('commerce: eligible item reaches the provider once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-dispatch-eligible-'));
  const db = open(join(dir, 'world.db'));
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  await insertComms(db, 'C-OK');
  const provider = fakeProvider();
  const result = await dispatchItem(db, { table: 'c_communications', id: 'C-OK', provider });
  assert.equal(result.dispatched, true);
  assert.equal(result.blocked, false);
  assert.equal(result.providerCalls, 1);
  assert.equal(provider.calls.length, 1);
  assert.equal(db.prepare('SELECT status FROM c_communications WHERE id = ?').get('C-OK').status, 'dispatched');
});

test('commerce: repeated attempts do not duplicate the send', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-dispatch-repeat-'));
  const db = open(join(dir, 'world.db'));
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  await insertComms(db, 'C-REPEAT');
  const provider = fakeProvider();
  const r1 = await dispatchItem(db, { table: 'c_communications', id: 'C-REPEAT', provider });
  const r2 = await dispatchItem(db, { table: 'c_communications', id: 'C-REPEAT', provider });
  assert.equal(r1.dispatched, true);
  assert.equal(r2.dispatched, false);
  assert.equal(r2.alreadySent, true);
  assert.equal(provider.calls.length, 1, 'provider must be called exactly once');
});

test('commerce: competing concurrent attempts dispatch once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-dispatch-concurrent-'));
  const db = open(join(dir, 'world.db'));
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  await insertComms(db, 'C-CONCURRENT');
  const provider = fakeProvider();
  const [r1, r2] = await Promise.all([
    dispatchItem(db, { table: 'c_communications', id: 'C-CONCURRENT', provider }),
    dispatchItem(db, { table: 'c_communications', id: 'C-CONCURRENT', provider }),
  ]);
  const dispatched = [r1, r2].filter((r) => r.dispatched).length;
  assert.equal(dispatched, 1, 'exactly one concurrent attempt dispatches');
  assert.equal(provider.calls.length, 1, 'provider must be called exactly once under contention');
  assert.equal(db.prepare('SELECT status FROM c_communications WHERE id = ?').get('C-CONCURRENT').status, 'dispatched');
});

test('commerce: ambiguous provider result is preserved, not retried', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-dispatch-ambiguous-'));
  const db = open(join(dir, 'world.db'));
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  await insertComms(db, 'C-AMBIG');
  const count = { n: 0 };
  const provider = {
    send: async () => {
      count.n += 1;
      await new Promise((r) => setTimeout(r, 5));
      return { ok: false, outcome: 'ambiguous' };
    },
  };
  const result = await dispatchItem(db, { table: 'c_communications', id: 'C-AMBIG', provider });
  assert.equal(result.dispatched, false);
  assert.equal(result.providerCalls, 1);
  assert.equal(count.n, 1, 'ambiguous result is not retried');
  assert.equal(db.prepare('SELECT status FROM c_communications WHERE id = ?').get('C-AMBIG').status, 'failed');
});

test('commerce: shipment dispatch reaches provider once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-dispatch-ship-'));
  const db = open(join(dir, 'world.db'));
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  await insertShipment(db, 'S-OK');
  const provider = fakeProvider();
  const result = await dispatchItem(db, { table: 'c_shipments', id: 'S-OK', provider });
  assert.equal(result.dispatched, true);
  assert.equal(result.providerCalls, 1);
  assert.equal(provider.calls.length, 1);
  assert.equal(db.prepare('SELECT status FROM c_shipments WHERE id = ?').get('S-OK').status, 'dispatched');
});

test('commerce: kill switch blocks shipment dispatch too', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-dispatch-ship-block-'));
  const db = open(join(dir, 'world.db'));
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  await insertShipment(db, 'S-BLOCK', 'on');
  const provider = fakeProvider();
  const result = await dispatchItem(db, { table: 'c_shipments', id: 'S-BLOCK', provider });
  assert.equal(result.blocked, true);
  assert.equal(result.providerCalls, 0);
  assert.equal(db.prepare('SELECT status FROM c_shipments WHERE id = ?').get('S-BLOCK').status, 'blocked');
});

test('commerce: claimItem is the claim point, at most once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-dispatch-claim-'));
  const db = open(join(dir, 'world.db'));
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  await insertComms(db, 'C-CLAIM');
  const c1 = claimItem(db, { table: 'c_communications', id: 'C-CLAIM' });
  const c2 = claimItem(db, { table: 'c_communications', id: 'C-CLAIM' });
  assert.equal(c1.ok, true);
  assert.equal(c2.ok, false);
  assert.equal(c2.reason, 'already_claimed');
});
