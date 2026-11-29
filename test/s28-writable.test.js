import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed, FIXTURE_TOKENS } from '../src/seed.js';
import { write } from '../src/gateway.js';

// A fresh, seeded in-memory world per test. The seed inserts the rates and
// po_id directly, not through the gateway, so seeding must still succeed even
// though those columns are no longer writable through write().
async function fresh() {
  const db = open(':memory:');
  await seed(db);
  return db;
}

test('invoices.po_id is no longer a writable column', async () => {
  const db = await fresh();
  assert.throws(
    () =>
      write(db, {
        token: FIXTURE_TOKENS['AG-BILL'],
        tool: 'update_invoice',
        entity: 'INV-1042',
        field: 'po_id',
        value: 'PO-1017',
      }),
    (error) => error.reason === 'bad_input'
  );
});

test('purchase_orders.discount_rate and tax_rate are no longer writable', async () => {
  const db = await fresh();
  assert.throws(
    () =>
      write(db, {
        token: FIXTURE_TOKENS['AG-ORD'],
        tool: 'approve_po',
        entity: 'PO-1042',
        field: 'discount_rate',
        value: 0.5,
      }),
    (error) => error.reason === 'bad_input'
  );
  assert.throws(
    () =>
      write(db, {
        token: FIXTURE_TOKENS['AG-ORD'],
        tool: 'approve_po',
        entity: 'PO-1042',
        field: 'tax_rate',
        value: 0.5,
      }),
    (error) => error.reason === 'bad_input'
  );
});

test('purchase_orders.approved_total stays writable and the seeded rates survive', async () => {
  const db = await fresh();
  const result = write(db, {
    token: FIXTURE_TOKENS['AG-ORD'],
    tool: 'approve_po',
    entity: 'PO-1042',
    field: 'approved_total',
    value: 18000,
  });
  assert.equal(typeof result.seq, 'number');

  const row = db
    .prepare('SELECT discount_rate, tax_rate FROM purchase_orders WHERE id = ?')
    .get('PO-1042');
  assert.equal(row.discount_rate, 0.1);
  assert.equal(row.tax_rate, 0.18);
});
