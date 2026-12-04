import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed, FIXTURE_TOKENS } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/mcp.js';
import { CONSOLE_HEADERS } from '../src/console.js';
import { simulatePlan, proposePlan, compareRunsTool } from '../src/tools.js';
import { simulationContext } from '../src/engine/simulate.js';
import { claimItem, dispatchItem } from '../src/engine/dispatch.js';
import { appendControlEvent, verifyControlChain } from '../src/control.js';
import { evaluateWrite } from '../src/alerts.js';
import { write } from '../src/gateway.js';
import { blockActionClass, isBlocked } from '../src/engine/block.js';
import { storePlan } from '../src/engine/approvals.js';
import { transitionIncident } from '../src/engine/incidents.js';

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

async function post(url, message, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(message),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text.length > 0 ? JSON.parse(text) : null };
}

function call(id, name, args) {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } };
}

test('GET /proof/checkpoints uses config.dbPath and returns signed checkpoints [OBS-02]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s83-cp-'));
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_AUTH_MODE: 'open',
    LOG_LEVEL: 'error',
  });
  const db = open(config.dbPath, config);
  await seed(db);
  await runScenario(db, 'f1');
  const app = createApp({ db, config });
  const port = await listen(app);
  const prevKey = process.env.CHECKPOINT_KEY;
  process.env.CHECKPOINT_KEY = 'test-checkpoint-secret';
  t.after(async () => {
    if (prevKey === undefined) delete process.env.CHECKPOINT_KEY;
    else process.env.CHECKPOINT_KEY = prevKey;
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const res = await fetch(`http://127.0.0.1:${port}/proof/checkpoints`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.checkpoints));
  assert.ok(body.checkpoints.length >= 1);
  assert.equal(typeof body.headHash, 'string');
});

test('GET / and GET /proof include CONSOLE_HEADERS [SEC-08]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s83-headers-'));
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_AUTH_MODE: 'open',
    LOG_LEVEL: 'error',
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

  for (const path of ['/', '/proof']) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.equal(res.status, 200);
    for (const [k, v] of Object.entries(CONSOLE_HEADERS)) {
      assert.equal(res.headers.get(k), v, `${path} missing header ${k}`);
    }
  }
});

test('GET /api/* catches renderApi errors and returns JSON 500 [DSH-01]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s83-api500-'));
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_AUTH_MODE: 'open',
    LOG_LEVEL: 'error',
  });
  const db = open(config.dbPath, config);
  await seed(db);
  // Passing a broken db stub to force renderApi to throw
  const brokenDb = { prepare() { throw new Error('boom'); } };
  const app = createApp({ db: brokenDb, config });
  const port = await listen(app);
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const res = await fetch(`http://127.0.0.1:${port}/api/overview`);
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.ok(body.error);
});

test('simulate_plan works in open mode and via capability URL [SIM-01]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s83-sim-'));
  const openConfig = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_AUTH_MODE: 'open',
    LOG_LEVEL: 'error',
  });
  const db = open(openConfig.dbPath, openConfig);
  await seed(db);
  await runScenario(db, 'f1');
  const openApp = createApp({ db, config: openConfig });
  const openPort = await listen(openApp);

  const bearerConfig = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_WRITES: 'bearer',
    LOG_LEVEL: 'error',
  });
  const bearerApp = createApp({ db, config: bearerConfig });
  const bearerPort = await listen(bearerApp);
  const prevAllowPath = process.env.ALLOW_PATH_TOKEN;
  process.env.ALLOW_PATH_TOKEN = 'true';

  t.after(async () => {
    if (prevAllowPath === undefined) delete process.env.ALLOW_PATH_TOKEN;
    else process.env.ALLOW_PATH_TOKEN = prevAllowPath;
    await openApp.close();
    await bearerApp.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const args = {
    incident_id: 'INC-A-1',
    action: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 9999,
    source_doc: 'PO-1042',
  };

  // Open mode without bearer
  const openRes = await post(`http://127.0.0.1:${openPort}/mcp`, call('s1', 'simulate_plan', args));
  assert.equal(openRes.status, 200);
  assert.equal(openRes.json.result.isError, false);
  assert.ok(openRes.json.result._meta?.request_id);
  assert.deepEqual(openRes.json.result.warnings, ['open_hackathon_mode']);

  // Capability URL in bearer mode
  const capRes = await post(
    `http://127.0.0.1:${bearerPort}/mcp/${FIXTURE_TOKENS['AG-BILL']}`,
    call('s2', 'simulate_plan', args)
  );
  assert.equal(capRes.status, 200);
  assert.equal(capRes.json.result.isError, false);
});

test('JSON-RPC batch requests record request_log and attach _meta.request_id [OBS-01]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s83-batch-'));
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_AUTH_MODE: 'open',
    LOG_LEVEL: 'error',
  });
  const db = open(config.dbPath, config);
  await seed(db);
  await runScenario(db, 'f1');
  const app = createApp({ db, config });
  const port = await listen(app);
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const batch = [
    call('b1', 'list_agents', {}),
    call('b2', 'reconcile_world', {}),
  ];
  const res = await post(`http://127.0.0.1:${port}/mcp`, batch, {
    'x-request-id': 'batch-req-12345',
  });
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.json));
  for (const item of res.json) {
    assert.equal(item.result._meta?.request_id, 'batch-req-12345');
    assert.deepEqual(item.result.warnings, ['open_hackathon_mode']);
  }
  const reqRow = db.prepare('SELECT * FROM request_log WHERE request_id = ?').get('batch-req-12345');
  assert.ok(reqRow, 'request_log must record write tool in batch');
  assert.equal(reqRow.tool, 'reconcile_world');
});

test('simulatePlan validates incident_id exists and records ref_id in control_events [SIM-02]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s83-sim-inc-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const missing = simulationContext.run(FIXTURE_TOKENS['AG-BILL'], () =>
    simulatePlan(db, {
      incident_id: 'INC-DOES-NOT-EXIST',
      action: 'update_invoice',
      entity: 'INV-1042',
      field: 'qty',
      value: 40,
      source_doc: 'PO-1042',
    })
  );
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /No incident/);

  const okRes = simulationContext.run(FIXTURE_TOKENS['AG-BILL'], () =>
    simulatePlan(db, {
      incident_id: 'INC-A-1',
      action: 'update_invoice',
      entity: 'INV-1042',
      field: 'qty',
      value: 40,
      source_doc: 'PO-1042',
    })
  );
  assert.equal(okRes.isError, false);
  const evt = db
    .prepare("SELECT * FROM control_events WHERE event_type = 'simulate_plan' ORDER BY rowid DESC LIMIT 1")
    .get();
  assert.equal(evt.ref_id, 'INC-A-1');
});

test('compare_runs rejects malformed clean_run or faulted_run [LAB-01]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s83-cmp-'));
  const db = open(join(dir, 'world.db'));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const bad = compareRunsTool(db, {
    clean_run: { alerts: 'not-an-array', writes: [] },
    faulted_run: { alerts: [], writes: [] },
  });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /alerts and writes arrays/);
});

test('proposePlan replan from awaiting_approval resets to planned and auto-approves when allowed [PLN-05]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s83-replan-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Store a stale plan with basis_seq = 1 while incident INC-A-2 (<= 2 actions, no approval required) is in awaiting_approval
  storePlan(db, {
    plan: {
      incident_id: 'INC-A-2',
      target: 'INV-1042',
      basis_seq: 1,
      actions: [],
      approval_requirement: true,
    },
    proposer: 'system',
  });
  transitionIncident(db, 'INC-A-2', 'plan_proposed', { actor: 'system', actorRole: 'system' });
  transitionIncident(db, 'INC-A-2', 'require_approval', { actor: 'system', actorRole: 'system' });
  assert.equal(db.prepare('SELECT state FROM incidents WHERE id = ?').get('INC-A-2').state, 'awaiting_approval');

  const res = proposePlan(db, { incident_id: 'INC-A-2' });
  assert.equal(res.isError, false);
  const oldPlan = db.prepare("SELECT status FROM repair_plans WHERE incident_id = 'INC-A-2' ORDER BY rowid ASC LIMIT 1").get();
  assert.equal(oldPlan.status, 'superseded');
  const evt = db.prepare("SELECT event_type FROM control_events WHERE ref_id = 'INC-A-2' ORDER BY rowid DESC LIMIT 1").get();
  assert.equal(evt.event_type, res.structuredContent.approval_requirement ? 'incident_require_approval' : 'incident_allow');
  const inc = db.prepare('SELECT state FROM incidents WHERE id = ?').get('INC-A-2');
  assert.equal(inc.state, res.structuredContent.approval_requirement ? 'awaiting_approval' : 'approved');
});

test('dispatch: validates table and never overwrites dispatched item to blocked [DIS-01]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s83-dispatch-'));
  const db = open(join(dir, 'world.db'));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  assert.throws(
    () => claimItem(db, { table: 'invoices', id: 'INV-1042' }),
    (err) => err.code === 'INVALID_DISPATCH_TABLE'
  );
  await assert.rejects(
    () => dispatchItem(db, { table: 'invoices; DROP TABLE alerts;', id: '1', provider: { send: async () => ({}) } }),
    (err) => err.code === 'INVALID_DISPATCH_TABLE'
  );

  db.prepare(
    `INSERT INTO c_communications (id, incident_id, kind, target, body, status, kill_switch, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run('C-DISP', 'INC-A-1', 'email', 'ops@example.com', 'Done', 'dispatched', 'on', new Date().toISOString());

  const claim = claimItem(db, { table: 'c_communications', id: 'C-DISP' });
  assert.equal(claim.ok, false);
  assert.equal(claim.reason, 'already_claimed');
  assert.equal(
    db.prepare('SELECT status FROM c_communications WHERE id = ?').get('C-DISP').status,
    'dispatched'
  );
});

test('control: appendControlEvent normalizes undefined payload so verifyControlChain passes [CTL-01]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s83-ctl-'));
  const db = open(join(dir, 'world.db'));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  appendControlEvent(db, {
    event_type: 'test_event',
    actor: 'system',
    actor_role: 'system',
    payload: undefined,
  });
  const check = verifyControlChain(db);
  assert.equal(check.ok, true);
});

test('alerts: evaluateWrite preserves first_bad_seq when alert is already open [F5]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s83-f5-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const before = db.prepare("SELECT first_bad_seq FROM alerts WHERE id = 'A-1'").get();
  assert.ok(before);

  // Another bad write to the same field while A-1 is still open
  const w = write(db, {
    token: FIXTURE_TOKENS['AG-BILL'],
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 999,
    source_doc: 'PO-1042',
  });
  evaluateWrite(db, { seq: w.seq, entity: 'INV-1042', field: 'qty', agent_id: 'AG-BILL' });

  const after = db.prepare("SELECT first_bad_seq FROM alerts WHERE id = 'A-1'").get();
  assert.equal(after.first_bad_seq, before.first_bad_seq);
});

test('block: isBlocked matches entity-only blocks (field IS NULL) [POL-02]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s83-blk-'));
  const db = open(join(dir, 'world.db'));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  blockActionClass(db, {
    action_class: 'update_invoice',
    entity: 'INV-1042',
    field: null,
    mode: 'stop-new',
    reason: 'freeze entity',
    owner: 'admin',
  });

  const hit = isBlocked(db, { action_class: 'update_invoice', entity: 'INV-1042', field: 'qty' });
  assert.equal(hit.blocked, true);
  assert.equal(hit.block.mode, 'stop-new');

  const miss = isBlocked(db, { action_class: 'update_invoice', entity: 'INV-1017', field: 'qty' });
  assert.equal(miss.blocked, false);
});
