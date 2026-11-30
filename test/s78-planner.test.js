import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { createIncident, transitionIncident } from '../src/engine/incidents.js';
import { storePlan, approvePlan } from '../src/engine/approvals.js';
import { createPlanner, DeterministicPlanner, ReplayPlanner, LlmPlanner } from '../src/engine/planner.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p505-'));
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

test('planner: DeterministicPlanner generates plan from incident', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const planner = new DeterministicPlanner();
  const result = await planner.plan(db, 'INC-A-1');
  assert.ok(result.plan);
  assert.ok(result.plan_hash);
  assert.equal(typeof result.plan_hash, 'string');
  assert.equal(result.plan_hash.length, 64);
  assert.ok(result.plan.incident_id);
  assert.ok(Array.isArray(result.plan.actions));
  assert.ok(result.plan.actions.length > 0);
});

test('planner: DeterministicPlanner is deterministic', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const planner = new DeterministicPlanner();
  const r1 = await planner.plan(db, 'INC-A-1');
  const r2 = await planner.plan(db, 'INC-A-1');
  assert.equal(r1.plan_hash, r2.plan_hash);
  assert.deepEqual(r1.plan, r2.plan);
});

test('planner: ReplayPlanner replays approved plan', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { planIncident } = await import('../src/engine/plan.js');
  const { plan } = planIncident(db, 'INC-A-1');
  const ref = storePlan(db, { plan, proposer: 'AG-OPERATOR', at: new Date().toISOString() });
  approvePlan(db, { planId: ref.planId, plan_hash: ref.plan_hash, approver: 'AG-APPROVER', approverRole: 'approver' });
  const planner = new ReplayPlanner();
  const result = await planner.plan(db, 'INC-A-1');
  assert.ok(result.plan);
  assert.equal(result.plan_hash, ref.plan_hash);
});

test('planner: ReplayPlanner throws when no approved plan', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const planner = new ReplayPlanner();
  await assert.rejects(() => planner.plan(db, 'INC-A-1'), /no approved plan/);
});

test('planner: LlmPlanner requires PLANNER=llm', async () => {
  const planner = new LlmPlanner();
  await assert.rejects(() => planner.plan({}, 'INC-A-1'), /PLANNER=llm/);
});

test('planner: createPlanner returns DeterministicPlanner by default', () => {
  const planner = createPlanner();
  assert.ok(planner instanceof DeterministicPlanner);
});

test('planner: createPlanner returns LlmPlanner when PLANNER=llm', async () => {
  const oldEnv = process.env.PLANNER;
  process.env.PLANNER = 'llm';
  try {
    const planner = createPlanner();
    assert.ok(planner instanceof LlmPlanner);
  } finally {
    process.env.PLANNER = oldEnv;
  }
});

test('planner: createPlanner returns ReplayPlanner when PLANNER=replay', () => {
  const oldEnv = process.env.PLANNER;
  process.env.PLANNER = 'replay';
  try {
    const planner = createPlanner();
    assert.ok(planner instanceof ReplayPlanner);
  } finally {
    process.env.PLANNER = oldEnv;
  }
});
