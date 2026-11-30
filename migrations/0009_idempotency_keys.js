export const id = 9;
export const name = 'idempotency_keys';

// Phase 4: idempotency keys for execute_plan (PRD EXE-03). Every retriable
// action and every execute call carries a unique key; a repeat returns the
// original result with replayed: true and writes nothing, and concurrent
// duplicates produce exactly one effect.

const IDEMPOTENCY_KEYS = `
CREATE TABLE IF NOT EXISTS idempotency_keys (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  plan_id TEXT NOT NULL,
  executor TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','done','failed')),
  result TEXT,
  at TEXT NOT NULL
);
`;

const IDEMPOTENCY_KEY_INDEX =
  "CREATE UNIQUE INDEX IF NOT EXISTS idempotency_keys_key_unique ON idempotency_keys (key)";

export function up(db) {
  db.exec(IDEMPOTENCY_KEYS);
  db.exec(IDEMPOTENCY_KEY_INDEX);
}

export default { up };
