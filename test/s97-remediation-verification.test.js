import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed, FIXTURE_TOKENS } from '../src/seed.js';
import { createApp } from '../src/mcp.js';
import { write, REJECTION_REASONS } from '../src/gateway.js';
import { evaluateWrite, reconcileWorld } from '../src/alerts.js';
import { tools } from '../src/tools.js';

function handler(name) {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`unknown tool ${name}`);
  return tool.handler;
}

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

async function freshServer(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s97-'));
  const dbPath = join(dir, 'world.db');
  const config = loadConfig({
    REWIND_ENV: 'test',
    LOG_LEVEL: 'error',
    DB_PATH: dbPath,
    ARCHIVE_DIR: join(dir, 'archive'),
    ADMIN_TOKEN: 's97-admin-token-0123456789abcdef',
    TOKEN_SECRET: 's97-token-secret-0123456789abcdef',
    ALLOW_RESET: 'true',
    MCP_AUTH_MODE: 'open',
    MCP_WRITES: 'open',
    REWIND_PROFILE: 'demo',
    ...overrides,
  });
  const db = open(dbPath, config);
  await seed(db);
  const app = createApp({ db, config });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await app.close();
    try {
      db.close();
    } catch {
      // already closed
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  return { dir, db, config, app, base };
}

async function getCsrf(base) {
  const res = await fetch(`${base}/console`);
  assert.equal(res.status, 200);
  const html = await res.text();
  const cookieMatch = (res.headers.get('set-cookie') || '').match(/rewind_csrf=([^;]+)/);
  const inputMatch = html.match(/name="_csrf"\s+value="([^"]+)"/);
  assert.ok(cookieMatch && inputMatch, 'GET /console must issue rewind_csrf cookie and _csrf input');
  return {
    cookie: `rewind_csrf=${cookieMatch[1]}`,
    token: inputMatch[1],
    field: `_csrf=${encodeURIComponent(inputMatch[1])}`,
  };
}

test('s97 [H1]: /health and /health?deep=1 report ok:false / 503 with Cache-Control: no-store when rules fail or alerts open', async (t) => {
  const { db, config, base } = await freshServer(t);

  const runRes = await handler('run_scenario')(db, { id: 'f1' }, config);
  assert.notEqual(runRes.isError, true);

  const shallow = await fetch(`${base}/health`);
  assert.equal(shallow.status, 200);
  assert.equal(shallow.headers.get('cache-control'), 'no-store');
  const shallowJson = await shallow.json();
  assert.equal(shallowJson.ok, false);
  assert.equal(shallowJson.status, 'degraded');

  const deep = await fetch(`${base}/health?deep=1`);
  assert.equal(deep.status, 503);
  assert.equal(deep.headers.get('cache-control'), 'no-store');
  const deepJson = await deep.json();
  assert.equal(deepJson.ok, false);
  assert.ok(deepJson.rules.failing > 0);
  assert.ok(deepJson.alerts.open > 0);
});

test('s97 [H2 H5]: f1 repair lowers INV-1042.payable to 19116, preserves PAY-1042, raises INV-PAID-VS-PAYABLE, and clears on mark_effect_resolved', async (t) => {
  const { db, config, base } = await freshServer(t);

  const runRes = await handler('run_scenario')(db, { id: 'f1' }, config);
  assert.notEqual(runRes.isError, true);
  assert.ok(Array.isArray(runRes.structuredContent.effects));
  assert.ok(runRes.structuredContent.effects.some((e) => e.target_ref === 'PAY-1042'));

  const incRes = handler('get_incident')(db, { incident_id: 'INC-A-1' }, config);
  assert.notEqual(incRes.isError, true);
  assert.ok(Array.isArray(incRes.structuredContent.effects));

  const impRes = handler('analyze_impact')(db, { incident_id: 'INC-A-1' }, config);
  assert.notEqual(impRes.isError, true);
  assert.ok(Array.isArray(impRes.structuredContent.effects));

  const rb = handler('rollback_agent')(db, { alert_id: 'A-1' }, config);
  assert.notEqual(rb.isError, true);

  const inv = db.prepare("SELECT payable FROM invoices WHERE id = 'INV-1042'").get();
  const pay = db.prepare("SELECT amount FROM payments WHERE id = 'PAY-1042'").get();
  assert.equal(inv.payable, 19116);
  assert.equal(pay.amount, 95580);

  const recBefore = reconcileWorld(db, { actor: 'AG-CONTROL' });
  assert.equal(recBefore.rules_failing, 1);
  const overpayAlert = db
    .prepare("SELECT * FROM alerts WHERE rule_id = 'INV-PAID-VS-PAYABLE' AND entity = 'INV-1042' AND status = 'open'")
    .get();
  assert.ok(overpayAlert, 'INV-PAID-VS-PAYABLE alert should be open');

  const resolve1 = handler('mark_effect_resolved')(
    db,
    { effect_id: 'PAY-1042', resolver: 'human-reviewer', state: 'compensated' },
    config
  );
  assert.notEqual(resolve1.isError, true);

  // Idempotent on same-state repeat.
  const resolve2 = handler('mark_effect_resolved')(
    db,
    { effect_id: 'PAY-1042', resolver: 'human-reviewer', state: 'compensated' },
    config
  );
  assert.notEqual(resolve2.isError, true);

  const recAfter = reconcileWorld(db, { actor: 'AG-CONTROL' });
  assert.equal(recAfter.rules_failing, 0);

  const deepAfter = await fetch(`${base}/health?deep=1`);
  assert.equal(deepAfter.status, 200);
  const deepJson = await deepAfter.json();
  assert.equal(deepJson.ok, true);
});

test('s97 [H3]: POST /console/actions/* enforces CSRF, Sec-Fetch-Site, Content-Type, and required fields', async (t) => {
  const { base } = await freshServer(t);
  const csrf = await getCsrf(base);

  const missingCsrf = await fetch(`${base}/console/actions/run-scenario`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrf.cookie },
    body: 'id=f1',
    redirect: 'manual',
  });
  assert.equal(missingCsrf.status, 403);

  const mismatchedCsrf = await fetch(`${base}/console/actions/run-scenario`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrf.cookie },
    body: 'id=f1&_csrf=wrong-token',
    redirect: 'manual',
  });
  assert.equal(mismatchedCsrf.status, 403);

  const crossSite = await fetch(`${base}/console/actions/run-scenario`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: csrf.cookie,
      'sec-fetch-site': 'cross-site',
    },
    body: `id=f1&${csrf.field}`,
    redirect: 'manual',
  });
  assert.equal(crossSite.status, 403);

  const wrongContentType = await fetch(`${base}/console/actions/run-scenario`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: csrf.cookie },
    body: JSON.stringify({ id: 'f1', _csrf: csrf.token }),
    redirect: 'manual',
  });
  assert.equal(wrongContentType.status, 415);

  const missingId = await fetch(`${base}/console/actions/run-scenario`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrf.cookie },
    body: csrf.field,
    redirect: 'manual',
  });
  assert.equal(missingId.status, 400);
});

test('s97 [H4 M1 M2 M3 M4]: gateway and tool input validation guards', async (t) => {
  const { db, config } = await freshServer(t);

  // H4: unknown forged tool rejected with bad_input
  assert.throws(
    () =>
      write(
        db,
        {
          token: FIXTURE_TOKENS['AG-BILL'],
          tool: 'fake_forged_tool',
          entity: 'INV-1042',
          field: 'qty',
          value: 40,
        },
        { evaluate: evaluateWrite }
      ),
    (err) => err.reason === REJECTION_REASONS.BAD_INPUT
  );

  // M1: agent_action requires agent_id
  const missingAgent = handler('agent_action')(
    db,
    { tool: 'update_invoice', entity: 'INV-1042', field: 'tax', value: 100 },
    config
  );
  assert.equal(missingAgent.isError, true);

  // M2: phantom INV-99999 rejected
  const phantomInv = handler('agent_action')(
    db,
    { agent_id: 'AG-BILL', tool: 'update_invoice', entity: 'INV-99999', field: 'tax', value: 100 },
    config
  );
  assert.equal(phantomInv.isError, true);

  // M3: payment without source_doc rejected
  const missingSource = handler('agent_action')(
    db,
    { agent_id: 'AG-PAY', tool: 'issue_payment', entity: 'PAY-9999', field: 'amount', value: 100 },
    config
  );
  assert.equal(missingSource.isError, true);

  // M4: quarantine_agent('AG-SEED') rejected without force: true
  const qSeed = handler('quarantine_agent')(db, { agent_id: 'AG-SEED' }, config);
  assert.equal(qSeed.isError, true);
});

test('s97 [L1 L2 L4 L6]: HEAD routes, get_action_log limit cap, no self-loops in analyze_impact, path normalization, favicon, GET /mcp', async (t) => {
  const { db, config, base } = await freshServer(t);

  // L1: HEAD /health and HEAD /
  const headHealth = await fetch(`${base}/health`, { method: 'HEAD' });
  assert.equal(headHealth.status, 200);
  const headRoot = await fetch(`${base}/`, { method: 'HEAD' });
  assert.equal(headRoot.status, 200);

  // L2: get_action_log rejects limit > 200
  const overLimit = handler('get_action_log')(db, { limit: 201 }, config);
  assert.equal(overLimit.isError, true);

  // L4: analyze_impact table output has no self-loops in upstream
  await handler('run_scenario')(db, { id: 'f1' }, config);
  const imp = handler('analyze_impact')(db, { incident_id: 'INC-A-1' }, config);
  assert.notEqual(imp.isError, true);
  const table = imp.structuredContent.table || [];
  assert.ok(table.length > 0);
  for (const row of table) {
    assert.ok(!(row.upstream || []).includes(row.entity), `unexpected self-loop on ${row.entity}`);
  }

  // L6: GET /api//overview normalizes slashes, /favicon.ico returns 204, GET /mcp returns 405 JSON
  const multiSlashApi = await fetch(`${base}/api//overview`);
  assert.equal(multiSlashApi.status, 200);
  const apiJson = await multiSlashApi.json();
  assert.equal(apiJson.ok, true);

  const favicon = await fetch(`${base}/favicon.ico`);
  assert.equal(favicon.status, 204);

  const getMcp = await fetch(`${base}/mcp`);
  assert.equal(getMcp.status, 405);
  const mcpJson = await getMcp.json();
  assert.equal(typeof mcpJson, 'object');
  assert.ok(mcpJson.error || mcpJson.jsonrpc || mcpJson.message);
});
