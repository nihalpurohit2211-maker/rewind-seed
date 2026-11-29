import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { mintReceipt, verifyReceipt } from '../src/receipt.js';
import { computeRowHash } from '../src/gateway.js';

// A fresh, seeded in-memory world with f1 applied and A-1 repaired. The seed
// owns seq 1..9, the scenario 10..28, and the repair 29..32.
async function freshRepaired() {
  const db = open(':memory:');
  await seed(db);
  runScenario(db, 'f1');
  repair(db, 'A-1');
  return db;
}

test('verifyReceipt(1,32) verifies the whole chain', async () => {
  const db = await freshRepaired();

  const result = verifyReceipt(db, 1, 32);

  assert.deepEqual(result, { ok: true, rows: 32 });

  db.close();
});

test('mintReceipt(1,32) returns 32 rows, a 64-hex head hash and a deterministic id', async () => {
  const db = await freshRepaired();

  const receipt = mintReceipt(db, { from_seq: 1, to_seq: 32 });

  assert.equal(receipt.rows, 32);
  assert.match(receipt.hash, /^[0-9a-f]{64}$/);
  assert.equal(receipt.receipt_id, 'R-1-32');
  assert.equal(typeof receipt.summary, 'string');
  assert.ok(receipt.summary.length > 0);

  // The head hash is the stored hash of the last row in the window.
  const head = db.prepare('SELECT hash FROM ledger WHERE seq = 32').get();
  assert.equal(receipt.hash, head.hash);

  // Deterministic: minting again yields the same id and hash.
  const again = mintReceipt(db, { from_seq: 1, to_seq: 32 });
  assert.equal(again.receipt_id, receipt.receipt_id);
  assert.equal(again.hash, receipt.hash);
  assert.equal(again.rows, receipt.rows);

  db.close();
});

test('the incident stores the minted receipt id', async () => {
  const db = await freshRepaired();

  const receipt = mintReceipt(db, { from_seq: 1, to_seq: 32 });
  const incident = db
    .prepare("SELECT * FROM incidents WHERE id = 'INC-A-1'")
    .get();

  assert.ok(incident);
  assert.ok(incident.receipt.length > 0);
  assert.equal(incident.receipt, receipt.receipt_id);

  db.close();
});

test('tampering seq 12 is detected at seq 12 and minting throws', async () => {
  const db = await freshRepaired();

  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.prepare("UPDATE ledger SET new = '999999' WHERE seq = 12").run();

  const verified = verifyReceipt(db, 1, 32);
  assert.equal(verified.ok, false);
  assert.equal(verified.first_bad_seq, 12);

  assert.throws(
    () => mintReceipt(db, { from_seq: 1, to_seq: 32 }),
    (err) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, 'receipt: chain broken at seq 12');
      return true;
    }
  );

  db.close();
});

test('a broken prev_hash link is detected at the right seq', async () => {
  const db = await freshRepaired();

  // Rewrite row 15's prev_hash AND hash consistently, so recomputation still
  // matches and only the link to row 14 is broken.
  const row = db.prepare('SELECT * FROM ledger WHERE seq = 15').get();
  const forgedPrev = 'f'.repeat(64);
  const forgedHash = computeRowHash({ ...row, prev_hash: forgedPrev });
  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.prepare('UPDATE ledger SET prev_hash = ?, hash = ? WHERE seq = 15').run(
    forgedPrev,
    forgedHash
  );

  const verified = verifyReceipt(db, 1, 32);
  assert.equal(verified.ok, false);
  assert.equal(verified.first_bad_seq, 15);

  db.close();
});
