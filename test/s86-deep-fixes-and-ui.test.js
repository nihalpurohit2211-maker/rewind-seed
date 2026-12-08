import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/mcp.js';
import { resetWorld } from '../src/reset.js';
import { verifyControlChain } from '../src/control.js';
import { blockActionClass } from '../src/engine/block.js';
import { planIncident } from '../src/engine/plan.js';
import { storePlan, approvePlan } from '../src/engine/approvals.js';
import { executePlan } from '../src/engine/execute.js';
import { createIncident, transitionIncident } from '../src/engine/incidents.js';

function listen(app) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      app.server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      app.server.removeListener('error', onError);
      resolve(app.server.address().port);
    };
    app.server.once('error', onError);
    app.server.once('listening', onListening);
    app.server.listen(0, '127.0.0.1');
  });
}

async function setupOpenServer(t, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s86-'));
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_AUTH_MODE: 'open',
    ALLOW_RESET: 'true',
    LAB_FAULTS: 'on',
    LOG_LEVEL: 'error',
    ...extraEnv,
  });
  const db = open(config.dbPath, config);
  await seed(db);
  const app = createApp({ db, config });
  const port = await listen(app);
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { app, db, config, base: `http://127.0.0.1:${port}` };
}

async function mcpCall(base, name, args = {}, headers = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `${name}-${Math.random().toString(36).slice(2, 8)}`,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const json = await res.json();
  return {
    status: res.status,
    json,
    result: json?.result?.structuredContent ?? null,
    text: json?.result?.content?.[0]?.text ?? '',
  };
}

async function makeStoredPlan(base, incidentId) {
  const prop = await mcpCall(base, 'propose_plan', { incident_id: incidentId });
  assert.equal(prop.json.result.isError, false, prop.text);
  const planId = prop.result?.plan_id || prop.result?.planId;
  const planHash = prop.result?.plan_hash;
  assert.ok(planId);
  assert.ok(planHash);
  return { planId, planHash };
}

test('s86: compare_runs, revise_plan, escalate_incident preserve nested objects over HTTP /mcp [MCP-01]', async (t) => {
  const { db, base } = await setupOpenServer(t);
  await runScenario(db, 'f1');

  const cmp = await mcpCall(base, 'compare_runs', {
    clean_run: { alerts: [], writes: [{ seq: 10, entity: 'INV-1042' }] },
    faulted_run: { alerts: [{ id: 'A-1', rule_id: 'INV-TAX-BASE' }], writes: [{ seq: 11, entity: 'INV-1042' }] },
  });
  assert.equal(cmp.status, 200);
  assert.equal(cmp.json.result.isError, false);
  assert.ok(cmp.result && typeof cmp.result === 'object', 'compare_runs should return diff object');

  const incs = db.prepare('SELECT id FROM incidents ORDER BY id LIMIT 2').all();
  assert.equal(incs.length, 2);
  const inc = incs[0];
  const escInc = incs[1];

  const prop = await mcpCall(base, 'propose_plan', { incident_id: inc.id });
  assert.equal(prop.json.result.isError, false);
  const planId = prop.result?.plan_id || prop.result?.planId || prop.result?.plan?.plan_id;
  assert.ok(planId, `propose_plan should return plan_id: ${JSON.stringify(prop.result)}`);

  const storedRow = db.prepare('SELECT plan_json FROM repair_plans WHERE plan_id = ?').get(planId);
  const basePlan = JSON.parse(storedRow.plan_json);

  const rev = await mcpCall(base, 'revise_plan', {
    plan_id: planId,
    revised_plan: {
      ...basePlan,
      diagnosis: 'Revised diagnosis from MCP',
      risk: 'medium',
      actions: [
        {
          step: 1,
          action: 'restore',
          entity: 'INV-1042',
          field: 'qty',
          value: 10,
        },
      ],
    },
    proposer: 'demo-operator',
  });
  assert.equal(rev.json.result.isError, false, rev.text);
  const revRow = db.prepare('SELECT plan_json, plan_hash FROM repair_plans WHERE plan_id = ?').get(rev.result.planId);
  const revPlan = JSON.parse(revRow.plan_json);
  assert.equal(revPlan.diagnosis, 'Revised diagnosis from MCP');
  assert.equal(revPlan.actions.length, 1);

  transitionIncident(db, inc.id, 'require_approval', { actor: 'demo-operator', nextStep: 'approve' });
  const appRev = await mcpCall(base, 'approve_plan', {
    plan_id: rev.result.planId,
    plan_hash: revRow.plan_hash,
    approver: 'demo-approver',
    approver_role: 'approver',
  });
  assert.equal(appRev.json.result.isError, false, appRev.text);

  const execRev = await mcpCall(base, 'execute_plan', {
    plan_id: rev.result.planId,
    plan_hash: revRow.plan_hash,
    executor: 'AG-REPAIR',
    idempotency_key: 'idem-rev-exec-1',
  });
  assert.equal(execRev.json.result.isError, true, 'H-1: revised plan leaving INV-QTY-MATCH failing must fail verification');
  assert.match(execRev.text, /verification failed/i);

  await mcpCall(base, 'propose_plan', { incident_id: escInc.id });
  const esc = await mcpCall(base, 'escalate_incident', {
    incident_id: escInc.id,
    owner: 'oncall-finops',
    next_step: 'Verify bank settlement and re-issue payment',
    actor: 'demo-operator',
    package: {
      known: ['INV-1042 tax mismatch'],
      inferred: ['Upstream PO rate drift'],
      unknown: ['Bank settlement status'],
      next_authoritative_source: 'ERP ledger',
      remaining_strategies: ['human_review'],
      prior_strategies_failed: ['auto_recompute'],
      decision_needed: 'Approve manual settlement adjustment',
      options: [{ name: 'reissue', risk: 'low' }],
      recommended_option: 'reissue',
      writes_blocked: ['payment:PAY-1042'],
      tasks_may_continue: ['read_only_audit'],
    },
  });
  assert.equal(esc.json.result.isError, false, esc.text);
  assert.equal(esc.result.incident_id, escInc.id);
  assert.equal(esc.result.owner, 'oncall-finops');
});

test('s86: run_scenario f4 and c1 work over HTTP /mcp with Kill-Switch telemetry [SCN-01]', async (t) => {
  const { base } = await setupOpenServer(t);

  const f4 = await mcpCall(base, 'run_scenario', { id: 'f4' });
  assert.equal(f4.json.result.isError, false, f4.text);
  assert.equal(f4.result.id, 'f4');
  assert.ok(f4.result.writes > 10);

  const resetRes = await mcpCall(base, 'reset_demo_data', {});
  assert.equal(resetRes.json.result.isError, false, resetRes.text);

  const c1 = await mcpCall(base, 'run_scenario', { id: 'c1' });
  assert.equal(c1.json.result.isError, false, c1.text);
  assert.equal(c1.result.id, 'c1');
  assert.ok(c1.result.blocked >= 1, 'c1 should report blocked writes');
  assert.ok(c1.result.commerce, 'c1 should return commerce dispatch summary');
  assert.ok(c1.result.commerce.dispatched >= 1);
  assert.ok(c1.result.commerce.blocked >= 1);
});

test('s86: block_action_class validates expires_at and blocks execute_plan + simulate_plan [POL-01]', async (t) => {
  const { db, base } = await setupOpenServer(t);
  await runScenario(db, 'f1');

  assert.throws(
    () => blockActionClass(db, { action_class: 'recovery', mode: 'stop-new', expires_at: 'not-a-date', reason: 'test', owner: 'admin' }),
    (err) => err.code === 'INVALID_EXPIRES_AT'
  );
  assert.throws(
    () => blockActionClass(db, { action_class: 'recovery', mode: 'stop-new', expires_at: '2020-01-01T00:00:00Z', reason: 'test', owner: 'admin' }),
    (err) => err.code === 'EXPIRED_TIMESTAMP'
  );

  const incs = db.prepare('SELECT id FROM incidents ORDER BY id LIMIT 2').all();
  assert.equal(incs.length, 2);
  const inc = incs[0];
  const escInc = incs[1];

  // simulate_plan rejects <= 0 on positive numeric fields
  const negSim = await mcpCall(base, 'simulate_plan', {
    incident_id: inc.id,
    action: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: -50,
  }, { 'x-request-id': 'req-sim-neg-1' });
  assert.equal(negSim.json.result.isError, true);
  assert.match(negSim.text, /invalid_value/);

  // Block recovery on INV-1042
  blockActionClass(db, { action_class: 'recovery', entity: 'INV-1042', mode: 'stop-new', reason: 'freeze', owner: 'admin' });

  const { planId, planHash } = await makeStoredPlan(base, inc.id);
  approvePlan(db, { planId, plan_hash: planHash, approver: 'approver-1', approverRole: 'approver' });

  assert.throws(
    () => executePlan(db, { planId, planHash, executor: 'AG-REPAIR', idempotencyKey: 'idem-blk-1' }),
    (err) => err.code === 'BLOCKED_BY_POLICY'
  );

  // Block update_invoice and verify simulate_plan honors it
  blockActionClass(db, { action_class: 'update_invoice', entity: 'INV-1042', mode: 'stop-new', reason: 'freeze write', owner: 'admin' });
  const blkSim = await mcpCall(base, 'simulate_plan', {
    incident_id: inc.id,
    action: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 10,
  }, { 'x-request-id': 'req-sim-blk-1' });
  assert.equal(blkSim.json.result.isError, true);
  assert.match(blkSim.text, /blocked_by_policy/);
});

test('s86: executePlan enforces separation of duties, cross-plan idempotency conflict, and PLAN_ALREADY_EXECUTED [EXE-01]', async (t) => {
  const { db, base } = await setupOpenServer(t);
  await runScenario(db, 'f2');

  const incs = db.prepare('SELECT id FROM incidents ORDER BY id LIMIT 2').all();
  assert.equal(incs.length, 2);
  const p1 = await makeStoredPlan(base, incs[0].id);
  const p2 = await makeStoredPlan(base, incs[1].id);
  approvePlan(db, { planId: p1.planId, plan_hash: p1.planHash, approver: 'approver-1', approverRole: 'approver' });
  approvePlan(db, { planId: p2.planId, plan_hash: p2.planHash, approver: 'AG-REPAIR', approverRole: 'approver' });

  // Separation of duties
  assert.throws(
    () => executePlan(db, { planId: p2.planId, planHash: p2.planHash, executor: 'AG-REPAIR', idempotencyKey: 'idem-sod-1' }),
    (err) => err.code === 'SEPARATION_OF_DUTIES'
  );

  // Execute p1 with idem-shared-1
  const exec1 = await mcpCall(base, 'execute_plan', {
    plan_id: p1.planId,
    plan_hash: p1.planHash,
    executor: 'AG-REPAIR',
    idempotency_key: 'idem-shared-1',
  });
  assert.equal(exec1.json.result.isError, false, exec1.text);
  assert.equal(exec1.result.executor, 'AG-REPAIR');

  // Replay with same key and same plan_id works and never says "by undefined"
  const replay = await mcpCall(base, 'execute_plan', {
    plan_id: p1.planId,
    plan_hash: p1.planHash,
    executor: 'AG-REPAIR',
    idempotency_key: 'idem-shared-1',
  });
  assert.equal(replay.json.result.isError, false, replay.text);
  assert.ok(!replay.text.includes('by undefined'));

  // Cross-plan idempotency_key collision
  assert.throws(
    () => executePlan(db, { planId: p2.planId, planHash: p2.planHash, executor: 'AG-EXECUTE', idempotencyKey: 'idem-shared-1' }),
    (err) => err.code === 'IDEMPOTENCY_KEY_CONFLICT'
  );

  // Already-executed plan with a new idempotency key returns PLAN_ALREADY_EXECUTED
  assert.throws(
    () => executePlan(db, { planId: p1.planId, planHash: p1.planHash, executor: 'AG-REPAIR', idempotencyKey: 'idem-new-key-2' }),
    (err) => err.code === 'PLAN_ALREADY_EXECUTED'
  );
});

test('s86: planIncident handles PAY-* and Commerce C-* entities without crashing [PLN-01]', async (t) => {
  const { db } = await setupOpenServer(t);
  await runScenario(db, 'f1');

  // Create synthetic alerts/incidents for PAY-1042 and C-BLOCK to verify domain-safe planning
  db.prepare(
    `INSERT INTO alerts (id, rule_id, entity, field, first_bad_seq, opened_at, status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run('A-PAY-1', 'INV-ONE-PAYMENT', 'PAY-1042', 'amount', 28, '2026-12-05T00:00:00Z', 'open');
  const incPay = createIncident(db, { alertId: 'A-PAY-1', firstBadSeq: 28 });

  db.prepare(
    `INSERT INTO alerts (id, rule_id, entity, field, first_bad_seq, opened_at, status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run('A-COM-1', 'COM-POLICY', 'C-BLOCK', 'dispatch', 28, '2026-12-05T00:00:00Z', 'open');
  const incCom = createIncident(db, { alertId: 'A-COM-1', firstBadSeq: 28 });

  const planPay = planIncident(db, incPay.id);
  assert.equal(planPay.plan.strategy, 'escalate');
  assert.deepEqual(planPay.plan.actions, []);

  const planCom = planIncident(db, incCom.id);
  assert.equal(planCom.plan.strategy, 'contain');
  assert.deepEqual(planCom.plan.actions, []);
});

test('s86: /proof/checkpoints without CHECKPOINT_KEY returns 200, reset recreates control triggers, and UI/API telemetry are accurate [DSH-02]', async (t) => {
  const prevKey = process.env.CHECKPOINT_KEY;
  delete process.env.CHECKPOINT_KEY;
  t.after(() => {
    if (prevKey !== undefined) process.env.CHECKPOINT_KEY = prevKey;
  });

  const { db, base } = await setupOpenServer(t, { CHECKPOINT_KEY: '' });
  await runScenario(db, 'f1');

  const inc = db.prepare('SELECT id FROM incidents ORDER BY id LIMIT 1').get();
  // Record a simulate_plan via MCP to verify request_log tracking
  await mcpCall(base, 'simulate_plan', {
    incident_id: inc.id,
    action: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 10,
  }, { 'x-request-id': 'req-s86-sim-1' });

  const cpRes = await fetch(`${base}/proof/checkpoints`);
  assert.equal(cpRes.status, 200);
  const cpJson = await cpRes.json();
  assert.equal(cpJson.status, 'ok');
  assert.equal(cpJson.configured, false);

  const safetyRes = await fetch(`${base}/api/safety`);
  assert.equal(safetyRes.status, 200);
  const safety = await safetyRes.json();
  assert.ok(safety.data.control_chain.count > 0, 'control_chain.count should be > 0');

  const actRes = await fetch(`${base}/api/activity`);
  assert.equal(actRes.status, 200);
  const act = await actRes.json();
  assert.ok(act.data.request_log.length > 0, 'request_log should not be empty');
  assert.ok(act.data.request_log.some((r) => r.request_id === 'req-s86-sim-1'));

  // Landing page checks
  const homeRes = await fetch(`${base}/`);
  assert.equal(homeRes.status, 200);
  const homeHtml = await homeRes.text();
  assert.ok(!homeHtml.includes('href="/mcp"'), 'landing page must not link to GET /mcp');
  assert.ok(homeHtml.includes('stat-sub'), 'landing page must have stat-sub for chain details');

  // Console layout & deep chain checks
  const consoleRes = await fetch(`${base}/console`);
  const consoleHtml = await consoleRes.text();
  assert.ok(consoleHtml.includes('kpi-row'), 'console should use .kpi-row to prevent sparkline overlap');

  const blastRes = await fetch(`${base}/console/blast`);
  const blastHtml = await blastRes.text();
  assert.ok(blastHtml.includes('chain intact'), 'blast page should show chain intact');

  // Reset recreates control_events triggers
  await resetWorld(db, { allow: true });
  const triggers = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
    .all()
    .map((r) => r.name);
  assert.ok(triggers.includes('control_events_no_update'));
  assert.ok(triggers.includes('control_events_no_delete'));
  const vc = verifyControlChain(db);
  assert.equal(vc.ok, true);
  assert.equal(typeof vc.count, 'number');
});
