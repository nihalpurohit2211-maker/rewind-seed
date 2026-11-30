export const id = 8;
export const name = 'approvals';

// Phase 4: the approvals table. An approval is a control-plane decision bound
// to a plan_hash: the approver must be distinct from the proposer, the plan
// hash must match the stored plan, and the plan must be fresh (within its TTL
// of 24h). Approvals are recorded as control events (control.js is the sole
// writer of control_events). Also adds recovery_receipts for receipt v2
// (PRD VER-03 VER-05).

const APPROVALS = `
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  plan_hash TEXT NOT NULL,
  approver TEXT NOT NULL,
  approver_role TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  comment TEXT,
  at TEXT NOT NULL,
  control_event_id TEXT
);
`;

const APPROVALS_PLAN_INDEX =
  "CREATE INDEX IF NOT EXISTS approvals_plan_idx ON approvals (plan_id)";

const RECOVERY_RECEIPTS = `
CREATE TABLE IF NOT EXISTS recovery_receipts (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  plan_hash TEXT NOT NULL,
  approver_principal TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  rule_versions TEXT NOT NULL,
  ledger_range_hash TEXT NOT NULL,
  control_range_hash TEXT NOT NULL,
  evidence_refs TEXT NOT NULL,
  actions_and_results TEXT NOT NULL,
  verification_result TEXT NOT NULL,
  preserved_operations INTEGER NOT NULL DEFAULT 0,
  external_effect_classes TEXT NOT NULL DEFAULT '[]',
  remaining_risks TEXT NOT NULL DEFAULT '[]',
  compensation_wording TEXT NOT NULL DEFAULT 'no reversal claimed',
  created_at TEXT NOT NULL
);
`;

const RECOVERY_RECEIPTS_INCIDENT_INDEX =
  "CREATE INDEX IF NOT EXISTS recovery_receipts_incident_idx ON recovery_receipts (incident_id)";

export function up(db) {
  db.exec(APPROVALS);
  db.exec(APPROVALS_PLAN_INDEX);
  db.exec(RECOVERY_RECEIPTS);
  db.exec(RECOVERY_RECEIPTS_INCIDENT_INDEX);
}

export default { up };
