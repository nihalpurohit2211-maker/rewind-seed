import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { write } from '../src/gateway.js';
import { evaluateWrite } from '../src/alerts.js';
import { reconcileWorld } from '../src/alerts.js';

const TOK = { BILL: 'tok_bill_c4a9' };

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p307-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  return { db, dir };
}

function alertRows(db) {
  return db
    .prepare(
      'SELECT id, rule_id, entity, field, first_bad_seq, status FROM alerts ORDER BY rowid'
    )
    .all();
}

function run(db, input) {
  return write(db, input, { evaluate: evaluateWrite });
}

test('detection: upstream-change re-evaluation — writing discount re-checks net [DET-01 DET-02]', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // INV-1042 seeded with discount=1800, net=16200. Write discount to a wrong
  // value: the discount rule breaks immediately, and net (= approved_total -
  // discount) is derived from discount, so a full reconciliation re-evaluates
  // net too.
  const writeResult = write(db, {
    token: TOK.BILL,
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'discount',
    value: 9999,
    source_doc: 'PO-1042',
  });
  assert.equal(writeResult.seq, 10, 'discount write lands at seq 10');

  // evaluateWrite alone only re-checks the touched field; net is downstream
  // and is only caught by reconcile_world's full re-evaluation.
  const reconciled = reconcileWorld(db, { actor: 'AG-CONTROL' });
  assert.equal(reconciled.status, 'completed');
  assert.ok(reconciled.rules_evaluated > 0, 'reconcile_world evaluates rules');
  assert.ok(reconciled.rules_failing > 0, 'some rules fail after upstream change');

  // Both discount and net fail once reconcile_world re-evaluates downstream.
  const ruleIds = alertRows(db).map((r) => r.rule_id);
  assert.ok(
    ruleIds.includes('INV-DISCOUNT-BASE'),
    'discount rule fires on upstream change'
  );
  assert.ok(
    ruleIds.includes('INV-NET-BASE'),
    'net rule re-evaluated by reconcile_world due to upstream discount change'
  );
});

test('reconcile_world records a scan_run and returns rule results [DET-01 DET-02]', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const result = reconcileWorld(db, { actor: 'AG-CONTROL' });
  assert.equal(result.status, 'completed');
  assert.equal(result.rules_evaluated, 16, '8 rules x 2 invoices');
  assert.equal(typeof result.scan_id, 'string');
  assert.ok(result.scan_id.startsWith('scan-'));

  const scan = db
    .prepare('SELECT * FROM scan_runs WHERE id = ?')
    .get(result.scan_id);
  assert.ok(scan, 'scan_run row recorded');
  assert.equal(scan.rules_evaluated, 16);
  assert.equal(scan.status, 'completed');

  // No scans before reconcile → business unknown; after → derived from scan.
  const before = db
    .prepare('SELECT COUNT(*) AS n FROM scan_runs')
    .get().n;
  assert.equal(before, 1);
  db.close();
});
