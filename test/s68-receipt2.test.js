import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { createIncident, transitionIncident } from '../src/engine/incidents.js';
import { planIncident } from '../src/engine/plan.js';
import { storePlan, approvePlan } from '../src/engine/approvals.js';
import { mintReceiptV2, getReceipt } from '../src/engine/receipt2.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p407-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
    policyVersion: 'v1',
  });
  transitionIncident(db, 'INC-A-1', 'plan_proposed');
  transitionIncident(db, 'INC-A-1', 'require_approval');
  return { db, dir };
}

async function approvedPlanAndReceiptInputs(db) {
  const { plan } = planIncident(db, 'INC-A-1');
  const ref = storePlan(db, { plan, proposer: 'AG-OPERATOR', at: new Date().toISOString() });
  approvePlan(db, {
    planId: ref.planId,
    plan_hash: ref.plan_hash,
    approver: 'AG-APPROVER',
    approverRole: 'approver',
  });
  return { plan, ref };
}

test('receipt v2: mintReceiptV2 stores and getReceipt retrieves', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  repair(db, 'A-1');
  const { plan, ref } = await approvedPlanAndReceiptInputs(db);

  const result = mintReceiptV2(db, {
    incidentId: 'INC-A-1',
    planId: ref.planId,
    planHash: plan.plan_hash,
    approverPrincipal: 'AG-APPROVER',
    policyVersion: 'v1',
    ruleVersions: ['INV-QTY-MATCH@v1'],
    ledgerFromSeq: 1,
    ledgerToSeq: 32,
    controlFromSeq: 1,
    controlToSeq: 10,
    evidenceRefs: ['INV-1042'],
    actionsAndResults: { actions: 4, results: 'all applied' },
    verificationResult: 'verified',
    preservedOperations: 15,
    externalEffectClasses: ['irreversible'],
    remainingRisks: ['none'],
    compensationWording: 'no reversal claimed',
  });
  assert.ok(result.receipt_id);
  assert.ok(result.id);

  const receipt = getReceipt(db, result.id);
  assert.ok(receipt);
  assert.equal(receipt.id, result.id);
  assert.equal(receipt.incident_id, 'INC-A-1');
  assert.equal(receipt.plan_id, ref.planId);
  assert.equal(receipt.plan_hash, plan.plan_hash);
  assert.equal(receipt.approver_principal, 'AG-APPROVER');
  assert.equal(receipt.policy_version, 'v1');
  assert.ok(receipt.ledger_range_hash);
  assert.ok(receipt.control_range_hash);
  assert.equal(receipt.compensation_wording, 'no reversal claimed');
});

test('receipt v2: getReceipt returns null for missing receipt', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.equal(getReceipt(db, 'R2-NOPE'), null);
});

test('receipt v2: compensation wording guard — never claims reversal', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { plan, ref } = await approvedPlanAndReceiptInputs(db);

  // A receipt that claims reversal should be rejected at the wording level.
  assert.throws(
    () => mintReceiptV2(db, {
      incidentId: 'INC-A-1',
      planId: ref.planId,
      planHash: plan.plan_hash,
      approverPrincipal: 'AG-APPROVER',
      policyVersion: 'v1',
      ruleVersions: [],
      ledgerFromSeq: 1,
      ledgerToSeq: 32,
      controlFromSeq: 1,
      controlToSeq: 10,
      evidenceRefs: [],
      actionsAndResults: {},
      verificationResult: 'compensated',
      preservedOperations: 0,
      externalEffectClasses: ['irreversible'],
      remainingRisks: [],
      compensationWording: 'payment reversed',
    }),
    /compensation wording improperly claims reversal/
  );
});

test('receipt v2: v1 receipt (rollback_agent) unchanged at 32 rows', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  repair(db, 'A-1');

  // The v1 receipt path (rollback_agent) mints R-1-32 over the full ledger.
  const { mintReceipt } = await import('../src/receipt.js');
  const receipt = mintReceipt(db, { from_seq: 1, to_seq: 32 });
  assert.equal(receipt.receipt_id, 'R-1-32');
  assert.equal(receipt.rows, 32);

  // Ledger seqs unchanged: head still 32.
  const head = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
  assert.equal(head, 32);
});
