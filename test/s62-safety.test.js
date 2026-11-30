import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluate,
  CHECKS,
  CHECK_NAMES,
  OUTCOMES,
  MODES,
  RISK_LEVELS,
  computeRisk,
} from '../src/engine/safety.js';

const BASE_PLAN = {
  plan_id: 'plan-x',
  incident_id: 'INC-A-1',
  strategy: 'recompute',
  diagnosis: 'test',
  target: 'INV-1042',
  preconditions: ['entity exists'],
  actions: [
    { step: 1, action: 'restore', entity: 'INV-1042', field: 'qty', value: 40, basis_seq: 10 },
  ],
  risk: 'low',
  approval_requirement: false,
  postconditions: [],
  verification: 're-run rules',
  on_failure: 'escalate',
  external_effects: [],
  action_class: 'recovery',
  basis_seq: 10,
  policy_version: 'v1',
  plan_hash: '0'.repeat(64),
};

function baseContext(overrides = {}) {
  return {
    mode: 'plan_only',
    operation: 'execute',
    evidence: { state: 'verified', sufficient: true },
    integrationAuthorised: true,
    actorPermitted: true,
    versionsMatch: true,
    idempotencyProtected: true,
    noLaterWrite: true,
    invariantsPreserved: true,
    irreversibleEffect: false,
    criticalUnknown: false,
    providerStatusKnown: true,
    rateRetryLimits: true,
    inferredPrecondition: false,
    confidence: 0.95,
    approval: { granted: false, distinctApprover: false },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// evaluate shape and outcomes
// ---------------------------------------------------------------------------

test('safety: evaluate returns the required shape with all six outcomes available', () => {
  const result = evaluate(BASE_PLAN, baseContext());
  assert.equal(typeof result.outcome, 'string');
  assert.ok(OUTCOMES.includes(result.outcome), `unexpected outcome ${result.outcome}`);
  assert.ok(Array.isArray(result.checks));
  assert.equal(result.checks.length, CHECK_NAMES.length, 'fourteen checks');
  assert.ok(Array.isArray(result.failed));
  assert.equal(typeof result.policy_version, 'string');
  assert.ok(Array.isArray(result.reasons));
  for (const check of result.checks) {
    assert.ok(CHECK_NAMES.includes(check.name), `unknown check ${check.name}`);
    assert.equal(typeof check.pass, 'boolean');
    assert.equal(typeof check.reason, 'string');
  }
  assert.equal(CHECK_NAMES.length, 14, 'exactly fourteen named checks');
});

test('safety: evaluate is pure and deterministic', () => {
  const a = evaluate(BASE_PLAN, baseContext());
  const b = evaluate(BASE_PLAN, baseContext());
  assert.deepEqual(a, b);
  assert.equal(a.outcome, b.outcome);
  assert.deepEqual(a.failed, b.failed);
  assert.deepEqual(a.reasons, b.reasons);
});

test('safety: CHECKS and CHECK_NAMES are consistent', () => {
  assert.equal(CHECKS.length, 14);
  assert.equal(CHECK_NAMES.length, 14);
  assert.deepEqual(new Set(CHECK_NAMES).size, 14, 'check names are unique');
  // Every check must be invocable and return a { name, pass, reason } result
  // whose name is registered in CHECK_NAMES.
  for (const check of CHECKS) {
    const result = check(BASE_PLAN, baseContext());
    assert.equal(typeof result.name, 'string');
    assert.equal(typeof result.pass, 'boolean');
    assert.equal(typeof result.reason, 'string');
    assert.ok(CHECK_NAMES.includes(result.name), `check ${result.name} registered`);
  }
});

for (const mode of MODES) {
  test(`safety: mode ${mode} is a valid mode`, () => {
    assert.ok(['observe_only', 'plan_only', 'controlled_recovery'].includes(mode));
  });
}

for (const risk of RISK_LEVELS) {
  test(`safety: risk level ${risk} is valid`, () => {
    assert.ok(['low', 'medium', 'high'].includes(risk));
  });
}

// ---------------------------------------------------------------------------
// Table-driven: one pass test and one fail test per check (SAF-02).
// ---------------------------------------------------------------------------

const checkScenarios = [
  {
    name: 'integration authorised',
    passCtx: { integrationAuthorised: true },
    failCtx: { integrationAuthorised: false },
  },
  {
    name: 'action allowlisted',
    passPlan: {
      ...BASE_PLAN,
      actions: [
        { step: 1, action: 'restore', entity: 'INV-1042', field: 'qty', value: 40, basis_seq: 10 },
      ],
    },
    failPlan: {
      ...BASE_PLAN,
      actions: [
        { step: 1, action: 'rewrite', entity: 'INV-1042', field: 'qty', value: 40, basis_seq: 10 },
      ],
    },
  },
  {
    name: 'actor permitted',
    passCtx: { actorPermitted: true },
    failCtx: { actorPermitted: false },
  },
  {
    name: 'evidence sufficient for risk',
    passCtx: { evidence: { state: 'verified', sufficient: true } },
    failCtx: { evidence: { state: 'unverified', sufficient: false } },
  },
  {
    name: 'preconditions true',
    passPlan: { ...BASE_PLAN, preconditions: ['entity exists'] },
    failPlan: { ...BASE_PLAN, preconditions: [] },
  },
  {
    name: 'versions match',
    passCtx: { versionsMatch: true },
    failCtx: { versionsMatch: false },
  },
  {
    name: 'idempotency protected',
    passCtx: { idempotencyProtected: true },
    failCtx: { idempotencyProtected: false },
  },
  {
    name: 'no overwrite of a later valid write',
    passCtx: { noLaterWrite: true },
    failCtx: { noLaterWrite: false },
  },
  {
    name: 'invariants preserved in simulation',
    passCtx: { invariantsPreserved: true },
    failCtx: { invariantsPreserved: false },
  },
  {
    name: 'action class known',
    passPlan: { ...BASE_PLAN, action_class: 'recovery' },
    failPlan: { ...BASE_PLAN, action_class: '' },
  },
  {
    name: 'approval need',
    passPlan: { ...BASE_PLAN, approval_requirement: true },
    passCtx: { approval: { granted: true, distinctApprover: true } },
    failPlan: { ...BASE_PLAN, approval_requirement: true },
    failCtx: { approval: { granted: false, distinctApprover: false } },
  },
  {
    name: 'provider status known',
    passCtx: { providerStatusKnown: true },
    failCtx: { providerStatusKnown: false },
  },
  {
    name: 'rate/retry limits',
    passCtx: { rateRetryLimits: true },
    failCtx: { rateRetryLimits: false },
  },
  {
    name: 'verification and failure path present',
    passPlan: {
      ...BASE_PLAN,
      verification: 're-run rules',
      on_failure: 'escalate',
    },
    failPlan: {
      ...BASE_PLAN,
      verification: '',
      on_failure: '',
    },
  },
];

for (const scenario of checkScenarios) {
  test(`safety: check passes — ${scenario.name}`, () => {
    const plan = scenario.passPlan || BASE_PLAN;
    const ctx = baseContext(scenario.passCtx || {});
    const result = evaluate(plan, ctx);
    const check = result.checks.find((c) => c.name === scenario.name);
    assert.ok(check, `check ${scenario.name} present`);
    assert.equal(check.pass, true, `expected pass: ${check.reason}`);
    assert.ok(!result.failed.includes(scenario.name));
  });

  test(`safety: check fails — ${scenario.name}`, () => {
    const plan = scenario.failPlan || BASE_PLAN;
    const ctx = baseContext(scenario.failCtx || {});
    const result = evaluate(plan, ctx);
    const check = result.checks.find((c) => c.name === scenario.name);
    assert.ok(check, `check ${scenario.name} present`);
    assert.equal(check.pass, false, `expected fail: ${check.reason}`);
    assert.ok(result.failed.includes(scenario.name));
  });
}

// ---------------------------------------------------------------------------
// Risk computation
// ---------------------------------------------------------------------------

test('safety: computeRisk returns low for a low-risk plan', () => {
  assert.equal(computeRisk(BASE_PLAN, baseContext()), 'low');
});

test('safety: computeRisk returns high for external effects', () => {
  const plan = { ...BASE_PLAN, external_effects: [{ kind: 'dispatch' }] };
  assert.equal(computeRisk(plan, baseContext()), 'high');
});

test('safety: computeRisk returns high for confidence below 0.7', () => {
  const ctx = baseContext({ confidence: 0.5 });
  assert.equal(computeRisk(BASE_PLAN, ctx), 'high');
});

test('safety: computeRisk returns medium for a money field', () => {
  const plan = {
    ...BASE_PLAN,
    actions: [
      { step: 1, action: 'restore', entity: 'INV-1042', field: 'payable', value: 40, basis_seq: 10 },
    ],
  };
  assert.equal(computeRisk(plan, baseContext()), 'medium');
});

// ---------------------------------------------------------------------------
// Outcome matrix (SAF-03): mode x risk x evidence
// ---------------------------------------------------------------------------

test('safety: observe_only rejects propose/simulate', () => {
  const result = evaluate(BASE_PLAN, baseContext({ mode: 'observe_only', operation: 'propose' }));
  assert.equal(result.outcome, 'reject');
});

test('safety: plan_only allows propose/simulate', () => {
  const result = evaluate(BASE_PLAN, baseContext({ mode: 'plan_only', operation: 'propose' }));
  assert.equal(result.outcome, 'allow');
});

test('safety: medium risk requires approval in plan_only', () => {
  const plan = {
    ...BASE_PLAN,
    actions: [
      { step: 1, action: 'restore', entity: 'INV-1042', field: 'payable', value: 40, basis_seq: 10 },
      { step: 2, action: 'recompute', entity: 'INV-1042', field: 'net', value: 16200, basis_seq: 10 },
      { step: 3, action: 'recompute', entity: 'INV-1042', field: 'tax', value: 2916, basis_seq: 10 },
    ],
    approval_requirement: true,
  };
  const result = evaluate(plan, baseContext({ mode: 'plan_only' }));
  assert.equal(result.outcome, 'require_approval');
});

test('safety: critical unknown yields insufficient_evidence in controlled_recovery', () => {
  const plan = { ...BASE_PLAN, external_effects: [{ kind: 'dispatch' }] };
  const result = evaluate(
    plan,
    baseContext({ mode: 'controlled_recovery', criticalUnknown: true })
  );
  assert.equal(result.outcome, 'insufficient_evidence');
});

test('safety: unverified evidence yields insufficient_evidence', () => {
  const result = evaluate(
    BASE_PLAN,
    baseContext({ mode: 'controlled_recovery', evidence: { state: 'unverified', sufficient: false } })
  );
  assert.equal(result.outcome, 'insufficient_evidence');
});

test('safety: allow outcome for low-risk controlled_recovery', () => {
  const result = evaluate(BASE_PLAN, baseContext({ mode: 'controlled_recovery' }));
  assert.equal(result.outcome, 'allow');
});
