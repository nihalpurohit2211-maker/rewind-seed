import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { createPrincipal } from '../src/principals.js';
import { createApp } from '../src/mcp.js';

const TOKEN_SECRET = 's32-matrix-token-secret-0123456789abcdef';
const ADMIN_TOKEN = 's32-matrix-admin-token-0123456789';

function makeConfig(dir, writes = 'bearer') {
  return loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_WRITES: writes,
    ADMIN_TOKEN,
    TOKEN_SECRET,
    ALLOW_RESET: 'true',
    LOG_LEVEL: 'error',
  });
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

async function post(base, message, headers = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(message),
  });
  const text = await res.text();
  return { status: res.status, json: text.length > 0 ? JSON.parse(text) : null };
}

function call(name, args) {
  return { jsonrpc: '2.0', id: name, method: 'tools/call', params: { name, arguments: args } };
}

async function setupWithPrincipals(dir) {
  const config = makeConfig(dir);
  const db = open(config.dbPath, config);
  await seed(db);
  createPrincipal(db, { id: 'P-ADMIN', name: 'Admin', role: 'admin', token: 'tok-admin-0001' }, config);
  createPrincipal(db, { id: 'P-OPER', name: 'Oper', role: 'operator', token: 'tok-oper-0001' }, config);
  createPrincipal(db, { id: 'P-OBS', name: 'Obs', role: 'observer', token: 'tok-obs-0001' }, config);
  const app = createApp({ db, config });
  const port = await listen(app);
  return { app, db, config, base: `http://127.0.0.1:${port}`, port };
}

test('RBAC matrix: admin may call every write tool, operator subset, observer none [SEC-04]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s32-matrix-'));
  const { app, db, base } = await setupWithPrincipals(dir);

  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const as = (token) => ({ authorization: `Bearer ${token}` });

  // Admin: state-safe write tools are authorised (200, no -32001).
  // run_scenario and reset_demo_data reset the DB (wiping principals), so they
  // are exercised last.
  for (const tool of ['quarantine_agent', 'release_agent', 'rollback_agent']) {
    const res = await post(base, call(tool, {}), as('tok-admin-0001'));
    assert.equal(
      res.status,
      200,
      `admin ${tool} should be authorised, got ${res.status}`
    );
    assert.equal(res.json.error, undefined, res.json.error);
  }

  const operAllowed = await post(base, call('quarantine_agent', { agent_id: 'AG-BILL' }), as('tok-oper-0001'));
  assert.equal(operAllowed.status, 200, 'operator quarantine_agent authorised');
  const operDenied = await post(base, call('run_scenario', { id: 'f1' }), as('tok-oper-0001'));
  assert.equal(operDenied.status, 401, 'operator run_scenario denied');
  assert.equal(operDenied.json.error.code, -32001, 'operator run_scenario code -32001');

  const obsDenied = await post(base, call('quarantine_agent', { agent_id: 'AG-BILL' }), as('tok-obs-0001'));
  assert.equal(obsDenied.status, 401, 'observer quarantine_agent denied');
  assert.equal(obsDenied.json.error.code, -32001, 'observer code -32001');

  const unk = await post(base, call('rollback_agent', { alert_id: 'A-1' }), as('tok-unknown-0000'));
  assert.equal(unk.status, 401, 'unknown token denied');
  assert.equal(unk.json.error.code, -32001, 'unknown token code -32001');

  const none = await post(base, call('rollback_agent', { alert_id: 'A-1' }));
  assert.equal(none.status, 401, 'no token denied');
  assert.equal(none.json.error.code, -32001, 'no token code -32001');

  const read = await post(base, { jsonrpc: '2.0', id: 'list', method: 'tools/list' });
  assert.equal(read.status, 200, 'tools/list open');
  assert.equal(read.json.result.tools.length, 25);

  const batch = await post(
    base,
    [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_agents', arguments: {} } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'run_scenario', arguments: { id: 'f1' } } },
    ],
    as('tok-oper-0001')
  );
  assert.equal(batch.status, 401, 'batch with denied write is denied');
  assert.equal(batch.json.error.code, -32001, 'batch denied code -32001');

  // Admin run_scenario resets the world (wipes principals): run it last.
  const scenario = await post(base, call('run_scenario', { id: 'f1' }), as('tok-admin-0001'));
  assert.equal(scenario.status, 200, 'admin run_scenario authorised');
  assert.equal(scenario.json.error, undefined, scenario.json.error);
});
