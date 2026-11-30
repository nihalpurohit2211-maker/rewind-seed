export const id = 5;
export const name = 'control_events';

// Phase 3: the control-plane (decision) hash chain and the incident/evidence
// scan tables. Migrations 0001-0003 are untouched.

const CONTROL_EVENTS = `
CREATE TABLE IF NOT EXISTS control_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  payload TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  at TEXT NOT NULL
);
`;

const CONTROL_UPDATE_TRIGGER =
  "CREATE TRIGGER control_events_no_update BEFORE UPDATE ON control_events BEGIN SELECT RAISE(ABORT,'control_events is append-only'); END";
const CONTROL_DELETE_TRIGGER =
  "CREATE TRIGGER control_events_no_delete BEFORE DELETE ON control_events BEGIN SELECT RAISE(ABORT,'control_events is append-only'); END";

const INCIDENTS_COLUMNS = [
  'ALTER TABLE incidents ADD COLUMN state TEXT NOT NULL DEFAULT \'open\'',
  'ALTER TABLE incidents ADD COLUMN parent_incident_id TEXT',
  'ALTER TABLE incidents ADD COLUMN fault_key TEXT',
  'ALTER TABLE incidents ADD COLUMN policy_version TEXT',
  'ALTER TABLE incidents ADD COLUMN rule_versions TEXT',
  'ALTER TABLE incidents ADD COLUMN opened_seq INTEGER',
  'ALTER TABLE incidents ADD COLUMN basis_seq INTEGER',
  'ALTER TABLE incidents ADD COLUMN owner TEXT',
  'ALTER TABLE incidents ADD COLUMN next_step TEXT',
];

const SCAN_RUNS = `
CREATE TABLE IF NOT EXISTS scan_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  rules_evaluated INTEGER NOT NULL DEFAULT 0,
  rules_passing INTEGER NOT NULL DEFAULT 0,
  rules_failing INTEGER NOT NULL DEFAULT 0
);
`;

const INTEGRATION_EVENTS = `
CREATE TABLE IF NOT EXISTS integration_events (
  id TEXT PRIMARY KEY,
  source_system TEXT NOT NULL,
  source_event_id TEXT NOT NULL,
  received_at TEXT NOT NULL,
  payload TEXT
);
`;

const EVIDENCE_ITEMS = `
CREATE TABLE IF NOT EXISTS evidence_items (
  id TEXT PRIMARY KEY,
  source_system TEXT NOT NULL,
  source_event_id TEXT NOT NULL,
  envelope TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'unknown',
  received_at TEXT NOT NULL
);
`;

export function up(db) {
  db.exec(CONTROL_EVENTS);
  db.exec(CONTROL_UPDATE_TRIGGER);
  db.exec(CONTROL_DELETE_TRIGGER);
  for (const sql of INCIDENTS_COLUMNS) db.exec(sql);
  db.exec(SCAN_RUNS);
  db.exec(INTEGRATION_EVENTS);
  db.exec(EVIDENCE_ITEMS);
}
