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
import { write } from '../src/gateway.js';

const TOKEN_SECRET = 's37-ledgered-quarantine-token-secret-0123456789abcdef';
const ADMIN_TOKEN = 's37-ledgered-quarantine-admin-token-0123456789';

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

test('quarantine/release are ledgered through gateway.write and attributed [LED-02 SEC-10]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s37-quarantine-'));
  const config = makeConfig(dir);
  const db = open(config.dbPath, config);
  await seed(db, {
    profile: 'demo',
    tokenSecret: config.tokenSecret,
    adminToken: config.adminToken,
  });
  createPrincipal(db, { id: 'P-OPER', name: 'Oper', role: 'operator', token: 'tok-oper-0001' }, config);
  const app = createApp({ db, config });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const head = () => db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
  assert.equal(head(), 9, 'fresh world seeds nine ledger rows');

  const q = await post(base, call('quarantine_agent', { agent_id: 'AG-BILL' }), as('tok-oper-0001'));
  assert.equal(q.status, 200, 'operator quarantine_agent authorised');
  assert.equal(head(), 10, 'quarantine moved the ledger head');

  const r = await post(base, call('release_agent', { agent_id: 'AG-BILL' }), as('tok-oper-0001'));
  assert.equal(r.status, 200, 'operator release_agent authorised');
  assert.equal(head(), 11, 'release moved the ledger head');

  const logged = await post(base, call('get_action_log', { entity: 'AG-BILL', field: 'status' }));
  assert.equal(logged.status, 200, 'get_action_log succeeds');
  const entries = logged.json.result.structuredContent.entries;
  assert.equal(entries.length, 2, 'two status writes for AG-BILL');
  const principals = [...new Set(entries.map((e) => e.principal_id))];
  assert.deepEqual(principals.sort(), ['P-OPER'], 'both status writes attributed to P-OPER');
  for (const e of entries) {
    assert.ok(e.request_id, 'every status write carries a request_id');
  }

  // Quarantine again so AG-BILL's own gateway write is refused while quarantined.
  await post(base, call('quarantine_agent', { agent_id: 'AG-BILL' }), as('tok-oper-0001'));
  assert.equal(head(), 12, 'second quarantine moved the ledger head');

  assert.throws(
    () =>
      write(db, {
        token: 'tok_bill_c4a9',
        tool: 'update_invoice',
        entity: 'INV-1042',
        field: 'qty',
        value: 50,
      }),
    (error) => error.reason === 'agent_quarantined'
  );
  assert.equal(
    head(),
    12,
    'a refused quarantined-agent write must not move the ledger head'
  );

  const released = await post(base, call('release_agent', { agent_id: 'AG-BILL' }), as('tok-oper-0001'));
  assert.equal(released.status, 200, 'operator release_agent authorised again');
  assert.equal(head(), 13, 'second release moved the ledger head');
});
