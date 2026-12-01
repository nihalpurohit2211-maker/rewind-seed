import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { write, REJECTION_REASONS } from '../src/gateway.js';
import { evaluateWrite } from '../src/alerts.js';
import { verifyReceipt } from '../src/receipt.js';
import { setSink } from '../src/log.js';

// Capture structured log lines for the whole file. `log()` reads LOG_LEVEL at
// call time, so setting it here is enough.
process.env.LOG_LEVEL = 'debug';

const dir = mkdtempSync(join(tmpdir(), 'rewind-gateway-tx-'));
const opened = [];

async function fresh(name) {
  const db = open(join(dir, `${name}.db`));
  await seed(db);
  opened.push(db);
  return db;
}

let lines = [];

function capture() {
  lines = [];
  setSink((line) => lines.push(line));
  return lines;
}

function events(name) {
  return lines
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.event === name);
}

function ledgerCount(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;
}

afterEach(() => {
  setSink(null);
});

after(() => {
  for (const db of opened) {
    try {
      db.close();
    } catch {
      // already closed by a test
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

// The f1 seq-10 write exactly as src/agents.js issues it: BillingBot overrides
// the invoice quantity, and the S4 rule hook runs inside the write.
function f1Seq10() {
  return {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 180,
    source_doc: 'PO-1042',
  };
}

test('a failure inside the write rolls back the world row, ledger and alerts', async () => {
  capture();
  const db = await fresh('atomic');

  assert.equal(ledgerCount(db), 9);
  const before = db.prepare('SELECT qty FROM invoices WHERE id = ?').get('INV-1042');
  // Seq 6 set the invoice qty to 40; seq 10 tries to make it 180.
  assert.equal(before.qty, 40);

  db.exec(
    "CREATE TRIGGER boom BEFORE INSERT ON alerts BEGIN SELECT RAISE(ABORT,'boom'); END;"
  );

  assert.throws(
    () => write(db, f1Seq10(), { at: '2026-11-28T00:01:00.000Z', evaluate: evaluateWrite }),
    /boom/
  );

  // Nothing from the failed write survives: no ledger row, no qty change, no
  // alert. The world is exactly where the seed left it.
  assert.equal(ledgerCount(db), 9);
  const after = db.prepare('SELECT qty FROM invoices WHERE id = ?').get('INV-1042');
  assert.equal(after.qty, 40);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM alerts').get().n, 0);

  db.exec('DROP TRIGGER boom');
});

test('each rejection reason leaves the ledger unchanged and is logged', async () => {
  capture();
  assert.deepEqual(Object.values(REJECTION_REASONS).sort(), [
    'agent_quarantined',
    'bad_input',
    'blocked_by_policy',
    'no_permission',
    'unknown_token',
  ]);

  const cases = [
    {
      name: 'unknown_token',
      reason: 'unknown_token',
      setup: () => {},
      input: {
        token: 'tok_nope_0000',
        tool: 'update_invoice',
        entity: 'INV-1042',
        field: 'qty',
        value: 41,
        source_doc: 'PO-1042',
      },
      message: /unknown token/i,
    },
    {
      name: 'agent_quarantined',
      reason: 'agent_quarantined',
      setup: (db) => {
        db.prepare("UPDATE agents SET status = 'quarantined' WHERE id = 'AG-BILL'").run();
      },
      input: {
        token: 'tok_bill_c4a9',
        tool: 'update_invoice',
        entity: 'INV-1042',
        field: 'qty',
        value: 41,
        source_doc: 'PO-1042',
      },
      message: /not active/i,
    },
    {
      name: 'no_permission',
      reason: 'no_permission',
      setup: () => {},
      input: {
        token: 'tok_pay_2e6d',
        tool: 'update_invoice',
        entity: 'INV-1042',
        field: 'qty',
        value: 41,
        source_doc: 'PO-1042',
      },
      message: /no permission/i,
    },
    {
      name: 'bad_input',
      reason: 'bad_input',
      setup: () => {},
      input: {
        token: 'tok_bill_c4a9',
        tool: 'update_invoice',
        entity: 'INV-1042',
        field: 'qty',
        value: 'abc',
        source_doc: 'PO-1042',
      },
      message: /not a number/i,
    },
  ];

  for (const item of cases) {
    const db = await fresh(`reject-${item.name}`);
    const before = ledgerCount(db);
    item.setup(db);

    lines = [];
    assert.throws(() => write(db, item.input), item.message);

    assert.equal(ledgerCount(db), before, `${item.name} must not append a ledger row`);
    const logged = events('write.rejected');
    assert.equal(logged.length, 1, `${item.name} must log one write.rejected line`);
    assert.equal(logged[0].reason, item.reason);
  }
});

test('100 sequential writes are contiguous and verify as a receipt', async () => {
  capture();
  const db = await fresh('hundred');

  const seqs = [];
  for (let i = 1; i <= 100; i += 1) {
    const result = write(
      db,
      {
        token: 'tok_ord_7f31',
        tool: 'update_order',
        entity: 'ORD-1042',
        field: 'qty',
        value: i,
        source_doc: 'ORD-1042',
      },
      { evaluate: evaluateWrite }
    );
    seqs.push(result.seq);
  }

  assert.deepEqual(
    seqs,
    Array.from({ length: 100 }, (_, i) => 10 + i)
  );

  const head = db.prepare('SELECT MAX(seq) AS seq FROM ledger').get().seq;
  assert.equal(head, 109);

  const verify = verifyReceipt(db, 1, head);
  assert.equal(verify.ok, true);
  assert.equal(verify.rows, 109);
});
