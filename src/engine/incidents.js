import { appendControlEvent } from '../control.js';

// ---------------------------------------------------------------------------
// Incident state machine (PRD §12).
//
// States:
//   open             - created at alert-open; the incident exists from alert-open.
//   investigating    - investigation under way.
//   planned          - a plan has been proposed for the incident.
//   awaiting_approval- a plan requires approval; waiting for an approver.
//   approved         - plan approved; ready to execute.
//   executing        - execution in progress.
//   verifying        - execution committed; verification under way.
//   reconciling      - reconciliation/repair after failure or re-plan.
//   resolved         - the incident is resolved.
//   escalated        - no permitted strategy; handed to a human owner.
// Orthogonal fields: `containment` (none/active), `outcome` (null/verified/partially_verified/failed/unknown).
// Events drive transitions. Every transition records one control event and
// pins fault_key = (alert_id, first_bad_seq). An incident is created once per
// alert-open; a reopen of an already-resolved alert creates a second, linked
// incident (parent_incident_id).
// ---------------------------------------------------------------------------

const STATES = Object.freeze([
  'open',
  'investigating',
  'planned',
  'awaiting_approval',
  'approved',
  'executing',
  'verifying',
  'reconciling',
  'resolved',
  'escalated',
]);
const REOPENED = 'reopened';

// [currentState] -> [event] -> nextState
const TRANSITIONS = {
  open: {
    plan_proposed: 'planned',
    propose: 'planned',
    investigate: 'investigating',
    escalate: 'escalated',
  },
  investigating: {
    plan_proposed: 'planned',
    propose: 'planned',
    escalate: 'escalated',
  },
  planned: {
    start_reconciliation: 'reconciling',
    require_approval: 'awaiting_approval',
    allow: 'approved',
    escalate: 'escalated',
  },
  awaiting_approval: {
    approve: 'approved',
    reject: 'planned',
    revise: 'planned',
    escalate: 'escalated',
  },
  approved: {
    execute: 'executing',
    stale: 'planned',
    escalate: 'escalated',
  },
  executing: {
    action_receipt: 'verifying',
    failure: 'reconciling',
    escalate: 'escalated',
  },
  verifying: {
    verified: 'resolved',
    failed: 'reconciling',
    escalate: 'escalated',
  },
  reconciling: {
    re_plan: 'planned',
    resolve: 'resolved',
    no_strategy: 'escalated',
    escalate: 'escalated',
  },
  escalated: {
    new_evidence: 'investigating',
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

function nextReopenId(db, alertId) {
  const prefix = `INC-${alertId}-reopen-`;
  const rows = db
    .prepare('SELECT id FROM incidents WHERE id LIKE ?')
    .all(`${prefix}%`);
  let max = 0;
  for (const row of rows) {
    const suffix = Number.parseInt(row.id.slice(prefix.length), 10);
    if (Number.isInteger(suffix) && suffix > max) {
      max = suffix;
    }
  }
  return `${prefix}${max + 1}`;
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
  // One incident per alert-open (INC-01): a second create for the same id is
  // the same incident, not a duplicate. A reopen passes an explicit new id.
  const existing = db
    .prepare('SELECT * FROM incidents WHERE id = ?')
    .get(incidentId);
  if (existing) {
    return {
      id: existing.id,
      state: existing.state,
      faultKey: existing.fault_key,
      controlEvent: null,
      existing: true,
    };
  }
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
 * @param {string} event one of plan_proposed, start_reconciliation, resolve, reopen,
 *   require_approval, allow, approve, reject, revise, execute, action_receipt,
 *   failure, verified, failed, re_plan, no_strategy, new_evidence
 * @param {{ actor?: string, actorRole?: string, at?: string, owner?: string, nextStep?: string }} [options]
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

  const updates = ['state = ?'];
  const updateParams = [next];
  if (options.owner !== undefined) {
    updates.push('owner = ?');
    updateParams.push(options.owner);
    payload.owner = options.owner;
  }
  if (options.nextStep !== undefined) {
    updates.push('next_step = ?');
    updateParams.push(options.nextStep);
    payload.next_step = options.nextStep;
  }
  updateParams.push(incidentId);

  if (next === REOPENED) {
    // A reopen of a resolved alert creates a second, linked incident.
    const child = createIncident(db, {
      alertId: incident.alert_id,
      firstBadSeq: incident.opened_seq,
      actor: options.actor || 'system',
      actorRole: options.actorRole || 'system',
      at: now,
      parentIncidentId: incidentId,
      id: nextReopenId(db, incident.alert_id),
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

  db.prepare(`UPDATE incidents SET ${updates.join(', ')} WHERE id = ?`).run(...updateParams);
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
