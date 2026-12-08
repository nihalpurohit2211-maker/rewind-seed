import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { createIncident, transitionIncident } from '../src/engine/incidents.js';
import { planIncident } from '../src/engine/plan.js';
import { storePlan, approvePlan } from '../src/engine/approvals.js';
import { executePlan } from '../src/engine/execute.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p404-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f2');
  // After f2, head=28. Set alert first_bad_seq to 28 so plan.basis_seq=28 and
  // head > basis_seq is false (plan not stale).
  db.prepare('UPDATE alerts SET first_bad_seq = 28 WHERE id = ?').run('A-1');
  createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 28,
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

test('execute: executePlan runs an approved plan and records the attempt', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ref, plan } = await approvedPlan(db);
  const result = executePlan(db, {
    planId: ref.planId,
    executor: 'AG-EXECUTE',
    idempotencyKey: 'idem-exec-1',
    planHash: plan.plan_hash,
  });
  assert.equal(result.replayed, false);
  assert.equal(result.executor, 'AG-EXECUTE');
  assert.equal(result.plan_hash, plan.plan_hash);

  // The incident moved from approved -> executing -> verifying -> reconciling (PAY-1042 overpayment open).
  const incident = db.prepare('SELECT state FROM incidents WHERE id = ?').get('INC-A-1');
  assert.ok(['executing', 'verifying', 'reconciling', 'resolved'].includes(incident.state), `incident state was ${incident.state}`);

  // A control event was recorded for execute_plan.
  const event = db.prepare(
    `SELECT * FROM control_events WHERE event_type = 'execute_plan' ORDER BY rowid DESC LIMIT 1`
  ).get();
  assert.ok(event);
  assert.equal(event.actor, 'AG-EXECUTE');
  assert.equal(JSON.parse(event.payload).plan_hash, plan.plan_hash);
});

test('execute: idempotency — a repeat returns replayed:true and writes nothing', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ref, plan } = await approvedPlan(db);
  const headBefore = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
  const first = executePlan(db, {
    planId: ref.planId,
    executor: 'AG-EXECUTE',
    idempotencyKey: 'idem-exec-2',
    planHash: plan.plan_hash,
  });
  const headAfterFirst = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
  assert.ok(headAfterFirst > headBefore, 'first execute wrote to the ledger');
  const second = executePlan(db, {
    planId: ref.planId,
    executor: 'AG-EXECUTE',
    idempotencyKey: 'idem-exec-2',
    planHash: plan.plan_hash,
  });
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.equal(second.plan_hash, plan.plan_hash);
  const headAfterSecond = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
  assert.equal(headAfterSecond, headAfterFirst, 'no additional writes on replay');
});

test('execute: refuse unapproved plan', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { plan } = planIncident(db, 'INC-A-1');
  const ref = storePlan(db, { plan, proposer: 'AG-OPERATOR', at: new Date().toISOString() });
  assert.throws(
    () => executePlan(db, { planId: ref.planId, executor: 'AG-EXECUTE', idempotencyKey: 'idem-3', planHash: plan.plan_hash }),
    /not approved/
  );
});

test('execute: refuse hash mismatch', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ref, plan } = await approvedPlan(db);
  assert.throws(
    () => executePlan(db, { planId: ref.planId, executor: 'AG-EXECUTE', idempotencyKey: 'idem-4', planHash: '0'.repeat(64) }),
    /hash does not match/
  );
});

test('execute: refuse stale plan', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const oldAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const { plan } = planIncident(db, 'INC-A-1');
  const ref = storePlan(db, { plan, proposer: 'AG-OPERATOR', at: oldAt });
  approvePlan(db, {
    planId: ref.planId,
    plan_hash: ref.plan_hash,
    approver: 'AG-APPROVER',
    approverRole: 'approver',
    at: oldAt,
  });
  assert.throws(
    () => executePlan(db, { planId: ref.planId, executor: 'AG-EXECUTE', idempotencyKey: 'idem-5', planHash: plan.plan_hash }),
    /stale/
  );
});

test('execute: unknown plan is refused', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.throws(
    () => executePlan(db, { planId: 'plan-NOPE', executor: 'AG-EXECUTE', idempotencyKey: 'idem-6', planHash: '0'.repeat(64) }),
    /unknown plan/
  );
});
