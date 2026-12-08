import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { rules } from '../src/rules.js';
import { markEffectResolved } from '../src/engine/effects.js';
import { hashToken, authorityOf } from '../src/tokens.js';

// A fresh, seeded in-memory world with the f1 scenario applied. The seed owns
// seq 1..9, so the scenario writes are seq 10..28 and the repair starts at 29.
async function freshF1() {
  const db = open(':memory:');
  await seed(db);
  runScenario(db, 'f1');
  return db;
}

test('repair restores INV-1042 at seqs 29-32 through AG-REPAIR', async () => {
  const db = await freshF1();

  const result = repair(db, 'A-1');

  const rows = db
    .prepare(
      `SELECT seq, agent_id, authority, tool, entity, field, old, new, source_doc
         FROM ledger WHERE seq BETWEEN 29 AND 32 ORDER BY seq`
    )
    .all();

  const expected = [
    { seq: 29, field: 'qty', old: '180', new: '40' },
    { seq: 30, field: 'net', old: '81000', new: '16200' },
    { seq: 31, field: 'tax', old: '14580', new: '2916' },
    { seq: 32, field: 'payable', old: '95580', new: '19116' },
  ];

  assert.equal(rows.length, 4);
  for (let i = 0; i < expected.length; i += 1) {
    assert.equal(rows[i].seq, expected[i].seq);
    assert.equal(rows[i].entity, 'INV-1042');
    assert.equal(rows[i].field, expected[i].field);
    assert.equal(rows[i].old, expected[i].old);
    assert.equal(rows[i].new, expected[i].new);
    assert.equal(rows[i].agent_id, 'AG-REPAIR');
    assert.equal(rows[i].authority, authorityOf(hashToken('tok_repair_9b17')));
    assert.equal(rows[i].tool, 'rollback_agent');
    assert.equal(rows[i].source_doc, 'PO-1042');
  }

  assert.equal(result.repaired_field, 'qty');
  assert.equal(result.repaired_seq, 29);
  assert.equal(result.writes.length, 4);

  db.close();
});

test('after repair every rule passes and the counterfactual is 15 / 3 / 0', async () => {
  const db = await freshF1();

  const result = repair(db, 'A-1');

  // Before resolving PAY-1042, INV-PAID-VS-PAYABLE flags the 76,464 overpayment
  // on INV-1042 while the other 7 rules pass for INV-1042 and all 8 pass for INV-1017.
  for (const entity of ['INV-1042', 'INV-1017']) {
    for (const rule of rules) {
      const outcome = rule.check(db, entity);
      if (entity === 'INV-1042' && rule.id === 'INV-PAID-VS-PAYABLE') {
        assert.equal(outcome.pass, false);
        assert.match(outcome.detail, /overpaid_delta 76464/);
      } else {
        assert.equal(
          outcome.pass,
          true,
          `${rule.id} should pass for ${entity}: ${outcome.detail}`
        );
      }
    }
  }

  // Once PAY-1042 is marked compensated, all eight rules pass for both invoices.
  markEffectResolved(db, { effectId: 'PAY-1042', resolver: 'human', state: 'compensated' });
  for (const entity of ['INV-1042', 'INV-1017']) {
    for (const rule of rules) {
      const outcome = rule.check(db, entity);
      assert.equal(
        outcome.pass,
        true,
        `${rule.id} should pass for ${entity}: ${outcome.detail}`
      );
    }
  }

  // Counterfactual over the scenario window seq 10..28 (19 writes):
  // preserved 15 / recomputed 3 / lost 0, repaired 1.
  assert.equal(result.preserved, 15);
  assert.equal(result.recomputed, 3);
  assert.equal(result.lost, 0);
  assert.equal(result.repaired, 1);
  assert.equal(result.snapshot_would_lose, 15);

  // Both alerts close (status only; there is no closed_at column).
  const a1 = db.prepare("SELECT status FROM alerts WHERE id = 'A-1'").get();
  const a2 = db.prepare("SELECT status FROM alerts WHERE id = 'A-2'").get();
  assert.equal(a1.status, 'closed');
  assert.equal(a2.status, 'closed');

  // Money that left the account is never restated.
  const payment = db
    .prepare("SELECT amount FROM payments WHERE id = 'PAY-1042'")
    .get();
  assert.equal(payment.amount, 95580);
  const rewrites = db
    .prepare(
      "SELECT COUNT(*) AS n FROM ledger WHERE entity = 'PAY-1042' AND field = 'amount' AND seq > 28"
    )
    .get();
  assert.equal(rewrites.n, 0);

  // Incident row (receipt is a placeholder at S7, so not asserted).
  const incident = db
    .prepare("SELECT * FROM incidents WHERE id = 'INC-A-1'")
    .get();
  assert.ok(incident, 'an incidents row should exist for A-1');
  assert.equal(incident.alert_id, 'A-1');
  assert.equal(incident.repaired_field, 'qty');
  assert.equal(incident.repaired_seq, 29);
  assert.equal(incident.preserved, 15);
  assert.equal(incident.recomputed, 3);
  assert.equal(incident.lost, 0);

  db.close();
});

test('a second repair of A-1 is inert: no new writes and the payment is untouched', async () => {
  const db = await freshF1();

  repair(db, 'A-1');
  const before = db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;

  const second = repair(db, 'A-1');
  const after = db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;

  // Nothing differs, so nothing is written and no value is corrupted.
  assert.equal(after, before);
  assert.equal(second.writes.length, 0);

  const invoice = db
    .prepare("SELECT * FROM invoices WHERE id = 'INV-1042'")
    .get();
  assert.equal(invoice.qty, 40);
  assert.equal(invoice.discount, 1800);
  assert.equal(invoice.net, 16200);
  assert.equal(invoice.tax, 2916);
  assert.equal(invoice.payable, 19116);

  const payment = db
    .prepare("SELECT amount FROM payments WHERE id = 'PAY-1042'")
    .get();
  assert.equal(payment.amount, 95580);

  db.close();
});
