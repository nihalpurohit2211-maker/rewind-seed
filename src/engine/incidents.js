import { appendControlEvent } from '../control.js';

// ---------------------------------------------------------------------------
// Incident state machine (PRD §12).
//
// States:
//   open        - created at alert-open; the incident exists from alert-open.
//   planned     - a plan has been proposed for the incident.
//   reconciling - reconciliation/repair is in progress.
//   resolved    - the incident is resolved.
//
// Events drive transitions. Every transition records one control event and
// pins fault_key = (alert_id, first_bad_seq). An incident is created once per
// alert-open; a reopen of an already-resolved alert creates a second, linked
// incident (parent_incident_id).
// ---------------------------------------------------------------------------

const STATES = Object.freeze(['open', 'planned', 'reconciling', 'resolved']);
const REOPENED = 'reopened';

// [currentState] -> [event] -> nextState
const TRANSITIONS = {
  open: {
    plan_proposed: 'planned',
  },
  planned: {
    start_reconciliation: 'reconciling',
  },
  reconciling: {
    resolve: 'resolved',
  },
  resolved: {
    reopen: REOPENED,
  },
};

function illegalTransition(state, event, incidentId) {
  const error = new Error(
    `incidents: illegal_transition: incident ${incidentId} in state "${state}" cannot accept event "${event}"`
  );
  error.code = 'ILLEGAL_TRANSITION';
  error.state = state;
  error.event = event;
  error.incidentId = incidentId;
  return error;
}

function canonical(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonical).join(',') + ']';
  }
  return (
    '{' +
    Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',') +
    '}'
  );
}

function faultKey(alertId, firstBadSeq) {
  return `${alertId}:${firstBadSeq}`;
}

let reopenCounter = 0;

function nextReopenId(alertId) {
  reopenCounter += 1;
  return `INC-${alertId}-reopen-${reopenCounter}`;
}

function insertIncident(db, {
  id,
  alertId,
  state,
  faultKeyValue,
  openedSeq,
  actor,
  actorRole,
  parentIncidentId,
  at,
  policyVersion,
}) {
  db.prepare(
    `INSERT INTO incidents
       (id, alert_id, repaired_field, repaired_seq, preserved, recomputed, lost, receipt, closed_at,
        state, parent_incident_id, fault_key, policy_version, rule_versions, opened_seq, basis_seq, owner, next_step)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    alertId,
    '',
    0,
    0,
    0,
    0,
    '',
    '',
    state,
    parentIncidentId || null,
    faultKeyValue,
    policyVersion || null,
    null,
    openedSeq,
    null,
    null,
    null
  );
}

/**
 * Create an incident at alert-open (derived state, like an alert, not a
 * ledger row). One incident per alert-open.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ alertId: string, firstBadSeq: number, actor?: string, actorRole?: string, at?: string, parentIncidentId?: string, id?: string }} input
 * @returns {{ id: string, state: string, faultKey: string, controlEvent: object }}
 */
export function createIncident(db, {
  alertId,
  firstBadSeq,
  actor,
  actorRole,
  at,
  parentIncidentId,
  id,
  policyVersion,
} = {}) {
  const incidentId = id || `INC-${alertId}`;
  const state = 'open';
  const faultKeyValue = faultKey(alertId, firstBadSeq);
  const openedSeq = firstBadSeq;
  const now = at || new Date().toISOString();

  insertIncident(db, {
    id: incidentId,
    alertId,
    state,
    faultKeyValue,
    openedSeq,
    actor,
    actorRole,
    parentIncidentId,
    at: now,
    policyVersion,
  });

  const controlEvent = appendControlEvent(db, {
    event_type: 'incident_opened',
    actor: actor || 'system',
    actor_role: actorRole || 'system',
    ref_type: 'incident',
    ref_id: incidentId,
    payload: { alert_id: alertId, fault_key: faultKeyValue, state },
    at: now,
  });

  return { id: incidentId, state, faultKey: faultKeyValue, controlEvent };
}

/**
 * Advance an incident through one state-machine transition. Exactly one
 * control event is recorded per transition.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} incidentId
 * @param {string} event one of plan_proposed, start_reconciliation, resolve, reopen
 * @param {{ actor?: string, actorRole?: string, at?: string }} [options]
 * @returns {{ id: string, state: string, event: string, controlEvent: object }}
 */
export function transitionIncident(db, incidentId, event, options = {}) {
  const incident = db
    .prepare('SELECT * FROM incidents WHERE id = ?')
    .get(incidentId);
  if (!incident) {
    const error = new Error(`incidents: unknown incident "${incidentId}"`);
    error.code = 'UNKNOWN_INCIDENT';
    throw error;
  }

  const allowed = TRANSITIONS[incident.state];
  const next = allowed && allowed[event];
  if (!next) {
    throw illegalTransition(incident.state, event, incidentId);
  }

  const now = options.at || new Date().toISOString();
  const payload = {
    incident_id: incidentId,
    event,
    from: incident.state,
    to: next,
  };

  if (next === REOPENED) {
    // A reopen of a resolved alert creates a second, linked incident.
    const child = createIncident(db, {
      alertId: incident.alert_id,
      firstBadSeq: incident.opened_seq,
      actor: options.actor || 'system',
      actorRole: options.actorRole || 'system',
      at: now,
      parentIncidentId: incidentId,
      id: nextReopenId(incident.alert_id),
    });
    db.prepare(
      'UPDATE incidents SET state = ?, closed_at = ? WHERE id = ?'
    ).run('resolved', now, incidentId);
    const controlEvent = appendControlEvent(db, {
      event_type: 'incident_reopened',
      actor: options.actor || 'system',
      actor_role: options.actorRole || 'system',
      ref_type: 'incident',
      ref_id: incidentId,
      payload: { ...payload, child_incident_id: child.id },
      at: now,
    });
    return {
      id: incidentId,
      state: 'resolved',
      event,
      controlEvent,
      childIncident: child.id,
    };
  }

  db.prepare('UPDATE incidents SET state = ? WHERE id = ?').run(next, incidentId);
  const controlEvent = appendControlEvent(db, {
    event_type: `incident_${event}`,
    actor: options.actor || 'system',
    actor_role: options.actorRole || 'system',
    ref_type: 'incident',
    ref_id: incidentId,
    payload,
    at: now,
  });
  return { id: incidentId, state: next, event, controlEvent };
}

export { STATES, TRANSITIONS, REOPENED, illegalTransition };
export default { createIncident, transitionIncident, STATES, TRANSITIONS, REOPENED, illegalTransition };
