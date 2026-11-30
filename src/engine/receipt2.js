// ---------------------------------------------------------------------------
// Receipt v2 (P4-07).
//
// Receipt v2 binds: ledger range hash, control-chain range hash, plan hash,
// approver principal, policy and rule versions, evidence refs and gaps,
// actions and results, verification results, preserved operations,
// external-effect classes, remaining risks (PRD VER-03). A receipt never
// claims reversal of an external effect when only compensation occurred
// (PRD VER-04). Receipt v1 (rollback_agent) is unchanged: 32 rows for f1;
// v2 adds decision records without changing ledger seqs (PRD VER-05).
// ---------------------------------------------------------------------------

import { appendControlEvent } from '../control.js';
import { verifyChain } from '../receipt.js';
import { createHash } from 'node:crypto';

const ZERO_HASH = '0'.repeat(64);

function nowTs(at) {
  return at || new Date().toISOString();
}

function nextReceiptId() {
  return `R2-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Mint a receipt v2 over a recovery incident. Stores the receipt in
 * recovery_receipts and records a control event. Does not alter ledger seqs
 * (v1 unchanged).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ incidentId: string, planId: string, planHash: string, approverPrincipal: string, policyVersion: string, ruleVersions: string, ledgerFromSeq: number, ledgerToSeq: number, controlFromSeq: number, controlToSeq: number, evidenceRefs: string[], actionsAndResults: object, verificationResult: string, preservedOperations: number, externalEffectClasses: string[], remainingRisks: string[], compensationWording?: string, at?: string }} input
 * @returns {{ receipt_id: string, id: string }}
 */
export function mintReceiptV2(db, {
  incidentId,
  planId,
  planHash,
  approverPrincipal,
  policyVersion,
  ruleVersions,
  ledgerFromSeq,
  ledgerToSeq,
  controlFromSeq,
  controlToSeq,
  evidenceRefs,
  actionsAndResults,
  verificationResult,
  preservedOperations,
  externalEffectClasses,
  remainingRisks,
  compensationWording = 'no reversal claimed',
  at,
}) {
  const id = nextReceiptId();
  const createdAt = nowTs(at);

  // Ledger range hash: hash of the canonical ledger range.
  const ledgerRangeHash = rangeHash(db, 'ledger', ledgerFromSeq, ledgerToSeq);
  // Control-chain range hash: hash of the canonical control_events range.
  const controlRangeHash = rangeHash(db, 'control_events', controlFromSeq, controlToSeq);

  const ruleVersionsStr = Array.isArray(ruleVersions) ? ruleVersions.join(',') : String(ruleVersions);
  const evidenceRefsStr = JSON.stringify(evidenceRefs);
  const actionsAndResultsStr = JSON.stringify(actionsAndResults);
  const externalEffectClassesStr = JSON.stringify(externalEffectClasses);
  const remainingRisksStr = JSON.stringify(remainingRisks);

  // Compensation wording guard (VER-04): a receipt must never claim reversal
  // of an external effect when only compensation occurred.
  const cw = String(compensationWording || '');
  if (cw.toLowerCase().includes('reverse') || cw.toLowerCase().includes('rewrite')) {
    const error = new Error(`receipt: compensation wording improperly claims reversal: ${cw}`);
    error.code = 'COMPENSATION_WORDING_VIOLATION';
    throw error;
  }

  db.prepare(
    `INSERT INTO recovery_receipts
       (id, incident_id, plan_id, plan_hash, approver_principal, policy_version,
        rule_versions, ledger_range_hash, control_range_hash, evidence_refs,
        actions_and_results, verification_result, preserved_operations,
        external_effect_classes, remaining_risks, compensation_wording, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id, incidentId, planId, planHash, approverPrincipal, policyVersion,
    ruleVersionsStr, ledgerRangeHash, controlRangeHash, evidenceRefsStr,
    actionsAndResultsStr, verificationResult, preservedOperations,
    externalEffectClassesStr, remainingRisksStr, compensationWording, createdAt
  );

  appendControlEvent(db, {
    event_type: 'mint_receipt_v2',
    actor: approverPrincipal,
    actor_role: 'system',
    ref_type: 'receipt',
    ref_id: id,
    payload: {
      receipt_id: id,
      incident_id: incidentId,
      plan_id: planId,
      plan_hash: planHash,
      ledger_range: [ledgerFromSeq, ledgerToSeq],
      control_range: [controlFromSeq, controlToSeq],
    },
    at: createdAt,
  });

  return { receipt_id: id, id };
}

/**
 * Get a receipt v2 by id.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} receiptId
 * @returns {object|null}
 */
export function getReceipt(db, receiptId) {
  const row = db.prepare('SELECT * FROM recovery_receipts WHERE id = ?').get(receiptId);
  if (!row) return null;
  return {
    id: row.id,
    incident_id: row.incident_id,
    plan_id: row.plan_id,
    plan_hash: row.plan_hash,
    approver_principal: row.approver_principal,
    policy_version: row.policy_version,
    rule_versions: row.rule_versions,
    ledger_range_hash: row.ledger_range_hash,
    control_range_hash: row.control_range_hash,
    evidence_refs: JSON.parse(row.evidence_refs || '[]'),
    actions_and_results: JSON.parse(row.actions_and_results || '{}'),
    verification_result: row.verification_result,
    preserved_operations: row.preserved_operations,
    external_effect_classes: JSON.parse(row.external_effect_classes || '[]'),
    remaining_risks: JSON.parse(row.remaining_risks || '[]'),
    compensation_wording: row.compensation_wording,
    created_at: row.created_at,
  };
}

/**
 * Compute a deterministic range hash over a table's rows ordered by rowid
 * from fromSeq to toSeq inclusive, using each row's stored hash chained
 * together.
 */
function rangeHash(db, table, fromSeq, toSeq) {
  const parts = [];
  for (let seq = fromSeq; seq <= toSeq; seq += 1) {
    const row = db.prepare(`SELECT hash FROM ${table} WHERE rowid = ?`).get(seq);
    if (row) parts.push(row.hash);
  }
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

export default { mintReceiptV2, getReceipt };
