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
  write(db, bill('payable', 95580), { evaluate: evaluateWrite });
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
