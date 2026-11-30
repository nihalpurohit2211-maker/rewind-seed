import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';

const TOK = {
  BILL: 'tok_bill_c4a9',
  PAY: 'tok_pay_2e6d',
  ORD: 'tok_ord_7f31',
  AUD: 'tok_aud_5d2c',
};

function bill(entity, field, value, source_doc = 'PO-1042') {
  return { token: TOK.BILL, tool: 'update_invoice', entity, field, value, source_doc };
}

// Each scenario gets a fresh, seeded in-memory world; every DB is closed once,
// in the after hook, so a failure in one test cannot leak a connection.
const openDbs = [];

async function freshScenario(id) {
  const db = open(':memory:');
  openDbs.push(db);
  await seed(db);
  runScenario(db, id);
  return db;
}

// The counterfactual window is the scenario window: head before repair minus
// the alert's first bad seq, inclusive (PLAN §3 D2).
function scenarioWindow(db) {
  const { head } = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS head FROM ledger').get();
  const { firstBadSeq } = db
    .prepare("SELECT first_bad_seq AS firstBadSeq FROM alerts WHERE id = 'A-1'").get();
  return { head, firstBadSeq, window: head - firstBadSeq + 1 };
}

after(() => {
  for (const db of openDbs) db.close();
});

test('f1 counterfactual is 15 / 3 / 1 / 0 over window 19', async () => {
  const db = await freshScenario('f1');

  const { window } = scenarioWindow(db);
  assert.equal(window, 19);

  const result = repair(db, 'A-1');

  assert.equal(result.preserved, 15);
  assert.equal(result.recomputed, 3);
  assert.equal(result.repaired, 1);
  assert.equal(result.lost, 0);
});

test('f3 is 15 / 1 / 1 / 0 over window 17, tax then payable [IMP-04]', async () => {
  const db = await freshScenario('f3');

  // Exactly one alert: the tax base, first seen at seq 10.
  const alerts = db
    .prepare('SELECT id, rule_id, first_bad_seq FROM alerts ORDER BY id')
    .all()
    .map((row) => `${row.id} ${row.rule_id} @${row.first_bad_seq}`);
  assert.deepEqual(alerts, ['A-1 INV-TAX-BASE @10']);

  const { window } = scenarioWindow(db);
  assert.equal(window, 17);

  const result = repair(db, 'A-1');

  // The repair writes the restored tax, then the payable derived from it.
  const writes = db
    .prepare(
      "SELECT field, old, new FROM ledger WHERE agent_id = 'AG-REPAIR' ORDER BY seq"
    )
    .all()
    .map((row) => [row.field, row.old, row.new]);
  assert.deepEqual(writes, [
    ['tax', '3240', '2916'],
    ['payable', '19440', '19116'],
  ]);

  assert.equal(result.preserved, 15);
  assert.equal(result.recomputed, 1);
  assert.equal(result.repaired, 1);
  assert.equal(result.lost, 0);
});

test('the counterfactual identity holds over f1, f2 and f3', async () => {
  for (const id of ['f1', 'f2', 'f3']) {
    const db = await freshScenario(id);

    const { window } = scenarioWindow(db);
    const result = repair(db, 'A-1');

    assert.equal(
      result.preserved + result.recomputed + result.repaired + result.lost,
      window,
      `${id}: preserved + recomputed + repaired + lost should equal window ${window}`
    );
    assert.equal(result.lost, 0, `${id}: lost should be 0`);
  }
});
