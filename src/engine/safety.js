// ---------------------------------------------------------------------------
// Safety engine (P4-02).
//
// `evaluate(plan, context)` is pure and deterministic (PRD SAF-01). It runs a
// table of fourteen named checks (PRD SAF-02 / blueprint §9.1), each
// reporting pass/fail, and derives an outcome from the mode × risk × evidence
// matrix (PRD SAF-03) using the deterministic risk rubric (§11).
//
// Outcomes: allow, require_approval, revise_plan, contain, reject,
// insufficient_evidence.
// ---------------------------------------------------------------------------

// Deterministic, whitespace-free JSON.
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
  const crypto = require('node:crypto');
  return crypto.createHash('sha256').update(text).digest('hex');
}

const OUTCOMES = Object.freeze([
  'allow',
  'require_approval',
  'revise_plan',
  'contain',
  'reject',
  'insufficient_evidence',
]);

const MODES = Object.freeze([
  'observe_only',
  'plan_only',
  'controlled_recovery',
]);

const RISK_LEVELS = Object.freeze(['low', 'medium', 'high']);

// Action allowlist mirrored from plan.js (single source of truth for allowed
// recovery actions).
const ACTION_ALLOWLIST = Object.freeze([
  'restore',
  'compensate',
  'recompute',
  'reconstruct',
  'contain',
  'escalate',
]);

function isAllowedAction(action) {
  return ACTION_ALLOWLIST.includes(action);
}

// ---------------------------------------------------------------------------
// Fourteen named safety checks (PRD SAF-02, blueprint §9.1).
// Each check receives (plan, context) and returns { pass, reason }.
// ---------------------------------------------------------------------------

function checkIntegrationAuthorised(plan, context) {
  const ok = Boolean(context && context.integrationAuthorised);
  return {
    name: 'integration authorised',
    pass: ok,
    reason: ok
      ? 'integration is authorised'
      : 'integration is not authorised',
  };
}

function checkActionAllowlisted(plan) {
  const ok = Array.isArray(plan.actions) && plan.actions.every((a) => isAllowedAction(a.action));
  return {
    name: 'action allowlisted',
    pass: ok,
    reason: ok
      ? 'all actions are allowlisted'
      : 'one or more actions are not allowlisted',
  };
}

function checkActorPermitted(plan, context) {
  const ok = Boolean(context && context.actorPermitted);
  return {
    name: 'actor permitted',
    pass: ok,
    reason: ok ? 'actor is permitted' : 'actor is not permitted',
  };
}

function checkEvidenceSufficientForRisk(plan, context) {
  const evidence = context && context.evidence;
  const sufficient = Boolean(evidence && evidence.sufficient);
  const ok = sufficient;
  return {
    name: 'evidence sufficient for risk',
    pass: ok,
    reason: ok
      ? 'evidence is sufficient for the assessed risk'
      : 'evidence is insufficient for the assessed risk',
  };
}

function checkPreconditionsTrue(plan) {
  const ok =
    Array.isArray(plan.preconditions) &&
    plan.preconditions.length > 0 &&
    plan.preconditions.every(Boolean);
  return {
    name: 'preconditions true',
    pass: ok,
    reason: ok ? 'all preconditions hold' : 'one or more preconditions fail',
  };
}

function checkVersionsMatch(plan, context) {
  const ok = Boolean(context && context.versionsMatch);
  return {
    name: 'versions match',
    pass: ok,
    reason: ok ? 'plan versions match current entity versions'
      : 'plan versions are stale or do not match',
  };
}

function checkIdempotencyProtected(plan, context) {
  const ok = Boolean(context && context.idempotencyProtected);
  return {
    name: 'idempotency protected',
    pass: ok,
    reason: ok ? 'every retriable action carries an idempotency key'
      : 'a retriable action lacks an idempotency key',
  };
}

function checkNoOverwriteOfLaterWrite(plan, context) {
  const ok = Boolean(context && context.noLaterWrite);
  return {
    name: 'no overwrite of a later valid write',
    pass: ok,
    reason: ok ? 'no later valid write would be overwritten'
      : 'a later valid write exists and would be overwritten',
  };
}

function checkInvariantsPreservedInSimulation(plan, context) {
  const ok = Boolean(context && context.invariantsPreserved);
  return {
    name: 'invariants preserved in simulation',
    pass: ok,
    reason: ok ? 'simulation preserves all invariants'
      : 'simulation breaks at least one invariant',
  };
}

function checkActionClassKnown(plan) {
  const ok = typeof plan.action_class === 'string' && plan.action_class.length > 0;
  return {
    name: 'action class known',
    pass: ok,
    reason: ok ? 'action class is known' : 'action class is unknown',
  };
}

function checkApprovalNeed(plan, context) {
  const approval = context && context.approval;
  const required = Boolean(plan.approval_requirement);
  const granted = Boolean(approval && approval.granted);
  const distinct = Boolean(approval && approval.distinctApprover);
  const ok = !required || (granted && distinct);
  return {
    name: 'approval need',
    pass: ok,
    reason: ok
      ? 'approval requirement satisfied'
      : 'approval is required but not granted by a distinct approver',
  };
}

function checkProviderStatusKnown(plan, context) {
  const ok = Boolean(context && context.providerStatusKnown);
  return {
    name: 'provider status known',
    pass: ok,
    reason: ok ? 'provider status is known'
      : 'provider status is unknown (critical unknown)',
  };
}

function checkRateRetryLimits(plan, context) {
  const ok = Boolean(context && context.rateRetryLimits);
  return {
    name: 'rate/retry limits',
    pass: ok,
    reason: ok ? 'rate and retry limits are respected'
      : 'rate or retry limits are exceeded',
  };
}

function checkVerificationAndFailurePath(plan) {
  const ok =
    typeof plan.verification === 'string' && plan.verification.length > 0 &&
    typeof plan.on_failure === 'string' && plan.on_failure.length > 0;
  return {
    name: 'verification and failure path present',
    pass: ok,
    reason: ok ? 'verification and failure path are present'
      : 'verification or failure path is missing',
  };
}

// ---------------------------------------------------------------------------
// Check table: name -> check function. Order is fixed and deterministic.
// CHECK_NAMES mirrors the `name` field each check returns (not the function
// name), so test assertions on check names stay stable.
const CHECK_NAMES = Object.freeze([
  'integration authorised',
  'action allowlisted',
  'actor permitted',
  'evidence sufficient for risk',
  'preconditions true',
  'versions match',
  'idempotency protected',
  'no overwrite of a later valid write',
  'invariants preserved in simulation',
  'action class known',
  'approval need',
  'provider status known',
  'rate/retry limits',
  'verification and failure path present',
]);

const CHECKS = Object.freeze([
  checkIntegrationAuthorised,
  checkActionAllowlisted,
  checkActorPermitted,
  checkEvidenceSufficientForRisk,
  checkPreconditionsTrue,
  checkVersionsMatch,
  checkIdempotencyProtected,
  checkNoOverwriteOfLaterWrite,
  checkInvariantsPreservedInSimulation,
  checkActionClassKnown,
  checkApprovalNeed,
  checkProviderStatusKnown,
  checkRateRetryLimits,
  checkVerificationAndFailurePath,
]);

// ---------------------------------------------------------------------------
// Risk rubric (PRD §11), deterministic; computed from plan + context.
// ---------------------------------------------------------------------------

function moneyFields(plan) {
  const money = new Set([
    'discount',
    'net',
    'tax',
    'payable',
    'amount',
    'approved_total',
    'unit_price',
  ]);
  return (plan.actions || []).some(
    (a) => money.has(a.field) && typeof a.value === 'number'
  );
}

function entityCount(plan) {
  return new Set((plan.actions || []).map((a) => a.entity)).size;
}

function computeRisk(plan, context) {
  const actions = Array.isArray(plan.actions) ? plan.actions : [];
  const evidence = context && context.evidence ? context.evidence : {};
  const confidence =
    typeof context && typeof context.confidence === 'number'
      ? context.confidence
      : 1;

  // High-risk triggers (any triggers high).
  if (
    (plan.external_effects || []).length > 0 ||
    (context && context.irreversibleEffect) ||
    actions.length > 6 ||
    entityCount(plan) > 3 ||
    (context && context.criticalUnknown) ||
    evidence.state === 'unverified' ||
    confidence < 0.7
  ) {
    return 'high';
  }

  // Medium-risk triggers (any triggers medium).
  if (
    moneyFields(plan) ||
    actions.length >= 3 ||
    entityCount(plan) >= 2 ||
    (confidence >= 0.7 && confidence < 0.9) ||
    (context && context.inferredPrecondition)
  ) {
    return 'medium';
  }

  return 'low';
}

// ---------------------------------------------------------------------------
// Outcome matrix: situation x mode -> outcome (PRD SAF-03 / §11).
// ---------------------------------------------------------------------------

function outcomeFor(situation, mode, risk, evidenceState) {
  const table = {
    'investigate,analyze impact': {
      observe_only: 'allow',
      plan_only: 'allow',
      controlled_recovery: 'allow',
    },
    'propose,simulate': {
      observe_only: 'reject',
      plan_only: 'allow',
      controlled_recovery: 'allow',
    },
    'low-risk local recompute': {
      observe_only: 'reject',
      plan_only: 'require_approval',
      controlled_recovery: 'allow',
    },
    'medium risk': {
      observe_only: 'reject',
      plan_only: 'require_approval',
      controlled_recovery: 'require_approval',
    },
    'high risk compensatable containable': {
      observe_only: 'contain',
      plan_only: 'contain',
      controlled_recovery: 'contain, then require_approval',
    },
    'high risk irreversible unknown': {
      observe_only: 'contain',
      plan_only: 'insufficient_evidence',
      controlled_recovery: 'insufficient_evidence, contain, escalate',
    },
    'evidence integrity unverified': {
      observe_only: 'contain',
      plan_only: 'insufficient_evidence',
      controlled_recovery: 'insufficient_evidence',
    },
  };

  const row = table[situation];
  if (!row) {
    return 'reject';
  }
  const value = row[mode];
  if (!value) {
    return 'reject';
  }
  // A cell may carry multiple outcomes separated by commas; pick the most
  // restrictive that matches the evidence state.
  const outcomes = value.split(',').map((s) => s.trim());
  if (evidenceState === 'unverified' && outcomes.includes('insufficient_evidence')) {
    return 'insufficient_evidence';
  }
  return outcomes[0];
}

function situationFor(plan, context, risk) {
  const operation = context && context.operation;
  const evidence = context && context.evidence ? context.evidence : {};
  const criticalUnknown = Boolean(context && context.criticalUnknown);
  const irreversible = Boolean(context && context.irreversibleEffect);

  if (operation === 'investigate' || operation === 'analyze_impact') {
    return 'investigate,analyze impact';
  }
  if (operation === 'propose' || operation === 'simulate') {
    return 'propose,simulate';
  }
  if (evidence.state === 'unverified') {
    return 'evidence integrity unverified';
  }
  if (risk === 'high') {
    return criticalUnknown || irreversible
      ? 'high risk irreversible unknown'
      : 'high risk compensatable containable';
  }
  if (risk === 'medium') {
    return 'medium risk';
  }
  return 'low-risk local recompute';
}

function modeFor(context) {
  const mode = context && context.mode;
  return MODES.includes(mode) ? mode : 'plan_only';
}

// ---------------------------------------------------------------------------
// evaluate
// ---------------------------------------------------------------------------

/**
 * Evaluate a plan against the safety policy.
 *
 * Pure and deterministic: given the same plan and context it always returns
 * the same outcome, checks, failed and reasons. No side effects.
 *
 * @param {object} plan a typed recovery plan (see PLAN_SCHEMA in plan.js)
 * @param {object} context evaluation context: { mode, operation, evidence,
 *   integrationAuthorised, actorPermitted, versionsMatch,
 *   idempotencyProtected, noLaterWrite, invariantsPreserved,
 *   irreversibleEffect, criticalUnknown, providerStatusKnown,
 *   rateRetryLimits, inferredPrecondition, confidence, approval }
 * @returns {{ outcome: string, checks: Array<{name, pass, reason}>, failed: string[], policy_version: string, reasons: string[] }}
 */
export function evaluate(plan, context = {}) {
  const mode = modeFor(context);
  const risk = computeRisk(plan, context);
  const evidence = context && context.evidence ? context.evidence : {};
  const situation = situationFor(plan, context, risk);
  const outcome = outcomeFor(situation, mode, risk, evidence.state);

  const checks = [];
  const failed = [];
  const reasons = [];

  for (const check of CHECKS) {
    const result = check(plan, context);
    checks.push(result);
    if (!result.pass) {
      failed.push(result.name);
      reasons.push(result.reason);
    }
  }

  // Outcome-based reasons.
  if (outcome === 'reject') {
    reasons.push('plan is rejected by policy');
  } else if (outcome === 'insufficient_evidence') {
    reasons.push('insufficient evidence to proceed safely');
  } else if (outcome === 'contain') {
    reasons.push('high-risk action must be contained before execution');
  } else if (outcome === 'require_approval') {
    reasons.push('approval is required before execution');
  }

  const policy_version = plan && typeof plan.policy_version === 'string'
    ? plan.policy_version
    : undefined;

  return Object.freeze({
    outcome,
    checks: Object.freeze(checks),
    failed: Object.freeze(failed),
    policy_version,
    reasons: Object.freeze(reasons),
  });
}

export { CHECKS, CHECK_NAMES, OUTCOMES, MODES, RISK_LEVELS, computeRisk, situationFor, outcomeFor, modeFor };
export default { evaluate, CHECKS, CHECK_NAMES, OUTCOMES, MODES, RISK_LEVELS };
