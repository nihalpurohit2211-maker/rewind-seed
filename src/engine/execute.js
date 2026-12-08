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
import { isBlocked } from './block.js';
import { planHash as computePlanHash } from './plan.js';
import { write } from '../gateway.js';
import { evaluateWrite } from '../alerts.js';
import { rules } from '../rules.js';
import { mintReceipt } from '../receipt.js';
import { FIXTURE_TOKENS } from '../seed.js';
import { appendControlEvent } from '../control.js';

// Executors allowed to run plans. Tests and the demo wire an allowed actor.
// PRD EXE-01: allowlisted executors only.
export const EXECUTE_ALLOWLIST = Object.freeze(['AG-EXECUTE', 'AG-REPAIR', 'AG-SEED', 'demo-operator']);

function nowTs(at) {
  return at || new Date().toISOString();
}

const LOCAL_ACTION_TYPES = new Set(['restore', 'recompute', 'reconstruct']);

function hasWindowRow(db, entity, field, fromSeq, toSeq) {
  const row = db
    .prepare(
      `SELECT 1 AS present FROM ledger
        WHERE entity = ? AND field = ? AND seq BETWEEN ? AND ?
        LIMIT 1`
    )
    .get(entity, field, fromSeq, toSeq);
  return Boolean(row);
}

function executeActions(db, plan, incident, { at }) {
  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(incident.alert_id);
  if (!alert) {
    throw new Error(`execute_plan: unknown alert "${incident.alert_id}"`);
  }

  const actions = Array.isArray(plan.plan?.actions)
    ? [...plan.plan.actions].sort((a, b) => a.step - b.step)
    : [];

  if (actions.length === 0) {
    return {
      alert_id: alert.id,
      repaired_field: alert.field,
      repaired_seq: null,
      repaired: 0,
      preserved: 0,
      recomputed: 0,
      lost: 0,
      snapshot_would_lose: 0,
      writes: [],
      incident_id: incident.id,
      receipt_id: null,
    };
  }

  for (const action of actions) {
    if (!LOCAL_ACTION_TYPES.has(action.action)) {
      const error = new Error(`execute_plan: unsupported local action "${action.action}"`);
      error.code = 'UNSUPPORTED_ACTION';
      throw error;
    }
  }

  const repairToken = FIXTURE_TOKENS['AG-REPAIR'];

  return db.transaction(() => {
    const storedRow = db
      .prepare('SELECT plan_json, plan_hash FROM repair_plans WHERE plan_id = ?')
      .get(plan.plan_id);
    if (!storedRow || storedRow.plan_hash !== plan.plan_hash) {
      const error = new Error(`execute_plan: stored plan "${plan.plan_id}" hash mismatch`);
      error.code = 'PLAN_HASH_MISMATCH';
      throw error;
    }
    const storedPlan = JSON.parse(storedRow.plan_json || '{}');
    if (computePlanHash(storedPlan) !== storedRow.plan_hash) {
      const error = new Error(`execute_plan: stored plan "${plan.plan_id}" integrity check failed`);
      error.code = 'PLAN_HASH_MISMATCH';
      throw error;
    }
    const storedActions = Array.isArray(storedPlan.actions)
      ? [...storedPlan.actions].sort((a, b) => a.step - b.step)
      : [];
    if (storedActions.length !== actions.length) {
      const error = new Error(
        `execute_plan: action count (${actions.length}) deviates from approved plan "${plan.plan_id}" (${storedActions.length})`
      );
      error.code = 'ACTION_MISMATCH';
      throw error;
    }

    const { windowEnd } = db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS windowEnd FROM ledger')
      .get();

    const writes = [];
    let repairedSeq = null;

    for (let i = 0; i < actions.length; i += 1) {
      const action = actions[i];
      const expected = storedActions[i];
      if (
        !expected ||
        action.step !== expected.step ||
        action.action !== expected.action ||
        action.entity !== expected.entity ||
        action.field !== expected.field ||
        action.value !== expected.value
      ) {
        const error = new Error(
          `execute_plan: action ${i} deviates from approved plan "${plan.plan_id}"`
        );
        error.code = 'ACTION_MISMATCH';
        throw error;
      }
      let sourceDoc = null;
      if (action.entity.startsWith('INV-')) {
        const inv = db.prepare('SELECT po_id FROM invoices WHERE id = ?').get(action.entity);
        if (inv) sourceDoc = inv.po_id;
      }
      const result = write(
        db,
        {
          token: repairToken,
          tool: 'rollback_agent',
          entity: action.entity,
          field: action.field,
          value: action.value,
          source_doc: sourceDoc,
        },
        { at, evaluate: evaluateWrite, internal: true }
      );
      writes.push(result);
      if (repairedSeq === null) repairedSeq = result.seq;
    }

    const firstBadSeq = alert.first_bad_seq;
    const repaired = writes.length > 0 ? 1 : 0;
    const replayWrites = writes.slice(1);
    const recomputed = replayWrites.filter((row) =>
      hasWindowRow(db, alert.entity, row.field, firstBadSeq, windowEnd)
    ).length;
    const windowCount = windowEnd - firstBadSeq + 1;
    const preserved = windowCount - recomputed - repaired;
    const lost = 0;
    const snapshotWouldLose = preserved;

    let receiptId = null;
    if (repairedSeq !== null) {
      db.prepare(
        `UPDATE incidents
            SET repaired_field = ?, repaired_seq = ?, preserved = ?,
                recomputed = ?, lost = ?, closed_at = ?
          WHERE id = ?`
      ).run(
        alert.field,
        repairedSeq,
        preserved,
        recomputed,
        lost,
        at,
        incident.id
      );

      const { head } = db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS head FROM ledger')
        .get();
      const receipt = mintReceipt(db, { from_seq: 1, to_seq: head });
      receiptId = receipt.receipt_id;
      db.prepare('UPDATE incidents SET receipt = ? WHERE id = ?').run(
        receiptId,
        incident.id
      );
    }

    return {
      alert_id: alert.id,
      repaired_field: alert.field,
      repaired_seq: repairedSeq,
      repaired,
      preserved,
      recomputed,
      lost,
      snapshot_would_lose: snapshotWouldLose,
      writes,
      incident_id: incident.id,
      receipt_id: receiptId,
    };
  }).immediate();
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

  // EXE-01: plan_hash is required and must match the stored (approved) plan.
  if (
    planHash === undefined ||
    planHash === null ||
    (typeof planHash === 'string' && planHash.trim() === '')
  ) {
    const error = new Error(`execute_plan: plan_hash is required for plan "${planId}"`);
    error.code = 'PLAN_HASH_REQUIRED';
    throw error;
  }
  if (planHash !== plan.plan_hash) {
    const error = new Error(
      `execute_plan: plan hash does not match stored plan "${planId}"`
    );
    error.code = 'PLAN_HASH_MISMATCH';
    throw error;
  }

  // EXE-01 / EXE-03: claim the idempotency key and recheck staleness in one
  // immediate transaction so a concurrent duplicate produces exactly one effect.
  // BEGIN IMMEDIATE takes a reserved lock, serialising concurrent execute calls.
  db.prepare('BEGIN IMMEDIATE').run();
  try {
    const existing = db
      .prepare('SELECT plan_id, executor, state, result FROM idempotency_keys WHERE key = ?')
      .get(idempotencyKey);
    if (existing) {
      if (existing.state === 'done') {
        const cachedResult = JSON.parse(existing.result);
        if (
          cachedResult.planId !== planId ||
          (cachedResult.planHash && cachedResult.planHash !== plan.plan_hash) ||
          (cachedResult.plan_hash && cachedResult.plan_hash !== plan.plan_hash)
        ) {
          db.prepare('COMMIT').run();
          const error = new Error(
            `execute_plan: idempotency_key "${idempotencyKey}" already used for a different plan "${cachedResult.planId}"`
          );
          error.code = 'IDEMPOTENCY_KEY_CONFLICT';
          throw error;
        }
        // Duplicate key: return the original result, replayed, no writes.
        db.prepare('COMMIT').run();
        return {
          ...cachedResult,
          executor: cachedResult.executor || existing.executor || executor,
          replayed: true,
        };
      }
      db.prepare('COMMIT').run();
      if (existing.plan_id !== planId) {
        const error = new Error(
          `execute_plan: idempotency_key "${idempotencyKey}" already used for a different plan "${existing.plan_id}"`
        );
        error.code = 'IDEMPOTENCY_KEY_CONFLICT';
        throw error;
      }
      const error = new Error(
        `execute_plan: execution already in progress for idempotency key "${idempotencyKey}"`
      );
      error.code = 'IN_PROGRESS';
      throw error;
    }

    // Check executed status before stale_plan so re-execution with a new key
    // returns PLAN_ALREADY_EXECUTED instead of illegal_transition.
    const priorDone = db
      .prepare("SELECT 1 AS present FROM idempotency_keys WHERE plan_id = ? AND state = 'done' LIMIT 1")
      .get(planId);
    if (plan.status === 'executed' || priorDone) {
      db.prepare('COMMIT').run();
      const error = new Error(`execute_plan: plan "${planId}" is already executed`);
      error.code = 'PLAN_ALREADY_EXECUTED';
      throw error;
    }

    // Plans with approval_requirement: false are implicitly approved when proposed.
    // They may have status 'proposed' in the database but are considered approved.
    const implicitlyApproved =
      plan.status === 'proposed' &&
      Boolean(plan.plan && plan.plan.approval_requirement === false);
    if (plan.status !== 'approved' && !implicitlyApproved) {
      db.prepare('COMMIT').run();
      const error = new Error(
        `execute_plan: plan "${planId}" is ${plan.status}, not approved`
      );
      error.code = 'PLAN_NOT_APPROVED';
      throw error;
    }

    // EXE-01: freshness (24h TTL pinned at proposal).
    if (Date.parse(now) > Date.parse(plan.expires_at)) {
      db.prepare('COMMIT').run();
      const error = new Error(
        `execute_plan: plan "${planId}" is stale (expired at ${plan.expires_at})`
      );
      error.code = 'STALE_PLAN';
      throw error;
    }

    // Separation of duties: executor cannot be the same principal as approver.
    const approval = db
      .prepare("SELECT approver, plan_hash FROM approvals WHERE plan_id = ? AND decision = 'approved' ORDER BY at DESC LIMIT 1")
      .get(planId);
    if (approval && approval.plan_hash !== plan.plan_hash) {
      db.prepare('COMMIT').run();
      const error = new Error(
        `execute_plan: approval hash does not match stored plan "${planId}"`
      );
      error.code = 'PLAN_HASH_MISMATCH';
      throw error;
    }
    if (approval && approval.approver === executor) {
      db.prepare('COMMIT').run();
      const error = new Error(
        `execute_plan: executor "${executor}" cannot be the same principal as approver "${approval.approver}"`
      );
      error.code = 'SEPARATION_OF_DUTIES';
      throw error;
    }

    // Policy block check: action_class on plan target and each action (entity, field).
    const planActionClass = (plan.plan && plan.plan.action_class) || 'recovery';
    const targetBlock = isBlocked(db, {
      action_class: planActionClass,
      entity: plan.plan.target,
    });
    if (targetBlock.blocked) {
      db.prepare('COMMIT').run();
      const error = new Error(
        `execute_plan: blocked by policy on ${planActionClass}:${plan.plan.target}`
      );
      error.code = 'BLOCKED_BY_POLICY';
      throw error;
    }
    for (const action of plan.plan.actions || []) {
      const actionBlock = isBlocked(db, {
        action_class: planActionClass,
        entity: action.entity,
        field: action.field,
      });
      if (actionBlock.blocked) {
        db.prepare('COMMIT').run();
        const error = new Error(
          `execute_plan: blocked by policy on ${planActionClass}:${action.entity}.${action.field}`
        );
        error.code = 'BLOCKED_BY_POLICY';
        throw error;
      }
    }

    const planActions = Array.isArray(plan.plan?.actions) ? plan.plan.actions : [];
    if (planActions.length === 0) {
      db.prepare('COMMIT').run();
      const error = new Error(
        `execute_plan: plan "${planId}" has no executable actions (strategy=${plan.plan?.strategy || 'unknown'}); escalate or propose a recovery plan`
      );
      error.code = 'EMPTY_PLAN_ACTIONS';
      throw error;
    }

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

    db.prepare(
      `INSERT INTO idempotency_keys
         (key, plan_id, executor, state, result, at)
       VALUES (?, ?, ?, 'pending', NULL, ?)`
    ).run(idempotencyKey, planId, executor, now);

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
    if (incident.state === 'reconciling') {
      transitionIncident(db, plan.incident_id, 're_plan', {
        actor: executor,
        at: now,
        nextStep: 'execute',
      });
      transitionIncident(db, plan.incident_id, 'allow', {
        actor: executor,
        at: now,
        nextStep: 'execute',
      });
    }
    transitionIncident(db, plan.incident_id, 'execute', {
      actor: executor,
      at: now,
      owner: executor,
      nextStep: 'verify',
    });
  } catch (err) {
    db.prepare('DELETE FROM idempotency_keys WHERE key = ?').run(idempotencyKey);
    throw err;
  }

  let repairResult;
  let verification;
  try {
    repairResult = executeActions(db, plan, incident, { at: now });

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
    const postExecState = db
      .prepare('SELECT state FROM incidents WHERE id = ?')
      .get(plan.incident_id)?.state;
    if (postExecState === 'reconciling' && verification.outcome === 'verified') {
      transitionIncident(db, plan.incident_id, 'resolve', {
        actor: executor,
        at: now,
        nextStep: 'done',
      });
    } else {
      transitionIncident(
        db,
        plan.incident_id,
        verification.outcome === 'verified' ? 'verified' : 'failed',
        { actor: executor, at: now, nextStep: verification.outcome === 'verified' ? 'done' : 're-plan' }
      );
    }

    if (verification.outcome !== 'verified') {
      const error = new Error(
        `execute_plan: verification failed for incident "${plan.incident_id}" (outcome=${verification.outcome})`
      );
      error.code = 'VERIFICATION_FAILED';
      error.verification = verification;
      throw error;
    }

    // H-1: Close alerts only after verification passes (outcome === 'verified').
    const openAlerts = db
      .prepare("SELECT * FROM alerts WHERE status = 'open' ORDER BY id")
      .all();
    for (const open of openAlerts) {
      const rule = rules.find((r) => r.id === open.rule_id);
      if (!rule) continue;
      if (rule.check(db, open.entity).pass) {
        db.prepare("UPDATE alerts SET status = 'closed' WHERE id = ?").run(open.id);
      }
    }

    if (verification.outcome === 'verified') {
      const repairedEntities = new Set(
        [plan.plan?.target, ...(plan.plan?.actions || []).map((a) => a.entity)].filter(Boolean)
      );
      const siblingIncidents = db
        .prepare(
          `SELECT i.id, i.state, a.id AS alert_id, a.rule_id, a.entity, a.status AS alert_status
             FROM incidents i
             JOIN alerts a ON a.id = i.alert_id
            WHERE i.id != ?
              AND i.state NOT IN ('resolved', 'escalated')`
        )
        .all(plan.incident_id);
      for (const sib of siblingIncidents) {
        let shouldResolve = sib.alert_status === 'closed';
        if (!shouldResolve && sib.alert_status === 'open' && repairedEntities.has(sib.entity)) {
          const rule = rules.find((r) => r.id === sib.rule_id);
          if (rule && rule.check(db, sib.entity).pass) {
            db.prepare("UPDATE alerts SET status = 'closed' WHERE id = ?").run(sib.alert_id);
            shouldResolve = true;
          }
        }
        if (!shouldResolve) continue;

        let curState = sib.state;
        const stepOpts = { actor: executor, actorRole: 'system', at: now, nextStep: 'done' };
        if (curState === 'open' || curState === 'investigating') {
          transitionIncident(db, sib.id, 'plan_proposed', stepOpts);
          curState = 'planned';
        } else if (curState === 'awaiting_approval') {
          transitionIncident(db, sib.id, 'revise', stepOpts);
          curState = 'planned';
        } else if (curState === 'approved') {
          transitionIncident(db, sib.id, 'stale', stepOpts);
          curState = 'planned';
        } else if (curState === 'executing') {
          transitionIncident(db, sib.id, 'failure', stepOpts);
          curState = 'reconciling';
        } else if (curState === 'verifying') {
          transitionIncident(db, sib.id, 'failed', stepOpts);
          curState = 'reconciling';
        }
        if (curState === 'planned') {
          transitionIncident(db, sib.id, 'start_reconciliation', stepOpts);
          curState = 'reconciling';
        }
        if (curState === 'reconciling') {
          transitionIncident(db, sib.id, 'resolve', stepOpts);
          curState = 'resolved';
        }
        if (curState === 'resolved') {
          db.prepare(
            "UPDATE incidents SET closed_at = ? WHERE id = ? AND (closed_at IS NULL OR closed_at = '')"
          ).run(now, sib.id);
        }
      }
    }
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
    planHash: plan.plan_hash,
    plan_hash: plan.plan_hash,
    executor,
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
