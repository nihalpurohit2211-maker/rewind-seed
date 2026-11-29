import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { verifyChain } from '../src/receipt.js';
import { tools } from '../src/tools.js';

// Seed owns seq 1..9; f1 adds 10..28.
async function seeded() {
  const db = open(':memory:');
  await seed(db);
  return db;
}

async function freshF1() {
  const db = await seeded();
  runScenario(db, 'f1');
  return db;
}

test('a seeded ledger verifies intact at seq 9', async (t) => {
  const db = await seeded();
  t.after(() => db.close());

  const chain = verifyChain(db);

  assert.equal(chain.intact, true);
  assert.equal(chain.rows, 9);
  assert.equal(chain.head_seq, 9);
  assert.match(chain.head_hash, /^[0-9a-f]{64}$/);
  assert.equal(typeof chain.checked_at, 'string');
});

test('an f1 ledger verifies intact at seq 28', async (t) => {
  const db = await freshF1();
  t.after(() => db.close());

  const chain = verifyChain(db);

  assert.equal(chain.intact, true);
  assert.equal(chain.rows, 28);
  assert.equal(chain.head_seq, 28);
});

test('tampering seq 12 reports the chain broken at seq 12', async (t) => {
  const db = await freshF1();
  t.after(() => db.close());

  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.prepare("UPDATE ledger SET new = '999999' WHERE seq = 12").run();

  const chain = verifyChain(db);

  assert.equal(chain.intact, false);
  assert.equal(chain.first_bad_seq, 12);
});

test('get_system_health reports the broken seq in its text', async (t) => {
  const db = await freshF1();
  t.after(() => db.close());

  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.prepare("UPDATE ledger SET new = '999999' WHERE seq = 12").run();

  const tool = tools.find((candidate) => candidate.name === 'get_system_health');
  const result = await tool.handler(db, {});

  assert.equal(result.isError, false);
  assert.match(result.content[0].text, /ledger: BROKEN at seq 12/);
});
