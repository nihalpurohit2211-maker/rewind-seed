import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario as runAgentScenario, SCENARIOS } from '../src/agents.js';
import { runScenario as runLabScenario, compareRuns } from '../src/lab/runner.js';
import { injectFault } from '../src/lab/faults.js';
import { dispatchItem } from '../src/engine/dispatch.js';

const SCENARIO_B_01 = [
  { token: 'tok_bill_c4a9', tool: 'update_invoice', entity: 'INV-1042', field: 'qty', value: 40, source_doc: 'PO-1042' },
  { token: 'tok_bill_c4a9', tool: 'update_invoice', entity: 'INV-1042', field: 'net', value: 16200, source_doc: 'PO-1042' },
  { token: 'tok_bill_c4a9', tool: 'update_invoice', entity: 'INV-1042', field: 'tax', value: 2916, source_doc: 'PO-1042' },
  { token: 'tok_bill_c4a9', tool: 'update_invoice', entity: 'INV-1042', field: 'payable', value: 19116, source_doc: 'PO-1042' },
];

function freshDb(prefix = 'rewind-s84-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const dbPath = join(dir, 'world.db');
  return { dir, dbPath };
}

function fakeProvider() {
  const calls = [];
  return {
    calls,
    send: async (payload) => {
      calls.push(payload);
      return { ok: true, outcome: 'success' };
    },
  };
}

test('lab: runner passes deterministic clock() timestamps into write() [P3-12]', (t) => {
  const { dir, dbPath } = freshDb('rewind-s84-clock-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const baseMs = Date.parse('2026-12-01T10:00:00.000Z');
  let step = 0;
  const result = runLabScenario({
    dbPath,
    scenario: SCENARIO_B_01,
    injectables: {
      clock: () => baseMs + step++ * 1000,
    },
  });

  assert.equal(result.writes.length, SCENARIO_B_01.length);
  assert.equal(result.alerts.length, 0);

  const db = open(dbPath);
  try {
    const rows = db.prepare('SELECT seq, at FROM ledger WHERE seq > 9 ORDER BY seq').all();
    assert.equal(rows.length, SCENARIO_B_01.length);
    for (let i = 0; i < rows.length; i++) {
      assert.equal(rows[i].at, new Date(baseMs + i * 1000).toISOString());
    }
  } finally {
    db.close();
  }
});

test('lab: runner skips dropped writes cleanly [P3-12]', (t) => {
  const { dir, dbPath } = freshDb('rewind-s84-drop-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const droppedScenario = [
    SCENARIO_B_01[0],
    { ...SCENARIO_B_01[1], value: injectFault('drop', SCENARIO_B_01[1].value) },
    SCENARIO_B_01[2],
    SCENARIO_B_01[3],
  ];

  const result = runLabScenario({
    dbPath,
    scenario: droppedScenario,
    injectables: { clock: () => Date.parse('2026-12-01T10:00:00.000Z') },
  });

  assert.equal(result.writes.length, 3);
  assert.equal(result.alerts.filter((a) => a.error).length, 0);
});

test('lab: compareRuns detects alert differences by (rule_id, entity, field, status) not id [P3-12]', () => {
  const cleanRun = {
    alerts: [
      { id: 'A-1', rule_id: 'INV-QTY-MATCH', entity: 'INV-1042', field: 'qty', status: 'open' },
    ],
    writes: [{ entity: 'INV-1042', field: 'qty', new: 40 }],
  };
  const faultedRun = {
    alerts: [
      { id: 'A-1', rule_id: 'INV-NET-BASE', entity: 'INV-1042', field: 'net', status: 'open' },
    ],
    writes: [{ entity: 'INV-1042', field: 'qty', new: 40 }],
  };

  const diff = compareRuns(cleanRun, faultedRun);
  assert.equal(diff.alertDiff.length, 2);
  assert.equal(diff.writeDiff.length, 0);
});

test('lab: compareRuns detects writeDiff multiplicity and both directions [P3-12]', () => {
  const cleanRun = {
    alerts: [],
    writes: [
      { entity: 'INV-1042', field: 'qty', new: 40 },
      { entity: 'INV-1042', field: 'net', new: 16200 },
    ],
  };
  // Faulted has duplicate qty=40 and is missing net=16200
  const faultedRun = {
    alerts: [],
    writes: [
      { entity: 'INV-1042', field: 'qty', new: 40 },
      { entity: 'INV-1042', field: 'qty', new: 40 },
    ],
  };

  const diff = compareRuns(cleanRun, faultedRun);
  assert.equal(diff.writeDiff.length, 2);
  assert.ok(diff.writeDiff.some((w) => w.field === 'qty' && w.new === 40));
  assert.ok(diff.writeDiff.some((w) => w.field === 'net' && w.new === 16200));
});

test('agents: f4 multi-fault cascading and cross-source scenario [INV-ENTITY-SOURCE]', (t) => {
  const { dir, dbPath } = freshDb('rewind-s84-f4-');
  const db = open(dbPath);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  seed(db);

  assert.ok(Array.isArray(SCENARIOS.f4), 'SCENARIOS.f4 should be defined');
  const summary = runAgentScenario(db, 'f4');
  assert.equal(summary.id, 'f4');
  assert.equal(summary.writes, 21);

  const alerts = db.prepare('SELECT rule_id, entity, field FROM alerts ORDER BY id').all();
  const ruleIds = new Set(alerts.map((a) => a.rule_id));
  assert.ok(ruleIds.has('INV-ENTITY-SOURCE'), 'f4 should trip INV-ENTITY-SOURCE');
  assert.ok(ruleIds.has('INV-QTY-MATCH'), 'f4 should trip INV-QTY-MATCH');
  assert.ok(ruleIds.has('INV-NET-BASE'), 'f4 should trip INV-NET-BASE');
  assert.ok(ruleIds.has('INV-ONE-PAYMENT'), 'f4 should trip INV-ONE-PAYMENT');

  const payments = db.prepare('SELECT id FROM payments WHERE invoice_id = ? ORDER BY id').all('INV-1042');
  assert.deepEqual(payments.map((p) => p.id), ['PAY-1042', 'PAY-1042-B']);

  const inv1017 = db.prepare('SELECT payable FROM invoices WHERE id = ?').get('INV-1017');
  assert.equal(inv1017.payable, 9558);
});

test('agents: c1 mixed legitimate writes, policy block, and commerce kill-switch [P4-10] [P4-11]', async (t) => {
  const { dir, dbPath } = freshDb('rewind-s84-c1-');
  const db = open(dbPath);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  seed(db);

  assert.ok(Array.isArray(SCENARIOS.c1), 'SCENARIOS.c1 should be defined');
  const summary = runAgentScenario(db, 'c1');
  assert.equal(summary.id, 'c1');
  assert.equal(summary.writes, 7);
  assert.equal(summary.blocked, 1);

  // Legitimate writes succeeded with zero alerts
  const inv1017 = db.prepare('SELECT payable FROM invoices WHERE id = ?').get('INV-1017');
  assert.equal(inv1017.payable, 9558);
  const alerts = db.prepare('SELECT * FROM alerts').all();
  assert.equal(alerts.length, 0);

  // PAY-1042.amount was blocked by policy
  const pay1042 = db.prepare('SELECT * FROM payments WHERE id = ?').get('PAY-1042');
  assert.equal(pay1042, undefined);

  // Commerce queue items: *-ALLOW dispatch once, *-BLOCK are blocked pre-dispatch
  const commProvider = fakeProvider();
  const cAllow1 = await dispatchItem(db, { table: 'c_communications', id: 'C-ALLOW', provider: commProvider });
  const cAllow2 = await dispatchItem(db, { table: 'c_communications', id: 'C-ALLOW', provider: commProvider });
  const cBlock = await dispatchItem(db, { table: 'c_communications', id: 'C-BLOCK', provider: commProvider });

  assert.equal(cAllow1.dispatched, true);
  assert.equal(cAllow2.dispatched, false);
  assert.equal(cAllow2.alreadySent, true);
  assert.equal(cBlock.dispatched, false);
  assert.equal(cBlock.blocked, true);
  assert.equal(commProvider.calls.length, 1);

  const shipProvider = fakeProvider();
  const sAllow1 = await dispatchItem(db, { table: 'c_shipments', id: 'S-ALLOW', provider: shipProvider });
  const sAllow2 = await dispatchItem(db, { table: 'c_shipments', id: 'S-ALLOW', provider: shipProvider });
  const sBlock = await dispatchItem(db, { table: 'c_shipments', id: 'S-BLOCK', provider: shipProvider });

  assert.equal(sAllow1.dispatched, true);
  assert.equal(sAllow2.dispatched, false);
  assert.equal(sAllow2.alreadySent, true);
  assert.equal(sBlock.dispatched, false);
  assert.equal(sBlock.blocked, true);
  assert.equal(shipProvider.calls.length, 1);
});
