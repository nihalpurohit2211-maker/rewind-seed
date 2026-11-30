// ---------------------------------------------------------------------------
// Block action class engine (P4-10).
//
// block_action_class pairs an action class with a mode:
//   stop-new   - refuse any new write matching the class/entity/field
//   drain-queued - allow already-queued writes but refuse new ones
//
// gateway.write consults this table and refuses a blocked write. Quarantine
// itself remains ledgered via gateway.write (P2-05).
// ---------------------------------------------------------------------------

function nowTs(at) {
  return at || new Date().toISOString();
}

function nextBlockId() {
  return `BLK-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

const MODES = Object.freeze(['stop-new', 'drain-queued']);

function isMode(mode) {
  return MODES.includes(mode);
}

// ---------------------------------------------------------------------------
// blockActionClass
// ---------------------------------------------------------------------------

/**
 * Block an action class. Creates a block_action_classes row so gateway.write
 * will refuse matching writes.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ action_class: string, entity?: string, field?: string, mode: string, reason: string, owner: string, expiresAt?: string }} input
 * @returns {{ id: string, action_class: string, mode: string }}
 */
export function blockActionClass(db, {
  action_class,
  entity,
  field,
  mode,
  reason,
  owner,
  expiresAt,
}) {
  if (!isMode(mode)) {
    const error = new Error(`block: invalid mode "${mode}"`);
    error.code = 'INVALID_BLOCK_MODE';
    throw error;
  }
  const id = nextBlockId();
  const createdAt = nowTs();

  db.prepare(
    `INSERT INTO block_action_classes
       (id, action_class, entity, field, mode, reason, owner, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, action_class, entity, field, mode, reason, owner, createdAt, expiresAt);

  return { id, action_class, mode };
}

// ---------------------------------------------------------------------------
// isBlocked
// ---------------------------------------------------------------------------

/**
 * Check whether a write is blocked by an active block_action_class.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ action_class: string, entity: string, field: string }} input
 * @returns {{ blocked: boolean, block?: { id, mode, reason } }}
 */
export function isBlocked(db, { action_class, entity, field }) {
  // Most specific match first: exact entity+field+class, then class-only.
  const row = db
    .prepare(
      `SELECT * FROM block_action_classes
       WHERE action_class = ? AND entity = ? AND field = ?
       AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(action_class, entity, field, new Date().toISOString());

  if (row) {
    return { blocked: true, block: { id: row.id, mode: row.mode, reason: row.reason } };
  }

  const classRow = db
    .prepare(
      `SELECT * FROM block_action_classes
       WHERE action_class = ? AND entity IS NULL AND field IS NULL
       AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(action_class, new Date().toISOString());

  if (classRow) {
    return { blocked: true, block: { id: classRow.id, mode: classRow.mode, reason: classRow.reason } };
  }

  return { blocked: false };
}

export { MODES };
export default { blockActionClass, isBlocked, MODES };
