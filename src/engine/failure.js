// ---------------------------------------------------------------------------
// Failure path engine (P4-08, EXE-08).
//
// Forced-failure hook; persist outcome first; loop limits (3/incident, 2/
// action); strategy ladder; recovery_attempts; history intact. A failed
// repair creates a linked recovery_attempt; original history is never
// overwritten.
// ---------------------------------------------------------------------------

import { appendControlEvent } from '../control.js';
import { transitionIncident } from './incidents.js';

const MAX_ATTEMPTS_PER_INCIDENT = 3;
const MAX_ATTEMPTS_PER_ACTION = 2;

// Forced-failure hook: injectable function that, when set, throws for
// specific actions to simulate provider/repair failures. Default: no failures.
let forcedFailureHook = null;

/**
 * Install a forced-failure hook for testing failure paths. The hook receives
 * (action, target) and should throw to simulate a failure, or return undefined
 * to proceed normally.
 *
 * @param {((action: string, target: string) => void | undefined)} hook
 */
export function setForcedFailureHook(hook) {
  forcedFailureHook = hook;
}

/**
 * Clear the forced-failure hook.
 */
export function clearForcedFailureHook() {
  forcedFailureHook = null;
}

function checkForcedFailure(action, target) {
  if (forcedFailureHook) forcedFailureHook(action, target);
}

function nowTs(at) {
  return at || new Date().toISOString();
}

function nextAttemptId() {
  return `RA-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

const OUTCOMES = Object.freeze(['success', 'failure', 'stale_plan', 'escalated']);

// ---------------------------------------------------------------------------
// Loop-limit helpers
// ---------------------------------------------------------------------------

function countAttempts(db, incidentId) {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM recovery_attempts WHERE incident_id = ?')
    .get(incidentId);
  return row.n;
}

function countAttemptsForAction(db, incidentId, action) {
  const row = db
    .prepare(
      'SELECT COUNT(*) AS n FROM recovery_attempts WHERE incident_id = ? AND strategy = ?'
    )
    .get(incidentId, action);
  return row.n;
}

// ---------------------------------------------------------------------------
// recordAttempt
// ---------------------------------------------------------------------------

/**
 * Persist a recovery attempt outcome first (PRD EXE-08: persist outcome first).
 * Append-only: never overwrites prior attempts. Returns the attempt row.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ incidentId: string, planId: string, attemptNo: number, strategy: string, outcome: string, error?: string, at?: string }} input
 * @returns {{ id: string }}
 */
export function recordAttempt(db, {
  incidentId,
  planId,
  attemptNo,
  strategy,
  outcome,
  error,
  at,
}) {
  const id = nextAttemptId();
  const createdAt = nowTs(at);

  db.prepare(
    `INSERT INTO recovery_attempts
       (id, incident_id, plan_id, attempt_no, strategy, outcome, error, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, incidentId, planId, attemptNo, strategy, outcome, error, createdAt);

  appendControlEvent(db, {
    event_type: 'recovery_attempt',
    actor: 'system',
    actor_role: 'system',
    ref_type: 'recovery_attempt',
    ref_id: id,
    payload: {
      attempt_id: id,
      incident_id: incidentId,
      plan_id: planId,
      attempt_no: attemptNo,
      strategy,
      outcome,
      error,
    },
    at: createdAt,
  });

  return { id };
}

// ---------------------------------------------------------------------------
// checkLoopLimits
// ---------------------------------------------------------------------------

/**
 * Check loop limits before attempting another recovery. Returns { ok } or
 * throws with code LOOP_LIMIT if exceeded.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} incidentId
 * @param {string} action
 */
export function checkLoopLimits(db, incidentId, action) {
  const incidentAttempts = countAttempts(db, incidentId);
  if (incidentAttempts >= MAX_ATTEMPTS_PER_INCIDENT) {
    const error = new Error(
      `failure: loop limit reached for incident ${incidentId} (${MAX_ATTEMPTS_PER_INCIDENT} attempts)`
    );
    error.code = 'LOOP_LIMIT';
    throw error;
  }
  const actionAttempts = countAttemptsForAction(db, incidentId, action);
  if (actionAttempts >= MAX_ATTEMPTS_PER_ACTION) {
    const error = new Error(
      `failure: action loop limit reached for ${action} on incident ${incidentId} (${MAX_ATTEMPTS_PER_ACTION} attempts)`
    );
    error.code = 'ACTION_LOOP_LIMIT';
    throw error;
  }
}

// ---------------------------------------------------------------------------
// executeWithFailurePath
// ---------------------------------------------------------------------------

/**
 * Execute a recovery action with the full failure path: check loop limits,
 * invoke the forced-failure hook, run the action, persist the outcome
 * (success or failure) as a recovery_attempt, and on failure mark the plan
 * stale and transition the incident to planned for re-planning.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ incidentId: string, planId: string, action: string, run: () => void, at?: string }} input
 * @returns {{ outcome: string, attemptId: string }}
 */
export function executeWithFailurePath(db, {
  incidentId,
  planId,
  action,
  run,
  at,
}) {
  const now = nowTs(at);

  // PRD EXE-08: enforce loop limits before attempting.
  checkLoopLimits(db, incidentId, action);

  const attemptNo = countAttempts(db, incidentId) + 1;

  // Transition incident to executing before applying changes.
  transitionIncident(db, incidentId, 'execute', {
    actor: 'system',
    at: now,
    nextStep: 'verify',
  });

  let outcome = 'success';
  let error = null;
  try {
    // Forced-failure hook: simulate a provider/repair failure.
    checkForcedFailure(action, incidentId);
    run();
  } catch (err) {
    outcome = 'failure';
    error = err.message;
  }

  // Persist the outcome first (PRD EXE-08): record the attempt regardless of
  // success or failure, before re-throwing or transitioning.
  const attempt = recordAttempt(db, {
    incidentId,
    planId,
    attemptNo,
    strategy: action,
    outcome,
    error,
    at: now,
  });

  if (outcome === 'failure') {
    // Mark the plan stale and transition the incident back to planned for
    // re-planning (PRD EXE-04/EXE-08): executing → reconciling → planned.
    transitionIncident(db, incidentId, 'failure', {
      actor: 'system',
      at: now,
      nextStep: 're-plan',
    });
    transitionIncident(db, incidentId, 're_plan', {
      actor: 'system',
      at: now,
      nextStep: 're-plan',
    });
    const err = new Error(
      `ACTION_FAILURE: action ${action} failed on incident ${incidentId}`
    );
    err.code = 'ACTION_FAILURE';
    err.attemptId = attempt.id;
    throw err;
  }

  // Transition to verifying after a successful action.
  transitionIncident(db, incidentId, 'action_receipt', {
    actor: 'system',
    at: now,
    nextStep: 'verify',
  });

  return { outcome, attemptId: attempt.id };
}

export {
  MAX_ATTEMPTS_PER_INCIDENT,
  MAX_ATTEMPTS_PER_ACTION,
  OUTCOMES,
  checkForcedFailure,
};
export default {
  setForcedFailureHook,
  clearForcedFailureHook,
  checkForcedFailure,
  checkLoopLimits,
  recordAttempt,
  executeWithFailurePath,
  OUTCOMES,
};
