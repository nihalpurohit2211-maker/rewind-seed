import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { createApp } from '../src/mcp.js';

const ADMIN_TOKEN = 's40-request-id-admin-token-0123456789';
const TOKEN_SECRET = 's40-request-id-token-secret-0123456789abcdef';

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
  return { status: res.status, headers: res.headers, json: text.length > 0 ? JSON.parse(text) : null, text };
}

function call(name, args) {
  return { jsonrpc: '2.0', id: name, method: 'tools/call', params: { name, arguments: args } };
}

function as(token) {
  return { authorization: `Bearer ${token}` };
}

test('X-Request-Id echoed as response header and _meta.request_id on tools/call [OPS-01]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s40-request-id-'));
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

  const clientId = 'abcdef1234567890';
  const withId = await post(
    base,
    call('get_action_log', {}),
    { 'x-request-id': clientId }
  );
  assert.equal(withId.status, 200, 'request with valid X-Request-Id succeeds');
  assert.equal(
    withId.headers.get('x-request-id'),
    clientId,
    'X-Request-Id echoed as response header'
  );
  assert.equal(
    withId.json.result._meta.request_id,
    clientId,
    '_meta.request_id echoes the client id'
  );

  const none = await post(base, call('get_action_log', {}));
  assert.equal(none.status, 200);
  assert.ok(none.headers.get('x-request-id'), 'generated X-Request-Id header');
  assert.ok(none.json.result._meta.request_id, 'generated _meta.request_id');
  assert.equal(
    none.headers.get('x-request-id'),
    none.json.result._meta.request_id,
    'header and _meta agree on generated id'
  );
  assert.equal(none.json.result._meta.request_id.length, 32, 'generated id is 32 hex chars');

  const short = await post(base, call('get_action_log', {}), { 'x-request-id': 'short' });
  assert.equal(short.status, 200);
  assert.notEqual(
    short.headers.get('x-request-id'),
    'short',
    'invalid X-Request-Id is not echoed'
  );
  assert.ok(
    short.headers.get('x-request-id') !== 'short',
    'invalid id replaced with generated one'
  );

  const read = await post(base, { jsonrpc: '2.0', id: 'list', method: 'tools/list' }, { 'x-request-id': clientId });
  assert.equal(read.status, 200);
  assert.equal(read.headers.get('x-request-id'), clientId);
});
