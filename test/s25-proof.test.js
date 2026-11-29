// ---------------------------------------------------------------------------
// S25 — proof exhibit (W1.4).
//
// In-memory DBs only; no filesystem writes.
//   1. Unrepaired f1: 28 rows, "incident open", and /proof is really routed.
//   2. Repaired f1: 32 rows, "15 preserved", receipt R-1-32 verified.
//   3. Two independently built worlds render byte-identically once the
//      renderline is normalised; the head hash is the same.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { renderProof } from '../src/proof.js';
import { createApp } from '../src/mcp.js';

const REPAIR_AT = '2026-11-28T00:02:00.000Z';

function makeConfig() {
  return loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: ':memory:',
    MCP_WRITES: 'open',
    ADMIN_TOKEN: 's25-admin-token-0123456789',
    TOKEN_SECRET: 's25-test-token-secret-0123456789abcdef',
    ALLOW_RESET: 'true',
    LOG_LEVEL: 'error',
  });
}

async function makeDb({ repaired = false } = {}) {
  const config = makeConfig();
  const db = open(':memory:', config);
  await seed(db);
  runScenario(db, 'f1');
  if (repaired) repair(db, 'A-1', { at: REPAIR_AT });
  return { db, config };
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
  const { db, config } = await makeDb();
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

  return { db, config, base };
}

test('unrepaired f1 renders 28 rows and an open incident, and /proof is routed', async (t) => {
  const { base } = await start(t);

  const res = await fetch(`${base}/proof`);
  const body = await res.text();
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  assert.ok(body.includes('28 rows'), 'the page shows the live ledger count');
  assert.ok(body.includes('incident open'), 'the page says the incident is open');

  const missing = await fetch(`${base}/proofx`);
  assert.equal(missing.status, 404, 'only the exact /proof path is routed');
  assert.match(missing.headers.get('content-type'), /^application\/json/);

  const mcp = await fetch(`${base}/mcp`);
  assert.equal(mcp.status, 405, '/mcp is not shadowed by the proof route');
});

test('repaired f1 renders 32 rows, 15 preserved and a verified receipt', async () => {
  const { db, config } = await makeDb({ repaired: true });
  try {
    const html = renderProof(db, config);
    assert.ok(html.includes('32 rows'), 'the repair added seq 29-32');
    assert.ok(html.includes('15 preserved'), 'the counterfactual says 15 preserved');
    assert.ok(html.includes('3 recomputed'), 'the counterfactual says 3 recomputed');
    assert.ok(html.includes('1 repaired'), 'the counterfactual says 1 repaired');
    assert.ok(html.includes('0 lost'), 'the counterfactual says 0 lost');
    assert.ok(html.includes('R-1-32'), 'the receipt id is shown');
    assert.match(html, /receipt verified/i, 'the receipt verifies');
  } finally {
    db.close();
  }
});

test('two independently built worlds render byte-identically once the timestamp is normalised', async () => {
  const firstWorld = await makeDb({ repaired: true });
  const secondWorld = await makeDb({ repaired: true });
  try {
    const first = renderProof(firstWorld.db, firstWorld.config, {
      now: new Date('2026-01-01T00:00:00.000Z'),
    });
    const second = renderProof(secondWorld.db, secondWorld.config, {
      now: new Date('2026-12-31T23:59:59.000Z'),
    });

    const normalize = (html) =>
      html.replace(
        /<p class="renderline">[\s\S]*?<\/p>/,
        '<p class="renderline">TIMESTAMP</p>'
      );

    assert.notEqual(first, second, 'the timestamps differ');
    assert.equal(normalize(first), normalize(second), 'nothing else differs');

    const headHash = (html) =>
      /<dt>head hash<\/dt><dd class="mono hash">([^<]+)<\/dd>/.exec(html)?.[1] ??
      null;
    const firstHash = headHash(first);
    const secondHash = headHash(second);
    assert.ok(firstHash, 'the first page shows a head hash');
    assert.equal(firstHash, secondHash, 'the head hash is the same');
  } finally {
    firstWorld.db.close();
    secondWorld.db.close();
  }
});
