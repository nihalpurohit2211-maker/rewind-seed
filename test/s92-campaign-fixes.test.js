import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed, FIXTURE_TOKENS } from '../src/seed.js';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/mcp.js';
import { systemHealth } from '../src/health.js';
import { write } from '../src/gateway.js';
import { runScenario } from '../src/agents.js';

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

async function setupServer(t, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s92-'));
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

test('s92: reconcile_world succeeds in MCP_AUTH_MODE=bearer with admin/operator token [SEC-01]', async (t) => {
  const adminToken = 'test-admin-token-0123456789';
  const { db, base } = await setupServer(t, {
    MCP_AUTH_MODE: 'bearer',
    ADMIN_TOKEN: adminToken,
  });

  const unauth = await mcpCall(base, 'reconcile_world', {});
  assert.equal(unauth.status, 401);

  const authHeaders = { authorization: `Bearer ${adminToken}` };
  const res = await mcpCall(base, 'reconcile_world', {}, authHeaders);
  assert.equal(res.status, 200);
  assert.equal(res.json.result.isError, false, res.text);
  const scans = db.prepare('SELECT COUNT(*) AS n FROM scan_runs').get().n;
  assert.ok(scans >= 1, 'reconcile_world should record a scan_run');
});

test('s92: revise_plan blocks approval_requirement SoD bypass, rejects executed plan, and revise->approve succeeds [EXE-01]', async (t) => {
  const { db, base } = await setupServer(t);
  await runScenario(db, 'f1');

  const inc = db.prepare("SELECT id FROM incidents WHERE id = 'INC-A-1'").get();
  assert.ok(inc);

  const prop = await mcpCall(base, 'propose_plan', { incident_id: inc.id });
  assert.equal(prop.json.result.isError, false, prop.text);
  const planId = prop.result.planId || prop.result.plan_id;
  const stored = JSON.parse(db.prepare('SELECT plan_json FROM repair_plans WHERE plan_id = ?').get(planId).plan_json);

  const rev = await mcpCall(base, 'revise_plan', {
    plan_id: planId,
    revised_plan: {
      ...stored,
      approval_requirement: false,
      diagnosis: 'Revised diagnosis',
      actions: stored.actions.filter((a) => a.field !== 'payable'),
    },
    proposer: 'operator-1',
  });
  assert.equal(rev.json.result.isError, false, rev.text);
  const revPlanId = rev.result.planId;
  const revRow = db.prepare('SELECT plan_json, plan_hash FROM repair_plans WHERE plan_id = ?').get(revPlanId);
  const revStored = JSON.parse(revRow.plan_json);
  assert.equal(revStored.approval_requirement, true, 'SoD bypass approval_requirement=false must be overridden to true');

  const app = await mcpCall(base, 'approve_plan', {
    plan_id: revPlanId,
    plan_hash: revRow.plan_hash,
    approver: 'demo-approver',
    approver_role: 'approver',
  });
  assert.equal(app.json.result.isError, false, app.text);

  // Execute the original proposed plan (which includes full restorative replay) on a fresh incident
  // and verify revising an executed plan is rejected.
  await mcpCall(base, 'reset_demo_data', {});
  await mcpCall(base, 'run_scenario', { id: 'f1' });
  const propExec = await mcpCall(base, 'propose_plan', { incident_id: 'INC-A-1' });
  const execPlanId = propExec.result.planId || propExec.result.plan_id;
  const execPlanHash =
    propExec.result.plan_hash ??
    db.prepare('SELECT plan_hash FROM repair_plans WHERE plan_id = ?').get(execPlanId).plan_hash;
  const execStored = JSON.parse(db.prepare('SELECT plan_json FROM repair_plans WHERE plan_id = ?').get(execPlanId).plan_json);
  const appExec = await mcpCall(base, 'approve_plan', {
    plan_id: execPlanId,
    plan_hash: execPlanHash,
    approver: 'demo-approver',
    approver_role: 'approver',
  });
  assert.equal(appExec.json.result.isError, false, appExec.text);
  const resolvePay = await mcpCall(base, 'mark_effect_resolved', {
    effect_id: 'PAY-1042',
    resolver: 'human-operator',
    state: 'compensated',
  });
  assert.equal(resolvePay.json.result.isError, false, resolvePay.text);
  assert.equal(appExec.json.result.isError, false, appExec.text);

  const exec = await mcpCall(base, 'execute_plan', {
    plan_id: execPlanId,
    plan_hash: execPlanHash,
    executor: 'AG-REPAIR',
    idempotency_key: 'idem-s92-rev-exec',
  });
  assert.equal(exec.json.result.isError, false, exec.text);

  const revAfterExec = await mcpCall(base, 'revise_plan', {
    plan_id: execPlanId,
    revised_plan: {
      ...execStored,
      diagnosis: 'Should fail',
      actions: [{ step: 1, action: 'restore', entity: 'INV-1042', field: 'discount', value: 1800 }],
    },
    proposer: 'operator-2',
  });
  assert.equal(revAfterExec.json.result.isError, true, 'revising an executed plan must be rejected');
});

test('s92: execute_plan rejects empty actions, cleans up idempotency_keys on STALE_PLAN, and resolves INC-A-2 [EXE-01]', async (t) => {
  const { db, config, base } = await setupServer(t);
  await runScenario(db, 'f2');

  const propEmpty = await mcpCall(base, 'propose_plan', { incident_id: 'INC-A-1' });
  const emptyBaseId = propEmpty.result.planId || propEmpty.result.plan_id;
  const emptyBase = JSON.parse(db.prepare('SELECT plan_json FROM repair_plans WHERE plan_id = ?').get(emptyBaseId).plan_json);
  const revEmpty = await mcpCall(base, 'revise_plan', {
    plan_id: emptyBaseId,
    revised_plan: { ...emptyBase, actions: [] },
    proposer: 'operator-empty',
  });
  assert.equal(revEmpty.json.result.isError, false, revEmpty.text);
  const emptyPlanId = revEmpty.result.planId;
  const emptyPlanHash = db.prepare('SELECT plan_hash FROM repair_plans WHERE plan_id = ?').get(emptyPlanId).plan_hash;
  const appEmpty = await mcpCall(base, 'approve_plan', {
    plan_id: emptyPlanId,
    plan_hash: emptyPlanHash,
    approver: 'demo-approver',
    approver_role: 'approver',
  });
  assert.equal(appEmpty.json.result.isError, false, appEmpty.text);
  const execEmpty = await mcpCall(base, 'execute_plan', {
    plan_id: emptyPlanId,
    plan_hash: emptyPlanHash,
    executor: 'AG-REPAIR',
    idempotency_key: 'idem-s92-empty',
  });
  assert.equal(execEmpty.json.result.isError, true, 'empty actions must be rejected');

  // Stale plan cleanup of idempotency_keys
  await mcpCall(base, 'reset_demo_data', {});
  await mcpCall(base, 'run_scenario', { id: 'f2' });
  const propStale = await mcpCall(base, 'propose_plan', { incident_id: 'INC-A-1' });
  const stalePlanId = propStale.result.planId || propStale.result.plan_id;
  const stalePlanHash =
    propStale.result.plan_hash ??
    db.prepare('SELECT plan_hash FROM repair_plans WHERE plan_id = ?').get(stalePlanId).plan_hash;
  const appStale = await mcpCall(base, 'approve_plan', {
    plan_id: stalePlanId,
    plan_hash: stalePlanHash,
    approver: 'demo-approver',
    approver_role: 'approver',
  });
  assert.equal(appStale.json.result.isError, false, appStale.text);
  write(
    db,
    {
      token: FIXTURE_TOKENS['AG-BILL'],
      tool: 'update_invoice',
      entity: 'INV-1042',
      field: 'qty',
      value: 199,
    },
    { secret: config.tokenSecret }
  );
  const staleKey = 'idem-s92-stale-key';
  const execStale = await mcpCall(base, 'execute_plan', {
    plan_id: stalePlanId,
    plan_hash: stalePlanHash,
    executor: 'AG-REPAIR',
    idempotency_key: staleKey,
  });
  assert.equal(execStale.json.result.isError, true);
  const keyRow = db.prepare('SELECT * FROM idempotency_keys WHERE key = ?').get(staleKey);
  assert.equal(keyRow, undefined, 'STALE_PLAN must clean up idempotency_keys');

  // Fresh f2 execution resolves sibling INC-A-2
  await mcpCall(base, 'reset_demo_data', {});
  await mcpCall(base, 'run_scenario', { id: 'f2' });
  const propOk = await mcpCall(base, 'propose_plan', { incident_id: 'INC-A-1' });
  const okPlanId = propOk.result.planId || propOk.result.plan_id;
  const okPlanHash = propOk.result.plan_hash;
  const appOk = await mcpCall(base, 'approve_plan', {
    plan_id: okPlanId,
    plan_hash: okPlanHash,
    approver: 'demo-approver',
    approver_role: 'approver',
  });
  assert.equal(appOk.json.result.isError, false, appOk.text);
  const execOk = await mcpCall(base, 'execute_plan', {
    plan_id: okPlanId,
    plan_hash: okPlanHash,
    executor: 'AG-REPAIR',
    idempotency_key: 'idem-s92-resolve-sibling',
  });
  assert.equal(execOk.json.result.isError, false, execOk.text);
  const incA2 = db.prepare("SELECT state FROM incidents WHERE id = 'INC-A-2'").get();
  assert.equal(incA2.state, 'resolved', 'sibling INC-A-2 must be resolved after f1 repair');
});

test('s92: systemHealth deep=true reports degraded on failing rules and broken evidence on control_events tamper [HLT-02]', async (t) => {
  const { db, config, base } = await setupServer(t);
  await runScenario(db, 'f2');
  await mcpCall(base, 'reconcile_world', {});

  const degraded = systemHealth(db, config, { deep: true });
  assert.equal(degraded.business, 'failing', 'business must be failing when rules fail');
  assert.equal(degraded.evidence, 'verified');

  // Tamper control_events hash directly
  db.exec('DROP TRIGGER IF EXISTS control_events_no_update');
  db.prepare("UPDATE control_events SET hash = '0000000000000000000000000000000000000000000000000000000000000000' WHERE rowid = 1").run();

  const tampered = systemHealth(db, config, { deep: true });
  assert.equal(tampered.evidence, 'broken', 'control_events tamper must set evidence=broken');
  assert.equal(tampered.control.intact, false);
});

test('s92: /console telemetry and /api/* endpoints for f1, f2, and malformed incident id [DSH-02]', async (t) => {
  const { db, base } = await setupServer(t);

  // f1 + rollback_agent -> 76,464 and Surgically Repaired
  await runScenario(db, 'f1');
  const rb = await mcpCall(base, 'rollback_agent', { alert_id: 'A-1' });
  assert.equal(rb.json.result.isError, false, rb.text);
  const c1 = await (await fetch(`${base}/console`)).text();
  assert.ok(c1.includes('76,464'), 'console should display 76,464 after f1 rollback_agent');
  assert.ok(c1.includes('Surgically Repaired'), 'console should display Surgically Repaired after rollback_agent');

  // f1 + execute_plan -> 76,464
  await runScenario(db, 'f1');
  const prop = await mcpCall(base, 'propose_plan', { incident_id: 'INC-A-1' });
  const pid = prop.result.planId || prop.result.plan_id;
  await mcpCall(base, 'approve_plan', { plan_id: pid, approver: 'app-1', approver_role: 'approver' });
  await mcpCall(base, 'execute_plan', { plan_id: pid, executor: 'AG-REPAIR', idempotency_key: 'idem-s92-con' });
  const c2 = await (await fetch(`${base}/console`)).text();
  assert.ok(c2.includes('76,464'), 'console should display 76,464 after f1 execute_plan');

  // f2 -> Exposure Delta
  await runScenario(db, 'f2');
  const c3 = await (await fetch(`${base}/console`)).text();
  assert.ok(c3.includes('Exposure Delta'), 'console should display Exposure Delta on f2');

  // /api/* routes
  for (const path of ['/api/blast', '/api/agents', '/api/ledger', '/api/integrations']) {
    const r = await fetch(`${base}${path}`);
    assert.equal(r.status, 200, `${path} should return 200`);
  }
  const badInc = await fetch(`${base}/api/incidents/%ZZ`);
  assert.equal(badInc.status, 400, '/api/incidents/%ZZ should return 400');
});

test('s92: /proof detects control_events tampering and ledger tampering outside receipt window [PROOF-01]', async (t) => {
  const { db, config, base } = await setupServer(t);
  await runScenario(db, 'f2');
  await mcpCall(base, 'rollback_agent', { alert_id: 'A-1' });

  // Append a write outside the minted receipt window (seq 1..32), then tamper it
  const extra = write(
    db,
    {
      token: FIXTURE_TOKENS['AG-AUD'],
      tool: 'note',
      entity: 'INV-1042',
      field: 'note',
      value: 'post-receipt audit note',
    },
    { secret: config.tokenSecret }
  );

  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.prepare('UPDATE ledger SET new = ? WHERE seq = ?').run('tampered-outside-window', extra.seq);

  db.exec('DROP TRIGGER IF EXISTS control_events_no_update');
  db.prepare("UPDATE control_events SET hash = 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' WHERE rowid = 1").run();

  const res = await fetch(`${base}/proof`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes(`BROKEN at seq ${extra.seq}`), '/proof should report ledger tampering outside receipt window');
  assert.ok(html.includes('BROKEN at seq 1'), '/proof should report control_events tampering');
});

test('s92: compare_runs [null], approve_plan invalid at, and quarantine_agent(AG-CONTROL) [MCP-01]', async (t) => {
  const { db, base } = await setupServer(t);

  const cmp = await mcpCall(base, 'compare_runs', {
    clean_run: { alerts: [null], writes: [] },
    faulted_run: { alerts: [], writes: [] },
  });
  assert.equal(cmp.json.result.isError, true, 'compare_runs must reject [null] with isError: true');

  await runScenario(db, 'f2');
  const prop = await mcpCall(base, 'propose_plan', { incident_id: 'INC-A-1' });
  const pid = prop.result.planId || prop.result.plan_id;
  const badDate = await mcpCall(base, 'approve_plan', {
    plan_id: pid,
    approver: 'app-date',
    approver_role: 'approver',
    at: 'not-a-date',
  });
  assert.equal(badDate.json.result.isError, true, 'approve_plan must reject invalid at timestamp');

  const qCtrl = await mcpCall(base, 'quarantine_agent', { agent_id: 'AG-CONTROL' });
  assert.equal(qCtrl.json.result.isError, true, 'quarantine_agent(AG-CONTROL) must be refused');
});
