export const id = 10;
export const name = 'external_effects';

// Phase 4: external_effects table (PRD EXE-06). External effects are
// first-class objects with id, incident, type, target ref, class, state
// (pending_human / compensated / confirmed_irreversible / unknown), owner and
// evidence ref. f1 records PAY-1042; no path rewrites the payment.

const EXTERNAL_EFFECTS = `
CREATE TABLE IF NOT EXISTS external_effects (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL,
  type TEXT NOT NULL,
  target_ref TEXT NOT NULL,
  class TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending_human' CHECK (state IN ('pending_human','compensated','confirmed_irreversible','unknown')),
  owner TEXT NOT NULL,
  evidence_ref TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
`;

const EXTERNAL_EFFECTS_INCIDENT_INDEX =
  "CREATE INDEX IF NOT EXISTS external_effects_incident_idx ON external_effects (incident_id)";

export function up(db) {
  db.exec(EXTERNAL_EFFECTS);
  db.exec(EXTERNAL_EFFECTS_INCIDENT_INDEX);
}

export default { up };
