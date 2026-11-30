import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { simulateWrite } from '../src/engine/simulate.js';
import { createIncident } from '../src/engine/incidents.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p311-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });
  return { db, dir };
}

test('simulate: write inside transaction that always rolls back', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const headBefore = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger')
    .get().seq;

  const result = simulateWrite(db, {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 9999,
    source_doc: 'PO-1042',
  });

  // Simulation succeeds (write is valid).
  assert.equal(result.ok, true);
  assert.ok(result.diff, 'diff should be present');
  assert.equal(result.diff.entity, 'INV-1042');
  assert.equal(result.diff.field, 'qty');
  assert.equal(String(result.diff.new), '9999');
  assert.equal(result.error, null);

  // Invariants: head seq and hash unchanged.
  assert.equal(result.invariants.head_seq_unchanged, true);
  assert.equal(result.invariants.head_hash_unchanged, true);

  // Head seq and hash must be unchanged after rollback.
  const headAfter = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger')
    .get().seq;
  assert.equal(headAfter, headBefore, 'head seq must be unchanged after rollback');
});

test('simulate: invalid write returns ok=false and error', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const headBefore = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger')
    .get().seq;

  // Write to a nonexistent entity - should fail.
  const result = simulateWrite(db, {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'NONEXISTENT',
    field: 'qty',
    value: 9999,
    source_doc: 'PO-1042',
  });

  assert.equal(result.ok, false);
  assert.equal(result.diff, null, 'no diff on failed write');
  assert.ok(result.error, 'error message should be present');

  // Head seq must still be unchanged.
  const headAfter = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger')
    .get().seq;
  assert.equal(headAfter, headBefore, 'head seq must be unchanged after failed simulation');
  assert.equal(result.invariants.head_seq_unchanged, true);
  assert.equal(result.invariants.head_hash_unchanged, true);
});

test('simulate: repeated simulations do not accumulate writes', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const headBefore = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger')
    .get().seq;

  // Run multiple simulations.
  for (let i = 0; i < 5; i++) {
    const result = simulateWrite(db, {
      token: 'tok_bill_c4a9',
      tool: 'update_invoice',
      entity: 'INV-1042',
      field: 'qty',
      value: 9999 + i,
      source_doc: 'PO-1042',
    });
    assert.equal(result.ok, true);
    assert.equal(result.invariants.head_seq_unchanged, true);
    assert.equal(result.invariants.head_hash_unchanged, true);
  }

  const headAfter = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger')
    .get().seq;
  assert.equal(headAfter, headBefore, 'head seq must be unchanged after repeated simulations');
});
