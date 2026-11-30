import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { mintReceipt, verifyReceipt } from '../src/receipt.js';
import { rowHash } from '../src/gateway.js';

// Seed owns seq 1..9; f1 adds 10..28; the A-1 repair adds 29..32.
async function freshScenario() {
  const db = open(':memory:');
  await seed(db);
  runScenario(db, 'f1');
  return db;
}

async function freshRepaired() {
  const db = await freshScenario();
  repair(db, 'A-1');
  return db;
}

test('invalid windows throw: inverted, from 0, beyond head', async (t) => {
  const db = await freshRepaired();
  t.after(() => db.close());

  assert.throws(
    () => mintReceipt(db, { from_seq: 20, to_seq: 5 }),
    /receipt: invalid window 20\.\.5/
  );
  assert.throws(() => verifyReceipt(db, 0, 5), /receipt: invalid window 0\.\.5/);
  assert.throws(() => verifyReceipt(db, 1, 33), /receipt: invalid window 1\.\.33/);
});

test('an empty ledger rejects every window', async (t) => {
  const db = open(':memory:');
  t.after(() => db.close());

  assert.throws(
    () => mintReceipt(db, { from_seq: 1, to_seq: 1 }),
    /receipt: invalid window 1\.\.1/
  );
  assert.throws(() => verifyReceipt(db, 1, 1), /receipt: invalid window 1\.\.1/);
});

test('a partial window 5..20 verifies and reports window 16', async (t) => {
  const db = await freshScenario();
  t.after(() => db.close());

  const result = verifyReceipt(db, 5, 20);

  assert.equal(result.ok, true);
  assert.equal(result.rows, 16);
  assert.equal(result.window, 16);
});

test('a forged row 5 prev_hash is detected at seq 5', async (t) => {
  const db = await freshScenario();
  t.after(() => db.close());

  // Rewrite row 5's prev_hash and recompute its own hash consistently, so the
  // only remaining inconsistency is the link to row 4.
  const row = db.prepare('SELECT * FROM ledger WHERE seq = 5').get();
  const forgedPrev = 'f'.repeat(64);
  const forgedHash = rowHash({ ...row, prev_hash: forgedPrev });
  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.prepare('UPDATE ledger SET prev_hash = ?, hash = ? WHERE seq = 5').run(
    forgedPrev,
    forgedHash
  );

  const result = verifyReceipt(db, 1, 28);

  assert.equal(result.ok, false);
  assert.equal(result.first_bad_seq, 5);
});

test('tampering seq 12 reports rows 12 and window 32 [LED-04]', async (t) => {
  const db = await freshRepaired();
  t.after(() => db.close());

  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.prepare("UPDATE ledger SET new = '999999' WHERE seq = 12").run();

  const result = verifyReceipt(db, 1, 32);

  assert.equal(result.ok, false);
  assert.equal(result.first_bad_seq, 12);
  assert.equal(result.rows, 12);
  assert.equal(result.window, 32);
});

test('mint and verify agree on a valid full window', async (t) => {
  const db = await freshRepaired();
  t.after(() => db.close());

  const receipt = mintReceipt(db, { from_seq: 1, to_seq: 32 });
  const result = verifyReceipt(db, 1, 32);

  assert.equal(receipt.rows, 32);
  assert.equal(result.ok, true);
  assert.equal(result.rows, 32);
  assert.equal(result.window, 32);
});

test('from > to throws typed invalid_range', async (t) => {
  const db = await freshRepaired();
  t.after(() => db.close());

  let err;
  try {
    mintReceipt(db, { from_seq: 20, to_seq: 5 });
    err = null;
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'mintReceipt must throw for inverted window');
  assert.equal(err.code, 'invalid_range');
  assert.match(err.message, /20\.\.5/);

  try {
    verifyReceipt(db, 20, 5);
    err = null;
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'verifyReceipt must throw for inverted window');
  assert.equal(err.code, 'invalid_range');
  assert.match(err.message, /20\.\.5/);
});

test('window_anchored false when predecessor absent', async (t) => {
  const db = await freshScenario();
  t.after(() => db.close());

  // Remove the predecessor of seq 11 so the window 11..20 is unanchored.
  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.exec('DROP TRIGGER IF EXISTS ledger_no_delete');
  db.prepare('DELETE FROM ledger WHERE seq = 10').run();

  const result = verifyReceipt(db, 11, 20);

  assert.equal(result.ok, false);
  assert.equal(result.window_anchored, false);
});

test('failure output includes window_rows and rows_examined', async (t) => {
  const db = await freshRepaired();
  t.after(() => db.close());

  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.prepare("UPDATE ledger SET new = '999999' WHERE seq = 12").run();

  const result = verifyReceipt(db, 1, 32);

  assert.equal(result.ok, false);
  assert.equal(result.first_bad_seq, 12);
  assert.equal(result.window_rows, 32);
  assert.equal(result.rows_examined, 12);

  const okResult = verifyReceipt(db, 1, 11);
  assert.equal(okResult.ok, true);
  assert.equal(okResult.window_rows, 11);
  assert.equal(okResult.rows_examined, 11);
});
