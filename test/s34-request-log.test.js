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

const TOKEN_SECRET = 's34-request-log-token-secret-0123456789abcdef';
const ADMIN_TOKEN = 's34-admin-token-0123456789';

function makeConfig(dir) {
  return loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_WRITES: 'bearer',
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

function as(token) {
  return { authorization: `Bearer ${token}` };
}

// Build a world with an open A-1, then have the named principal repair it.
async function worldWithActor(actingPrincipalId, actingToken) {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s34-world-'));
  const config = makeConfig(dir);
  const db = open(config.dbPath, config);
  await seed(db);
  const app = createApp({ db, config });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;

  const scenario = await post(base, call('run_scenario', { id: 'f1' }), as(ADMIN_TOKEN));
  assert.equal(scenario.status, 200, 'bootstrapped admin runs f1');
  assert.equal(scenario.json.error, undefined, scenario.json.error);

  createPrincipal(db, { id: 'P-ONE', name: 'One', role: 'admin', token: 'tok-one-0001' }, config);
  createPrincipal(db, { id: 'P-TWO', name: 'Two', role: 'operator', token: 'tok-two-0001' }, config);

  const res = await post(base, call('rollback_agent', { alert_id: 'A-1' }), as(actingToken));
  assert.equal(res.status, 200, `${actingPrincipalId} rollback_agent authorised`);

  const log = db.prepare('SELECT * FROM request_log ORDER BY first_seq, request_id').all();
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
  return log;
}

test('two principals acting produce distinct request_log attribution [SEC-03 OPS-01]', async () => {
  const one = await worldWithActor('P-ONE', 'tok-one-0001');
  const two = await worldWithActor('P-TWO', 'tok-two-0001');

  // run_scenario(f1) is itself tracked (bootstrapped admin), then the repair.
  assert.equal(one.length, 2, 'P-ONE world tracks scenario + repair');
  assert.equal(two.length, 2, 'P-TWO world tracks scenario + repair');
  assert.equal(one[1].principal_id, 'P-ONE', 'P-ONE repair attributed to P-ONE');
  assert.equal(two[1].principal_id, 'P-TWO', 'P-TWO repair attributed to P-TWO');
  assert.notEqual(one[1].principal_id, two[1].principal_id, 'distinct principal attribution');
  for (const row of [...one, ...two]) {
    assert.equal(typeof row.first_seq, 'number');
    assert.equal(typeof row.last_seq, 'number');
    assert.ok(row.last_seq >= row.first_seq);
    assert.ok(row.ts);
  }
});

test('get_action_log carries principal_id and request_id on attributed rows [SEC-03 OPS-01]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s34-attribution-'));
  const config = makeConfig(dir);
  const db = open(config.dbPath, config);
  await seed(db);
  const app = createApp({ db, config });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  await post(base, call('run_scenario', { id: 'f1' }), as(ADMIN_TOKEN));
  createPrincipal(db, { id: 'P-ONE', name: 'One', role: 'admin', token: 'tok-one-0001' }, config);

  const before = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
  assert.equal(before, 28, 'f1 leaves head at 28');

  const res = await post(base, call('rollback_agent', { alert_id: 'A-1' }), as('tok-one-0001'));
  assert.equal(res.status, 200, 'P-ONE rollback_agent authorised');

  const after = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
  assert.equal(after, 32, 'repair appends seq 29-32');

  const logged = await post(base, call('get_action_log', {}));
  assert.equal(logged.status, 200, 'get_action_log succeeds');
  const entries = logged.json.result.structuredContent.entries;
  const bySeq = Object.fromEntries(entries.map((row) => [row.seq, row]));
  assert.equal(bySeq[29].principal_id, 'P-ONE', 'seq 29 attributed to P-ONE');
  assert.equal(bySeq[32].principal_id, 'P-ONE', 'seq 32 attributed to P-ONE');
  const tracked = db.prepare('SELECT * FROM request_log WHERE tool = ? ORDER BY first_seq DESC LIMIT 1').get('rollback_agent');
  assert.equal(bySeq[32].request_id, tracked.request_id, 'request_id matches request_log');
  assert.equal(bySeq[1].principal_id, null, 'seed row carries no attribution');
  assert.equal(bySeq[1].request_id, null, 'seed row carries no request id');
});
