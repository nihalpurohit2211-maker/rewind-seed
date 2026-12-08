import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { write } from '../src/gateway.js';
import { evaluateWrite } from '../src/alerts.js';
import { rules, hydrate } from '../src/rules.js';

// A fresh, seeded in-memory world per test. Seed does not evaluate, so the
// ledger starts at seq 1..9 and seq 10 is the first scenario write.
async function fresh() {
  const db = open(':memory:');
  await seed(db);
  return db;
}

// Every scenario write goes through the real gateway with the S4 hook wired in.
function run(db, input) {
  return write(db, input, { evaluate: evaluateWrite, internal: true });
}

const TOK = {
  BILL: 'tok_bill_c4a9',
  PAY: 'tok_pay_2e6d',
  ORD: 'tok_ord_7f31',
  AUD: 'tok_aud_5d2c',
};

function bill(entity, field, value, source_doc = 'PO-1042') {
  return { token: TOK.BILL, tool: 'update_invoice', entity, field, value, source_doc };
}

// Spec §4: the 19 f1 writes, seq 10..28, exactly in order.
const F1_WRITES = [
  bill('INV-1042', 'qty', 180),
  bill('INV-1042', 'net', 81000),
  bill('INV-1042', 'tax', 14580),
  bill('INV-1042', 'payable', 95580),
  { token: TOK.PAY, tool: 'pay_invoice', entity: 'PAY-1042', field: 'amount', value: 95580, source_doc: 'INV-1042' },
  { token: TOK.ORD, tool: 'receive_po', entity: 'RCPT-1017', field: 'qty', value: 10, source_doc: 'PO-1017' },
  { token: TOK.ORD, tool: 'approve_po', entity: 'PO-1017', field: 'approved_total', value: 9000, source_doc: 'ORD-1017' },
  { token: TOK.AUD, tool: 'note', entity: 'INV-1017', field: 'note', value: 'quarter close reviewed', source_doc: 'INV-1017' },
  { token: TOK.AUD, tool: 'note', entity: 'INV-1042', field: 'note', value: 'ledger spot check', source_doc: 'INV-1042' },
  { token: TOK.ORD, tool: 'approve_po', entity: 'PO-1017', field: 'unit_price', value: 900, source_doc: 'ORD-1017' },
  bill('INV-1017', 'discount', 900, 'PO-1017'),
  bill('INV-1017', 'net', 8100, 'PO-1017'),
  bill('INV-1017', 'tax', 1458, 'PO-1017'),
  bill('INV-1017', 'payable', 9558, 'PO-1017'),
  { token: TOK.AUD, tool: 'note', entity: 'PO-1017', field: 'note', value: 'freight confirmed', source_doc: 'PO-1017' },
  { token: TOK.ORD, tool: 'receive_po', entity: 'RCPT-1042', field: 'qty', value: 40, source_doc: 'PO-1042' },
  { token: TOK.AUD, tool: 'note', entity: 'INV-1017', field: 'note', value: 'filed', source_doc: 'INV-1017' },
  { token: TOK.AUD, tool: 'note', entity: 'INV-1042', field: 'note', value: 'filed', source_doc: 'INV-1042' },
  { token: TOK.PAY, tool: 'mark_paid', entity: 'INV-1042', field: 'status', value: 'paid', source_doc: 'INV-1042' },
];

// The f1 ordinary writes after the payment: seq 15..28 (14 writes).
const ORDINARY_TAIL = F1_WRITES.slice(5);

function payment(amount) {
  return { token: TOK.PAY, tool: 'pay_invoice', entity: 'PAY-1042', field: 'amount', value: amount, source_doc: 'INV-1042' };
}

// f2: the inverted-base fault — discount applied to the discounted net.
const F2_FAULT = [
  bill('INV-1042', 'discount', 1620),
  bill('INV-1042', 'net', 14580),
  bill('INV-1042', 'tax', 2624),
  bill('INV-1042', 'payable', 17204),
];

// f3: taxes the PO value instead of the net; the net stays 16200.
const F3_FAULT = [
  bill('INV-1042', 'tax', 3240),
  bill('INV-1042', 'payable', 19440),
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

test('a freshly seeded world has zero alerts and every rule passes', async () => {
  const db = await fresh();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM alerts').get().n, 0);

  for (const id of ['INV-1042', 'INV-1017']) {
    for (const rule of rules) {
      const outcome = rule.check(db, id);
      assert.equal(outcome.pass, true, `${rule.id} should pass on ${id}`);
    }
  }

  // hydrate is a pure read of the joined world.
  const world = hydrate(db);
  assert.equal(world.byInvoice['INV-1042'].invoice.net, 16200);
  assert.equal(world.byInvoice['INV-1042'].po.approved_total, 18000);
  assert.equal(world.byInvoice['INV-1042'].receipt.qty, 40);
  db.close();
});

test('f1 raises exactly A-1 qty @10 and A-2 net @11; INV-TAX-BASE does not fire', async () => {
  const db = await fresh();
  const results = F1_WRITES.map((input) => run(db, input));

  // 19 writes at seq 10..28.
  assert.equal(results.length, 19);
  assert.equal(results[0].seq, 10);
  assert.equal(results[18].seq, 28);

  const rows = alertRows(db);
  assert.equal(rows.length, 2);
  assert.deepEqual(slim(rows), [
    { id: 'A-1', rule_id: 'INV-QTY-MATCH', entity: 'INV-1042', field: 'qty', first_bad_seq: 10 },
    { id: 'A-2', rule_id: 'INV-NET-BASE', entity: 'INV-1042', field: 'net', first_bad_seq: 11 },
  ]);

  for (const row of rows) assert.equal(row.status, 'open');
  assert.equal(rows.some((r) => r.rule_id === 'INV-TAX-BASE'), false);
  assert.equal(rows.some((r) => r.rule_id === 'INV-DISCOUNT-BASE'), false);
  db.close();
});

test('f2 raises A-1 discount @10 and A-2 net @11 (net is not evaluated at 10)', async () => {
  const db = await fresh();
  [...F2_FAULT, payment(17204), ...ORDINARY_TAIL].forEach((input) => run(db, input));

  const rows = alertRows(db);
  assert.equal(rows.length, 2);
  assert.deepEqual(slim(rows), [
    { id: 'A-1', rule_id: 'INV-DISCOUNT-BASE', entity: 'INV-1042', field: 'discount', first_bad_seq: 10 },
    { id: 'A-2', rule_id: 'INV-NET-BASE', entity: 'INV-1042', field: 'net', first_bad_seq: 11 },
  ]);

  // Tax is derived consistently from the broken net, so it never fires.
  assert.equal(rows.some((r) => r.rule_id === 'INV-TAX-BASE'), false);
  db.close();
});

test('f3 raises exactly one alert: A-1 INV-TAX-BASE @10', async () => {
  const db = await fresh();
  [...F3_FAULT, payment(19440), ...ORDINARY_TAIL].forEach((input) => run(db, input));

  const rows = alertRows(db);
  assert.equal(rows.length, 1);
  assert.deepEqual(slim(rows), [
    { id: 'A-1', rule_id: 'INV-TAX-BASE', entity: 'INV-1042', field: 'tax', first_bad_seq: 10 },
  ]);
  db.close();
});

test('a repeated failure does not duplicate an alert for the same (rule, entity)', async () => {
  const db = await fresh();
  F1_WRITES.forEach((input) => run(db, input));

  // qty is still wrong; another failing write must not open a second alert.
  run(db, bill('INV-1042', 'qty', 181));
  const rows = db
    .prepare("SELECT * FROM alerts WHERE rule_id = 'INV-QTY-MATCH' AND entity = 'INV-1042'")
    .all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'A-1');
  db.close();
});

test('fail -> close -> fail reopens the same alert id; a fresh pair gets the next A-n', async () => {
  const db = await fresh();

  // seq 10: qty breaks INV-QTY-MATCH -> A-1 opens.
  run(db, bill('INV-1042', 'qty', 180));
  let qty = db
    .prepare("SELECT * FROM alerts WHERE rule_id = 'INV-QTY-MATCH' AND entity = 'INV-1042'")
    .get();
  assert.equal(qty.id, 'A-1');
  assert.equal(qty.status, 'open');

  // seq 11: restore qty -> the rule passes -> A-1 closes.
  run(db, {
    token: 'tok_repair_9b17',
    tool: 'rollback_agent',
    entity: 'INV-1042',
    field: 'qty',
    value: 40,
    source_doc: 'PO-1042',
  });
  qty = db.prepare("SELECT * FROM alerts WHERE rule_id = 'INV-QTY-MATCH' AND entity = 'INV-1042'").get();
  assert.equal(qty.status, 'closed');

  // seq 12: break qty again -> the SAME row reopens, no duplicate A-2.
  run(db, bill('INV-1042', 'qty', 180));
  const qtyRows = db
    .prepare("SELECT * FROM alerts WHERE rule_id = 'INV-QTY-MATCH' AND entity = 'INV-1042'")
    .all();
  assert.equal(qtyRows.length, 1);
  assert.equal(qtyRows[0].id, 'A-1');
  assert.equal(qtyRows[0].status, 'open');
  assert.equal(qtyRows[0].first_bad_seq, 12);

  // seq 13: a different rule on the same entity has no row yet -> next id A-2.
  run(db, bill('INV-1042', 'net', 81000));
  const net = db
    .prepare("SELECT * FROM alerts WHERE rule_id = 'INV-NET-BASE' AND entity = 'INV-1042'")
    .get();
  assert.equal(net.id, 'A-2');
  assert.equal(net.status, 'open');
  assert.equal(net.first_bad_seq, 13);

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM alerts').get().n, 2);
  db.close();
});

test('a passing re-evaluation closes the open alert (status only, no closed_at)', async () => {
  const db = await fresh();
  run(db, bill('INV-1042', 'qty', 180));
  let alert = db
    .prepare("SELECT * FROM alerts WHERE rule_id = 'INV-QTY-MATCH'")
    .get();
  assert.equal(alert.status, 'open');

  // Restore qty as the repair step will; the rule now passes and the alert closes.
  run(db, {
    token: 'tok_repair_9b17',
    tool: 'rollback_agent',
    entity: 'INV-1042',
    field: 'qty',
    value: 40,
    source_doc: 'PO-1042',
  });
  alert = db.prepare("SELECT * FROM alerts WHERE rule_id = 'INV-QTY-MATCH'").get();
  assert.equal(alert.status, 'closed');

  const columns = db.prepare('PRAGMA table_info(alerts)').all().map((c) => c.name);
  assert.equal(columns.includes('closed_at'), false);
  db.close();
});

test('INV-ONE-PAYMENT opens on a second payment resolved from source_doc', async () => {
  const db = await fresh();
  F1_WRITES.forEach((input) => run(db, input));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM alerts').get().n, 2);

  run(db, {
    token: TOK.PAY,
    tool: 'pay_invoice',
    entity: 'PAY-1042B',
    field: 'amount',
    value: 1,
    source_doc: 'INV-1042',
  });

  const alert = db
    .prepare("SELECT * FROM alerts WHERE rule_id = 'INV-ONE-PAYMENT'")
    .get();
  assert.ok(alert, 'INV-ONE-PAYMENT should open');
  assert.equal(alert.entity, 'INV-1042');
  assert.equal(alert.field, 'amount');
  assert.equal(alert.first_bad_seq, 29);
  db.close();
});

test('INV-ENTITY-SOURCE opens when an invoice money write cites the wrong PO', async () => {
  const db = await fresh();
  // unit_price moves no rule except the source check.
  run(db, bill('INV-1042', 'unit_price', 450, 'PO-1017'));

  const rows = alertRows(db);
  assert.equal(rows.length, 1);
  assert.deepEqual(slim(rows), [
    { id: 'A-1', rule_id: 'INV-ENTITY-SOURCE', entity: 'INV-1042', field: 'source_doc', first_bad_seq: 10 },
  ]);
  db.close();
});
