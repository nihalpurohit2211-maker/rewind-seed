import { createHmac } from 'node:crypto';

// ---------------------------------------------------------------------------
// Control plane (decision) hash chain.
//
// `control_events` is the second chain: an append-only, hash-chained record of
// control-plane decisions (incident lifecycle, plans, approvals, simulations),
// separate from the business ledger so ledger seqs and golden stay stable.
// `src/control.js` is the SOLE writer of control_events.
// ---------------------------------------------------------------------------

const GENESIS_HASH = '0'.repeat(64);

// Canonical, deterministic JSON: keys sorted recursively, no whitespace.
function canonical(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonical).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return (
    '{' +
    keys
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',') +
    '}'
  );
}

function sha256(text) {
  return createHmac('sha256', '').update(text).digest('hex'); // keyed by empty
}

function headHash(db) {
  const row = db.prepare('SELECT hash FROM control_events ORDER BY rowid DESC LIMIT 1').get();
  return row ? row.hash : GENESIS_HASH;
}

/**
 * Append a control event and return the inserted row.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ event_type: string, actor: string, actor_role: string, ref_type?: string, ref_id?: string, payload: unknown, at?: string }} event
 * @returns {{ id: string, event_type: string, actor: string, actor_role: string, ref_type: string|null, ref_id: string|null, payload: unknown, prev_hash: string, hash: string, at: string }}
 */
export function appendControlEvent(db, event) {
  const id = createHmac('sha256', `${Date.now()}:${Math.random()}`).digest('hex').slice(0, 32);
  const at = event.at || new Date().toISOString();
  const payloadValue = event.payload ?? null;
  const payloadStr =
    typeof payloadValue === 'string' ? payloadValue : canonical(payloadValue);
  const prev_hash = headHash(db);
  const body = {
    event_type: event.event_type,
    actor: event.actor,
    actor_role: event.actor_role,
    ref_type: event.ref_type || null,
    ref_id: event.ref_id || null,
    payload: payloadStr,
    at,
  };
  const hash = sha256(canonical(body) + prev_hash);

  db.prepare(
    `INSERT INTO control_events (id, event_type, actor, actor_role, ref_type, ref_id, payload, prev_hash, hash, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, event.event_type, event.actor, event.actor_role, event.ref_type || null, event.ref_id || null, payloadStr, prev_hash, hash, at);

  return {
    id,
    event_type: event.event_type,
    actor: event.actor,
    actor_role: event.actor_role,
    ref_type: event.ref_type || null,
    ref_id: event.ref_id || null,
    payload: payloadValue,
    prev_hash,
    hash,
    at,
  };
}

/** Verify the control chain; returns { ok, count, first_bad_seq, first_bad_id } or { ok: true, count }. */
export function verifyControlChain(db) {
  let prev = GENESIS_HASH;
  const rows = db.prepare('SELECT * FROM control_events ORDER BY rowid').all();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const body = {
      event_type: row.event_type,
      actor: row.actor,
      actor_role: row.actor_role,
      ref_type: row.ref_type,
      ref_id: row.ref_id,
      payload: row.payload,
      at: row.at,
    };
    const hash = sha256(canonical(body) + prev);
    if (row.prev_hash !== prev || row.hash !== hash) {
      return { ok: false, count: rows.length, first_bad_seq: i + 1, first_bad_id: row.id };
    }
    prev = row.hash;
  }
  return { ok: true, count: rows.length };
}

export default { appendControlEvent, verifyControlChain };
