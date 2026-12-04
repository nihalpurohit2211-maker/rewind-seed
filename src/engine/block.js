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
  expires_at,
}) {
  if (!isMode(mode)) {
    const error = new Error(`block: invalid mode "${mode}"`);
    error.code = 'INVALID_BLOCK_MODE';
    throw error;
  }
  const now = nowTs();
  const effectiveExpiresAt = expiresAt !== undefined ? expiresAt : expires_at;
  if (effectiveExpiresAt !== undefined && effectiveExpiresAt !== null && effectiveExpiresAt !== '') {
    const parsed = Date.parse(effectiveExpiresAt);
    if (Number.isNaN(parsed) || !/^\d{4}-\d{2}-\d{2}T/.test(String(effectiveExpiresAt))) {
      const error = new Error(
        `block: invalid expires_at "${effectiveExpiresAt}" (expected ISO-8601 timestamp)`
      );
      error.code = 'INVALID_EXPIRES_AT';
      throw error;
    }
    const nowMs = Date.parse(now);
    if (parsed <= nowMs) {
      const error = new Error(
        `block: expires_at "${effectiveExpiresAt}" must be in the future`
      );
      error.code = 'EXPIRED_TIMESTAMP';
      throw error;
    }
  }
  const id = nextBlockId();
  const createdAt = now;

  db.prepare(
    `INSERT INTO block_action_classes
       (id, action_class, entity, field, mode, reason, owner, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, action_class, entity, field, mode, reason, owner, createdAt, effectiveExpiresAt || null);

  return { id, action_class, mode };
}

// ---------------------------------------------------------------------------
// isBlocked
// ---------------------------------------------------------------------------

function findActiveBlock(db, whereClause, params, now) {
  return db
    .prepare(
      `SELECT * FROM block_action_classes
       WHERE ${whereClause}
       AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(...params, now);
}

/**
 * Check whether a write is blocked by an active block_action_class.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ action_class: string, entity: string, field: string }} input
 * @returns {{ blocked: boolean, block?: { id, mode, reason } }}
 */
export function isBlocked(db, { action_class, entity, field }) {
  const now = new Date().toISOString();
  // Most specific match first: exact entity+field+class, then entity-only, then class-only.
  const row =
    findActiveBlock(db, 'action_class = ? AND entity = ? AND field = ?', [action_class, entity, field], now) ||
    findActiveBlock(db, 'action_class = ? AND entity = ? AND field IS NULL', [action_class, entity], now) ||
    findActiveBlock(db, 'action_class = ? AND entity IS NULL AND field IS NULL', [action_class], now);

  if (row) {
    return { blocked: true, block: { id: row.id, mode: row.mode, reason: row.reason } };
  }

  return { blocked: false };
}

export { MODES };
export default { blockActionClass, isBlocked, MODES };
