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
import { planIncident } from '../src/engine/plan.js';
import {
  storePlan,
  getPlan,
  approvePlan,
  rejectPlan,
  revisePlan,
  supersedePlan,
} from '../src/engine/approvals.js';
import { executePlan } from '../src/engine/execute.js';
import { verifyIncident } from '../src/engine/verify.js';
import { recordEffect, markEffectResolved } from '../src/engine/effects.js';
import { ingestEvidence, getEvidence } from '../src/engine/evidence.js';

async function fresh(prefix = 'rewind-s82-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const dbPath = join(dir, 'world.db');
  const db = open(dbPath);
  await seed(db);
  await runScenario(db, 'f1');
  return { db, dir, dbPath };
}

test('verify: resolves entity and field from alerts and counts later writes accurately [VER-01]', async (t) => {
  const { db, dir } = await fresh();
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
    policyVersion: 'v1',
  });
  repair(db, 'A-1');

  const inc = db.prepare('SELECT repaired_field, repaired_seq FROM incidents WHERE id = ?').get('INC-A-1');
  assert.equal(inc.repaired_field, 'qty');

  const preComp = verifyIncident(db, 'INC-A-1');
  assert.equal(preComp.outcome, 'partially_verified');

  markEffectResolved(db, { effectId: 'PAY-1042', resolver: 'human', state: 'compensated' });
  const result = verifyIncident(db, 'INC-A-1');
  assert.equal(result.outcome, 'verified');
  const targetCheck = result.checks.find((c) => c.name === 'target_exists');
  assert.equal(targetCheck.pass, true);
  assert.match(targetCheck.reason, /INV-1042 exists/);
});

test('verify: fails verification when target invoice row does not exist [VER-02]', async (t) => {
  const { db, dir } = await fresh();
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  db.prepare(
    `INSERT INTO alerts (id, entity, field, rule_id, first_bad_seq, status, opened_at)
     VALUES ('A-MISSING', 'INV-9999', 'qty', 'INV-QTY-MATCH', 10, 'open', ?)`
  ).run(new Date().toISOString());
  createIncident(db, {
    alertId: 'A-MISSING',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
    policyVersion: 'v1',
  });

  const result = verifyIncident(db, 'INC-A-MISSING');
  assert.equal(result.outcome, 'failed');
  const targetCheck = result.checks.find((c) => c.name === 'target_exists');
  assert.equal(targetCheck.pass, false);
  assert.match(targetCheck.reason, /INV-9999 not found/);
});

test('execute: rejects unauthorized executor from EXECUTE_ALLOWLIST [EXE-01]', async (t) => {
  const { db, dir } = await fresh();
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  assert.throws(
    () => executePlan(db, {
      planId: 'plan-INC-A-1',
      executor: 'ROGUE-AGENT',
      idempotencyKey: 'idem-rogue',
    }),
    (err) => err.code === 'UNAUTHORIZED_EXECUTOR'
  );
});

test('execute: implicitlyApproved only applies to proposed plans, never rejected or superseded [EXE-01]', async (t) => {
  const { db, dir } = await fresh();
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  db.prepare('UPDATE alerts SET first_bad_seq = 28 WHERE id = ?').run('A-1');
  createIncident(db, { alertId: 'A-1', firstBadSeq: 28 });
  transitionIncident(db, 'INC-A-1', 'plan_proposed');
  transitionIncident(db, 'INC-A-1', 'require_approval');

  const { plan } = planIncident(db, 'INC-A-1');
  plan.approval_requirement = false;
  const ref = storePlan(db, { plan, proposer: 'AG-OPERATOR', at: new Date().toISOString() });

  rejectPlan(db, {
    planId: ref.planId,
    approver: 'AG-APPROVER',
    approverRole: 'approver',
    comment: 'no',
  });

  assert.throws(
    () => executePlan(db, {
      planId: ref.planId,
      executor: 'AG-EXECUTE',
      idempotencyKey: 'idem-rejected-implicit',
      planHash: ref.plan_hash,
    }),
    (err) => err.code === 'PLAN_NOT_APPROVED'
  );

  // Also check superseded
  const ref2 = storePlan(db, { plan: { ...plan, plan_id: undefined }, proposer: 'AG-OPERATOR', at: new Date().toISOString() });
  supersedePlan(db, ref2.planId);
  assert.throws(
    () => executePlan(db, {
      planId: ref2.planId,
      executor: 'AG-EXECUTE',
      idempotencyKey: 'idem-superseded-implicit',
      planHash: ref2.plan_hash,
    }),
    (err) => err.code === 'PLAN_NOT_APPROVED'
  );
});

test('execute: pending idempotency key throws IN_PROGRESS instead of JSON.parse(null) [EXE-03]', async (t) => {
  const { db, dir } = await fresh();
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  db.prepare('UPDATE alerts SET first_bad_seq = 28 WHERE id = ?').run('A-1');
  createIncident(db, { alertId: 'A-1', firstBadSeq: 28 });
  transitionIncident(db, 'INC-A-1', 'plan_proposed');
  transitionIncident(db, 'INC-A-1', 'require_approval');

  const { plan } = planIncident(db, 'INC-A-1');
  const ref = storePlan(db, { plan, proposer: 'AG-OPERATOR', at: new Date().toISOString() });
  approvePlan(db, {
    planId: ref.planId,
    plan_hash: ref.plan_hash,
    approver: 'AG-APPROVER',
    approverRole: 'approver',
  });

  db.prepare(
    `INSERT INTO idempotency_keys (key, plan_id, executor, state, result, at)
     VALUES ('idem-in-progress', ?, 'AG-EXECUTE', 'pending', NULL, ?)`
  ).run(ref.planId, new Date().toISOString());

  assert.throws(
    () => executePlan(db, {
      planId: ref.planId,
      executor: 'AG-EXECUTE',
      idempotencyKey: 'idem-in-progress',
      planHash: ref.plan_hash,
    }),
    (err) => err.code === 'IN_PROGRESS'
  );
});

test('execute: repair failure transitions incident to reconciling and clears pending key [EXE-08]', async (t) => {
  const { db, dir } = await fresh();
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  db.prepare('UPDATE alerts SET first_bad_seq = 28 WHERE id = ?').run('A-1');
  createIncident(db, { alertId: 'A-1', firstBadSeq: 28 });
  transitionIncident(db, 'INC-A-1', 'plan_proposed');
  transitionIncident(db, 'INC-A-1', 'require_approval');

  const { plan } = planIncident(db, 'INC-A-1');
  const ref = storePlan(db, { plan, proposer: 'AG-OPERATOR', at: new Date().toISOString() });
  approvePlan(db, {
    planId: ref.planId,
    plan_hash: ref.plan_hash,
    approver: 'AG-APPROVER',
    approverRole: 'approver',
  });

  // Point incident.alert_id to a nonexistent alert so repair() throws.
  db.pragma('foreign_keys = OFF');
  db.prepare('UPDATE incidents SET alert_id = ? WHERE id = ?').run('A-MISSING', 'INC-A-1');

  assert.throws(
    () => executePlan(db, {
      planId: ref.planId,
      executor: 'AG-EXECUTE',
      idempotencyKey: 'idem-fail-repair',
      planHash: ref.plan_hash,
    }),
    /unknown alert/
  );

  const inc = db.prepare('SELECT state FROM incidents WHERE id = ?').get('INC-A-1');
  assert.equal(inc.state, 'reconciling');
  const key = db.prepare('SELECT * FROM idempotency_keys WHERE key = ?').get('idem-fail-repair');
  assert.equal(key, undefined);
});

test('approvals: storePlan respects custom ttlMs [SAF-03]', async (t) => {
  const { db, dir } = await fresh();
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  createIncident(db, { alertId: 'A-1', firstBadSeq: 10 });
  const { plan } = planIncident(db, 'INC-A-1');
  const at = '2026-12-01T00:00:00.000Z';
  const ref = storePlan(db, { plan, proposer: 'AG-OPERATOR', at, ttlMs: 60_000 });
  assert.equal(ref.expiresAt, '2026-12-01T00:01:00.000Z');
});

test('approvals: resetIncidentApprovalIfNeeded records control event and revisePlan validates status & incident_id [SAF-03]', async (t) => {
  const { db, dir } = await fresh();
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  createIncident(db, { alertId: 'A-1', firstBadSeq: 10 });
  transitionIncident(db, 'INC-A-1', 'plan_proposed');
  transitionIncident(db, 'INC-A-1', 'require_approval');

  const { plan } = planIncident(db, 'INC-A-1');
  const ref = storePlan(db, { plan, proposer: 'AG-OPERATOR' });

  // Mismatched incident_id rejected
  assert.throws(
    () => revisePlan(db, {
      planId: ref.planId,
      proposer: 'AG-OPERATOR',
      revisedPlan: { ...plan, incident_id: 'INC-OTHER' },
    }),
    (err) => err.code === 'INCIDENT_MISMATCH'
  );

  // Revise while awaiting_approval transitions incident to planned and supersedes old plan
  const restorableActions = plan.actions.map((a) => (a.field === 'payable' ? { ...a, field: 'tax' } : a));
  const revisedRef = revisePlan(db, {
    planId: ref.planId,
    proposer: 'AG-OPERATOR',
    revisedPlan: { ...plan, risk: 'medium', actions: restorableActions },
  });
  assert.equal(getPlan(db, ref.planId).status, 'superseded');
  assert.equal(db.prepare('SELECT state FROM incidents WHERE id = ?').get('INC-A-1').state, 'planned');

  // Revising a superseded plan is rejected
  assert.throws(
    () => revisePlan(db, {
      planId: ref.planId,
      proposer: 'AG-OPERATOR',
      revisedPlan: { ...plan, risk: 'high', actions: restorableActions },
    }),
    (err) => err.code === 'PLAN_NOT_REVISABLE'
  );

  // Simulate left-behind approved incident for revisedRef
  db.prepare("UPDATE incidents SET state = 'approved' WHERE id = 'INC-A-1'").run();
  approvePlan(db, {
    planId: revisedRef.planId,
    plan_hash: revisedRef.plan_hash,
    approver: 'AG-APPROVER',
    approverRole: 'approver',
  });
  const resetEvent = db.prepare(
    "SELECT * FROM control_events WHERE event_type = 'incident_approval_reset' AND ref_id = 'INC-A-1'"
  ).get();
  assert.ok(resetEvent, 'incident_approval_reset control event recorded');
});

test('incidents: reopen suffix derives from SQLite across restarts [INC-01]', async (t) => {
  const { db, dir, dbPath } = await fresh();
  let db2;
  t.after(() => {
    try { db.close(); } catch { /* may already be closed */ }
    if (db2) try { db2.close(); } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true });
  });

  createIncident(db, { alertId: 'A-1', firstBadSeq: 10 });
  transitionIncident(db, 'INC-A-1', 'plan_proposed');
  transitionIncident(db, 'INC-A-1', 'start_reconciliation');
  transitionIncident(db, 'INC-A-1', 'resolve');
  const firstReopen = transitionIncident(db, 'INC-A-1', 'reopen');
  assert.equal(firstReopen.childIncident, 'INC-A-1-reopen-1');

  // Close and reopen DB to simulate process restart
  db.close();
  db2 = open(dbPath);

  const secondReopen = transitionIncident(db2, 'INC-A-1', 'reopen');
  assert.equal(secondReopen.childIncident, 'INC-A-1-reopen-2');
});

test('effects: markEffectResolved rejects transitions out of terminal states [EXE-06]', async (t) => {
  const { db, dir } = await fresh();
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  createIncident(db, { alertId: 'A-1', firstBadSeq: 10 });
  const eff = recordEffect(db, {
    incidentId: 'INC-A-1',
    type: 'payment',
    targetRef: 'PAY-999',
    class: 'irreversible',
    owner: 'AG-PAY',
    state: 'pending_human',
  });

  markEffectResolved(db, {
    effectId: eff.id,
    resolver: 'demo-operator',
    state: 'confirmed_irreversible',
  });

  assert.throws(
    () => markEffectResolved(db, {
      effectId: eff.id,
      resolver: 'demo-operator',
      state: 'compensated',
    }),
    (err) => err.code === 'EFFECT_ALREADY_RESOLVED'
  );
});

test('evidence: canonical skips undefined properties and ingestEvidence rejects invalid state [EVD-02]', async (t) => {
  const { db, dir } = await fresh();
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  const item = ingestEvidence(db, {
    source_system: 'erp',
    source_event_id: 'evt-undef',
    envelope: { a: 1, b: undefined, c: [1, undefined, 2] },
    state: 'observed',
  });
  const got = getEvidence(db, item.evidence_id);
  assert.deepEqual(got.envelope, { a: 1, c: [1, null, 2] });

  assert.throws(
    () => ingestEvidence(db, {
      source_system: 'erp',
      source_event_id: 'evt-bad-state',
      envelope: { a: 1 },
      state: 'bogus_state',
    }),
    (err) => err.code === 'INVALID_EVIDENCE_STATE'
  );
});
