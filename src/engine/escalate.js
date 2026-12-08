// ---------------------------------------------------------------------------
// Escalation engine (P4-09, ESC-01 ESC-02 ESC-03).
//
// `escalate_incident` durably escalates an incident: owner and next step are
// recorded; the incident is never auto-resolved by silence. Escalation code
// cannot execute or grant permission (ESC-03) — it only records the decision
// and transitions the incident to `escalated`. It does not import execute or
// gateway (PRD §7.11).
//
// The escalation package (ESC-01) carries: known/inferred/unknown evidence,
// next authoritative source, remaining strategies and why prior ones failed,
// exact decision needed, concrete options with consequences and risk,
// recommended option with stated uncertainty, writes that stay blocked, tasks
// that may continue.
// ---------------------------------------------------------------------------

import { appendControlEvent } from '../control.js';
import { transitionIncident } from './incidents.js';

const PACKAGE_FIELDS = Object.freeze([
  'known',
  'inferred',
  'unknown',
  'next_authoritative_source',
  'remaining_strategies',
  'prior_strategies_failed',
  'decision_needed',
  'options',
  'recommended_option',
  'writes_blocked',
  'tasks_may_continue',
]);

function nowTs(at) {
  return at || new Date().toISOString();
}

function nextEscalationId() {
  return `ESC-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

const OUTCOMES = Object.freeze(['escalated']);

// ---------------------------------------------------------------------------
// validatePackage
// ---------------------------------------------------------------------------

/**
 * Validate an escalation package (ESC-01). Returns the normalized package or
 * throws with a typed error.
 *
 * @param {object} pkg
 * @returns {object}
 */
export function validatePackage(pkg) {
  const missing = PACKAGE_FIELDS.filter((f) => !(f in pkg));
  if (missing.length > 0) {
    const error = new Error(
      `escalation: package missing fields: ${missing.join(', ')}`
    );
    error.code = 'ESCALATION_PACKAGE_INCOMPLETE';
    throw error;
  }
  if (!Array.isArray(pkg.options) || pkg.options.length === 0) {
    const error = new Error('escalation: package.options must be a non-empty array');
    error.code = 'ESCALATION_PACKAGE_INVALID';
    throw error;
  }
  if (!pkg.recommended_option || typeof pkg.recommended_option !== 'string') {
    const error = new Error('escalation: package.recommended_option is required');
    error.code = 'ESCALATION_PACKAGE_INVALID';
    throw error;
  }
  return pkg;
}

// ---------------------------------------------------------------------------
// escalateIncident
// ---------------------------------------------------------------------------

/**
 * Escalate an incident durably (ESC-02). Records the escalation package and
 * transitions the incident to `escalated` with owner and next step. Never
 * auto-resolves by silence.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ incidentId: string, owner: string, nextStep: string, package: object, actor: string, actorRole: string, at?: string }} input
 * @returns {{ escalation_id: string, incident_id: string, owner: string, next_step: string, at: string }}
 */
export function escalateIncident(db, {
  incidentId,
  owner,
  nextStep,
  package: escalationPackage,
  actor,
  actorRole,
  at,
}) {
  const now = nowTs(at);
  const pkg = validatePackage(escalationPackage);

  return db.transaction(() => {
    const incident = db
      .prepare('SELECT * FROM incidents WHERE id = ?')
      .get(incidentId);
    if (!incident) {
      const error = new Error(`escalate_incident: unknown incident "${incidentId}"`);
      error.code = 'UNKNOWN_INCIDENT';
      throw error;
    }

    const escalationId = nextEscalationId();

    // Transition the incident to `escalated` first inside the transaction so an
    // illegal transition rolls back without committing a phantom event.
    transitionIncident(db, incidentId, 'escalate', {
      actor,
      actor_role: actorRole,
      at: now,
      owner,
      nextStep,
    });

    // Record the escalation as a control event (ESC-02: durable, owner + next step).
    appendControlEvent(db, {
      event_type: 'escalate_incident',
      actor,
      actor_role: actorRole,
      ref_type: 'incident',
      ref_id: incidentId,
      payload: {
        escalation_id: escalationId,
        incident_id: incidentId,
        owner,
        next_step: nextStep,
        package: pkg,
      },
      at: now,
    });

    return {
      escalation_id: escalationId,
      incident_id: incidentId,
      owner,
      next_step: nextStep,
      at: now,
    };
  }).immediate();
}

export { PACKAGE_FIELDS, OUTCOMES };
export default { escalateIncident, validatePackage, PACKAGE_FIELDS, OUTCOMES };
