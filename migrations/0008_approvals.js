export const id = 8;
export const name = 'approvals';

// Phase 4: the approvals table. An approval is a control-plane decision bound
// to a plan_hash: the approver must be distinct from the proposer, the plan
// hash must match the stored plan, and the plan must be fresh (within its TTL
// of 24h). Approvals are recorded as control events (control.js is the sole
// writer of control_events).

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

export function up(db) {
  db.exec(APPROVALS);
  db.exec(APPROVALS_PLAN_INDEX);
}

export default { up };
