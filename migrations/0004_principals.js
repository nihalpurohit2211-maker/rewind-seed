import { hashToken } from '../src/tokens.js';

export const id = 4;
export const name = 'principals';

// Phase 2: per-caller identity layer. `principals` holds one row per caller
// (token -> principal), hashed at rest. `request_log` records each tools/call
// with the ledger span it touched, for attribution and rate limiting.
// The admin principal is bootstrapped from ADMIN_TOKEN so the first caller
// always exists without a plaintext admin token anywhere in source.
const SQL = `
CREATE TABLE IF NOT EXISTS principals (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS request_log (
  request_id TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  first_seq INTEGER NOT NULL,
  last_seq INTEGER NOT NULL,
  ts TEXT NOT NULL
);
`;

const ADMIN_ID = 'admin';
const ADMIN_ROLE = 'admin';

export function up(db, ctx = {}) {
  db.exec(SQL);

  const { adminToken, tokenSecret } = (ctx && ctx.config) || {};
  if (!adminToken || !tokenSecret) return;

  const now = new Date().toISOString();
  const tokenHash = hashToken(adminToken, tokenSecret);

  db.prepare(
    `INSERT OR IGNORE INTO principals (id, name, role, token_hash, active, created_at, last_used_at)
     VALUES (?, 'admin', ?, ?, 1, ?, NULL)`
  ).run(ADMIN_ID, ADMIN_ROLE, tokenHash, now);
}
