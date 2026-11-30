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
import {
  setForcedFailureHook,
  clearForcedFailureHook,
  checkLoopLimits,
  recordAttempt,
  executeWithFailurePath,
  MAX_ATTEMPTS_PER_INCIDENT,
  MAX_ATTEMPTS_PER_ACTION,
} from '../src/engine/failure.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p408-'));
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

test('failure: MAX_ATTEMPTS_PER_INCIDENT is 3 and MAX_ATTEMPTS_PER_ACTION is 2', () => {
  assert.equal(MAX_ATTEMPTS_PER_INCIDENT, 3);
  assert.equal(MAX_ATTEMPTS_PER_ACTION, 2);
});

test('failure: checkLoopLimits allows attempts below the limit', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ref } = await approvedPlan(db);
  // Should not throw for the first attempt.
  assert.doesNotThrow(() => checkLoopLimits(db, 'INC-A-1', 'restore'));
});

test('failure: checkLoopLimits throws LOOP_LIMIT after 3 incident attempts', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ref } = await approvedPlan(db);
  // Record 3 attempts manually.
  for (let i = 0; i < MAX_ATTEMPTS_PER_INCIDENT; i += 1) {
    recordAttempt(db, {
      incidentId: 'INC-A-1',
      planId: ref.planId,
      attemptNo: i + 1,
      strategy: 'restore',
      outcome: 'failure',
      at: new Date().toISOString(),
    });
  }
  assert.throws(() => checkLoopLimits(db, 'INC-A-1', 'restore'), /loop limit/);
});

test('failure: checkLoopLimits throws ACTION_LOOP_LIMIT after 2 attempts for same action', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ref } = await approvedPlan(db);
  // Record 2 attempts for the same action.
  for (let i = 0; i < MAX_ATTEMPTS_PER_ACTION; i += 1) {
    recordAttempt(db, {
      incidentId: 'INC-A-1',
      planId: ref.planId,
      attemptNo: i + 1,
      strategy: 'restore',
      outcome: 'failure',
      at: new Date().toISOString(),
    });
  }
  assert.throws(() => checkLoopLimits(db, 'INC-A-1', 'restore'), /action loop limit/);
});

test('failure: executeWithFailurePath succeeds when action succeeds', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ref } = await approvedPlan(db);
  clearForcedFailureHook();
  const result = executeWithFailurePath(db, {
    incidentId: 'INC-A-1',
    planId: ref.planId,
    action: 'restore',
    run: () => {
      // Successful action: no-op.
    },
  });
  assert.equal(result.outcome, 'success');
  assert.ok(result.attemptId);

  // The attempt was recorded.
  const attempts = db
    .prepare('SELECT COUNT(*) AS n FROM recovery_attempts WHERE incident_id = ?')
    .get('INC-A-1').n;
  assert.equal(attempts, 1);
});

test('failure: executeWithFailurePath persists failure and marks plan stale', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ref } = await approvedPlan(db);
  clearForcedFailureHook();
  // Force a failure on the 'restore' action.
  setForcedFailureHook(() => {
    throw new Error('simulated provider timeout');
  });

  let err = null;
  try {
    executeWithFailurePath(db, {
      incidentId: 'INC-A-1',
      planId: ref.planId,
      action: 'restore',
      run: () => {
        throw new Error('simulated provider timeout');
      },
    });
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'should have thrown');
  assert.equal(err.code, 'ACTION_FAILURE');

  // The attempt was recorded as failure.
  const attempt = db
    .prepare(
      'SELECT outcome, error FROM recovery_attempts WHERE incident_id = ?'
    )
    .get('INC-A-1');
  assert.equal(attempt.outcome, 'failure');
  assert.ok(attempt.error.includes('simulated provider timeout'));

  // The incident transitioned back to planned (stale → re-plan).
  const incident = db
    .prepare('SELECT state FROM incidents WHERE id = ?')
    .get('INC-A-1');
  assert.equal(incident.state, 'planned');

  // Original history intact: ledger seqs unchanged.
  const head = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
  assert.equal(head, 28);

  clearForcedFailureHook();
});

test('failure: forced-failure hook is invoked', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ref } = await approvedPlan(db);
  let hookCalled = false;
  setForcedFailureHook((action) => {
    if (action === 'restore') hookCalled = true;
  });

  let err = null;
  try {
    executeWithFailurePath(db, {
      incidentId: 'INC-A-1',
      planId: ref.planId,
      action: 'restore',
      run: () => {
        throw new Error('forced failure');
      },
    });
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'should have thrown');
  assert.equal(err.code, 'ACTION_FAILURE');
  assert.ok(hookCalled, 'forced-failure hook was called');

  clearForcedFailureHook();
});

test('failure: original history intact after failed attempt', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { ref } = await approvedPlan(db);
  clearForcedFailureHook();

  const headBefore = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger')
    .get().seq;

  // Run a failing attempt.
  setForcedFailureHook(() => {
    throw new Error('boom');
  });
  let err = null;
  try {
    executeWithFailurePath(db, {
      incidentId: 'INC-A-1',
      planId: ref.planId,
      action: 'restore',
      run: () => {
        throw new Error('boom');
      },
    });
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'should have thrown');
  assert.equal(err.code, 'ACTION_FAILURE');
  clearForcedFailureHook();

  // Ledger unchanged.
  const headAfter = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger')
    .get().seq;
  assert.equal(headAfter, headBefore);

  // Control chain intact.
  const { verifyControlChain } = await import('../src/control.js');
  const chain = verifyControlChain(db);
  assert.equal(chain.ok, true);
});
