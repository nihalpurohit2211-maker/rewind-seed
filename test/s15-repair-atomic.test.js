import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { rules } from '../src/rules.js';
import { markEffectResolved } from '../src/engine/effects.js';
import { verifyReceipt } from '../src/receipt.js';
import { tools } from '../src/tools.js';

// A fresh, seeded in-memory world with the f1 scenario applied. The seed owns
// seq 1..9, so the scenario writes are seq 10..28 and the repair starts at 29.
const opened = [];

async function freshF1() {
  const db = open(':memory:');
  opened.push(db);
  await seed(db);
  runScenario(db, 'f1');
  return db;
}

// Aborts the tax write of the repair (seq 31), after qty (29) and net (30) have
// already been written. A correct transaction rolls all three back.
const INJECT_TRIGGER = `CREATE TRIGGER inject BEFORE INSERT ON ledger
  WHEN NEW.agent_id='AG-REPAIR' AND NEW.field='tax'
  BEGIN SELECT RAISE(ABORT,'injected'); END;`;

after(() => {
  for (const db of opened) db.close();
});

test('an injected mid-repair failure rolls back every write', async () => {
  const db = await freshF1();
  db.exec(INJECT_TRIGGER);

  assert.throws(() => repair(db, 'A-1'), /injected/);

  // Nothing survives: the qty and net writes before the tax abort are gone too.
  const ledgerCount = db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;
  assert.equal(ledgerCount, 28);

  const invoice = db
    .prepare(
      "SELECT qty, net, tax, payable FROM invoices WHERE id = 'INV-1042'"
    )
    .get();
  assert.deepEqual(invoice, {
    qty: 180,
    net: 81000,
    tax: 14580,
    payable: 95580,
  });

  const a1 = db.prepare("SELECT status FROM alerts WHERE id = 'A-1'").get();
  const a2 = db.prepare("SELECT status FROM alerts WHERE id = 'A-2'").get();
  assert.equal(a1.status, 'open');
  assert.equal(a2.status, 'open');

  // The two f1 alerts opened their incidents at alert-open inside the write
  // transaction; the failed repair wrote nothing on top of them.
  const incidents = db.prepare('SELECT id, state FROM incidents ORDER BY id').all();
  assert.deepEqual(
    incidents.map((i) => i.id),
    ['INC-A-1', 'INC-A-2'],
    'incidents exist from alert-open, untouched by the rolled-back repair'
  );
  assert.equal(incidents[0].state, 'open');
});

test('after the trigger is dropped, repair commits seqs 29-32 and the contract holds', async () => {
  const db = await freshF1();

  // Prove the injected failure first, then remove it and repair again.
  db.exec(INJECT_TRIGGER);
  assert.throws(() => repair(db, 'A-1'), /injected/);
  db.exec('DROP TRIGGER inject');

  const result = repair(db, 'A-1');

  const rows = db
    .prepare(
      `SELECT seq, field, new FROM ledger WHERE seq BETWEEN 29 AND 32 ORDER BY seq`
    )
    .all();
  assert.deepEqual(rows, [
    { seq: 29, field: 'qty', new: '40' },
    { seq: 30, field: 'net', new: '16200' },
    { seq: 31, field: 'tax', new: '2916' },
    { seq: 32, field: 'payable', new: '19116' },
  ]);

  assert.equal(result.preserved, 15);
  assert.equal(result.recomputed, 3);
  assert.equal(result.repaired, 1);
  assert.equal(result.lost, 0);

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

  const payment = db
    .prepare("SELECT amount FROM payments WHERE id = 'PAY-1042'")
    .get();
  assert.equal(payment.amount, 95580);

  assert.equal(result.receipt_id, 'R-1-32');
  assert.deepEqual(verifyReceipt(db, 1, 32), { ok: true, rows: 32 });
});

test('rollback_agent maps a thrown repair to isError with the rollback prefix', async () => {
  const db = await freshF1();
  db.exec(INJECT_TRIGGER);

  const tool = tools.find((candidate) => candidate.name === 'rollback_agent');
  const result = await tool.handler(db, { alert_id: 'A-1' });

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.startsWith('repair failed and was rolled back: '));
  assert.match(result.content[0].text, /injected/);

  // The tool path rolled back too.
  const ledgerCount = db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;
  assert.equal(ledgerCount, 28);
});
