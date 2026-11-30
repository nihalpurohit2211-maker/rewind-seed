// ---------------------------------------------------------------------------
// Principals — per-caller identity (SEC-03).
//
// One row per caller. Tokens are never stored plaintext: `token_hash` is the
// keyed hash of the presented token. Role is one of observer|operator|approver
// admin; deny-by-default RBAC is enforced at the MCP boundary in P2-03.
// ---------------------------------------------------------------------------

import { loadConfig } from './config.js';
import { hashToken } from './tokens.js';

export const ROLES = Object.freeze(['observer', 'operator', 'approver', 'admin']);

const PRINCIPAL_COLUMNS = 'id, name, role, active, created_at, last_used_at';

function isRole(role) {
  return ROLES.includes(role);
}

function toPrincipal(row) {
  if (!row) return undefined;
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    active: row.active === 1,
    created_at: row.created_at,
    last_used_at: row.last_used_at,
  };
}

/**
 * Create a principal. Token is hashed at rest; never stored plaintext.
 * @param {import('better-sqlite3').Database} db
 * @param {{ id: string, name: string, role: string, token: string }} input
 * @param {import('./config.js').Config} [config]
 * @returns {{ id: string, name: string, role: string, active: boolean, created_at: string, last_used_at: string|null }}
 */
export function createPrincipal(db, { id, name, role, token }, config = loadConfig()) {
  if (!isRole(role)) {
    throw new Error(`principals: invalid role "${role}" (one of ${ROLES.join(', ')})`);
  }
  if (!id || !name || !token) {
    throw new Error('principals: id, name and token are required');
  }
  const now = new Date().toISOString();
  const tokenHash = hashToken(token, config.tokenSecret);
  try {
    db.prepare(
      `INSERT INTO principals (id, name, role, token_hash, active, created_at, last_used_at)
       VALUES (?, ?, ?, ?, 1, ?, NULL)`
    ).run(id, name, role, tokenHash, now);
  } catch (err) {
    throw new Error(`principals: cannot create principal "${id}": ${err.message}`);
  }
  return toPrincipal(db.prepare(`SELECT ${PRINCIPAL_COLUMNS} FROM principals WHERE id = ?`).get(id));
}

/** List every principal (token_hash withheld). */
export function listPrincipals(db) {
  return db
    .prepare(`SELECT ${PRINCIPAL_COLUMNS} FROM principals ORDER BY id`)
    .all()
    .map(toPrincipal);
}

/** Get a single principal by id (token_hash withheld). */
export function getPrincipal(db, id) {
  return toPrincipal(db.prepare(`SELECT ${PRINCIPAL_COLUMNS} FROM principals WHERE id = ?`).get(id));
}

/**
 * Rotate a principal's token to a new value (hashed at rest).
 * @param {import('better-sqlite3').Database} db
 * @param {string} id
 * @param {string} newToken
 * @param {import('./config.js').Config} [config]
 */
export function rotatePrincipal(db, id, newToken, config = loadConfig()) {
  const principal = getPrincipal(db, id);
  if (!principal) throw new Error(`principals: no principal "${id}"`);
  const tokenHash = hashToken(newToken, config.tokenSecret);
  db.prepare('UPDATE principals SET token_hash = ? WHERE id = ?').run(tokenHash, id);
  return toPrincipal(db.prepare(`SELECT ${PRINCIPAL_COLUMNS} FROM principals WHERE id = ?`).get(id));
}

/** Deactivate a principal so its writes are rejected. */
export function deactivatePrincipal(db, id) {
  const principal = getPrincipal(db, id);
  if (!principal) throw new Error(`principals: no principal "${id}"`);
  db.prepare('UPDATE principals SET active = 0 WHERE id = ?').run(id);
  return { ...principal, active: false };
}

/**
 * Authenticate a presented token against the keyed hash. Touches last_used_at.
 * Returns undefined when no active principal matches.
 * @param {import('better-sqlite3').Database} db
 * @param {string} token
 * @param {import('./config.js').Config} [config]
 * @returns {{ id: string, name: string, role: string, active: boolean, created_at: string, last_used_at: string|null }|undefined}
 */
export function authenticatePrincipal(db, token, config = loadConfig()) {
  if (!token) return undefined;
  const tokenHash = hashToken(token, config.tokenSecret);
  const row = db
    .prepare(`SELECT ${PRINCIPAL_COLUMNS} FROM principals WHERE token_hash = ? AND active = 1`)
    .get(tokenHash);
  if (!row) return undefined;
  db.prepare('UPDATE principals SET last_used_at = ? WHERE id = ?').run(
    new Date().toISOString(),
    row.id
  );
  return toPrincipal(db.prepare(`SELECT ${PRINCIPAL_COLUMNS} FROM principals WHERE id = ?`).get(row.id));
}

export default {
  ROLES,
  createPrincipal,
  listPrincipals,
  getPrincipal,
  rotatePrincipal,
  deactivatePrincipal,
  authenticatePrincipal,
};
