import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { attribute } from '../src/attribution.js';
import { verifyChain, mintReceipt, verifyReceipt } from '../src/receipt.js';

// S31 — Legacy Contract (PRD §5.2, golden v1). Names each Legacy Contract
// assertion with its [REQ-ID], reusing the existing f1 fixtures.

const openDbs = [];

async function freshF1() {
  const db = open(':memory:');
  openDbs.push(db);
  await seed(db);
  runScenario(db, 'f1');
  return db;
}

after(() => {
  for (const db of openDbs) db.close();
});

test('legacy [LED-03] seed is nine rows, head 9, chain intact', () => {
  const db = open(':memory:');
  openDbs.push(db);
  return seed(db).then(() => {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, 9);
    assert.equal(
      db.prepare('SELECT MAX(seq) AS seq FROM ledger').get().seq,
      9
    );
    assert.equal(verifyChain(db).intact, true);
  });
});

test('legacy [F7] f1 scenario writes exactly 19 rows, head 28 (fault seq 10-28)', async () => {
  const db = await freshF1();

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, 28);
  assert.equal(db.prepare('SELECT MAX(seq) AS seq FROM ledger').get().seq, 28);

  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE seq BETWEEN 10 AND 28").get().n,
    19
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE seq BETWEEN 1 AND 9").get().n,
    9
  );
});

test('legacy [EVD-01] BillingBot broke INV-1042.qty at seq 10, confidence 1.0', async () => {
  const db = await freshF1();
  const att = attribute(db, 'A-1');

  assert.equal(att.agent_name, 'BillingBot');
  assert.equal(att.seq, 10);
  assert.equal(att.confidence, 1.0);
  assert.match(att.why, /INV-1042.qty.*broke INV-QTY-MATCH/);
});

test('legacy [F7] repair writes seq 29-32 with the Legacy Contract values', async () => {
  const db = await freshF1();
  const result = repair(db, 'A-1');

  assert.equal(result.repaired, 1);
  assert.equal(result.writes.length, 4);

  const writes = db
    .prepare(
      "SELECT field, old, new FROM ledger WHERE agent_id = 'AG-REPAIR' ORDER BY seq"
    )
    .all()
    .map((row) => [row.field, row.old, row.new]);

  assert.deepEqual(writes, [
    ['qty', '180', '40'],
    ['net', '81000', '16200'],
    ['tax', '14580', '2916'],
    ['payable', '95580', '19116'],
  ]);

  assert.equal(db.prepare('SELECT MAX(seq) AS seq FROM ledger').get().seq, 32);
});

test('legacy [F7] f1 counterfactual is 15/3/1/0 over window 19, lost 0', async () => {
  const db = await freshF1();
  const result = repair(db, 'A-1');

  const window =
    result.preserved + result.recomputed + result.repaired + result.lost;
  assert.equal(window, 19);
  assert.equal(result.preserved, 15);
  assert.equal(result.recomputed, 3);
  assert.equal(result.repaired, 1);
  assert.equal(result.lost, 0);
});

test('legacy [F7] receipt is 32 rows, verified, id R-1-32', async () => {
  const db = await freshF1();
  repair(db, 'A-1');

  const receipt = mintReceipt(db, { from_seq: 1, to_seq: 32 });
  assert.equal(receipt.receipt_id, 'R-1-32');
  assert.equal(receipt.rows, 32);
  assert.match(receipt.hash, /^[0-9a-f]{64}$/);

  const verified = verifyReceipt(db, 1, 32);
  assert.equal(verified.ok, true);
  assert.equal(verified.rows, 32);
});

test('legacy [F7] PAY-1042 stays at 95580 and is never rewritten', async () => {
  const db = await freshF1();
  const before = db
    .prepare("SELECT amount FROM payments WHERE id = 'PAY-1042'")
    .get().amount;
  assert.equal(before, 95580);

  repair(db, 'A-1');

  const after = db
    .prepare("SELECT amount FROM payments WHERE id = 'PAY-1042'")
    .get().amount;
  assert.equal(after, 95580);

  const payWrites = db
    .prepare(
      "SELECT COUNT(*) AS n FROM ledger WHERE entity = 'PAY-1042' AND agent_id = 'AG-REPAIR'"
    )
    .get().n;
  assert.equal(payWrites, 0);
});

test('legacy [LED-03] tamper at seq 12 is detected by the offline verifier', async () => {
  const db = await freshF1();
  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.prepare("UPDATE ledger SET new = '999999' WHERE seq = 12").run();

  const chain = verifyChain(db);
  assert.equal(chain.intact, false);
  assert.equal(chain.first_bad_seq, 12);
  assert.equal(chain.rows, 11);
});
