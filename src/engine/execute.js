// ---------------------------------------------------------------------------
// Execute engine (P4-04).
//
// `execute_plan` runs only the exact approved (or policy-allowed) plan: it
// verifies `plan_hash`, the approval record, freshness and the idempotency
// claim (PRD EXE-01). Local actions run through `repair()` and record the
// attempt (PRD EXE-02). Idempotency keys make a repeat return the original
// result with `replayed: true` and write nothing; concurrent duplicates produce
// exactly one effect (PRD EXE-03). A stale plan returns `stale_plan` and the
// incident goes back to `planned` (PRD EXE-04).
//
// `repair()` gains an optional context argument (`options.at`); without it the
// behaviour is byte-identical (PRD EXE-02).
// ---------------------------------------------------------------------------

import { getPlan } from './approvals.js';
import { transitionIncident } from './incidents.js';
import { verifyIncident } from './verify.js';
import { repair } from '../repair.js';
import { appendControlEvent } from '../control.js';

// Executors allowed to run plans. Tests and the demo wire an allowed actor.
// PRD EXE-01: allowlisted executors only.
export const EXECUTE_ALLOWLIST = Object.freeze(['AG-EXECUTE', 'AG-REPAIR', 'AG-SEED', 'demo-operator']);

function nowTs(at) {
  return at || new Date().toISOString();
}

/**
 * Execute an approved recovery plan.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ planId: string, executor: string, idempotencyKey: string, planHash?: string, at?: string }} input
 * @returns {{ planId: string, plan_hash: string, executor: string, at: string, replayed: boolean, ...repairResult }}
 */
export function executePlan(db, { planId, executor, idempotencyKey, planHash, at }) {
  if (!EXECUTE_ALLOWLIST.includes(executor)) {
    const error = new Error(`execute_plan: unauthorized executor "${executor}"`);
    error.code = 'UNAUTHORIZED_EXECUTOR';
    throw error;
  }

  const now = nowTs(at);

  // 1. Load the stored plan.
  const plan = getPlan(db, planId);
  if (!plan) {
    const error = new Error(`execute_plan: unknown plan "${planId}"`);
    error.code = 'UNKNOWN_PLAN';
    throw error;
  }
  // Plans with approval_requirement: false are implicitly approved when proposed.
  // They may have status 'proposed' in the database but are considered approved.
  const implicitlyApproved =
    plan.status === 'proposed' &&
    Boolean(plan.plan && plan.plan.approval_requirement === false);
  if (plan.status !== 'approved' && !implicitlyApproved) {
    const error = new Error(
      `execute_plan: plan "${planId}" is ${plan.status}, not approved`
    );
    error.code = 'PLAN_NOT_APPROVED';
    throw error;
  }

  // EXE-01: the submitted plan hash must match the stored (approved) plan.
  if (planHash !== undefined && planHash !== plan.plan_hash) {
    const error = new Error(
      `execute_plan: plan hash does not match stored plan "${planId}"`
    );
    error.code = 'PLAN_HASH_MISMATCH';
    throw error;
  }

  // EXE-01: freshness (24h TTL pinned at proposal).
  if (Date.parse(now) > Date.parse(plan.expires_at)) {
    const error = new Error(
      `execute_plan: plan "${planId}" is stale (expired at ${plan.expires_at})`
    );
    error.code = 'STALE_PLAN';
    throw error;
  }

  // EXE-01 / EXE-03: claim the idempotency key and recheck staleness in one
  // immediate transaction so a concurrent duplicate produces exactly one effect.
  // BEGIN IMMEDIATE takes a reserved lock, serialising concurrent execute calls.
  let replayed = false;
  db.prepare('BEGIN IMMEDIATE').run();
  try {
    const existing = db
      .prepare('SELECT state, result FROM idempotency_keys WHERE key = ?')
      .get(idempotencyKey);
    if (existing) {
      if (existing.state === 'done') {
        // Duplicate key: return the original result, replayed, no writes.
        db.prepare('COMMIT').run();
        replayed = true;
        return { ...JSON.parse(existing.result), replayed: true };
      }
      db.prepare('COMMIT').run();
      const error = new Error(
        `execute_plan: execution already in progress for idempotency key "${idempotencyKey}"`
      );
      error.code = 'IN_PROGRESS';
      throw error;
    }

    db.prepare(
      `INSERT INTO idempotency_keys
         (key, plan_id, executor, state, result, at)
       VALUES (?, ?, ?, 'pending', NULL, ?)`
    ).run(idempotencyKey, planId, executor, now);

    // EXE-04: recheck versions inside the transaction. A newer legitimate write
    // to the plan's target moves that entity past the plan's basis_seq ->
    // stale_plan. Writes to unrelated entities do not stale the plan (PLN-05).
    const targetVersion = db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger WHERE entity = ?')
      .get(plan.plan.target).seq;
    if (targetVersion > plan.plan.basis_seq) {
      transitionIncident(db, plan.incident_id, 'stale', {
        actor: executor,
        at: now,
        nextStep: 're-plan',
      });
      db.prepare('COMMIT').run();
      const error = new Error(`execute_plan: stale_plan`);
      error.code = 'STALE_PLAN';
      throw error;
    }

    db.prepare('COMMIT').run();
  } catch (err) {
    try { db.prepare('ROLLBACK').run(); } catch { /* rollback may already be committed */ }
    throw err;
  }

  // 2. Apply the plan through repair() in its own transaction.
  const incident = db
    .prepare('SELECT * FROM incidents WHERE id = ?')
    .get(plan.incident_id);
  if (!incident) {
    // Plan references a missing incident: release the idempotency key so it
    // can be retried once the incident exists.
    db.prepare('DELETE FROM idempotency_keys WHERE key = ?').run(idempotencyKey);
    const error = new Error(`execute_plan: incident "${plan.incident_id}" not found`);
    error.code = 'UNKNOWN_INCIDENT';
    throw error;
  }

  // EXE-02: incident enters executing before changes are applied.
  try {
    transitionIncident(db, plan.incident_id, 'execute', {
      actor: executor,
      at: now,
      nextStep: 'verify',
    });
  } catch (err) {
    db.prepare('DELETE FROM idempotency_keys WHERE key = ?').run(idempotencyKey);
    throw err;
  }

  let repairResult;
  let verification;
  try {
    repairResult = repair(db, incident.alert_id, { at: now });

    // EXE-02: execution succeeded; move to verifying.
    transitionIncident(db, plan.incident_id, 'action_receipt', {
      actor: executor,
      at: now,
      nextStep: 'verify',
    });

    // VER-01: verify independently of the executor's return value, then close the
    // loop. Without this the incident sits in `verifying` forever: no MCP tool
    // exposes verification, so execute_plan is the only place the workflow can
    // reach a terminal state.
    verification = verifyIncident(db, plan.incident_id, { at: now });
    transitionIncident(
      db,
      plan.incident_id,
      verification.outcome === 'verified' ? 'verified' : 'failed',
      { actor: executor, at: now, nextStep: verification.outcome === 'verified' ? 'done' : 're-plan' }
    );
  } catch (err) {
    // EXE-08 (failure path): transition out of executing/verifying to reconciling
    // and release the key so it can be retried after re-plan.
    const current = db.prepare('SELECT state FROM incidents WHERE id = ?').get(plan.incident_id);
    if (current && current.state === 'executing') {
      transitionIncident(db, plan.incident_id, 'failure', {
        actor: executor,
        at: now,
        nextStep: 're-plan',
      });
    } else if (current && current.state === 'verifying') {
      transitionIncident(db, plan.incident_id, 'failed', {
        actor: executor,
        at: now,
        nextStep: 're-plan',
      });
    }
    db.prepare('DELETE FROM idempotency_keys WHERE key = ?').run(idempotencyKey);
    throw err;
  }

  // 3. Record the outcome against the idempotency key.
  const resultJson = JSON.stringify({
    planId,
    plan_hash: plan.plan_hash,
    replayed: false,
    verification,
    ...repairResult,
  });
  db.prepare(
    `UPDATE idempotency_keys SET state = 'done', result = ? WHERE key = ?`
  ).run(resultJson, idempotencyKey);

  // Record the execution attempt as a control event.
  appendControlEvent(db, {
    event_type: 'execute_plan',
    actor: executor,
    actor_role: 'system',
    ref_type: 'plan',
    ref_id: planId,
    payload: {
      plan_id: planId,
      plan_hash: plan.plan_hash,
      incident_id: plan.incident_id,
      executor,
      alert_id: incident.alert_id,
      actions: repairResult.writes.length,
    },
    at: now,
  });

  return {
    planId,
    plan_hash: plan.plan_hash,
    executor,
    at: now,
    replayed: false,
    verification,
    ...repairResult,
  };
}

export default { executePlan, EXECUTE_ALLOWLIST };
