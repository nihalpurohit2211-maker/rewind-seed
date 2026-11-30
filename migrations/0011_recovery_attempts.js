export const id = 11;
export const name = 'recovery_attempts';

// Phase 4: recovery_attempts table (PRD EXE-08). Every repair/execute attempt
// is recorded as a recovery_attempt with its outcome, so loop limits and
// strategy ladder decisions are based on durable history. Original history
// stays intact: attempts are append-only, never overwrite prior attempts.

const RECOVERY_ATTEMPTS = `
CREATE TABLE IF NOT EXISTS recovery_attempts (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL,
  strategy TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('success','failure','stale_plan','escalated')),
  error TEXT,
  at TEXT NOT NULL
);
`;

const RECOVERY_ATTEMPTS_INCIDENT_INDEX =
  "CREATE INDEX IF NOT EXISTS recovery_attempts_incident_idx ON recovery_attempts (incident_id)";

export function up(db) {
  db.exec(RECOVERY_ATTEMPTS);
  db.exec(RECOVERY_ATTEMPTS_INCIDENT_INDEX);
}

export default { up };
