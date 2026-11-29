// ---------------------------------------------------------------------------
// S27 — INV-ONE-PAYMENT is caller-independent (W2.1).
//
// Health and alerts call the rule with INV-1042, but a direct check with the
// payment id must resolve the payment to its invoice before counting:
//   1. PAY-1042 resolves to INV-1042, which has one payment -> PASS.
//   2. A second payment against INV-1042 makes PAY-1042 and INV-1042 both
//      FAIL with the same detail naming the invoice and the count.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { rules } from '../src/rules.js';

const rule = rules.find((r) => r.id === 'INV-ONE-PAYMENT');

function insertPayment(db, id, invoiceId, amount, direction = 'debit') {
  db.prepare(
    'INSERT INTO payments (id, invoice_id, amount, direction, paid_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, invoiceId, amount, direction, '2026-11-28T00:00:00.000Z');
}

test('check(PAY-1042) passes when the invoice has one payment', async () => {
  const db = open(':memory:');
  await seed(db);
  insertPayment(db, 'PAY-1042', 'INV-1042', 19116);

  const outcome = rule.check(db, 'PAY-1042');
  assert.equal(outcome.pass, true);
  assert.match(outcome.detail, /INV-1042/);

  // An unseeded/empty world hands health a null entity; the rule must pass
  // rather than throw on the PAY- prefix test.
  const empty = rule.check(db, null);
  assert.equal(empty.pass, true);
});

test('check(PAY-1042) fails when the invoice has two payments', async () => {
  const db = open(':memory:');
  await seed(db);
  insertPayment(db, 'PAY-1042', 'INV-1042', 19116);
  insertPayment(db, 'PAY-9999', 'INV-1042', 1);

  const byPayment = rule.check(db, 'PAY-1042');
  assert.equal(byPayment.pass, false);
  assert.match(byPayment.detail, /INV-1042/);
  assert.match(byPayment.detail, /\b2 payment/);

  const byInvoice = rule.check(db, 'INV-1042');
  assert.equal(byInvoice.pass, false);
  assert.equal(byInvoice.detail, byPayment.detail);
});
