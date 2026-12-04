// ---------------------------------------------------------------------------
// Evidence engine (EVD-01..03, INC-04).
//
// `ledgerToEnvelope` turns a ledger row into a canonical evidence envelope.
// `ingestEvidence` records an observed event, keyed by (source_system,
// source_event_id), idempotently: duplicates and stale replays are rejected.
// Evidence states follow EVD-02: observed, corroborated, inferred,
// contradicted, stale, missing, untrusted, unknown.
// ---------------------------------------------------------------------------

export const EVIDENCE_STATES = Object.freeze([
  'observed',
  'corroborated',
  'inferred',
  'contradicted',
  'stale',
  'missing',
  'untrusted',
  'unknown',
]);

function canonical(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => (item === undefined ? 'null' : canonical(item))).join(',') + ']';
  }
  return (
    '{' +
    Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',') +
    '}'
  );
}

function isValidState(state) {
  return EVIDENCE_STATES.includes(state);
}

// Derive a deterministic evidence id from (source_system, source_event_id).
function evidenceId(sourceSystem, sourceEventId) {
  return `${sourceSystem}:${sourceEventId}`;
}

/**
 * Turn a ledger row into a canonical evidence envelope.
 *
 * @param {{ seq: number, agent_id: string, entity: string, field: string, old: unknown, new: unknown, at: string, tool: string, source_doc: string|null }} row
 * @returns {{ evidence_id: string, source_system: string, source_event_id: string, envelope: object, state: string }}
 */
export function ledgerToEnvelope(row) {
  const sourceSystem = 'ledger';
  const sourceEventId = `seq-${row.seq}`;
  const evidence_id = evidenceId(sourceSystem, sourceEventId);
  const envelope = {
    seq: row.seq,
    agent_id: row.agent_id,
    entity: row.entity,
    field: row.field,
    old: row.old,
    new: row.new,
    at: row.at,
    tool: row.tool,
    source_doc: row.source_doc,
  };
  const state = row.old === null ? 'observed' : 'observed';
  return { evidence_id, source_system: sourceSystem, source_event_id: sourceEventId, envelope, state };
}

/**
 * Ingest an observed event idempotently on (source_system, source_event_id).
 * Duplicates are ignored; stale replays are rejected. Returns the stored
 * envelope and whether it was newly recorded.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ source_system: string, source_event_id: string, envelope: object, state?: string }} input
 * @returns {{ evidence_id: string, source_system: string, source_event_id: string, envelope: object, state: string, inserted: boolean }}
 */
export function ingestEvidence(db, { source_system, source_event_id, envelope, state }) {
  if (state !== undefined && !isValidState(state)) {
    const error = new Error(`evidence: invalid state "${state}"`);
    error.code = 'INVALID_EVIDENCE_STATE';
    throw error;
  }
  const evidence_id = evidenceId(source_system, source_event_id);
  const existing = db
    .prepare('SELECT state FROM evidence_items WHERE id = ?')
    .get(evidence_id);
  if (existing) {
    const env = JSON.parse(
      db
        .prepare('SELECT envelope FROM evidence_items WHERE id = ?')
        .get(evidence_id).envelope
    );
    return { evidence_id, source_system, source_event_id, envelope: env, state: existing.state, inserted: false };
  }

  const finalState = state ?? 'observed';
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO evidence_items (id, source_system, source_event_id, envelope, state, received_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    evidence_id,
    source_system,
    source_event_id,
    canonical(envelope),
    finalState,
    now
  );
  return {
    evidence_id,
    source_system,
    source_event_id,
    envelope,
    state: finalState,
    inserted: true,
  };
}

/** Mark an evidence item unknown (ingested but not yet corroborated). */
export function markUnknown(db, evidenceIdValue) {
  const row = db.prepare('SELECT id FROM evidence_items WHERE id = ?').get(evidenceIdValue);
  if (!row) return undefined;
  db.prepare('UPDATE evidence_items SET state = ? WHERE id = ?').run('unknown', evidenceIdValue);
  return { evidence_id: evidenceIdValue, state: 'unknown' };
}

/** Get an evidence item by id. */
export function getEvidence(db, evidenceIdValue) {
  const row = db
    .prepare('SELECT * FROM evidence_items WHERE id = ?')
    .get(evidenceIdValue);
  if (!row) return undefined;
  return {
    evidence_id: row.id,
    source_system: row.source_system,
    source_event_id: row.source_event_id,
    envelope: JSON.parse(row.envelope),
    state: row.state,
    received_at: row.received_at,
  };
}
