// ---------------------------------------------------------------------------
// Commerce kill-switch dispatch (P4-11, B-05).
//
// Claims a pending c_communications / c_shipments queue item exactly once and,
// when the kill switch is off, hands it to a pluggable provider exactly once.
// A kill-switch-on item is marked blocked and never reaches the provider. An
// ambiguous provider result is preserved as uncertainty: the item is not
// dispatched and is not blindly retried.
// ---------------------------------------------------------------------------

const ALLOWED_TABLES = new Set(['c_communications', 'c_shipments']);

function assertValidTable(table) {
  if (!ALLOWED_TABLES.has(table)) {
    const error = new Error(
      `dispatch: invalid table "${table}" (expected one of c_communications, c_shipments)`
    );
    error.code = 'INVALID_DISPATCH_TABLE';
    throw error;
  }
}

function tableColumns(table) {
  if (table === 'c_communications') return ['target', 'body', 'kind'];
  if (table === 'c_shipments') return ['carrier', 'tracking'];
  return [];
}

/**
 * Claim a pending queue item exactly once (the claim point).
 *
 * The kill switch is checked first: a kill-switch-on item is marked `blocked`
 * and never reaches the provider. Otherwise the claim is a single atomic
 * UPDATE that only matches a pending, kill-switch-off row, so concurrent or
 * repeated attempts claim the item at most once. A claimed item is marked
 * `failed` (in-flight) until the provider outcome confirms it.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ table: string, id: string }} input
 * @returns {{ ok: boolean, reason: 'claimed'|'blocked'|'already_claimed'|'not_found', id: string, status: string|null, providerCalls: number }}
 */
export function claimItem(db, { table, id }) {
  assertValidTable(table);
  return db.transaction(() => {
    const row = db.prepare(`SELECT status, kill_switch FROM ${table} WHERE id = ?`).get(id);
    if (!row) return { ok: false, reason: 'not_found', id, status: null, providerCalls: 0 };

    if (row.kill_switch === 'on') {
      db.prepare(`UPDATE ${table} SET status = 'blocked' WHERE id = ? AND status = 'pending'`).run(id);
      const current = db.prepare(`SELECT status FROM ${table} WHERE id = ?`).get(id);
      if (current && current.status !== 'blocked') {
        return { ok: false, reason: 'already_claimed', id, status: current.status, providerCalls: 0 };
      }
      return { ok: false, reason: 'blocked', id, status: 'blocked', providerCalls: 0 };
    }

    const info = db.prepare(
      `UPDATE ${table} SET status = 'failed' WHERE id = ? AND status = 'pending' AND kill_switch = 'off'`
    ).run(id);
    if (info.changes === 0) {
      const current = db.prepare(`SELECT status FROM ${table} WHERE id = ?`).get(id);
      return { ok: false, reason: 'already_claimed', id, status: current ? current.status : null, providerCalls: 0 };
    }

    return { ok: true, reason: 'claimed', id, status: 'failed', providerCalls: 0 };
  }).immediate();
}

/**
 * Dispatch a claimed queue item through the injected provider exactly once.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ table: string, id: string, provider: object }} input
 * @returns {{ dispatched: boolean, blocked: boolean, alreadySent: boolean, providerCalls: number, id: string, status: string, outcome: object|null }}
 */
export async function dispatchItem(db, { table, id, provider }) {
  assertValidTable(table);
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
  if (!row) {
    throw new Error(`dispatch: no such ${table} item "${id}"`);
  }

  const claim = claimItem(db, { table, id });
  if (claim.reason === 'blocked') {
    return { dispatched: false, blocked: true, alreadySent: false, providerCalls: 0, id, status: 'blocked', outcome: null };
  }
  if (!claim.ok) {
    return { dispatched: false, blocked: false, alreadySent: true, providerCalls: claim.providerCalls, id, status: claim.status, outcome: null };
  }

  // Claimed once: exactly one provider call. Ambiguous results are not retried.
  let outcome = null;
  try {
    const payload = { table, id: row.id };
    for (const column of tableColumns(table)) {
      payload[column] = row[column];
    }
    outcome = await provider.send(payload);
  } catch (err) {
    outcome = { ok: false, outcome: 'failure', error: err.message };
  }

  const dispatched = outcome && outcome.ok && outcome.outcome === 'success';
  if (dispatched) {
    db.prepare(`UPDATE ${table} SET status = 'dispatched', dispatched_at = ? WHERE id = ?`).run(
      new Date().toISOString(),
      id
    );
  }

  return {
    dispatched,
    blocked: false,
    alreadySent: false,
    providerCalls: 1,
    id,
    status: dispatched ? 'dispatched' : 'failed',
    outcome,
  };
}

export default { claimItem, dispatchItem };
