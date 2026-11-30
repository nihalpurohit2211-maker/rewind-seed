import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runScenario } from '../src/lab/runner.js';
import { refLookup } from '../src/lab/providers.js';
import { injectFault, FAULT_TYPES } from '../src/lab/faults.js';
import { GROUND_TRUTH, groundTruthFor } from '../src/lab/truth.js';

/**
 * Scenario B-01: a normal invoice write sequence through the gateway.
 * Writes to INV-1042 with correct values derived from the ground truth.
 */
const SCENARIO_B_01 = [
  {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 40,
    source_doc: 'PO-1042',
  },
  {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'net',
    value: 16200,
    source_doc: 'PO-1042',
  },
  {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'tax',
    value: 2916,
    source_doc: 'PO-1042',
  },
  {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'payable',
    value: 19116,
    source_doc: 'PO-1042',
  },
];

/**
 * Build a fresh in-memory database path for a lab run.
 */
function freshDbPath() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p312-'));
  return join(dir, 'world.db');
}

/**
 * compare_runs: compare two run results and return the differences.
 *
 * @param {object} cleanRun - result from a clean run
 * @param {object} faultedRun - result from a faulted run
 * @returns {{ alertDiff: number[], writeDiff: object[] }}
 */
function compareRuns(cleanRun, faultedRun) {
  const cleanAlertIds = cleanRun.alerts.map((a) => a.id || a.error);
  const faultedAlertIds = faultedRun.alerts.map((a) => a.id || a.error);
  const alertDiff = faultedAlertIds.filter((id) => !cleanAlertIds.includes(id));

  const cleanWriteKeys = cleanRun.writes.map(
    (w) => `${w.entity}:${w.field}:${w.new}`
  );
  const writeDiff = faultedRun.writes.filter(
    (w) => !cleanWriteKeys.includes(`${w.entity}:${w.field}:${w.new}`)
  );

  return { alertDiff, writeDiff };
}

test('lab: refLookup returns correct ground truth without LAB_FAULTS', () => {
  const record = refLookup('purchase_order', 'PO-1042');
  assert.ok(record, 'PO-1042 should exist in providers');
  assert.equal(record.approved_total, 18000);
  assert.equal(record.discount_rate, 0.1);
  assert.equal(record.tax_rate, 0.18);
});

test('lab: refLookup returns faulted data when LAB_FAULTS is set', () => {
  const oldEnv = process.env.LAB_FAULTS;
  process.env.LAB_FAULTS = '1';
  try {
    const record = refLookup('purchase_order', 'PO-1042');
    assert.ok(record, 'PO-1042 should still exist under faults');
    assert.notEqual(record.approved_total, 18000, 'approved_total should be faulted');
  } finally {
    process.env.LAB_FAULTS = oldEnv;
  }
});

test('lab: injectFault corrupts values', () => {
  assert.equal(injectFault('corrupt_value', 100), 1000);
  assert.equal(injectFault('corrupt_value', 'abc'), 'abc_FAULTED');
  assert.equal(injectFault('drop', 100), undefined);
  assert.equal(injectFault('delay', 100), 100);
});

test('lab: 50 seeded clean runs produce 0 alerts [P3-12]', () => {
  let totalAlerts = 0;
  for (let i = 0; i < 50; i++) {
    const dbPath = freshDbPath();
    const result = runScenario({
      dbPath,
      scenario: SCENARIO_B_01,
      injectables: {
        clock: () => Date.now() + i,
        idGen: () => `seed-${i}`,
      },
    });
    totalAlerts += result.alerts.length;
    rmSync(join(tmpdir(), 'rewind-p312-'), { recursive: true, force: true });
  }
  assert.equal(totalAlerts, 0, `expected 0 alerts across 50 clean runs, got ${totalAlerts}`);
});

test('lab: faulted twin run produces alerts', () => {
  const oldEnv = process.env.LAB_FAULTS;
  process.env.LAB_FAULTS = '1';
  try {
    const dbPath = freshDbPath();
    const result = runScenario({
      dbPath,
      scenario: [
        { ...SCENARIO_B_01[0], value: injectFault('corrupt_value', 40) },
        ...SCENARIO_B_01.slice(1),
      ],
      injectables: {
        clock: () => Date.now(),
        idGen: () => 'faulted-run',
      },
    });
    rmSync(join(tmpdir(), 'rewind-p312-'), { recursive: true, force: true });
    assert.ok(result.alerts.length > 0, 'faulted run should produce alerts');
  } finally {
    process.env.LAB_FAULTS = oldEnv;
  }
});

test('lab: compare_runs detects differences between clean and faulted runs', () => {
  const cleanRun = {
    alerts: [{ id: 'A-1', rule_id: 'INV-QTY-MATCH' }],
    writes: [{ entity: 'INV-1042', field: 'qty', new: 40 }],
  };
  const faultedRun = {
    alerts: [
      { id: 'A-1', rule_id: 'INV-QTY-MATCH' },
      { id: 'A-2', rule_id: 'INV-NET-BASE' },
    ],
    writes: [
      { entity: 'INV-1042', field: 'qty', new: 400 },
      { entity: 'INV-1042', field: 'net', new: 16200 },
    ],
  };

  const diff = compareRuns(cleanRun, faultedRun);
  assert.ok(diff.alertDiff.length > 0, 'should detect new alerts');
  assert.ok(diff.writeDiff.length > 0, 'should detect different writes');
  assert.ok(diff.alertDiff.includes('A-2'), 'A-2 should be in alert diff');
});

test('lab: ground truth module exports correct data', () => {
  const truth = groundTruthFor('INV-1042');
  assert.ok(truth, 'INV-1042 should have ground truth');
  assert.equal(truth.qty, 40);
  assert.equal(truth.net, 16200);

  assert.ok(GROUND_TRUTH.invoices['INV-1042'], 'INV-1042 should be in ground truth invoices');
  assert.ok(GROUND_TRUTH.purchase_orders['PO-1042'], 'PO-1042 should be in ground truth POs');
});

export { compareRuns, SCENARIO_B_01 };
