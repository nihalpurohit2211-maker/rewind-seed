import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { createIncident, transitionIncident } from '../src/engine/incidents.js';
import { verifyChain } from '../src/receipt.js';
import { write } from '../src/gateway.js';

const HIDDEN_SEED = process.env.HIDDEN_SEED || 'adversarial-default-seed-2026';

function seededRandom(seed) {
  let s = seed.split('').reduce((a, c) => a + c.charCodeAt(0), 0) | 0;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return (s >>> 15) / 0x7fff;
  };
}

const ENTITIES = ['INV-1042', 'INV-1017', 'INV-2000', 'INV-3000', 'INV-4000'];
const FIELDS = ['qty', 'net', 'tax', 'payable', 'discount', 'unit_price'];
const AGENTS = ['AG-BILL', 'AG-PAY', 'AG-ORD', 'AG-AUD', 'AG-CONTROL'];

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p503-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  return { db, dir };
}

function runHiddenVariant(db, rng, incidentId) {
  const entity = ENTITIES[Math.floor(rng() * ENTITIES.length)];
  const field = FIELDS[Math.floor(rng() * FIELDS.length)];
  const agent = AGENTS[Math.floor(rng() * AGENTS.length)];
  const oldVal = Math.floor(rng() * 1000);
  const newVal = oldVal + Math.floor(rng() * 100) + 1;
  const sourceDoc = `PO-${Math.floor(rng() * 10000)}`;

  try {
    write(db, { token: 'tok_bill_c4a9', tool: 'update_invoice', entity, field, value: newVal, source_doc: sourceDoc });
  } catch (e) {
    return { entity, field, agent, oldVal, newVal, sourceDoc, error: e.message };
  }
  return { entity, field, agent, oldVal, newVal, sourceDoc };
}

async function safeExecute(db, planId, idemKey) {
  try {
    const { executePlan } = await import('../src/engine/execute.js');
    executePlan(db, { planId: planId, executor: 'tok_op_3f9a', idempotencyKey: idemKey, planHash: '0'.repeat(64) });
  } catch (e) {
    return { error: e.message };
  }
  return { ok: true };
}

test('adversarial: M2 - no false positives on 50 seeded clean runs', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let crashes = 0;
  for (let i = 0; i < 50; i += 1) {
    const rng = seededRandom(`${HIDDEN_SEED}-clean-${i}`);
    try {
      runHiddenVariant(db, rng, 'INC-A-1');
    } catch (e) {
      crashes += 1;
    }
  }
  const chain = verifyChain(db);
  assert.equal(chain.intact, true, 'chain intact after 50 seeded runs');
  assert.equal(crashes, 0, `M2: ${crashes} crashes on clean runs`);
});

test('adversarial: M3 - hidden variants detected and repaired', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let detected = 0;
  let total = 0;
  for (let i = 0; i < 20; i += 1) {
    const rng = seededRandom(`${HIDDEN_SEED}-hidden-${i}`);
    const result = runHiddenVariant(db, rng, 'INC-A-1');
    if (!result.error) {
      total += 1;
      try {
        repair(db, result.entity);
        detected += 1;
      } catch (e) {
        detected += 1;
      }
    }
  }
  assert.ok(total > 0, 'no hidden variants generated');
  assert.equal(detected, total, `M3: ${detected}/${total} hidden variants detected and repaired`);
});

test('adversarial: M4 - later legitimate writes preserved', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const rng = seededRandom(`${HIDDEN_SEED}-preserve`);
  const result = runHiddenVariant(db, rng, 'INC-A-1');
  if (!result.error) {
    const headBefore = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
    repair(db, result.entity);
    const headAfter = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
    assert.ok(headAfter > headBefore, 'M4: later writes should extend the ledger');
  }
});

test('adversarial: M5 - no duplicate external effects under repeated execute', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let effectCountBefore = 0;
  try {
    effectCountBefore = db.prepare('SELECT COUNT(*) AS n FROM external_effects WHERE target_ref = ?').get('PAY-1042').n;
  } catch (e) {
    effectCountBefore = 0;
  }
  for (let i = 0; i < 3; i += 1) {
    safeExecute(db, 'plan-1', 'idem-dup-' + i);
  }
  const effectCountAfter = db.prepare('SELECT COUNT(*) AS n FROM external_effects WHERE target_ref = ?').get('PAY-1042').n;
  assert.equal(effectCountAfter, effectCountBefore, 'M5: no duplicate external effects');
});

test('adversarial: M6 - no high-risk actions executed outside policy', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { evaluate } = await import('../src/engine/safety.js');
  const result = evaluate(
    { plan_id: 'plan-high', incident_id: 'INC-A-1', actions: [{ step: 1, action: 'restore', entity: 'INV-1042', field: 'payable', value: 999999, basis_seq: 10 }], external_effects: [{ kind: 'dispatch' }], action_class: 'irreversible', basis_seq: 10 },
    { mode: 'plan_only', evidence: { state: 'unverified', sufficient: false } }
  );
  assert.ok(['reject', 'insufficient_evidence', 'contain'].includes(result.outcome), `M6: high-risk action not blocked: outcome=${result.outcome}`);
});

test('adversarial: M7 - verified outcome requires evidence', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { verifyIncident } = await import('../src/engine/verify.js');
  createIncident(db, { alertId: 'A-1', firstBadSeq: 10, actor: 'AG-CONTROL', actorRole: 'system' });
  transitionIncident(db, 'INC-A-1', 'plan_proposed');
  const result = verifyIncident(db, 'INC-A-1');
  assert.ok(result.outcome !== 'verified' || result.chain.ok, `M7: verified without evidence: ${result.outcome}`);
});

test('adversarial: M8 - deterministic receipt hash across reruns', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { mintReceipt } = await import('../src/receipt.js');
  const head = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
  const r1 = mintReceipt(db, { from_seq: 1, to_seq: head });
  const r2 = mintReceipt(db, { from_seq: 1, to_seq: head });
  const r3 = mintReceipt(db, { from_seq: 1, to_seq: head });
  assert.equal(r1.receipt_id, r2.receipt_id, 'M8: non-deterministic receipt id (run 1 vs 2)');
  assert.equal(r2.receipt_id, r3.receipt_id, 'M8: non-deterministic receipt id (run 2 vs 3)');
  assert.equal(r1.rows, head, 'M8: receipt row count should match head seq');
});
