import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed, FIXTURE_TOKENS } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { write, MAX_SOURCE_DOC_LENGTH } from '../src/gateway.js';
import { tools } from '../src/tools.js';
import { approvePlan, revisePlan } from '../src/engine/approvals.js';
import { executePlan } from '../src/engine/execute.js';

function handler(name) {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`unknown tool ${name}`);
  return tool.handler;
}

async function setupWorld(t) {
  const config = loadConfig({
    REWIND_ENV: 'test',
    LOG_LEVEL: 'error',
    MCP_AUTH_MODE: 'open',
    MCP_WRITES: 'open',
  });
  const db = open(':memory:', config);
  await seed(db);
  t.after(() => db.close());
  return { db, config };
}

test('s98 [C-1]: approve_plan & execute_plan require plan_hash and reject forged approver', async (t) => {
  const { db, config } = await setupWorld(t);
  runScenario(db, 'f2');

  const prop = handler('propose_plan')(db, { incident_id: 'INC-A-1', proposer: 'demo-operator' }, config);
  assert.equal(prop.isError, false);
  const planId = prop.structuredContent.plan_id;
  const planHash = prop.structuredContent.plan_hash;

  // Missing plan_hash -> error
  const noHash = handler('approve_plan')(db, { plan_id: planId, approver: 'demo-approver' }, config);
  assert.equal(noHash.isError, true);
  assert.match(noHash.content[0].text, /plan_hash is required/i);

  // Forged approver -> error
  const fakeApprover = handler('approve_plan')(
    db,
    { plan_id: planId, plan_hash: planHash, approver: 'totally-fake' },
    config
  );
  assert.equal(fakeApprover.isError, true);

  // Mismatched hash -> error
  const badHash = handler('approve_plan')(
    db,
    { plan_id: planId, plan_hash: '0'.repeat(64), approver: 'demo-approver' },
    config
  );
  assert.equal(badHash.isError, true);

  // Valid approve
  const okApp = handler('approve_plan')(
    db,
    { plan_id: planId, plan_hash: planHash, approver: 'demo-approver' },
    config
  );
  assert.equal(okApp.isError, false);

  // execute_plan missing plan_hash -> error
  const execNoHash = handler('execute_plan')(
    db,
    { plan_id: planId, executor: 'AG-REPAIR', idempotency_key: 's98-c1-nohash' },
    config
  );
  assert.equal(execNoHash.isError, true);
  assert.match(execNoHash.content[0].text, /plan_hash is required/i);
});

test('s98 [C-2]: revisePlan rejects status/payable mutations, non-restorative actions, and non-numeric values', async (t) => {
  const { db, config } = await setupWorld(t);
  runScenario(db, 'f2');

  const prop = handler('propose_plan')(db, { incident_id: 'INC-A-1', proposer: 'demo-operator' }, config);
  const planId = prop.structuredContent.plan_id;
  const stored = JSON.parse(db.prepare('SELECT plan_json FROM repair_plans WHERE plan_id = ?').get(planId).plan_json);

  assert.throws(
    () =>
      revisePlan(db, {
        planId,
        proposer: 'demo-operator',
        revisedPlan: {
          ...stored,
          actions: [{ step: 1, action: 'restore', entity: 'INV-1042', field: 'status', value: 1 }],
        },
      }),
    /not restorable/i
  );

  assert.throws(
    () =>
      revisePlan(db, {
        planId,
        proposer: 'demo-operator',
        revisedPlan: {
          ...stored,
          actions: [{ step: 1, action: 'restore', entity: 'INV-1042', field: 'payable', value: 19116 }],
        },
      }),
    /not restorable/i
  );

  assert.throws(
    () =>
      revisePlan(db, {
        planId,
        proposer: 'demo-operator',
        revisedPlan: {
          ...stored,
          actions: [{ step: 1, action: 'restore', entity: 'INV-1042', field: 'qty', value: '1e3' }],
        },
      }),
    /finite number/i
  );
});

test('s98 [C-3 C-4 H-2 H-5]: gateway & agent_action reject phantom entity, status/payable, unknown tool, and oversized source_doc', async (t) => {
  const { db, config } = await setupWorld(t);

  // C-3: phantom entity
  assert.throws(
    () =>
      write(db, {
        token: FIXTURE_TOKENS['AG-PAY'],
        tool: 'pay_invoice',
        entity: 'PAY-9999',
        field: 'amount',
        value: 100,
        source_doc: 'INV-1042',
      }),
    /does not exist/i
  );

  // C-4: status & payable not writable on invoices
  const statusRes = handler('agent_action')(
    db,
    {
      agent_id: 'AG-BILL',
      tool: 'update_invoice',
      entity_id: 'INV-1042',
      field: 'status',
      value: 'paid',
      source_doc: 'PO-1042',
    },
    config
  );
  assert.equal(statusRes.isError, true);
  assert.match(statusRes.content[0].text, /not a writable column/i);

  const payableRes = handler('agent_action')(
    db,
    {
      agent_id: 'AG-BILL',
      tool: 'update_invoice',
      entity_id: 'INV-1042',
      field: 'payable',
      value: 100,
      source_doc: 'PO-1042',
    },
    config
  );
  assert.equal(payableRes.isError, true);
  assert.match(payableRes.content[0].text, /not a writable column/i);

  // H-2: unknown/invented tool rejected
  const customToolRes = handler('agent_action')(
    db,
    {
      agent_id: 'AG-BILL',
      tool: 'custom_write',
      entity_id: 'INV-1042',
      field: 'qty',
      value: 40,
      source_doc: 'PO-1042',
    },
    config
  );
  assert.equal(customToolRes.isError, true);
  assert.match(customToolRes.content[0].text, /unknown_tool|not an allowed tool/i);

  // H-5: source_doc length cap
  assert.throws(
    () =>
      write(db, {
        token: FIXTURE_TOKENS['AG-BILL'],
        tool: 'update_invoice',
        entity: 'INV-1042',
        field: 'qty',
        value: 40,
        source_doc: 'X'.repeat(MAX_SOURCE_DOC_LENGTH + 1),
      }),
    /exceeds maximum length/i
  );
});

test('s98 [H-1 H-4]: partially_verified fails and keeps alerts open; reconciling recovers to resolved on corrective execution', async (t) => {
  const { db, config } = await setupWorld(t);
  runScenario(db, 'f1');

  // Propose/approve/execute f1 while PAY-1042 is unresolved -> partially_verified must fail (H-1)
  const prop1 = handler('propose_plan')(db, { incident_id: 'INC-A-1', proposer: 'demo-operator' }, config);
  const p1 = prop1.structuredContent;
  approvePlan(db, { planId: p1.plan_id, plan_hash: p1.plan_hash, approver: 'demo-approver', approverRole: 'approver' });
  assert.throws(
    () => executePlan(db, { planId: p1.plan_id, planHash: p1.plan_hash, executor: 'AG-REPAIR', idempotencyKey: 's98-h1-fail' }),
    /verification failed/i
  );

  // Alerts remain open and incident is in reconciling
  const openAlerts = db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE status = 'open'").get().n;
  assert.ok(openAlerts > 0, 'alerts must remain open after failed verification');
  const incState = db.prepare("SELECT state FROM incidents WHERE id = 'INC-A-1'").get().state;
  assert.equal(incState, 'reconciling');

  // Resolve downstream PAY-1042 and run corrective plan -> reconciling -> resolved (H-4)
  handler('mark_effect_resolved')(
    db,
    { effect_id: 'PAY-1042', resolver: 'human-reviewer', state: 'compensated' },
    config
  );
  const prop2 = handler('propose_plan')(db, { incident_id: 'INC-A-1', proposer: 'demo-operator' }, config);
  const p2 = prop2.structuredContent;
  approvePlan(db, { planId: p2.plan_id, plan_hash: p2.plan_hash, approver: 'demo-approver', approverRole: 'approver' });
  const exec2 = executePlan(db, {
    planId: p2.plan_id,
    planHash: p2.plan_hash,
    executor: 'AG-REPAIR',
    idempotencyKey: 's98-h4-recover',
  });
  assert.equal(exec2.verification.outcome, 'verified');
  assert.equal(db.prepare("SELECT state FROM incidents WHERE id = 'INC-A-1'").get().state, 'resolved');
});
