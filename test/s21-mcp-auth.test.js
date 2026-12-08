// ---------------------------------------------------------------------------
// S21 — write-tool authentication over the MCP transport (R1, D5).
//
// Two in-process `createApp` cases on port 0 against a temp file database:
//   1. MCP_WRITES=bearer: a rollback_agent call with no token is refused with
//      401 -32001 and moves nothing; the bearer header and the /mcp/<secret>
//      capability URL both pass; reads stay open.
//   2. MCP_WRITES=open: the same write tool passes with no token.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { createApp } from '../src/mcp.js';

const ADMIN_TOKEN = 's21-admin-token-0123456789';
const TOKEN_SECRET = 's21-test-token-secret-0123456789abcdef';

function makeConfig(dir, writes) {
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

async function post(base, path, message, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(message),
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    json: text.length > 0 ? JSON.parse(text) : null,
  };
}

function call(name, args) {
  return {
    jsonrpc: '2.0',
    id: name,
    method: 'tools/call',
    params: { name, arguments: args },
  };
}

test('bearer mode refuses an untokened write, accepts bearer and path secret, leaves reads open [SEC-01]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s21-bearer-'));
  const config = makeConfig(dir, 'bearer');
  const db = open(config.dbPath, config);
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
    rmSync(dir, { recursive: true, force: true });
  });

  const head = () => db.prepare('SELECT MAX(seq) AS seq FROM ledger').get().seq;
  const before = head();

  const denied = await post(
    base,
    '/mcp',
    call('rollback_agent', { alert_id: 'A-1' })
  );
  assert.equal(denied.status, 401);
  assert.equal(denied.json.error.code, -32001);
  assert.equal(denied.headers.get('www-authenticate'), 'Bearer');
  assert.equal(head(), before, 'a denied write must not move the ledger');

  const batchDenied = await post(base, '/mcp', [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'rollback_agent', arguments: { alert_id: 'A-1' } },
    },
  ]);
  assert.equal(batchDenied.status, 401);
  assert.equal(batchDenied.json.error.code, -32001);
  assert.equal(
    batchDenied.headers.get('www-authenticate'),
    'Bearer',
    'a denied batch write must challenge for a bearer'
  );
  assert.equal(head(), before, 'a denied batch write must not move the ledger');

  const badBearer = await post(
    base,
    '/mcp',
    call('rollback_agent', { alert_id: 'A-1' }),
    { authorization: 'Bearer not-the-admin-token' }
  );
  assert.equal(badBearer.status, 401);
  assert.equal(badBearer.json.error.code, -32001);

  const read = await post(base, '/mcp', {
    jsonrpc: '2.0',
    id: 'list',
    method: 'tools/list',
  });
  assert.equal(read.status, 200);
  assert.equal(read.json.result.tools.length, 26);

  const withBearer = await post(
    base,
    '/mcp',
    call('rollback_agent', { alert_id: 'A-1' }),
    { authorization: `Bearer ${ADMIN_TOKEN}` }
  );
  assert.equal(withBearer.status, 200);
  assert.equal(withBearer.json.error, undefined);
  assert.ok(withBearer.json.result);

  const withPath = await post(
    base,
    `/mcp/${ADMIN_TOKEN}`,
    call('rollback_agent', { alert_id: 'A-1' })
  );
  assert.equal(withPath.status, 200);
  assert.equal(withPath.json.error, undefined);
  assert.ok(withPath.json.result);
});

test('open mode lets the same write tool through without a token', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s21-open-'));
  const config = makeConfig(dir, 'open');
  const db = open(config.dbPath, config);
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
    rmSync(dir, { recursive: true, force: true });
  });

  const scenario = await post(base, '/mcp', call('run_scenario', { id: 'f1' }));
  assert.equal(scenario.status, 200);
  assert.equal(scenario.json.result.isError, false);
  assert.equal(scenario.json.result.structuredContent.writes, 19);

  const rollback = await post(
    base,
    '/mcp',
    call('rollback_agent', { alert_id: 'A-1' })
  );
  assert.equal(rollback.status, 200);
  assert.equal(rollback.json.result.isError, false);
  assert.equal(rollback.json.result.structuredContent.preserved, 15);
});
