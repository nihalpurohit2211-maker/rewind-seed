export const id = 12;
export const name = 'block_action_classes';

// Phase 4: block_action_classes table (P4-10). A block action class pairs an
// action class with a mode: stop-new (refuse new writes) or drain-queued
// (allow already-queued writes but refuse new ones). gateway.write consults
// this table and refuses a blocked write. Quarantine itself remains ledgered
// via gateway.write (P2-05).

const BLOCK_ACTION_CLASSES = `
CREATE TABLE IF NOT EXISTS block_action_classes (
  id TEXT PRIMARY KEY,
  action_class TEXT NOT NULL,
  entity TEXT,
  field TEXT,
  mode TEXT NOT NULL CHECK (mode IN ('stop-new','drain-queued')),
  reason TEXT NOT NULL,
  owner TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT
);
`;

const BLOCK_ACTION_CLASSES_CLASS_INDEX =
  "CREATE INDEX IF NOT EXISTS block_action_classes_class_idx ON block_action_classes (action_class)";
const BLOCK_ACTION_CLASSES_ENTITY_INDEX =
  "CREATE INDEX IF NOT EXISTS block_action_classes_entity_idx ON block_action_classes (entity, field)";

export function up(db) {
  db.exec(BLOCK_ACTION_CLASSES);
  db.exec(BLOCK_ACTION_CLASSES_CLASS_INDEX);
  db.exec(BLOCK_ACTION_CLASSES_ENTITY_INDEX);
}

export default { up };
