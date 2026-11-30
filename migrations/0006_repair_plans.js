export const id = 6;
export const name = 'repair_plans';

// Phase 3 engine table that was never added as a migration: repair_plans
// stores proposed recovery plans (plan_id, plan_hash, plan JSON, proposer,
// status, timestamps) so that approve_plan/execute_plan can verify a plan by
// its hash and freshness. Kept separate from the business ledger and the
// control chain.

const REPAIR_PLANS = `
CREATE TABLE IF NOT EXISTS repair_plans (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  plan_hash TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  proposer TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','rejected','superseded')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
`;

const REPAIR_PLAN_INCIDENT_INDEX =
  "CREATE INDEX IF NOT EXISTS repair_plans_incident_idx ON repair_plans (incident_id)";
const REPAIR_PLAN_HASH_INDEX =
  "CREATE UNIQUE INDEX IF NOT EXISTS repair_plans_plan_hash_unique ON repair_plans (plan_hash)";

export function up(db) {
  db.exec(REPAIR_PLANS);
  db.exec(REPAIR_PLAN_INCIDENT_INDEX);
  db.exec(REPAIR_PLAN_HASH_INDEX);
}

export default { up };
