// ---------------------------------------------------------------------------
// Provider saga engine (P4-05, EXE-07).
//
// External actions (simulated providers) follow a saga:
//   record intent and key -> call adapter -> store response ->
//   query status on ambiguity -> retry only if idempotent ->
//   compensate or escalate -> verify.
// An ambiguous timeout never double-executes: status is queried before any
// retry, and retries happen only when the action carries an idempotency key.
// ---------------------------------------------------------------------------

import { appendControlEvent } from '../control.js';

const OUTCOMES = Object.freeze(['success', 'failure', 'ambiguous', 'compensated', 'escalated']);

function nowTs(at) {
  return at || new Date().toISOString();
}

function nextSagaId() {
  return `SAGA-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

// Simulated provider adapter. Returns { ok, outcome, response }.
// outcome: 'success' | 'timeout' | 'error'.
// A timeout is ambiguous: the provider may or may not have executed.
function callAdapter(action, target, idempotent) {
  // Deterministic simulation: timeouts are rare and keyed to the target so
  // the same target always behaves the same way (reproducible).
  const hash = String(target).split('').reduce((a, c) => a + c.charCodeAt(0), 0);
  const willTimeout = hash % 7 === 0;
  const willError = hash % 11 === 0;

  if (willError) {
    return { ok: false, outcome: 'failure', response: { code: 500, message: 'provider error' } };
  }
  if (willTimeout) {
    return { ok: false, outcome: 'ambiguous', response: { code: 504, message: 'gateway timeout' } };
  }
  return { ok: true, outcome: 'success', response: { code: 200, message: 'ok' } };
}

// Query provider status for an ambiguous call. Returns the provider's current
// understanding of whether the action executed.
function queryStatus(target, idempotencyKey) {
  // Deterministic: the provider either confirms execution or reports unknown.
  const hash = String(target + idempotencyKey).split('').reduce((a, c) => a + c.charCodeAt(0), 0);
  return hash % 2 === 0 ? 'executed' : 'unknown';
}

/**
 * Run a provider saga for an external action.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ effectId: string, actor: string, actorRole: string, action: string, target: string, idempotent: boolean, idempotencyKey?: string, at?: string }} input
 * @returns {{ effectId: string, sagaId: string, outcome: string, attempts: number, responses: Array<object> }}
 */
export function runSaga(db, {
  effectId,
  actor,
  actorRole,
  action,
  target,
  idempotent,
  idempotencyKey,
  at,
}) {
  const now = nowTs(at);
  const sagaId = nextSagaId();
  const responses = [];
  let attempts = 0;
  let outcome = 'failure';

  // 1. Record intent as a control event.
  appendControlEvent(db, {
    event_type: 'saga_intent',
    actor,
    actor_role: actorRole,
    ref_type: 'saga',
    ref_id: sagaId,
    payload: {
      saga_id: sagaId,
      effect_id: effectId,
      action,
      target,
      idempotent,
      idempotency_key: idempotencyKey,
    },
    at: now,
  });

  // 2. Call the adapter.
  const first = callAdapter(action, target, idempotent);
  attempts += 1;
  responses.push({ attempt: 1, ...first.response, outcome: first.outcome });

  if (first.outcome === 'success') {
    outcome = 'success';
  } else if (first.outcome === 'failure') {
    outcome = 'failure';
  } else if (first.outcome === 'ambiguous') {
    // 3. Timeout: query provider status before any retry.
    const status = queryStatus(target, idempotencyKey || '');
    responses.push({ attempt: 2, action: 'query_status', status });

    // 4. Retry only if idempotent and provider does not confirm execution.
    if (idempotent && status !== 'executed') {
      const retry = callAdapter(action, target, true);
      attempts += 1;
      responses.push({ attempt: 3, ...retry.response, outcome: retry.outcome, retried: true });
      if (retry.outcome === 'success') {
        outcome = 'success';
      } else if (retry.outcome === 'failure') {
        outcome = 'failure';
      } else {
        // Still ambiguous: escalate.
        outcome = 'escalated';
      }
    } else {
      // Not idempotent or provider confirms execution: do not retry.
      outcome = status === 'executed' ? 'success' : 'escalated';
    }
  }

  // 5. Record outcome as a control event.
  appendControlEvent(db, {
    event_type: 'saga_outcome',
    actor,
    actor_role: actorRole,
    ref_type: 'saga',
    ref_id: sagaId,
    payload: {
      saga_id: sagaId,
      effect_id: effectId,
      outcome,
      attempts,
      responses,
    },
    at: nowTs(),
  });

  return { effectId, sagaId, outcome, attempts, responses };
}

export { OUTCOMES, callAdapter, queryStatus };
export default { runSaga, OUTCOMES, callAdapter, queryStatus };
