import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed, FIXTURE_TOKENS } from '../src/seed.js';
import { write } from '../src/gateway.js';
import { evaluateWrite } from '../src/alerts.js';
import { runScenario } from '../src/agents.js';
import { createIncident, transitionIncident } from '../src/engine/incidents.js';
import { planIncident } from '../src/engine/plan.js';
import { storePlan, approvePlan } from '../src/engine/approvals.js';
import { executePlan } from '../src/engine/execute.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p413-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
    policyVersion: 'v1',
  });
  transitionIncident(db, 'INC-A-1', 'plan_proposed');
  transitionIncident(db, 'INC-A-1', 'require_approval');
  return { db, dir };
}

async function approvedPlan(db) {
  const { plan } = planIncident(db, 'INC-A-1');
  const ref = storePlan(db, { plan, proposer: 'AG-OPERATOR', at: new Date().toISOString() });
  approvePlan(db, {
    planId: ref.planId,
    plan_hash: ref.plan_hash,
    approver: 'AG-APPROVER',
    approverRole: 'approver',
  });
  return { ref, plan };
}

// Run N concurrent execute_plan calls with the same idempotency key.
async function concurrentExecute(db, planId, executor, key, planHash, n = 8) {
  const results = await Promise.all(
    Array.from({ length: n }).map(() => {
      try {
        return executePlan(db, { planId, executor, idempotencyKey: key, planHash });
      } catch (e) {
        return { error: e.message };
      }
    })
  );
  return results;
}

test('concurrency: concurrent execute_plan → one effect', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  // Make plan NOT stale: set alert first_bad_seq to head (28) so basis_seq >= head
  db.prepare('UPDATE alerts SET first_bad_seq = 28 WHERE id = ?').run('A-1');
  const { ref, plan } = await approvedPlan(db);
  const key = 'idem-concurrent-1';
  const results = await concurrentExecute(db, ref.planId, 'AG-EXECUTE', key, plan.plan_hash, 8);
  const successes = results.filter((r) => !r.error && r.replayed === false);
  const replays = results.filter((r) => !r.error && r.replayed === true);
  const errors = results.filter((r) => r.error);
  assert.equal(successes.length, 1, `expected 1 success, got ${successes.length}`);
  assert.equal(replays.length, 7, `expected 7 replays, got ${replays.length}`);
  assert.equal(errors.length, 0, `expected 0 errors, got ${errors.length}`);
  // Ledger head advances by 4 (repair writes seqs 29-32), no duplicates
  const head = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
  assert.equal(head, 32, `expected head 32, got ${head}`);
});

test('concurrency: stale plan returns stale_plan', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ref, plan } = await approvedPlan(db);
  // A later legitimate write to the plan's target moves INV-1042 past the
  // plan's basis_seq (PLN-05), so the approved plan is now stale.
  write(db, {
    token: FIXTURE_TOKENS['AG-AUD'],
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'note',
    value: 'later legitimate write',
    source_doc: 'PO-1042',
  }, { evaluate: evaluateWrite });
  let err = null;
  try {
    executePlan(db, { planId: ref.planId, executor: 'AG-EXECUTE', idempotencyKey: 'idem-stale-1', planHash: plan.plan_hash });
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'should have thrown');
  assert.equal(err.code, 'STALE_PLAN');
});
