// ---------------------------------------------------------------------------
// Simulation engine (P3-11).
//
// Runs a write executor inside a transaction that always rolls back, returns
// the diff and invariants, and asserts head seq and hash unchanged.
// ---------------------------------------------------------------------------

import { write } from '../gateway.js';
import { appendControlEvent } from '../control.js';
import { AsyncLocalStorage } from 'node:async_hooks';

const GENESIS_HASH = '0'.repeat(64);

// Request-scoped simulation actor token. The MCP transport binds the caller's
// bearer token here for the duration of a tools/call so simulate_plan runs the
// preview as the authenticated principal; gateway still validates permission
// and never sees a credential from a public argument.
const simulationContext = new AsyncLocalStorage();

/**
 * Return the bearer token bound to the current request, or undefined when no
 * authenticated actor is in scope (for example MCP_AUTH_MODE=open with no
 * bearer, or a direct engine call outside a request).
 * @returns {string|undefined}
 */
export function getSimulationToken() {
  return simulationContext.getStore();
}

export { simulationContext };

/**
 * Simulate a write inside a transaction that always rolls back.
 * Returns the diff (what would change) and invariants (head seq/hash unchanged).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ token: string, tool: string, entity: string, field: string, value: unknown, source_doc?: string }} input
 * @returns {{ ok: boolean, diff: object|null, error: string|null, invariants: { head_seq: number, head_seq_unchanged: boolean, head_hash: string, head_hash_unchanged: boolean } }}
 */
export function simulateWrite(db, input) {
  const headRow = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger')
    .get();
  const headBefore = headRow.seq;
  const hashBefore =
    headBefore > 0
      ? db.prepare('SELECT hash FROM ledger WHERE seq = ?').get(headBefore).hash
      : GENESIS_HASH;

  // Begin a transaction, execute the write, then always roll back.
  db.prepare('BEGIN').run();
  let writeResult = null;
  let writeError = null;
  try {
    writeResult = write(db, input);
  } catch (err) {
    writeError = err;
  }
  db.prepare('ROLLBACK').run();

  const headAfterRow = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger')
    .get();
  const headAfter = headAfterRow.seq;
  const hashAfter =
    headAfter > 0
      ? db.prepare('SELECT hash FROM ledger WHERE seq = ?').get(headAfter).hash
      : GENESIS_HASH;

  const ok = writeError === null;
  const diff = ok
    ? {
        seq: writeResult.seq,
        hash: writeResult.hash,
        agent_id: writeResult.agent_id,
        authority: writeResult.authority,
        tool: writeResult.tool,
        entity: writeResult.entity,
        field: writeResult.field,
        old: writeResult.old,
        new: writeResult.new,
      }
    : null;

  const invariants = {
    head_seq: headAfter,
    head_seq_unchanged: headAfter === headBefore,
    head_hash: hashAfter,
    head_hash_unchanged: hashAfter === hashBefore,
  };

  // Assert head seq and hash unchanged (simulation must not persist).
  if (!invariants.head_seq_unchanged || !invariants.head_hash_unchanged) {
    throw new Error(
      `simulate: head changed during simulation (head_seq: ${headBefore}→${headAfter}, hash: ${hashBefore}→${hashAfter})`
    );
  }

  // Record the simulation as a control event.
  appendControlEvent(db, {
    event_type: 'simulate_plan',
    actor: 'system',
    actor_role: 'system',
    ref_type: input.incident_id ? 'incident' : 'simulation',
    ref_id: input.incident_id || input.tool,
    payload: {
      ok,
      tool: input.tool,
      head_seq_unchanged: invariants.head_seq_unchanged,
      head_hash_unchanged: invariants.head_hash_unchanged,
    },
  });

  return { ok, diff, error: writeError ? writeError.message : null, invariants };
}

export default { simulateWrite };
