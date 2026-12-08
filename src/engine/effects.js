// ---------------------------------------------------------------------------
// External effects engine (P4-05).
//
// External effects are first-class objects (PRD EXE-06): id, incident, type,
// target ref, class, state (pending_human / compensated / confirmed_irreversible /
// unknown), owner and evidence ref. f1 records PAY-1042; no path rewrites the
// payment. `mark_effect_resolved` records that a human has addressed an
// external effect; it does not reverse it.
// ---------------------------------------------------------------------------

import { appendControlEvent } from '../control.js';

function nowTs(at) {
  return at || new Date().toISOString();
}

function nextEffectId() {
  return `EFF-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

const STATES = Object.freeze([
  'pending_human',
  'compensated',
  'confirmed_irreversible',
  'unknown',
]);

const TERMINAL_STATES = new Set(['confirmed_irreversible', 'compensated', 'cancelled']);

function isState(state) {
  return STATES.includes(state);
}

/**
 * Record an external effect.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ incidentId: string, type: string, targetRef: string, class: string, owner: string, evidenceRef?: string, state?: string, at?: string }} input
 * @returns {{ id: string, state: string }}
 */
export function recordEffect(db, {
  incidentId,
  type,
  targetRef,
  class: effectClass,
  owner,
  evidenceRef,
  state = 'pending_human',
  at,
}) {
  if (!isState(state)) {
    const error = new Error(`effects: invalid state "${state}"`);
    error.code = 'INVALID_EFFECT_STATE';
    throw error;
  }
  const id = nextEffectId();
  const createdAt = nowTs(at);

  db.prepare(
    `INSERT INTO external_effects
       (id, incident_id, type, target_ref, class, state, owner, evidence_ref, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, incidentId, type, targetRef, effectClass, state, owner, evidenceRef, createdAt);

  appendControlEvent(db, {
    event_type: 'record_external_effect',
    actor: owner,
    actor_role: 'system',
    ref_type: 'external_effect',
    ref_id: id,
    payload: { incident_id: incidentId, type, target_ref: targetRef, class: effectClass, state },
    at: createdAt,
  });

  return { id, state };
}

/**
 * Mark an external effect as resolved by a human. This records the resolution;
 * it never reverses the underlying payment or dispatch.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ effectId: string, resolver: string, state?: string, at?: string }} input
 * @returns {{ id: string, state: string, resolvedAt: string }}
 */
export function markEffectResolved(db, { effectId, effect_id, resolver, state = 'compensated', at }) {
  const lookupId = effectId || effect_id;
  if (!isState(state)) {
    const error = new Error(`effects: invalid state "${state}"`);
    error.code = 'INVALID_EFFECT_STATE';
    throw error;
  }
  return db.transaction(() => {
    const row = db
      .prepare('SELECT * FROM external_effects WHERE id = ? OR target_ref = ? ORDER BY rowid DESC LIMIT 1')
      .get(lookupId, lookupId);
    if (!row) {
      const error = new Error(`effects: unknown effect "${lookupId}"`);
      error.code = 'UNKNOWN_EFFECT';
      throw error;
    }
    if (TERMINAL_STATES.has(row.state)) {
      if (row.state === state) {
        return {
          id: row.id,
          state: row.state,
          resolvedAt: row.resolved_at,
          replayed: true,
        };
      }
      const error = new Error(
        `effects: effect "${row.id}" is already in terminal state "${row.state}"`
      );
      error.code = 'EFFECT_ALREADY_RESOLVED';
      throw error;
    }
    const resolvedAt = nowTs(at);

    db.prepare(
      `UPDATE external_effects SET state = ?, resolved_at = ? WHERE id = ?`
    ).run(state, resolvedAt, row.id);

    appendControlEvent(db, {
      event_type: 'mark_effect_resolved',
      actor: resolver,
      actor_role: 'system',
      ref_type: 'external_effect',
      ref_id: row.id,
      payload: { effect_id: row.id, state, resolved_at: resolvedAt },
      at: resolvedAt,
    });

    return { id: row.id, state, resolvedAt };
  })();
}

/**
 * Get an external effect by id.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} effectId
 * @returns {object|null}
 */
export function getEffect(db, effectId) {
  const row = db.prepare('SELECT * FROM external_effects WHERE id = ?').get(effectId);
  if (!row) return null;
  return {
    id: row.id,
    incident_id: row.incident_id,
    type: row.type,
    target_ref: row.target_ref,
    class: row.class,
    state: row.state,
    owner: row.owner,
    evidence_ref: row.evidence_ref,
    created_at: row.created_at,
    resolved_at: row.resolved_at,
  };
}

export { STATES };
export default { recordEffect, markEffectResolved, getEffect, STATES };
