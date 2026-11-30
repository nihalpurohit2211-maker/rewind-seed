export const id = 13;
export const name = 'commerce_pack';

// Phase 4: commerce pack migration 0013 (PRD P4-11). c_communications and
// c_shipments pending-dispatch queues with B-05 kill switch: the kill switch
// stops irreversible dispatch before send. C-01..C-03 scenarios exercise the
// queue and kill switch.

const C_COMMUNICATIONS = `
CREATE TABLE IF NOT EXISTS c_communications (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('email','sms','letter','call')),
  target TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','dispatched','blocked','failed')),
  kill_switch TEXT NOT NULL DEFAULT 'off' CHECK (kill_switch IN ('off','on')),
  created_at TEXT NOT NULL,
  dispatched_at TEXT
);
`;

const C_SHIPMENTS = `
CREATE TABLE IF NOT EXISTS c_shipments (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL,
  carrier TEXT NOT NULL,
  tracking TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','dispatched','blocked','failed')),
  kill_switch TEXT NOT NULL DEFAULT 'off' CHECK (kill_switch IN ('off','on')),
  created_at TEXT NOT NULL,
  dispatched_at TEXT
);
`;

const C_COMMUNICATIONS_INCIDENT_INDEX =
  "CREATE INDEX IF NOT EXISTS c_communications_incident_idx ON c_communications (incident_id)";
const C_SHIPMENTS_INCIDENT_INDEX =
  "CREATE INDEX IF NOT EXISTS c_shipments_incident_idx ON c_shipments (incident_id)";

export function up(db) {
  db.exec(C_COMMUNICATIONS);
  db.exec(C_SHIPMENTS);
  db.exec(C_COMMUNICATIONS_INCIDENT_INDEX);
  db.exec(C_SHIPMENTS_INCIDENT_INDEX);
}

export default { up };
