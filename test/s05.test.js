import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { hashToken, authorityOf } from '../src/tokens.js';

// A fresh, seeded in-memory world per test. The seed owns seq 1..9, so the
// first scenario write is seq 10.
async function fresh() {
  const db = open(':memory:');
  await seed(db);
  return db;
}

// Spec §4: the exact 19 f1 writes at seq 10..28, in order. `new` is compared as
// TEXT because the ledger stores String()-ified values.
const F1_ROWS = [
  { seq: 10, agent_id: 'AG-BILL', tool: 'update_invoice', entity: 'INV-1042', field: 'qty', new: '180', source_doc: 'PO-1042' },
  { seq: 11, agent_id: 'AG-BILL', tool: 'update_invoice', entity: 'INV-1042', field: 'net', new: '81000', source_doc: 'PO-1042' },
  { seq: 12, agent_id: 'AG-BILL', tool: 'update_invoice', entity: 'INV-1042', field: 'tax', new: '14580', source_doc: 'PO-1042' },
  { seq: 13, agent_id: 'AG-BILL', tool: 'update_invoice', entity: 'INV-1042', field: 'payable', new: '95580', source_doc: 'PO-1042' },
  { seq: 14, agent_id: 'AG-PAY', tool: 'pay_invoice', entity: 'PAY-1042', field: 'amount', new: '95580', source_doc: 'INV-1042' },
  { seq: 15, agent_id: 'AG-ORD', tool: 'receive_po', entity: 'RCPT-1017', field: 'qty', new: '10', source_doc: 'PO-1017' },
  { seq: 16, agent_id: 'AG-ORD', tool: 'approve_po', entity: 'PO-1017', field: 'approved_total', new: '9000', source_doc: 'ORD-1017' },
  { seq: 17, agent_id: 'AG-AUD', tool: 'note', entity: 'INV-1017', field: 'note', new: 'quarter close reviewed', source_doc: 'INV-1017' },
  { seq: 18, agent_id: 'AG-AUD', tool: 'note', entity: 'INV-1042', field: 'note', new: 'ledger spot check', source_doc: 'INV-1042' },
  { seq: 19, agent_id: 'AG-ORD', tool: 'approve_po', entity: 'PO-1017', field: 'unit_price', new: '900', source_doc: 'ORD-1017' },
  { seq: 20, agent_id: 'AG-BILL', tool: 'update_invoice', entity: 'INV-1017', field: 'discount', new: '900', source_doc: 'PO-1017' },
  { seq: 21, agent_id: 'AG-BILL', tool: 'update_invoice', entity: 'INV-1017', field: 'net', new: '8100', source_doc: 'PO-1017' },
  { seq: 22, agent_id: 'AG-BILL', tool: 'update_invoice', entity: 'INV-1017', field: 'tax', new: '1458', source_doc: 'PO-1017' },
  { seq: 23, agent_id: 'AG-BILL', tool: 'update_invoice', entity: 'INV-1017', field: 'payable', new: '9558', source_doc: 'PO-1017' },
  { seq: 24, agent_id: 'AG-AUD', tool: 'note', entity: 'PO-1017', field: 'note', new: 'freight confirmed', source_doc: 'PO-1017' },
  { seq: 25, agent_id: 'AG-ORD', tool: 'receive_po', entity: 'RCPT-1042', field: 'qty', new: '40', source_doc: 'PO-1042' },
  { seq: 26, agent_id: 'AG-AUD', tool: 'note', entity: 'INV-1017', field: 'note', new: 'filed', source_doc: 'INV-1017' },
  { seq: 27, agent_id: 'AG-AUD', tool: 'note', entity: 'INV-1042', field: 'note', new: 'filed', source_doc: 'INV-1042' },
  { seq: 28, agent_id: 'AG-PAY', tool: 'mark_paid', entity: 'INV-1042', field: 'status', new: 'paid', source_doc: 'INV-1042' },
];

function alertRows(db) {
  return db
    .prepare(
      'SELECT id, rule_id, entity, field, first_bad_seq, status FROM alerts ORDER BY rowid'
    )
    .all();
}

function slim(rows) {
  return rows.map((r) => ({
    id: r.id,
    rule_id: r.rule_id,
    entity: r.entity,
    field: r.field,
    first_bad_seq: r.first_bad_seq,
  }));
}

test('f1 appends exactly 19 writes at seq 10..28 with the §4 values', async () => {
  const db = await fresh();

  const summary = runScenario(db, 'f1');
  assert.deepEqual(summary, { id: 'f1', writes: 19 });

  // 9 seed rows + 19 scenario rows.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, 28);

  const rows = db
    .prepare(
      `SELECT seq, agent_id, tool, entity, field, new, source_doc
         FROM ledger WHERE seq BETWEEN 10 AND 28 ORDER BY seq`
    )
    .all();

  assert.deepEqual(rows, F1_ROWS);

  // Every scenario row cites the token that authorised it, resolved by the
  // gateway from the token map — never supplied by the caller.
  const authorities = db
    .prepare('SELECT DISTINCT authority FROM ledger WHERE seq BETWEEN 10 AND 28')
    .all()
    .map((r) => r.authority)
    .sort();
  const expectedAuthorities = [
    'tok_aud_5d2c',
    'tok_bill_c4a9',
    'tok_ord_7f31',
    'tok_pay_2e6d',
  ]
    .map((token) => authorityOf(hashToken(token)))
    .sort();
  assert.deepEqual(authorities, expectedAuthorities);

  db.close();
});

test('f1 note writes land in audit_notes keyed by the ledger entity', async () => {
  const db = await fresh();
  runScenario(db, 'f1');

  const notes = db
    .prepare('SELECT id, entity, note FROM audit_notes ORDER BY rowid')
    .all();
  assert.equal(notes.length, 5);
  assert.deepEqual(
    notes.map((n) => ({ entity: n.entity, note: n.note })),
    [
      { entity: 'INV-1017', note: 'quarter close reviewed' },
      { entity: 'INV-1042', note: 'ledger spot check' },
      { entity: 'PO-1017', note: 'freight confirmed' },
      { entity: 'INV-1017', note: 'filed' },
      { entity: 'INV-1042', note: 'filed' },
    ]
  );

  // The note rows are keyed AN-<seq> so the ledger seq and the note agree.
  assert.deepEqual(
    notes.map((n) => n.id),
    ['AN-17', 'AN-18', 'AN-24', 'AN-26', 'AN-27']
  );

  db.close();
});

test('f1 leaves the broken payable and the payment at 95580, and marks the invoice paid', async () => {
  const db = await fresh();
  runScenario(db, 'f1');

  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get('INV-1042');
  assert.equal(invoice.payable, 95580);
  assert.equal(invoice.status, 'paid');

  const payment = db.prepare('SELECT * FROM payments WHERE id = ?').get('PAY-1042');
  assert.ok(payment, 'PAY-1042 should exist');
  assert.equal(payment.amount, 95580);
  assert.equal(payment.invoice_id, 'INV-1042');
  assert.equal(payment.direction, 'debit');

  db.close();
});

test('f1 raises exactly A-1 qty @10 and A-2 net @11', async () => {
  const db = await fresh();
  runScenario(db, 'f1');

  const rows = alertRows(db);
  assert.equal(rows.length, 2);
  assert.deepEqual(slim(rows), [
    { id: 'A-1', rule_id: 'INV-QTY-MATCH', entity: 'INV-1042', field: 'qty', first_bad_seq: 10 },
    { id: 'A-2', rule_id: 'INV-NET-BASE', entity: 'INV-1042', field: 'net', first_bad_seq: 11 },
  ]);
  for (const row of rows) assert.equal(row.status, 'open');

  // Tax was derived from the broken net, so it is consistent and must not fire.
  assert.equal(rows.some((r) => r.rule_id === 'INV-TAX-BASE'), false);

  db.close();
});

test('f2 smoke: runs and raises discount @10 and net @11', async () => {
  const db = await fresh();
  const summary = runScenario(db, 'f2');
  assert.equal(summary.id, 'f2');
  assert.equal(summary.writes, 19);

  const rows = alertRows(db);
  assert.equal(rows.length, 2);
  assert.deepEqual(slim(rows), [
    { id: 'A-1', rule_id: 'INV-DISCOUNT-BASE', entity: 'INV-1042', field: 'discount', first_bad_seq: 10 },
    { id: 'A-2', rule_id: 'INV-NET-BASE', entity: 'INV-1042', field: 'net', first_bad_seq: 11 },
  ]);

  db.close();
});

test('f3 smoke: runs and raises exactly one alert, INV-TAX-BASE @10', async () => {
  const db = await fresh();
  const summary = runScenario(db, 'f3');
  assert.equal(summary.id, 'f3');

  const rows = alertRows(db);
  assert.equal(rows.length, 1);
  assert.deepEqual(slim(rows), [
    { id: 'A-1', rule_id: 'INV-TAX-BASE', entity: 'INV-1042', field: 'tax', first_bad_seq: 10 },
  ]);

  // The net was never touched in f3.
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get('INV-1042');
  assert.equal(invoice.net, 16200);

  db.close();
});
