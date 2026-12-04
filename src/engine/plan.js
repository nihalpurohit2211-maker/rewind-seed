// ---------------------------------------------------------------------------
// Plan engine (P3-10).
//
// A plan is a typed, versioned JSON object with a canonical hash. The planner
// is deterministic: given the same incident it always produces the same plan.
// For S-01..S-03 (f1) it emits four steps in order: restore the broken field,
// then recompute the downstream money fields.
// ---------------------------------------------------------------------------

import { createHmac } from 'node:crypto';
import { appendControlEvent } from '../control.js';

// ---------------------------------------------------------------------------
// JSON Schema for plans
// ---------------------------------------------------------------------------

export const PLAN_SCHEMA = {
  type: 'object',
  required: [
    'plan_id', 'incident_id', 'strategy', 'diagnosis', 'target',
    'preconditions', 'actions', 'risk', 'approval_requirement',
    'postconditions', 'verification', 'on_failure', 'external_effects',
    'action_class', 'basis_seq', 'policy_version', 'plan_hash',
  ],
  properties: {
    plan_id: { type: 'string' },
    incident_id: { type: 'string' },
    strategy: { type: 'string', enum: ['undo', 'compensate', 'recompute', 'reconstruct', 'contain', 'escalate'] },
    diagnosis: { type: 'string' },
    target: { type: 'string' },
    preconditions: { type: 'array', items: { type: 'string' } },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['step', 'action', 'entity', 'field', 'value', 'basis_seq'],
        properties: {
          step: { type: 'integer' },
          action: { type: 'string' },
          entity: { type: 'string' },
          field: { type: 'string' },
          value: {},
          basis_seq: { type: 'integer' },
        },
        additionalProperties: false,
      },
    },
    risk: { type: 'string', enum: ['low', 'medium', 'high'] },
    approval_requirement: { type: 'boolean' },
    postconditions: { type: 'array', items: { type: 'string' } },
    verification: { type: 'string' },
    on_failure: { type: 'string' },
    external_effects: { type: 'array', items: { type: 'object' } },
    action_class: { type: 'string' },
    basis_seq: { type: 'integer' },
    policy_version: { type: 'string' },
    plan_hash: { type: 'string' },
  },
  additionalProperties: false,
};

// ---------------------------------------------------------------------------
// Canonical JSON + plan hash
// ---------------------------------------------------------------------------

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

function sha256(text) {
  return createHmac('sha256', '').update(text).digest('hex');
}

function planHash(plan) {
  const copy = { ...plan };
  delete copy.plan_hash;
  return sha256(canonical(copy));
}

// ---------------------------------------------------------------------------
// Action allowlist
// ---------------------------------------------------------------------------

export const ACTION_ALLOWLIST = Object.freeze([
  'restore', 'compensate', 'recompute', 'reconstruct', 'escalate',
]);

function isAllowedAction(action) {
  return ACTION_ALLOWLIST.includes(action);
}

// ---------------------------------------------------------------------------
// Deterministic planner
// ---------------------------------------------------------------------------

// Replay order for money-derivation fields (spec §8).
const REPLAY_ORDER = ['discount', 'net', 'tax', 'payable'];

/**
 * Build a deterministic typed plan for an incident.
 *
 * For S-01..S-03 (f1) the planner emits four steps in order:
 *   1. restore the broken field to its authoritative value
 *   2-4. recompute/reconstruct the downstream money fields
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} incidentId
 * @param {{ actor?: string, at?: string, policyVersion?: string }} [options]
 * @returns {{ plan: object, plan_hash: string }}
 */
export function planIncident(db, incidentId, options = {}) {
  const incident = db.prepare('SELECT * FROM incidents WHERE id = ?').get(incidentId);
  if (!incident) {
    throw new Error(`plan: unknown incident "${incidentId}"`);
  }

  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(incident.alert_id);
  if (!alert) {
    throw new Error(`plan: unknown alert "${incident.alert_id}"`);
  }

  const entity = alert.entity;
  const field = alert.field;
  const firstBadSeq = alert.first_bad_seq;

  const planId = `plan-${incidentId}`;
  const entityVersion = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger WHERE entity = ?')
    .get(entity).seq;
  const basisSeq = entityVersion || firstBadSeq || 0;
  const policyVersion = options.policyVersion || 'v1';

  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(entity);
  if (!invoice || !['qty', 'discount', 'net', 'tax', 'payable'].includes(field)) {
    const effects = db
      .prepare(
        'SELECT id, type, target_ref, class, state, owner FROM external_effects WHERE incident_id = ? OR target_ref = ? ORDER BY id'
      )
      .all(incidentId, entity);
    const strategy = entity.startsWith('C-') || entity.startsWith('S-') ? 'contain' : 'escalate';
    const plan = {
      plan_id: planId,
      incident_id: incidentId,
      strategy,
      diagnosis: `Non-invoice or non-recomputable fault on ${entity}.${field} (${alert.rule_id}); requires containment or human escalation.`,
      target: entity,
      preconditions: [`alert ${alert.id} is open`],
      actions: [],
      risk: 'high',
      approval_requirement: true,
      postconditions: ['containment or human escalation confirmed'],
      verification: 'confirm_containment_or_escalation',
      on_failure: 'escalate',
      external_effects: effects,
      action_class: 'recovery',
      basis_seq: basisSeq,
      policy_version: policyVersion,
    };

    plan.plan_hash = planHash(plan);

    const errors = validatePlan(plan);
    if (errors.length > 0) {
      throw new Error(`plan: invalid plan: ${errors.join(', ')}`);
    }

    appendControlEvent(db, {
      event_type: 'propose_plan',
      actor: 'system',
      actor_role: 'system',
      ref_type: 'plan',
      ref_id: planId,
      payload: { incident_id: incidentId, plan_hash: plan.plan_hash, steps: 0 },
    });

    return { plan, plan_hash: plan.plan_hash };
  }

  const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(invoice.po_id);

  // Authoritative values computed from source of truth (PO), independent of
  // the broken invoice state.
  const authoritativeQty = po.qty;
  const authoritativeDiscount = Math.round(po.approved_total * po.discount_rate);
  const authoritativeNet = po.approved_total - authoritativeDiscount;
  const authoritativeTax = Math.round(authoritativeNet * po.tax_rate);
  const creditRow = db
    .prepare("SELECT COALESCE(SUM(amount), 0) AS c FROM payments WHERE invoice_id = ? AND direction = 'credit'")
    .get(entity);
  const authoritativePayable = authoritativeNet + authoritativeTax - creditRow.c;

  const authoritative = (f) => {
    switch (f) {
      case 'qty': return authoritativeQty;
      case 'discount': return authoritativeDiscount;
      case 'net': return authoritativeNet;
      case 'tax': return authoritativeTax;
      case 'payable': return authoritativePayable;
      default: return null;
    }
  };

  const actions = [];
  let step = 1;

  // Step 1: restore the broken field.
  const primaryValue = authoritative(field);
  if (primaryValue !== null) {
    actions.push({
      step: step++,
      action: 'restore',
      entity,
      field,
      value: primaryValue,
      basis_seq: firstBadSeq,
    });
  }

  // Steps 2..: replay downstream money fields in fixed order.
  for (const dependent of REPLAY_ORDER) {
    if (dependent === field) continue;
    const expected = authoritative(dependent);
    const currentValue = invoice[dependent];
    if (expected !== null && currentValue !== expected) {
      actions.push({
        step: step++,
        action: 'recompute',
        entity,
        field: dependent,
        value: expected,
        basis_seq: firstBadSeq,
      });
    }
  }

  const actionClass = actions.length > 0 ? 'recovery' : 'no-op';

  const plan = {
    plan_id: planId,
    incident_id: incidentId,
    strategy: 'recompute',
    diagnosis: `${alert.rule_id} broke ${entity}.${field} at seq ${firstBadSeq}`,
    target: entity,
    preconditions: [`entity ${entity} exists`, `alert ${alert.id} is open`],
    actions,
    risk: actions.length > 2 ? 'medium' : 'low',
    approval_requirement: actions.length > 2,
    postconditions: [`${entity}.${field} equals authoritative value`, 'all rules pass'],
    verification: 're-run all rules after plan execution',
    on_failure: 'escalate to operator',
    external_effects: [],
    action_class: actionClass,
    basis_seq: basisSeq,
    policy_version: policyVersion,
  };

  plan.plan_hash = planHash(plan);

  // Validate against schema.
  const errors = validatePlan(plan);
  if (errors.length > 0) {
    throw new Error(`plan: invalid plan: ${errors.join(', ')}`);
  }

  // Record the plan as a control event.
  appendControlEvent(db, {
    event_type: 'propose_plan',
    actor: 'system',
    actor_role: 'system',
    ref_type: 'plan',
    ref_id: planId,
    payload: { incident_id: incidentId, plan_hash: plan.plan_hash, steps: actions.length },
  });

  return { plan, plan_hash: plan.plan_hash };
}

// ---------------------------------------------------------------------------
// Plan validation
// ---------------------------------------------------------------------------

function validatePlan(plan) {
  const errors = [];
  if (!plan.plan_id || typeof plan.plan_id !== 'string') errors.push('plan_id required');
  if (!plan.incident_id || typeof plan.incident_id !== 'string') errors.push('incident_id required');
  for (const action of plan.actions || []) {
    if (!ACTION_ALLOWLIST.includes(action.action)) {
      errors.push(`action ${action.action} not in allowlist`);
    }
    if (typeof action.step !== 'number') errors.push(`action step must be number`);
    if (!action.entity || typeof action.entity !== 'string') errors.push(`action entity required`);
    if (!action.field || typeof action.field !== 'string') errors.push(`action field required`);
    if (typeof action.basis_seq !== 'number') errors.push(`action basis_seq required`);
  }
  if (typeof plan.plan_hash !== 'string' || plan.plan_hash.length !== 64) {
    errors.push('plan_hash must be 64-hex');
  }
  return errors;
}

export { validatePlan, planHash };

export default {
  PLAN_SCHEMA,
  ACTION_ALLOWLIST,
  planIncident,
  planHash,
  validatePlan,
};
