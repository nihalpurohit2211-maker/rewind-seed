import { hashToken } from '../src/tokens.js';

export const id = 2;
export const name = 'hash_tokens';

// Store tokens only as keyed hashes. Any agent still carrying a plaintext token
// (a legacy v1 database) is hashed in place; already-hashed rows are skipped so
// re-running is harmless. Legacy ledger rows keep their old authority value:
// the ledger is append-only, so rotation is the only remedy for those.
export function up(db, ctx = {}) {
  const agents = db
    .prepare("SELECT id, token FROM agents WHERE token NOT LIKE 'h1:%'")
    .all();
  const update = db.prepare('UPDATE agents SET token = ? WHERE id = ?');
  for (const agent of agents) {
    update.run(hashToken(agent.token, ctx.config.tokenSecret), agent.id);
  }
}
