// ---------------------------------------------------------------------------
// S24 — landing page at `/` (W1.3).
//
// One in-process `createApp` on port 0 against an in-memory seeded database:
//   1. GET / is 200 HTML with the name, the actual ledger row count, /proof.
//   2. GET /nope stays the existing 404 JSON.
//   3. The page ships no script, form or button markup.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { createApp } from '../src/mcp.js';

const ADMIN_TOKEN = 's24-admin-token-0123456789';
const TOKEN_SECRET = 's24-test-token-secret-0123456789abcdef';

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

test('GET / returns the landing page with the seeded row count and /proof', async (t) => {
  const { db, base } = await start(t);
  const rows = db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;
  assert.ok(rows > 0, 'the seed must write ledger rows');

  const res = await fetch(`${base}/`);
  const body = await res.text();

  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  assert.ok(body.includes('Rewind'), 'the page names the product');
  assert.match(
    body,
    new RegExp('<dt>Ledger rows</dt>\\s*<dd>' + rows + '</dd>'),
    `the Ledger rows cell shows the actual row count (${rows})`
  );
  assert.ok(body.includes('/proof'), 'the page links to /proof');
  assert.ok(
    body.includes('POST /mcp'),
    'the page labels the MCP endpoint as POST-only'
  );
});

test('GET /nope remains the 404 JSON', async (t) => {
  const { base } = await start(t);

  const res = await fetch(`${base}/nope`);
  const text = await res.text();

  assert.equal(res.status, 404);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(JSON.parse(text), { error: 'not_found' });
});

test('the landing page ships no script, form or button markup', async (t) => {
  const { base } = await start(t);

  const res = await fetch(`${base}/`);
  const body = await res.text();

  assert.equal(res.status, 200);
  assert.ok(!/<script/i.test(body), 'no <script>');
  assert.ok(!/<form/i.test(body), 'no <form>');
  assert.ok(!/<button/i.test(body), 'no <button>');
});
