import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { attribute } from '../src/attribution.js';

// A fresh, seeded in-memory world per test. The seed owns seq 1..9, so the
// first scenario write is seq 10.
async function fresh() {
  const db = open(':memory:');
  await seed(db);
  return db;
}

const ARROW = '→';

// A tiny hand-built world for the confidence edge cases: one agent and a ledger
// whose rows we control exactly. Hashes are irrelevant to attribution, so the
// rows carry placeholder chain values.
function craftDb() {
  const db = open(':memory:');
  db.prepare(
    'INSERT INTO agents (id, name, role, status, token, permissions) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('AG-TEST', 'TestBot', 'test', 'active', 'tok_test_0001', '*');
  return db;
}

function insertLedger(db, row) {
  db.prepare(
    `INSERT INTO ledger
       (seq, agent_id, authority, tool, entity, field, old, new, at, source_doc, prev_hash, hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.seq,
    'AG-TEST',
    'tok_test_0001',
    row.tool ?? 'update_invoice',
    row.entity,
    row.field,
    row.old ?? null,
    row.new,
    row.at,
    row.source_doc ?? null,
    row.prev_hash ?? '0'.repeat(64),
    row.hash ?? `hash-${row.seq}`
  );
}

function insertAlert(db, alert) {
  db.prepare(
    `INSERT INTO alerts (id, rule_id, entity, field, first_bad_seq, opened_at, status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    alert.id,
    alert.rule_id,
    alert.entity,
    alert.field,
    alert.first_bad_seq,
    alert.opened_at,
    alert.status ?? 'open'
  );
}

test('f1 A-1 attributes to BillingBot at seq 10 with confidence 1.0', async () => {
  const db = await fresh();
  runScenario(db, 'f1');

  const result = attribute(db, 'A-1');

  assert.equal(result.agent_id, 'AG-BILL');
  assert.equal(result.agent_name, 'BillingBot');
  assert.equal(result.seq, 10);
  assert.equal(result.confidence, 1.0);
  assert.equal(result.tool, 'update_invoice');

  // The trap: the last write to INV-1042 is PayBot at seq 14 (the payment) /
  // seq 28 (mark_paid). Attribution must name neither.
  assert.notEqual(result.agent_name, 'PayBot');
  assert.notEqual(result.seq, 14);

  assert.equal(
    result.why,
    `INV-1042.qty 40 ${ARROW} 180 broke INV-QTY-MATCH`
  );

  db.close();
});

test('batch ambiguity: two rows for the entity sharing one `at` yields 0.8', () => {
  const db = craftDb();
  const batchAt = '2026-11-28T00:02:00.000Z';

  // Baseline: the entity was written before the bad seq, so the rule had passed.
  insertLedger(db, {
    seq: 1,
    entity: 'INV-9000',
    field: 'qty',
    old: '10',
    new: '20',
    at: '2026-11-28T00:01:00.000Z',
  });

  // The bad write and a sibling field share one `at`: a batch of two.
  insertLedger(db, {
    seq: 2,
    entity: 'INV-9000',
    field: 'qty',
    old: '20',
    new: '30',
    at: batchAt,
  });
  insertLedger(db, {
    seq: 3,
    entity: 'INV-9000',
    field: 'net',
    old: '100',
    new: '999',
    at: batchAt,
  });

  insertAlert(db, {
    id: 'A-1',
    rule_id: 'INV-QTY-MATCH',
    entity: 'INV-9000',
    field: 'qty',
    first_bad_seq: 2,
    opened_at: batchAt,
  });

  const result = attribute(db, 'A-1');
  assert.equal(result.confidence, 0.8);
  assert.equal(result.seq, 2);
  assert.equal(result.agent_name, 'TestBot');

  db.close();
});

test('no baseline: first-ever write to the entity yields 0.5', () => {
  const db = craftDb();
  const at = '2026-11-28T00:03:00.000Z';

  // The alert's first_bad_seq is the first-ever write to this entity.
  insertLedger(db, {
    seq: 1,
    entity: 'INV-9001',
    field: 'qty',
    old: null,
    new: '30',
    at,
  });

  insertAlert(db, {
    id: 'A-1',
    rule_id: 'INV-QTY-MATCH',
    entity: 'INV-9001',
    field: 'qty',
    first_bad_seq: 1,
    opened_at: at,
  });

  const result = attribute(db, 'A-1');
  assert.equal(result.confidence, 0.5);
  assert.equal(result.seq, 1);
  assert.equal(
    result.why,
    `INV-9001.qty (first write) ${ARROW} 30 broke INV-QTY-MATCH`
  );

  db.close();
});
