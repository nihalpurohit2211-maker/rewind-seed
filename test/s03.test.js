import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { write, computeRowHash } from '../src/gateway.js';
import { hashToken, authorityOf } from '../src/tokens.js';

// Each test gets a fresh in-memory world seeded through the gateway, so the
// ledger always starts at seq 1..9 and seq 10 is the first test write.
async function fresh() {
  const db = open(':memory:');
  await seed(db);
  return db;
}

test('seed writes exactly nine ledger rows through AG-SEED', async () => {
  const db = await fresh();
  const rows = db.prepare('SELECT * FROM ledger ORDER BY seq').all();
  assert.equal(rows.length, 9);
  assert.deepEqual(
    rows.map((row) => row.seq),
    [1, 2, 3, 4, 5, 6, 7, 8, 9]
  );
  for (const row of rows) {
    assert.equal(row.agent_id, 'AG-SEED');
    assert.equal(row.authority, authorityOf(hashToken('tok_seed_0000')));
  }
  db.close();
});

test('seed hash chain starts at 64 zeros and links each row', async () => {
  const db = await fresh();
  const rows = db.prepare('SELECT * FROM ledger ORDER BY seq').all();
  assert.equal(rows[0].prev_hash, '0'.repeat(64));
  for (let i = 0; i < rows.length; i += 1) {
    if (i > 0) assert.equal(rows[i].prev_hash, rows[i - 1].hash);
    assert.equal(computeRowHash(rows[i]), rows[i].hash);
  }
  db.close();
});

test('write with tok_bill_c4a9 appends seq 10 as AG-BILL', async () => {
  const db = await fresh();
  const result = write(db, {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'payable',
    value: 19116,
    source_doc: 'PO-1042',
    // A caller-supplied agent id must be ignored entirely.
    agent_id: 'AG-PAY',
  });

  assert.equal(result.seq, 10);
  assert.equal(result.agent_id, 'AG-BILL');
  assert.equal(result.authority, authorityOf(hashToken('tok_bill_c4a9')));

  const row = db.prepare('SELECT * FROM ledger WHERE seq = 10').get();
  assert.equal(row.agent_id, 'AG-BILL');
  assert.equal(row.authority, authorityOf(hashToken('tok_bill_c4a9')));
  assert.equal(row.tool, 'update_invoice');
  assert.equal(row.entity, 'INV-1042');
  assert.equal(row.field, 'payable');
  assert.equal(row.new, '19116');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, 10);

  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get('INV-1042');
  assert.equal(invoice.payable, 19116);
  db.close();
});

test('unknown token is rejected', async () => {
  const db = await fresh();
  assert.throws(
    () =>
      write(db, {
        token: 'tok_nope_0000',
        tool: 'update_invoice',
        entity: 'INV-1042',
        field: 'payable',
        value: 1,
        source_doc: 'PO-1042',
      }),
    /unknown token/i
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, 9);
  db.close();
});

test('quarantined agent is rejected', async () => {
  const db = await fresh();
  db.prepare("UPDATE agents SET status = 'quarantined' WHERE id = 'AG-BILL'").run();
  assert.throws(
    () =>
      write(db, {
        token: 'tok_bill_c4a9',
        tool: 'update_invoice',
        entity: 'INV-1042',
        field: 'payable',
        value: 19116,
        source_doc: 'PO-1042',
      }),
    /not active/i
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, 9);
  db.close();
});

test('unpermitted field is rejected', async () => {
  const db = await fresh();
  // AG-BILL holds only `invoices`; writing a PO column is off-permission.
  assert.throws(
    () =>
      write(db, {
        token: 'tok_bill_c4a9',
        tool: 'approve_po',
        entity: 'PO-1042',
        field: 'qty',
        value: 41,
        source_doc: 'ORD-1042',
      }),
    /no permission/i
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, 9);
  db.close();
});

test('consecutive writes are seq-monotonic', async () => {
  const db = await fresh();
  const first = write(db, {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 41,
    source_doc: 'PO-1042',
  });
  const second = write(db, {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'net',
    value: 16201,
    source_doc: 'PO-1042',
  });
  assert.equal(first.seq, 10);
  assert.equal(second.seq, 11);
  assert.ok(second.seq > first.seq);
  const stored = db.prepare('SELECT prev_hash FROM ledger WHERE seq = 11').get();
  assert.equal(stored.prev_hash, first.hash);
  db.close();
});

test('computeRowHash from a stored ledger row matches the stored hash', async () => {
  const db = await fresh();
  write(db, {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'payable',
    value: 19116,
    source_doc: 'PO-1042',
  });
  const row = db.prepare('SELECT * FROM ledger WHERE seq = 10').get();
  assert.equal(computeRowHash(row), row.hash);
  db.close();
});
