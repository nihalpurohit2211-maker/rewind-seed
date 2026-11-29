// ---------------------------------------------------------------------------
// S26 — non-string entity/field is bad_input, never a raw TypeError (W1.6).
//
// Two in-process `createApp` cases on port 0 against an in-memory seeded DB:
//   1. tools/call get_action_log with `{"entity":42}` answers isError:true and
//      no -32603; a direct write() with entity 42 throws reason bad_input.
//   2. the same for `{"field":{}}`: the MCP call is isError:true and a direct
//      write() with a non-string field throws reason bad_input.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { createApp } from '../src/mcp.js';
import { write } from '../src/gateway.js';

const ADMIN_TOKEN = 's26-admin-token-0123456789';
const TOKEN_SECRET = 's26-test-token-secret-0123456789abcdef';

function makeConfig() {
  return loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: ':memory:',
    MCP_WRITES: 'open',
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

async function post(base, message) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(message),
  });
  const text = await res.text();
  return {
    status: res.status,
    text,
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

async function start(t) {
  const config = makeConfig();
  const db = open(':memory:', config);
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
  });

  return { db, base };
}

function caughtWrite(db, input) {
  try {
    write(db, input);
  } catch (error) {
    return error;
  }
  assert.fail('write() must throw for a non-string input');
}

test('a non-string entity is bad_input over MCP and in write(), not a TypeError', async (t) => {
  const { db, base } = await start(t);

  const res = await post(base, call('get_action_log', { entity: 42 }));
  assert.equal(res.status, 200);
  assert.equal(res.json.result.isError, true);
  assert.ok(!res.text.includes('-32603'), 'the body must not contain -32603');

  const error = caughtWrite(db, {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 42,
    field: 'qty',
    value: 1,
  });
  assert.ok(!(error instanceof TypeError), 'a bad entity must not throw a TypeError');
  assert.equal(error.reason, 'bad_input');
  assert.match(error.message, /entity/, 'the message names the bad entity');
  assert.match(error.message, /42/, 'the message names the bad value');
});

test('a non-string field is bad_input over MCP and in write(), not a TypeError', async (t) => {
  const { db, base } = await start(t);

  const res = await post(base, call('get_action_log', { field: {} }));
  assert.equal(res.status, 200);
  assert.equal(res.json.result.isError, true);
  assert.ok(!res.text.includes('-32603'), 'the body must not contain -32603');

  const error = caughtWrite(db, {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: {},
    value: 1,
  });
  assert.ok(!(error instanceof TypeError), 'a bad field must not throw a TypeError');
  assert.equal(error.reason, 'bad_input');
  assert.match(error.message, /field/, 'the message names the bad field');
});
