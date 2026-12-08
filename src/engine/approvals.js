// ---------------------------------------------------------------------------
// Approvals engine (P4-03).
//
// An approval is a control-plane decision bound to a plan_hash (PRD SAF-03,
// EXE-01). To approve a plan the approver must be distinct from the proposer,
// the plan hash must match the stored plan, and the plan must be fresh
// (within its TTL of 24h). Approvals and rejections are recorded in the
// approvals table and as control events (control.js is the sole writer of
// control_events), and the incident transitions through the PRD §12 state
// machine (incidents.js).
// ---------------------------------------------------------------------------

import { appendControlEvent } from '../control.js';
import { transitionIncident } from './incidents.js';
import { planHash, PLAN_SCHEMA, ACTION_ALLOWLIST } from './plan.js';
import { getPolicy, defaultPolicy, OUTCOME_MATRIX } from './policy.js';

const TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function now(at) {
  return at || new Date().toISOString();
}

function expiresAt(at, ttlMs = TTL_MS) {
  return new Date(Date.parse(now(at)) + ttlMs).toISOString();
}

function planIdFor(incidentId) {
  return `plan-${incidentId}`;
}

function nextApprovalId() {
  return `APP-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

// ---------------------------------------------------------------------------
// storePlan
// ---------------------------------------------------------------------------

/**
 * Store a proposed plan in repair_plans so it can later be approved or
 * executed by hash and freshness.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ plan: object, proposer: string, at?: string, ttlMs?: number }} input
 * @returns {{ planId: string, plan_hash: string, expiresAt: string }}
 */
export function storePlan(db, { plan, proposer, at, ttlMs = TTL_MS }) {
  const planId = plan.plan_id || `plan-${plan.incident_id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  // Recompute the hash from the plan (excluding the plan_hash field itself) so
  // a revised plan whose fields changed gets a fresh hash.
  const base = { ...plan, plan_id: planId };
  const planHashValue = planHash(base);
  const planWithHash = { ...base, plan_hash: planHashValue };
  const planJson = JSON.stringify(planWithHash);
  const createdAt = now(at);
  const expires = expiresAt(at, ttlMs);

  db.prepare(
    `INSERT INTO repair_plans
       (id, incident_id, plan_id, plan_hash, plan_json, proposer, status, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, 'proposed', ?, ?)`
  ).run(
    planId,
    plan.incident_id,
    planId,
    planHashValue,
    planJson,
    proposer,
    createdAt,
    expires
  );

  const policyVersion = plan.policy_version || 'v1';
  const ruleVersions = plan.rule_versions ? JSON.stringify(plan.rule_versions) : null;
  const basisSeq = typeof plan.basis_seq === 'number' ? plan.basis_seq : null;
  const nextStep = plan.approval_requirement === false ? 'execute' : 'approve';
  db.prepare(
    `UPDATE incidents
        SET policy_version = COALESCE(policy_version, ?),
            rule_versions = COALESCE(?, rule_versions),
            basis_seq = COALESCE(?, basis_seq),
            owner = COALESCE(owner, ?),
            next_step = COALESCE(next_step, ?)
      WHERE id = ?`
  ).run(policyVersion, ruleVersions, basisSeq, proposer || null, nextStep, plan.incident_id);

  return { planId, plan_hash: planHashValue, expiresAt: expires };
}

// ---------------------------------------------------------------------------
// getPlan
// ---------------------------------------------------------------------------

/**
 * Fetch a stored plan by plan_id.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} planId
 * @returns {object|null}
 */
export function getPlan(db, planId) {
  const row = db.prepare('SELECT * FROM repair_plans WHERE plan_id = ?').get(planId);
  if (!row) return null;
  return {
    id: row.id,
    incident_id: row.incident_id,
    plan_id: row.plan_id,
    plan_hash: row.plan_hash,
    plan: { ...JSON.parse(row.plan_json || '{}'), plan_id: row.plan_id },
    proposer: row.proposer,
    status: row.status,
    created_at: row.created_at,
    expires_at: row.expires_at,
  };
}

// ---------------------------------------------------------------------------
// approvePlan
// ---------------------------------------------------------------------------

/**
 * Approve a plan. Requires: the plan exists and is proposed, the approver is
 * distinct from the proposer, the plan hash matches the stored plan, and the
 * plan is fresh (within its 24h TTL). Records the approval as a control event
 * bound to the plan_hash, records an approval row, marks the plan approved,
 * and transitions the incident to `approved`.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ planId: string, planHash?: string, approver: string, approverRole: string, at?: string }} input
 * @returns {{ planId: string, plan_hash: string, decision: string, approver: string, at: string }}
 */
export function approvePlan(db, { planId, plan_hash: planHash, approver, approverRole, at }) {
  // Approval reads, validates, resets any stale incident approval state, and
  // writes the approval row, control event, and incident transition in one
  // immediate transaction so concurrent calls cannot race.
  return db.transaction(() => {
    if (!approver || typeof approver !== 'string' || approver.trim() === '') {
      const error = new Error('approve_plan: approver is required');
      error.code = 'APPROVER_REQUIRED';
      throw error;
    }
    const plan = getPlan(db, planId);
    if (!plan) {
      const error = new Error(`approve_plan: unknown plan "${planId}"`);
      error.code = 'UNKNOWN_PLAN';
      throw error;
    }
    if (plan.status !== 'proposed') {
      const error = new Error(
        `approve_plan: plan "${planId}" is ${plan.status}, not proposed`
      );
      error.code = 'PLAN_NOT_PROPOSED';
      throw error;
    }
    if (
      planHash === undefined ||
      planHash === null ||
      (typeof planHash === 'string' && planHash.trim() === '')
    ) {
      const error = new Error(`approve_plan: plan_hash is required for plan "${planId}"`);
      error.code = 'PLAN_HASH_REQUIRED';
      throw error;
    }
    if (planHash !== plan.plan_hash) {
      const error = new Error(
        `approve_plan: plan hash does not match stored plan "${planId}"`
      );
      error.code = 'PLAN_HASH_MISMATCH';
      throw error;
    }
    if (approver === plan.proposer) {
      const error = new Error(
        `approve_plan: approver "${approver}" is the proposer; approver must be distinct`
      );
      error.code = 'APPROVER_IS_PROPOSER';
      throw error;
    }
    const decidedAt = now(at);
    const nowMs = Date.parse(decidedAt);
    if (nowMs > Date.parse(plan.expires_at)) {
      const error = new Error(
        `approve_plan: plan "${planId}" is stale (expired at ${plan.expires_at})`
      );
      error.code = 'STALE_PLAN';
      throw error;
    }

    // Validation has passed, so it is now safe to reset incident state for the
    // "left behind" case (an approved incident whose plan was never approved).
    // A rejected approval never reaches this point, so it cannot change incident
    // state or invalidate an existing approval.
    resetIncidentApprovalIfNeeded(db, planId);

    const currentIncident = db
      .prepare('SELECT id, state FROM incidents WHERE id = ?')
      .get(plan.incident_id);
    if (
      currentIncident &&
      currentIncident.state === 'reconciling' &&
      plan.status === 'proposed'
    ) {
      transitionIncident(db, plan.incident_id, 're_plan', {
        actor: approver,
        actorRole: approverRole,
        at: decidedAt,
        nextStep: 'approve',
      });
    } else if (
      currentIncident &&
      (currentIncident.state === 'open' || currentIncident.state === 'investigating') &&
      plan.status === 'proposed'
    ) {
      transitionIncident(db, plan.incident_id, 'propose', {
        actor: approver,
        actorRole: approverRole,
        at: decidedAt,
        nextStep: 'approve',
      });
    }
    const refreshedIncident = db
      .prepare('SELECT id, state FROM incidents WHERE id = ?')
      .get(plan.incident_id);
    if (refreshedIncident && refreshedIncident.state === 'planned' && plan.status === 'proposed') {
      transitionIncident(db, plan.incident_id, 'require_approval', {
        actor: approver,
        actorRole: approverRole,
        at: decidedAt,
        nextStep: 'approve',
      });
    }

    const id = nextApprovalId();

    db.prepare(
      `INSERT INTO approvals
         (id, plan_id, plan_hash, approver, approver_role, decision, comment, at, control_event_id)
       VALUES (?, ?, ?, ?, ?, 'approved', NULL, ?, NULL)`
    ).run(id, planId, plan.plan_hash, approver, approverRole, decidedAt);

    const controlEvent = appendControlEvent(db, {
      event_type: 'approve_plan',
      actor: approver,
      actor_role: approverRole,
      ref_type: 'plan',
      ref_id: planId,
      payload: {
        plan_id: planId,
        plan_hash: plan.plan_hash,
        incident_id: plan.incident_id,
        approver,
        decision: 'approved',
      },
      at: decidedAt,
    });

    db.prepare('UPDATE approvals SET control_event_id = ? WHERE id = ?').run(
      controlEvent.id,
      id
    );
    db.prepare(
      'UPDATE repair_plans SET status = ? WHERE plan_id = ?'
    ).run('approved', planId);

    const planPolicyVersion = plan.plan?.policy_version || null;
    const planRuleVersions = plan.plan?.rule_versions
      ? JSON.stringify(plan.plan.rule_versions)
      : null;
    if (planPolicyVersion || planRuleVersions) {
      db.prepare(
        `UPDATE incidents
            SET policy_version = COALESCE(policy_version, ?),
                rule_versions = COALESCE(rule_versions, ?)
          WHERE id = ?`
      ).run(planPolicyVersion, planRuleVersions, plan.incident_id);
    }

    transitionIncident(db, plan.incident_id, 'approve', {
      actor: approver,
      actorRole: approverRole,
      at: decidedAt,
      owner: approver,
      nextStep: 'execute',
    });

    return {
      planId,
      plan_hash: plan.plan_hash,
      decision: 'approved',
      approver,
      at: decidedAt,
    };
  }).immediate();
}

// ---------------------------------------------------------------------------
// rejectPlan
// ---------------------------------------------------------------------------

/**
 * Reject a plan. Requires: the plan exists and is proposed, the approver is
 * distinct from the proposer. Records the rejection as a control event bound
 * to the plan_hash, records an approval row, marks the plan rejected, and
 * transitions the incident back to `planned` so a revised plan may be
 * proposed.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ planId: string, approver: string, approverRole: string, comment?: string, at?: string }} input
 * @returns {{ planId: string, plan_hash: string, decision: string, approver: string, at: string }}
 */
export function rejectPlan(db, { planId, plan_hash: planHash, approver, approverRole, comment, at }) {
  const decidedAt = now(at);

  return db.transaction(() => {
    if (!approver || typeof approver !== 'string' || approver.trim() === '') {
      const error = new Error('reject_plan: approver is required');
      error.code = 'APPROVER_REQUIRED';
      throw error;
    }
    const plan = getPlan(db, planId);
    if (!plan) {
      const error = new Error(`reject_plan: unknown plan "${planId}"`);
      error.code = 'UNKNOWN_PLAN';
      throw error;
    }
    if (plan.status !== 'proposed') {
      const error = new Error(
        `reject_plan: plan "${planId}" is ${plan.status}, not proposed`
      );
      error.code = 'PLAN_NOT_PROPOSED';
      throw error;
    }
    if (planHash !== undefined && planHash !== plan.plan_hash) {
      const error = new Error(
        `reject_plan: plan hash does not match stored plan "${planId}"`
      );
      error.code = 'PLAN_HASH_MISMATCH';
      throw error;
    }
    if (approver === plan.proposer) {
      const error = new Error(
        `reject_plan: approver "${approver}" is the proposer; approver must be distinct`
      );
      error.code = 'APPROVER_IS_PROPOSER';
      throw error;
    }

    const id = nextApprovalId();

    db.prepare(
      `INSERT INTO approvals
         (id, plan_id, plan_hash, approver, approver_role, decision, comment, at, control_event_id)
       VALUES (?, ?, ?, ?, ?, 'rejected', ?, ?, NULL)`
    ).run(id, planId, plan.plan_hash, approver, approverRole, comment, decidedAt);

    const controlEvent = appendControlEvent(db, {
      event_type: 'reject_plan',
      actor: approver,
      actor_role: approverRole,
      ref_type: 'plan',
      ref_id: planId,
      payload: {
        plan_id: planId,
        plan_hash: plan.plan_hash,
        incident_id: plan.incident_id,
        approver,
        decision: 'rejected',
        comment,
      },
      at: decidedAt,
    });

    db.prepare('UPDATE approvals SET control_event_id = ? WHERE id = ?').run(
      controlEvent.id,
      id
    );
    db.prepare(
      'UPDATE repair_plans SET status = ? WHERE plan_id = ?'
    ).run('rejected', planId);

    transitionIncident(db, plan.incident_id, 'reject', {
      actor: approver,
      actor_role: approverRole,
      at: decidedAt,
      nextStep: 're-propose',
    });

    return {
      planId,
      plan_hash: plan.plan_hash,
      decision: 'rejected',
      approver,
      at: decidedAt,
    };
  }).immediate();
}

// ---------------------------------------------------------------------------
// revisePlan
// ---------------------------------------------------------------------------

/**
 * Revise a plan: mark the existing plan superseded and store a new plan
 * derived from `revisedPlan`. Returns the new plan reference.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ planId: string, proposer: string, revisedPlan: object, at?: string }} input
 * @returns {{ planId: string, plan_hash: string, expiresAt: string }}
 */
const MONEY_FIELDS = new Set(['discount', 'net', 'tax', 'payable', 'unit_price', 'approved_total', 'amount']);
const RESTORATIVE_ACTIONS = new Set(['restore', 'recompute']);
const RESTORATIVE_FIELDS = new Set(['qty', 'unit_price', 'discount', 'net', 'tax']);

function validateRevisedPlan(revised, basePlan) {
  const errors = [];
  const allowedStrategies = PLAN_SCHEMA.properties.strategy.enum;
  const allowedRisks = PLAN_SCHEMA.properties.risk.enum;
  if (!revised.incident_id || typeof revised.incident_id !== 'string') {
    errors.push('incident_id required');
  }
  if (!revised.strategy || !allowedStrategies.includes(revised.strategy)) {
    errors.push(`strategy must be one of ${allowedStrategies.join(', ')}`);
  }
  if (!revised.risk || !allowedRisks.includes(revised.risk)) {
    errors.push(`risk must be one of ${allowedRisks.join(', ')}`);
  }
  if (!revised.target || typeof revised.target !== 'string') {
    errors.push('target required');
  }
  if (!Array.isArray(revised.actions)) {
    errors.push('actions must be an array');
  } else {
    for (const action of revised.actions) {
      if (!action || typeof action !== 'object') {
        errors.push('action must be an object');
        continue;
      }
      if (!ACTION_ALLOWLIST.includes(action.action)) {
        errors.push(`action ${action.action} not in allowlist`);
      }
      if (!RESTORATIVE_ACTIONS.has(action.action)) {
        errors.push(`action "${action.action}" is not restorative`);
      }
      if (typeof action.step !== 'number') errors.push('action step must be number');
      if (!action.entity || typeof action.entity !== 'string') errors.push('action entity required');
      if (!action.field || typeof action.field !== 'string') {
        errors.push('action field required');
      } else if (!RESTORATIVE_FIELDS.has(action.field)) {
        errors.push(`field "${action.field}" is not restorable`);
      }
      if (typeof action.value !== 'number' || !Number.isFinite(action.value)) {
        errors.push(`value for ${action.entity}.${action.field} must be a finite number`);
      }
      if (action.basis_seq === undefined) {
        action.basis_seq = revised.basis_seq ?? basePlan?.basis_seq ?? 0;
      }
      if (typeof action.basis_seq !== 'number') errors.push('action basis_seq required');
    }
  }
  return errors;
}

export function revisePlan(db, { planId, proposer, revisedPlan, at }) {
  return db.transaction(() => {
    const plan = getPlan(db, planId);
    if (!plan) {
      const error = new Error(`revise_plan: unknown plan "${planId}"`);
      error.code = 'UNKNOWN_PLAN';
      throw error;
    }
    const priorDone = db
      .prepare("SELECT 1 AS present FROM idempotency_keys WHERE plan_id = ? AND state = 'done' LIMIT 1")
      .get(planId);
    if (plan.status === 'executed' || priorDone || !['proposed', 'approved'].includes(plan.status)) {
      const error = new Error(
        `revise_plan: plan "${planId}" is ${priorDone ? 'executed' : plan.status}, cannot be revised`
      );
      error.code = 'PLAN_NOT_REVISABLE';
      throw error;
    }
    const incident = db
      .prepare('SELECT id, state, policy_version FROM incidents WHERE id = ?')
      .get(plan.incident_id);
    if (incident && incident.state === 'resolved') {
      const error = new Error(
        `revise_plan: incident "${plan.incident_id}" is already resolved`
      );
      error.code = 'INCIDENT_RESOLVED';
      throw error;
    }
    if (!revisedPlan || revisedPlan.incident_id !== plan.incident_id) {
      const error = new Error(
        `revise_plan: revisedPlan.incident_id "${revisedPlan?.incident_id}" does not match plan.incident_id "${plan.incident_id}"`
      );
      error.code = 'INCIDENT_MISMATCH';
      throw error;
    }

    // Drop the old plan_id so storePlan mints a fresh id for the revision.
    const revised = {
      ...revisedPlan,
      actions: Array.isArray(revisedPlan.actions)
        ? revisedPlan.actions.map((a) => ({ ...a }))
        : revisedPlan.actions,
    };
    delete revised.plan_id;

    const schemaErrors = validateRevisedPlan(revised, plan.plan);
    if (schemaErrors.length > 0) {
      const error = new Error(`revise_plan: invalid revised_plan: ${schemaErrors.join(', ')}`);
      error.code = 'INVALID_PLAN';
      throw error;
    }

    // Re-evaluate approval_requirement from policy so an operator cannot
    // self-waive approval by passing approval_requirement: false.
    const policyVersion = revised.policy_version || incident?.policy_version || 'v1';
    const policy = getPolicy(db, policyVersion) || defaultPolicy({ version: policyVersion });
    const touchesMoney = revised.actions.some((a) => MONEY_FIELDS.has(a.field));
    const hasExternal = Array.isArray(revised.external_effects) && revised.external_effects.length > 0;
    const isLowRiskLocal =
      revised.risk === 'low' &&
      revised.actions.length <= 2 &&
      !touchesMoney &&
      !hasExternal;
    let requiresApproval = true;
    if (policy.mode === 'controlled_recovery' && isLowRiskLocal) {
      requiresApproval =
        OUTCOME_MATRIX['low-risk local recompute']?.controlled_recovery === 'require_approval';
    }
    revised.approval_requirement = requiresApproval;

    supersedePlan(db, planId);
    const stored = storePlan(db, { plan: revised, proposer, at });

    return {
      ...stored,
      plan_id: stored.planId,
    };
  }).immediate();
}

// Mark a plan superseded, e.g. when it is re-planned against a newer world.
// If the incident was left in an advanced state (awaiting_approval, approved,
// executing, verifying), return it to 'planned' so a new approval cycle can
// run for the fresh plan.
export function supersedePlan(db, planId) {
  const plan = getPlan(db, planId);
  if (plan) {
    const incident = db
      .prepare('SELECT id, state FROM incidents WHERE id = ?')
      .get(plan.incident_id);
    if (incident && incident.state === 'awaiting_approval') {
      transitionIncident(db, incident.id, 'revise', {
        actor: 'system',
        actorRole: 'system',
        nextStep: 're-propose',
      });
    } else if (incident && ['approved', 'executing', 'verifying'].includes(incident.state)) {
      db.prepare('UPDATE incidents SET state = ? WHERE id = ?').run(
        'planned',
        incident.id
      );
    }
  }
  db.prepare('UPDATE repair_plans SET status = ? WHERE plan_id = ?').run(
    'superseded',
    planId
  );
}

// Check if an incident needs its approval state reset because a different
// plan was previously approved. If so, reset to 'awaiting_approval' for a
// new cycle (the state from which 'approve' is a valid transition).
export function resetIncidentApprovalIfNeeded(db, planId) {
  const plan = db.prepare('SELECT incident_id FROM repair_plans WHERE plan_id = ?').get(planId);
  if (!plan) return false;
  const incident = db.prepare('SELECT state FROM incidents WHERE id = ?').get(plan.incident_id);
  if (!incident || incident.state !== 'approved') return false;
  const existingApproval = db
    .prepare("SELECT 1 AS n FROM approvals WHERE plan_id = ? AND decision = 'approved'")
    .get(planId);
  if (existingApproval) return false;
  db.prepare('UPDATE incidents SET state = ?, owner = NULL, next_step = NULL WHERE id = ?').run(
    'awaiting_approval',
    plan.incident_id
  );
  appendControlEvent(db, {
    event_type: 'incident_approval_reset',
    actor: 'system',
    actor_role: 'system',
    ref_type: 'incident',
    ref_id: plan.incident_id,
    payload: {
      incident_id: plan.incident_id,
      plan_id: planId,
      from: 'approved',
      to: 'awaiting_approval',
    },
  });
  return true;
}

// When a plan doesn't require approval (approval_requirement: false), the
// state machine uses 'allow' to transition planned -> approved. This function
// mirrors that in the repair_plans table so execute_plan can proceed.
export function autoApprovePlan(db, planId) {
  db.prepare('UPDATE repair_plans SET status = ? WHERE plan_id = ?').run(
    'approved',
    planId
  );
}

export default { storePlan, getPlan, approvePlan, rejectPlan, revisePlan, supersedePlan, resetIncidentApprovalIfNeeded, autoApprovePlan };
