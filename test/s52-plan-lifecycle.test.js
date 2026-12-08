// ---------------------------------------------------------------------------
// Plan lifecycle through the MCP tool handlers (P3-10/P3-11, INC-02, EXE-01).
//
// propose_plan must advance the incident state machine, not just store a plan:
// open -> planned -> awaiting_approval. approve_plan then needs the incident in
// awaiting_approval, and execute_plan needs it approved. These handlers are the
// product surface the console points at ("run via MCP"), so they are tested
// end to end here.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed, FIXTURE_TOKENS } from '../src/seed.js';
import { write } from '../src/gateway.js';
import { evaluateWrite } from '../src/alerts.js';
import tools from '../src/tools.js';

const handler = (name) => tools.find((tool) => tool.name === name).handler;

test('plan lifecycle: propose -> approve -> execute resolves the incident [INC-02 EXE-01]', async (t) => {
  const config = loadConfig({ REWIND_ENV: 'test', LOG_LEVEL: 'error' });
  const db = open(':memory:', config);
  await seed(db);
  t.after(() => db.close());

  // Break qty and the downstream money fields, the same shape the demo scenario
  // leaves behind (seq 10-13). A-1 opens, INC-A-1 exists from alert-open.
  const bill = (field, value) => ({
    token: FIXTURE_TOKENS['AG-BILL'],
    tool: 'update_invoice',
    entity: 'INV-1042',
    field,
    value,
    source_doc: 'PO-1042',
  });
  write(db, bill('qty', 180), { evaluate: evaluateWrite });
  write(db, bill('net', 81000), { evaluate: evaluateWrite });
  write(db, bill('tax', 14580), { evaluate: evaluateWrite });
  write(db, bill('payable', 95580), { evaluate: evaluateWrite, internal: true });
  const state = () =>
    db.prepare("SELECT state FROM incidents WHERE id = 'INC-A-1'").get().state;
  assert.equal(state(), 'open');

  const proposed = handler('propose_plan')(db, { incident_id: 'INC-A-1' }, config);
  assert.equal(proposed.isError, false, proposed.content[0].text);
  const plan = proposed.structuredContent;
  assert.equal(plan.plan_id, 'plan-INC-A-1');
  assert.equal(state(), 'awaiting_approval', 'propose_plan advances open -> planned -> awaiting_approval');

  // Re-proposing while the plan is pending returns the same plan and does not
  // duplicate or regress the state.
  const again = handler('propose_plan')(db, { incident_id: 'INC-A-1' }, config);
  assert.equal(again.isError, false);
  assert.equal(again.structuredContent.plan_id, plan.plan_id);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM repair_plans WHERE incident_id = 'INC-A-1'").get().n,
    1
  );
  assert.equal(state(), 'awaiting_approval');

  const approved = handler('approve_plan')(db, {
    plan_id: plan.plan_id,
    approver: 'demo-approver',
    approver_role: 'approver',
    plan_hash: plan.plan_hash,
  });
  assert.equal(approved.isError, false, approved.content[0].text);
  assert.equal(state(), 'approved');

  const executed = handler('execute_plan')(db, {
    plan_id: plan.plan_id,
    executor: 'demo-operator',
    idempotency_key: 'idem-p52-1',
    plan_hash: plan.plan_hash,
  });
  assert.equal(executed.isError, false, executed.content[0].text);
  assert.equal(state(), 'resolved');

  const incident = db.prepare("SELECT * FROM incidents WHERE id = 'INC-A-1'").get();
  assert.equal(incident.repaired_field, 'qty');
  assert.ok(incident.receipt, 'a receipt was minted');
  assert.equal(db.prepare('SELECT qty FROM invoices WHERE id = ?').get('INV-1042').qty, 40);
  assert.equal(db.prepare("SELECT status FROM alerts WHERE id = 'A-1'").get().status, 'closed');
});

test('approvals: a failed approve transition writes nothing [SAF-03 EXE-01]', async (t) => {
  const config = loadConfig({ REWIND_ENV: 'test', LOG_LEVEL: 'error' });
  const db = open(':memory:', config);
  await seed(db);
  t.after(() => db.close());

  write(db, {
    token: FIXTURE_TOKENS['AG-BILL'],
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 180,
    source_doc: 'PO-1042',
  }, { evaluate: evaluateWrite });

  // Moving the incident to 'resolved' makes an approve transition illegal;
  // approving must then fail without leaving the plan marked approved.
  const { planIncident } = await import('../src/engine/plan.js');
  const { storePlan } = await import('../src/engine/approvals.js');
  const { plan } = planIncident(db, 'INC-A-1');
  storePlan(db, { plan, proposer: 'system' });
  db.prepare("UPDATE incidents SET state = 'resolved' WHERE id = 'INC-A-1'").run();

  const result = handler('approve_plan')(db, {
    plan_id: plan.plan_id,
    approver: 'demo-approver',
    approver_role: 'approver',
    plan_hash: plan.plan_hash,
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /illegal_transition/);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE plan_id = ?").get(plan.plan_id).n,
    0,
    'no approval row survives the failed transition'
  );
  assert.equal(
    db.prepare('SELECT status FROM repair_plans WHERE plan_id = ?').get(plan.plan_id).status,
    'proposed',
    'the plan is still proposed'
  );
});

test('propose_plan recovers an approved plan whose incident was left behind [INC-02]', async (t) => {
  const config = loadConfig({ REWIND_ENV: 'test', LOG_LEVEL: 'error' });
  const db = open(':memory:', config);
  await seed(db);
  t.after(() => db.close());

  write(db, {
    token: FIXTURE_TOKENS['AG-BILL'],
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 180,
    source_doc: 'PO-1042',
  }, { evaluate: evaluateWrite });

  // Simulate the pre-fix partial approval: plan approved, incident still open.
  const { planIncident } = await import('../src/engine/plan.js');
  const { storePlan } = await import('../src/engine/approvals.js');
  const { plan } = planIncident(db, 'INC-A-1');
  storePlan(db, { plan, proposer: 'system' });
  db.prepare("UPDATE repair_plans SET status = 'approved' WHERE plan_id = ?").run(plan.plan_id);
  db.prepare(
    "INSERT INTO approvals (id, plan_id, plan_hash, approver, approver_role, decision, at) VALUES ('APP-LEGACY', ?, ?, 'demo-approver', 'approver', 'approved', ?)"
  ).run(plan.plan_id, plan.plan_hash, new Date().toISOString());

  const proposed = handler('propose_plan')(db, { incident_id: 'INC-A-1' }, config);
  assert.equal(proposed.isError, false, proposed.content[0].text);
  assert.equal(
    db.prepare("SELECT state FROM incidents WHERE id = 'INC-A-1'").get().state,
    'approved',
    'the incident catches up to the recorded approval'
  );

  const executed = handler('execute_plan')(db, {
    plan_id: plan.plan_id,
    executor: 'demo-operator',
    idempotency_key: 'idem-p52-legacy',
    plan_hash: plan.plan_hash,
  });
  assert.equal(executed.isError, false, executed.content[0].text);
});

test('propose_plan re-plans a stored plan whose basis is behind the world [PLN-05]', async (t) => {
  const config = loadConfig({ REWIND_ENV: 'test', LOG_LEVEL: 'error' });
  const db = open(':memory:', config);
  await seed(db);
  t.after(() => db.close());

  write(db, {
    token: FIXTURE_TOKENS['AG-BILL'], tool: 'update_invoice', entity: 'INV-1042',
    field: 'qty', value: 180, source_doc: 'PO-1042',
  }, { evaluate: evaluateWrite });
  const first = handler('propose_plan')(db, { incident_id: 'INC-A-1' }, config);
  assert.equal(first.isError, false, first.content[0].text);

  // A later legitimate write to the target moves its entity version forward.
  write(db, {
    token: FIXTURE_TOKENS['AG-AUD'], tool: 'update_invoice', entity: 'INV-1042',
    field: 'note', value: 'later note', source_doc: 'PO-1042',
  }, { evaluate: evaluateWrite });

  const second = handler('propose_plan')(db, { incident_id: 'INC-A-1' }, config);
  assert.equal(second.isError, false, second.content[0].text);
  assert.equal(typeof second.structuredContent.plan_id, 'string');
  assert.notEqual(second.structuredContent.plan_id, first.structuredContent.plan_id);
  assert.ok(
    second.structuredContent.basis_seq > first.structuredContent.basis_seq,
    'the fresh plan is based on the newer entity version'
  );
  assert.equal(
    db.prepare('SELECT status FROM repair_plans WHERE plan_id = ?').get(first.structuredContent.plan_id).status,
    'superseded',
    'the stale plan is superseded, not left live'
  );
});

test('propose_plan after a rejection mints a new plan version [INC-02]', async (t) => {
  const config = loadConfig({ REWIND_ENV: 'test', LOG_LEVEL: 'error' });
  const db = open(':memory:', config);
  await seed(db);
  t.after(() => db.close());

  write(db, {
    token: FIXTURE_TOKENS['AG-BILL'],
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 180,
    source_doc: 'PO-1042',
  }, { evaluate: evaluateWrite });
  // Three downstream breaks make the plan a four-action, approval-required plan.
  write(db, {
    token: FIXTURE_TOKENS['AG-BILL'], tool: 'update_invoice', entity: 'INV-1042',
    field: 'net', value: 81000, source_doc: 'PO-1042',
  }, { evaluate: evaluateWrite });
  write(db, {
    token: FIXTURE_TOKENS['AG-BILL'], tool: 'update_invoice', entity: 'INV-1042',
    field: 'tax', value: 14580, source_doc: 'PO-1042',
  }, { evaluate: evaluateWrite });
  write(db, {
    token: FIXTURE_TOKENS['AG-BILL'], tool: 'update_invoice', entity: 'INV-1042',
    field: 'payable', value: 95580, source_doc: 'PO-1042',
  }, { evaluate: evaluateWrite, internal: true });

  const first = handler('propose_plan')(db, { incident_id: 'INC-A-1' }, config);
  assert.equal(first.isError, false, first.content[0].text);

  const rejected = handler('reject_plan')(db, {
    plan_id: first.structuredContent.plan_id,
    approver: 'demo-approver',
    approver_role: 'approver',
    comment: 'not this plan',
  });
  assert.equal(rejected.isError, false, rejected.content[0].text);
  assert.equal(
    db.prepare("SELECT state FROM incidents WHERE id = 'INC-A-1'").get().state,
    'planned'
  );

  const second = handler('propose_plan')(db, { incident_id: 'INC-A-1' }, config);
  assert.equal(second.isError, false, second.content[0].text);
  assert.notEqual(
    second.structuredContent.plan_id,
    first.structuredContent.plan_id,
    'a rejected plan does not block a fresh proposal'
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM repair_plans WHERE incident_id = 'INC-A-1'").get().n,
    2
  );
  assert.equal(
    db.prepare("SELECT state FROM incidents WHERE id = 'INC-A-1'").get().state,
    'awaiting_approval'
  );
});
