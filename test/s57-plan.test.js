import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import {
  planIncident,
  planHash,
  PLAN_SCHEMA,
  ACTION_ALLOWLIST,
  validatePlan,
} from '../src/engine/plan.js';
import { createIncident } from '../src/engine/incidents.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p310-'));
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

test('plan: deterministic planner for S-01..S-03 produces four ordered steps', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const { plan } = planIncident(db, 'INC-A-1');

  assert.equal(plan.incident_id, 'INC-A-1');
  assert.equal(plan.strategy, 'recompute');
  assert.equal(plan.target, 'INV-1042');
  assert.equal(plan.action_class, 'recovery');
  // PLN-05: basis_seq is INV-1042's entity version at planning time, which is
  // the last f1 write to it (seq 28), not the first bad write (seq 10).
  const entityVersion = db
    .prepare("SELECT MAX(seq) AS seq FROM ledger WHERE entity = 'INV-1042'")
    .get().seq;
  assert.equal(plan.basis_seq, entityVersion);

  // Exactly four steps, in order: restore qty, then recompute net/tax/payable.
  assert.equal(plan.actions.length, 4, `expected 4 steps, got ${plan.actions.length}`);
  assert.equal(plan.actions[0].step, 1);
  assert.equal(plan.actions[0].action, 'restore');
  assert.equal(plan.actions[0].entity, 'INV-1042');
  assert.equal(plan.actions[0].field, 'qty');
  assert.equal(plan.actions[0].basis_seq, 10);

  assert.equal(plan.actions[1].step, 2);
  assert.equal(plan.actions[1].action, 'recompute');
  assert.equal(plan.actions[1].field, 'net');

  assert.equal(plan.actions[2].step, 3);
  assert.equal(plan.actions[2].action, 'recompute');
  assert.equal(plan.actions[2].field, 'tax');

  assert.equal(plan.actions[3].step, 4);
  assert.equal(plan.actions[3].action, 'recompute');
  assert.equal(plan.actions[3].field, 'payable');

  // All actions use allowlisted actions.
  for (const action of plan.actions) {
    assert.ok(ACTION_ALLOWLIST.includes(action.action), `${action.action} not in allowlist`);
  }
});

test('plan: plan_hash is canonical and deterministic', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const { plan: p1, plan_hash: h1 } = planIncident(db, 'INC-A-1');
  const { plan: p2, plan_hash: h2 } = planIncident(db, 'INC-A-1');

  // Same incident → same plan hash (deterministic).
  assert.equal(h1, h2, 'plan hash must be deterministic');

  // Hash excludes itself (canonical form doesn't contain plan_hash).
  const recomputed = planHash(p1);
  assert.equal(h1, recomputed, 'plan_hash matches canonical hash');

  // Hash is 64-hex.
  assert.equal(h1.length, 64);
  assert.ok(/^[0-9a-f]{64}$/.test(h1), 'plan_hash is 64-hex');

  // Different plans have different hashes.
  const p1Copy = { ...p1 };
  p1Copy.risk = p1Copy.risk === 'low' ? 'medium' : 'low';
  const h3 = planHash(p1Copy);
  assert.notEqual(h1, h3, 'changing a field changes the hash');
});

test('plan: action allowlist rejects disallowed actions', () => {
  assert.ok(ACTION_ALLOWLIST.includes('restore'));
  assert.ok(ACTION_ALLOWLIST.includes('compensate'));
  assert.ok(ACTION_ALLOWLIST.includes('recompute'));
  assert.ok(ACTION_ALLOWLIST.includes('reconstruct'));
  assert.ok(ACTION_ALLOWLIST.includes('escalate'));
  assert.ok(!ACTION_ALLOWLIST.includes('rewrite'), 'rewrite is not allowlisted');
  assert.ok(!ACTION_ALLOWLIST.includes('delete'), 'delete is not allowlisted');
});

test('plan: validatePlan accepts valid plans and rejects invalid', () => {
  const validPlan = {
    plan_id: 'plan-x',
    incident_id: 'INC-A-1',
    strategy: 'recompute',
    diagnosis: 'test',
    target: 'INV-1042',
    preconditions: [],
    actions: [
      { step: 1, action: 'restore', entity: 'INV-1042', field: 'qty', value: 40, basis_seq: 10 },
    ],
    risk: 'low',
    approval_requirement: false,
    postconditions: [],
    verification: 're-run rules',
    on_failure: 'escalate',
    external_effects: [],
    action_class: 'recovery',
    basis_seq: 10,
    policy_version: 'v1',
    plan_hash: '0'.repeat(64),
  };
  assert.equal(validatePlan(validPlan).length, 0, 'valid plan passes validation');

  const invalidPlan = {
    ...validPlan,
    actions: [
      { step: 1, action: 'rewrite', entity: 'INV-1042', field: 'qty', value: 40, basis_seq: 10 },
    ],
  };
  const errors = validatePlan(invalidPlan);
  assert.ok(errors.length > 0, 'disallowed action rejected');
  assert.ok(errors.some((e) => e.includes('not in allowlist')), 'disallowed action error');
});

test('plan: PLAN_SCHEMA validates plan shape', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const { plan } = planIncident(db, 'INC-A-1');

  // Manual schema validation of required fields.
  for (const field of [
    'plan_id', 'incident_id', 'strategy', 'diagnosis', 'target',
    'preconditions', 'actions', 'risk', 'approval_requirement',
    'postconditions', 'verification', 'on_failure', 'external_effects',
    'action_class', 'basis_seq', 'policy_version', 'plan_hash',
  ]) {
    assert.ok(field in plan, `plan missing required field ${field}`);
  }
  assert.equal(Array.isArray(plan.actions), true);
  assert.equal(typeof plan.basis_seq, 'number');
});
