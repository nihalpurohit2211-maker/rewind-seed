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
import {
  storePlan,
  getPlan,
  approvePlan,
  rejectPlan,
  revisePlan,
} from '../src/engine/approvals.js';
import tools from '../src/tools.js';

const handler = (name) => tools.find((tool) => tool.name === name).handler;

const TTL_MS = 24 * 60 * 60 * 1000;

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p403-'));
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

async function storedPlan(db) {
  const { plan, plan_hash } = planIncident(db, 'INC-A-1');
  return storePlan(db, { plan, proposer: 'AG-OPERATOR', at: new Date().toISOString() });
}

test('approvals: storePlan and getPlan round-trip', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const ref = await storedPlan(db);
  const plan = getPlan(db, ref.planId);
  assert.ok(plan);
  assert.equal(plan.plan_id, ref.planId);
  assert.equal(plan.plan_hash, ref.plan_hash);
  assert.equal(plan.status, 'proposed');
  assert.equal(plan.proposer, 'AG-OPERATOR');
  assert.ok(plan.expires_at);
});

test('approvals: approvePlan succeeds with distinct approver and fresh plan', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const ref = await storedPlan(db);
  const result = approvePlan(db, {
    planId: ref.planId,
    plan_hash: ref.plan_hash,
    approver: 'AG-APPROVER',
    approverRole: 'approver',
  });
  assert.equal(result.decision, 'approved');
  assert.equal(result.approver, 'AG-APPROVER');
  assert.equal(result.plan_hash, ref.plan_hash);

  const row = db.prepare('SELECT status FROM repair_plans WHERE plan_id = ?').get(ref.planId);
  assert.equal(row.status, 'approved');
  const incident = db.prepare('SELECT state FROM incidents WHERE id = ?').get('INC-A-1');
  assert.equal(incident.state, 'approved');

  const approval = db.prepare('SELECT * FROM approvals WHERE plan_id = ?').get(ref.planId);
  assert.ok(approval);
  assert.equal(approval.decision, 'approved');
  assert.equal(approval.control_event_id, approval.control_event_id);
});

test('approvals: approvePlan is recorded as a control event bound to plan_hash', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const ref = await storedPlan(db);
  approvePlan(db, { planId: ref.planId, plan_hash: ref.plan_hash, approver: 'AG-APPROVER', approverRole: 'approver' });
  const event = db.prepare(
    `SELECT * FROM control_events WHERE event_type = 'approve_plan' ORDER BY rowid DESC LIMIT 1`
  ).get();
  assert.ok(event, 'an approve_plan control event was recorded');
  assert.equal(event.actor, 'AG-APPROVER');
  assert.equal(JSON.parse(event.payload).plan_hash, ref.plan_hash);
  assert.equal(JSON.parse(event.payload).decision, 'approved');
});

test('approvals: approvePlan refuses the proposer as approver', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const ref = await storedPlan(db);
  assert.throws(
    () => approvePlan(db, { planId: ref.planId, plan_hash: ref.plan_hash, approver: 'AG-OPERATOR', approverRole: 'operator' }),
    /proposer/
  );
});

test('approvals: approvePlan refuses a hash mismatch', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const ref = await storedPlan(db);
  assert.throws(
    () => approvePlan(db, { planId: ref.planId, plan_hash: '0'.repeat(64), approver: 'AG-APPROVER', approverRole: 'approver' }),
    /hash does not match/
  );
});

test('approvals: approvePlan refuses a stale (expired) plan', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const oldAt = new Date(Date.now() - 2 * TTL_MS).toISOString();
  const ref = storePlan(db, { plan: (planIncident(db, 'INC-A-1')).plan, proposer: 'AG-OPERATOR', at: oldAt });
  assert.throws(
    () => approvePlan(db, { planId: ref.planId, plan_hash: ref.plan_hash, approver: 'AG-APPROVER', approverRole: 'approver' }),
    /stale/
  );
});

test('approvals: approvePlan refuses an unknown plan', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.throws(
    () => approvePlan(db, { planId: 'plan-NOPE', plan_hash: '0'.repeat(64), approver: 'AG-APPROVER', approverRole: 'approver' }),
    /unknown plan/
  );
});

test('approvals: rejectPlan succeeds and returns incident to planned', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const ref = await storedPlan(db);
  const result = rejectPlan(db, { planId: ref.planId, approver: 'AG-APPROVER', approverRole: 'approver', comment: 'not yet' });
  assert.equal(result.decision, 'rejected');
  assert.equal(result.approver, 'AG-APPROVER');
  const row = db.prepare('SELECT status FROM repair_plans WHERE plan_id = ?').get(ref.planId);
  assert.equal(row.status, 'rejected');
  const incident = db.prepare('SELECT state FROM incidents WHERE id = ?').get('INC-A-1');
  assert.equal(incident.state, 'planned');
  const approval = db.prepare('SELECT decision FROM approvals WHERE plan_id = ?').get(ref.planId);
  assert.equal(approval.decision, 'rejected');
});

test('approvals: rejectPlan refuses the proposer as approver', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const ref = await storedPlan(db);
  assert.throws(
    () => rejectPlan(db, { planId: ref.planId, approver: 'AG-OPERATOR', approverRole: 'operator' }),
    /proposer/
  );
});

test('approvals: revisePlan supersedes the old plan and stores a new one', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const ref = await storedPlan(db);
  const { plan: revised } = planIncident(db, 'INC-A-1');
  revised.risk = 'medium';
  revised.actions = revised.actions.map((a) => (a.field === 'payable' ? { ...a, field: 'tax' } : a));
  const result = revisePlan(db, { planId: ref.planId, proposer: 'AG-OPERATOR', revisedPlan: revised });
  assert.ok(result.planId);
  assert.ok(result.plan_hash);
  assert.notEqual(result.plan_hash, ref.plan_hash);
  const old = db.prepare('SELECT status FROM repair_plans WHERE plan_id = ?').get(ref.planId);
  assert.equal(old.status, 'superseded');
  const current = getPlan(db, result.planId);
  assert.equal(current.status, 'proposed');
  assert.equal(current.proposer, 'AG-OPERATOR');
});

test('approvals: approve_plan through MCP approves with a matching hash [SAF-03 EXE-01]', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const ref = await storedPlan(db);

  const result = handler('approve_plan')(db, {
    plan_id: ref.planId,
    approver: 'AG-REVIEWER',
    approver_role: 'approver',
    plan_hash: ref.plan_hash,
  });
  assert.equal(result.isError, false, result.content[0].text);
  assert.equal(result.structuredContent.decision, 'approved');
  assert.equal(result.structuredContent.approver, 'AG-REVIEWER');
  assert.equal(result.structuredContent.plan_hash, ref.plan_hash);

  assert.equal(
    db.prepare('SELECT status FROM repair_plans WHERE plan_id = ?').get(ref.planId).status,
    'approved'
  );
  assert.equal(
    db.prepare('SELECT state FROM incidents WHERE id = ?').get('INC-A-1').state,
    'approved'
  );
  const approval = db.prepare('SELECT * FROM approvals WHERE plan_id = ?').get(ref.planId);
  assert.ok(approval);
  assert.equal(approval.decision, 'approved');
  assert.equal(approval.plan_hash, ref.plan_hash);
});

test('approvals: approve_plan through MCP rejects a mismatched hash and changes nothing [SAF-03 EXE-01]', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const ref = await storedPlan(db);

  const planBefore = db.prepare('SELECT status FROM repair_plans WHERE plan_id = ?').get(ref.planId);
  const incidentBefore = db.prepare('SELECT state FROM incidents WHERE id = ?').get('INC-A-1');
  const approvalsBefore = db.prepare('SELECT COUNT(*) AS n FROM approvals WHERE plan_id = ?').get(ref.planId).n;
  const controlBefore = db.prepare("SELECT COUNT(*) AS n FROM control_events WHERE event_type = 'approve_plan'").get().n;

  const result = handler('approve_plan')(db, {
    plan_id: ref.planId,
    approver: 'AG-REVIEWER',
    approver_role: 'approver',
    plan_hash: '0'.repeat(64),
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /hash does not match/);

  // Everything unchanged by the rejected approval.
  assert.equal(
    db.prepare('SELECT status FROM repair_plans WHERE plan_id = ?').get(ref.planId).status,
    planBefore.status
  );
  assert.equal(
    db.prepare('SELECT state FROM incidents WHERE id = ?').get('INC-A-1').state,
    incidentBefore.state
  );
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM approvals WHERE plan_id = ?').get(ref.planId).n,
    approvalsBefore
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM control_events WHERE event_type = 'approve_plan'").get().n,
    controlBefore
  );
});
