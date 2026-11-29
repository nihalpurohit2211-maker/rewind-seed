// ---------------------------------------------------------------------------
// S25 — proof exhibit (W1.4).
//
// In-memory DBs only; no filesystem writes.
//   1. Unrepaired f1: 28 rows, "incident open".
//   2. Repaired f1: 32 rows, "15 preserved", receipt R-1-32 verified.
//   3. Two renders with different `now` differ only in the timestamp line.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { renderProof } from '../src/proof.js';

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
  if (repaired) repair(db, 'A-1');
  return { db, config };
}

test('unrepaired f1 renders 28 rows and an open incident', async () => {
  const { db, config } = await makeDb();
  try {
    const html = renderProof(db, config);
    assert.ok(html.includes('28 rows'), 'the page shows the live ledger count');
    assert.ok(html.includes('incident open'), 'the page says the incident is open');
  } finally {
    db.close();
  }
});

test('repaired f1 renders 32 rows, 15 preserved and a verified receipt', async () => {
  const { db, config } = await makeDb({ repaired: true });
  try {
    const html = renderProof(db, config);
    assert.ok(html.includes('32 rows'), 'the repair added seq 29-32');
    assert.ok(html.includes('15 preserved'), 'the counterfactual says 15 preserved');
    assert.ok(html.includes('R-1-32'), 'the receipt id is shown');
    assert.match(html, /receipt verified/i, 'the receipt verifies');
  } finally {
    db.close();
  }
});

test('two renders differ only in the timestamp line', async () => {
  const { db, config } = await makeDb();
  try {
    const first = renderProof(db, config, {
      now: new Date('2026-01-01T00:00:00.000Z'),
    });
    const second = renderProof(db, config, {
      now: new Date('2026-12-31T23:59:59.000Z'),
    });

    const normalize = (html) =>
      html.replace(
        /<p class="renderline">[\s\S]*?<\/p>/,
        '<p class="renderline">TIMESTAMP</p>'
      );

    assert.notEqual(first, second, 'the timestamps differ');
    assert.equal(normalize(first), normalize(second), 'nothing else differs');
  } finally {
    db.close();
  }
});
