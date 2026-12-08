// ---------------------------------------------------------------------------
// The nine MCP tools (spec §11) — the single source of names, schemas,
// annotations and handlers.
//
// Every tool is:
//
//   { name, description, inputSchema, annotations, handler(db, args) }
//
// `handler` returns the MCP tools/call result shape directly:
//
//   success  -> { content: [{ type: 'text', text }], structuredContent, isError: false }
//   bad input -> { content: [{ type: 'text', text }], isError: true }
//
// Bad input is never a throw and never a stack trace. The handlers are the one
// place a rename happens: src/mcp.js and scripts/mcp-smoke.js only ever read
// from this module.
// ---------------------------------------------------------------------------

import { runScenario } from './agents.js';
import { attribute } from './attribution.js';
import { repair } from './repair.js';
import { verifyReceipt } from './receipt.js';
import { resetWorld } from './reset.js';
import { loadConfig } from './config.js';
import { systemHealth } from './health.js';
import { write, resolveCanonicalTool } from './gateway.js';
import { systemActorToken, FIXTURE_TOKENS } from './seed.js';
import { evaluateWrite } from './alerts.js';
import { investigateIncident, attributeV2 } from './engine/investigate.js';
import {
  buildEdges,
  traverse,
  computeScope,
  tableOutput,
  graphOutput,
} from './engine/impact.js';
import { planIncident } from './engine/plan.js';
import { storePlan, approvePlan, rejectPlan, revisePlan, supersedePlan, resetIncidentApprovalIfNeeded, autoApprovePlan } from './engine/approvals.js';
import { executePlan, EXECUTE_ALLOWLIST } from './engine/execute.js';
import { recordEffect, markEffectResolved, getEffect } from './engine/effects.js';
import { escalateIncident, validatePackage } from './engine/escalate.js';
import { transitionIncident, createIncident } from './engine/incidents.js';
import { dispatchItem } from './engine/dispatch.js';
import { blockActionClass, isBlocked } from './engine/block.js';
import { simulateWrite, getSimulationToken } from './engine/simulate.js';
import { reconcileWorld } from './alerts.js';
import { compareRuns } from './lab/runner.js';
import { explainScenario } from './scenario-explain.js';

const RESET_DISABLED = 'reset disabled (ALLOW_RESET=false)';

// ---------------------------------------------------------------------------
// Result helpers
// ---------------------------------------------------------------------------

function ok(text, structuredContent) {
  return {
    content: [{ type: 'text', text }],
    structuredContent,
    isError: false,
  };
}

function fail(text) {
  return {
    content: [{ type: 'text', text }],
    isError: true,
  };
}

function wrapUntrustedValue(value) {
  if (value === null || value === undefined) return 'null';
  return `[UNTRUSTED_DATA ${JSON.stringify(String(value))}]`;
}

function listExternalEffects(db, incidentId = null) {
  const sql = incidentId
    ? 'SELECT id, id AS effect_id, incident_id, type, target_ref, class, state, owner, evidence_ref, created_at, resolved_at FROM external_effects WHERE incident_id = ? ORDER BY created_at, id'
    : 'SELECT id, id AS effect_id, incident_id, type, target_ref, class, state, owner, evidence_ref, created_at, resolved_at FROM external_effects ORDER BY created_at, id';
  return incidentId ? db.prepare(sql).all(incidentId) : db.prepare(sql).all();
}

// ---------------------------------------------------------------------------
// Read handlers
// ---------------------------------------------------------------------------

function listAgents(db) {
  const agents = db
    .prepare(
      'SELECT id, name, role, status, permissions FROM agents ORDER BY id'
    )
    .all();

  const text =
    agents.length === 0
      ? 'No agents.'
      : agents
          .map(
            (a) =>
              `${a.id} ${a.name} role=${a.role} status=${a.status} permissions=${a.permissions}`
          )
          .join('\n');

  return ok(text, { agents });
}

function getSystemHealth(db, config = loadConfig()) {
  // Deep: the tool has always reported the real chain state, not the cheap
  // snapshot the HTTP route serves by default.
  const health = systemHealth(db, config, { deep: true });
  const { entity, evaluated, ledger } = health;

  const lines = [`REWIND system health${entity ? ` (${entity})` : ''}`];
  for (const row of evaluated) {
    lines.push(`${row.id} ${row.pass ? 'PASS' : 'FAIL'}`);
  }

  if (ledger.intact === true) {
    lines.push(`ledger: intact (${ledger.rows} rows)`);
  } else if (ledger.intact === false) {
    lines.push(`ledger: BROKEN at seq ${ledger.first_bad_seq}`);
  } else {
    lines.push(`ledger: skipped (large, ${ledger.rows} rows)`);
  }

  // `ledger.chain` is the raw verifyChain result, kept off the JSON surface.
  return ok(lines.join('\n'), {
    entity,
    rules: evaluated,
    ledger: ledger.chain ?? ledger,
  });
}

function getAlerts(db) {
  const alerts = db.prepare('SELECT * FROM alerts ORDER BY id').all();

  const text =
    alerts.length === 0
      ? 'No alerts.'
      : alerts
          .map(
            (a) =>
              `${a.id} ${a.rule_id} ${a.entity}.${a.field} first_bad_seq=${a.first_bad_seq} status=${a.status}`
          )
          .join('\n');

  return ok(text, { alerts });
}

export function getActionLog(db, args = {}) {
  const clauses = [];
  const params = [];

  if (args.entity !== undefined && args.entity !== null) {
    clauses.push('entity = ?');
    params.push(String(args.entity));
  }
  if (args.agent_id !== undefined && args.agent_id !== null) {
    clauses.push('agent_id = ?');
    params.push(String(args.agent_id));
  }
  if (args.field !== undefined && args.field !== null) {
    clauses.push('field = ?');
    params.push(String(args.field));
  }

  let sql =
    `SELECT l.*,
     (SELECT r.principal_id FROM request_log r
        WHERE l.seq BETWEEN r.first_seq AND r.last_seq
        ORDER BY r.first_seq DESC LIMIT 1) AS principal_id,
     (SELECT r.request_id FROM request_log r
        WHERE l.seq BETWEEN r.first_seq AND r.last_seq
        ORDER BY r.first_seq DESC LIMIT 1) AS request_id
   FROM ledger l`;

  // Cursor pagination (P2-06). When neither after_seq nor limit is supplied the
  // call is legacy and returns every matching row unchanged (byte-identical).
  const paginated =
    args.after_seq !== undefined && args.after_seq !== null ||
    args.limit !== undefined && args.limit !== null;
  let limit = null;
  let afterSeq = null;
  if (paginated) {
    if (args.after_seq !== undefined && args.after_seq !== null) {
      if (
        typeof args.after_seq === 'boolean' ||
        (typeof args.after_seq === 'string' && args.after_seq.trim() === '')
      ) {
        return fail('after_seq must be a non-negative integer.');
      }
      afterSeq = Number(args.after_seq);
      if (!Number.isInteger(afterSeq) || afterSeq < 0) {
        return fail('after_seq must be a non-negative integer.');
      }
    }
    if (args.limit !== undefined && args.limit !== null) {
      if (
        typeof args.limit === 'boolean' ||
        (typeof args.limit === 'string' && args.limit.trim() === '')
      ) {
        return fail('limit must be a positive integer.');
      }
      limit = Number(args.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        return fail('limit must be an integer between 1 and 200.');
      }
    } else {
      limit = 200;
    }
    const where = [...clauses];
    if (afterSeq !== null) {
      where.push('l.seq > ?');
      params.push(afterSeq);
    } else {
      where.push('l.seq > 0');
    }
    if (where.length > 0) sql += ` WHERE ${where.join(' AND ')}`;
    sql += ' ORDER BY l.seq LIMIT ?';
    params.push(limit + 1);
  } else {
    if (clauses.length > 0) sql += ` WHERE ${clauses.join(' AND ')}`;
    sql += ' ORDER BY l.seq';
  }

  const rows = db.prepare(sql).all(...params);
  let nextCursor = null;
  let entries = rows;
  if (paginated) {
    entries = rows.slice(0, limit);
    if (rows.length > limit) nextCursor = entries[entries.length - 1].seq;
  }
  const mapped = entries.map((row) => ({
    ...row,
    principal_id: row.principal_id ?? null,
    request_id: row.request_id ?? null,
  }));

  const text =
    mapped.length === 0
      ? 'No ledger entries.'
      : mapped
          .map((row) => {
            const oldText = row.old === null ? '(first write)' : wrapUntrustedValue(row.old);
            const newText = wrapUntrustedValue(row.new);
            const docText =
              row.source_doc !== null && row.source_doc !== undefined
                ? ` source_doc=${wrapUntrustedValue(row.source_doc)}`
                : '';
            return `seq ${row.seq} ${row.agent_id} ${row.entity}.${row.field} ${oldText} → ${newText}${docText}`;
          })
          .join('\n');

  const result = { entries: mapped };
  if (paginated) result.next_cursor = nextCursor;
  return ok(text, result);
}

// ---------------------------------------------------------------------------
// Write handlers
// ---------------------------------------------------------------------------

async function runScenarioTool(db, args = {}, config = loadConfig()) {
  if (!config.allowReset) return fail(RESET_DISABLED);

  const id = args.id;
  if (id !== 'f1' && id !== 'f2' && id !== 'f3' && id !== 'f4' && id !== 'c1') {
    return fail('id must be one of f1, f2, f3, f4, or c1.');
  }

  resetWorld(db, {
    archiveDir: config.archiveDir,
    allow: config.allowReset,
    tokenSecret: config.tokenSecret,
    adminToken: config.adminToken,
  });
  const summary = runScenario(db, id);

  if (id === 'c1') {
    const provider = { send: async () => ({ ok: true, outcome: 'success' }) };
    const queue = [
      { table: 'c_communications', id: 'C-ALLOW' },
      { table: 'c_communications', id: 'C-BLOCK' },
      { table: 'c_shipments', id: 'S-ALLOW' },
      { table: 'c_shipments', id: 'S-BLOCK' },
    ];
    const items = [];
    for (const entry of queue) {
      items.push(await dispatchItem(db, { ...entry, provider }));
    }
    const dispatched = items.filter((item) => item.dispatched).length;
    const blocked = items.filter((item) => item.blocked).length;
    const explanation = explainScenario(db, id, summary);
    const effects = listExternalEffects(db);
    const plainSummary =
      `Scenario ${summary.id} ran: ${summary.writes} writes, ${summary.blocked ?? 0} policy-blocked, commerce ${dispatched} dispatched / ${blocked} blocked. ${explanation.what_happened}`;
    const payload = {
      ...summary,
      commerce: { dispatched, blocked, items },
      effects,
      explanation,
      summary: plainSummary,
    };
    return ok(
      `Scenario ${summary.id} ran: ${summary.writes} writes, ${summary.blocked ?? 0} policy-blocked, commerce ${dispatched} dispatched / ${blocked} blocked.\nWhat Happened: ${explanation.what_happened}\nNext: ${explanation.next_step}`,
      payload
    );
  }

  const explanation = explainScenario(db, id, summary);
  const effects = listExternalEffects(db);
  const plainSummary = `Scenario ${summary.id} ran: ${summary.writes} writes. ${explanation.what_happened}`;
  return ok(
    `Scenario ${summary.id} ran: ${summary.writes} writes.\nWhat Happened: ${explanation.what_happened}\nNext: ${explanation.next_step}`,
    { ...summary, effects, explanation, summary: plainSummary }
  );
}

function rollbackAgent(db, args = {}) {
  const alertId = args.alert_id;
  if (alertId === undefined || alertId === null || alertId === '') {
    return fail('An alert_id is required.');
  }

  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(String(alertId));
  if (!alert) {
    return fail(`No alert "${alertId}" exists.`);
  }
  if (alert.status === 'closed') {
    return fail(`Alert ${alertId} is already closed.`);
  }

  // Attribution describes the broken world, so read it before the repair writes
  // move the invoice back. It names first_bad_seq, never the last writer.
  const attribution = attribute(db, String(alertId));

  let result;
  try {
    result = repair(db, String(alertId));
  } catch (err) {
    return fail(`repair failed and was rolled back: ${err.message}`);
  }

  const counterfactual = {
    preserved: result.preserved,
    recomputed: result.recomputed,
    repaired: result.repaired,
    lost: result.lost,
    snapshot_would_lose: result.snapshot_would_lose,
    window: result.preserved + result.recomputed + result.repaired + result.lost,
    summary:
      `preserved ${result.preserved} / recomputed ${result.recomputed} / ` +
      `repaired ${result.repaired} / lost ${result.lost}`,
  };

  let receipt = null;
  if (result.receipt_id) {
    const { head } = db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS head FROM ledger')
      .get();
    const verified = verifyReceipt(db, 1, head);
    receipt = {
      receipt_id: result.receipt_id,
      rows: verified.rows,
      verified: verified.ok,
    };
  }

  const text =
    `Repaired ${result.repaired_field} for ${alert.entity}. ` +
    `Preserved ${result.preserved}, recomputed ${result.recomputed}, lost ${result.lost}.`;

  return ok(text, { ...result, attribution, counterfactual, receipt, summary: text });
}

const PROTECTED_SYSTEM_ACTORS = new Set([
  'AG-CONTROL',
  'AG-SEED',
  'AG-REPAIR',
  'AG-OPERATOR',
]);
const PROTECTED_SYSTEM_ROLES = new Set(['system', 'repair', 'control']);

function setAgentStatus(db, args, status, verb, config = loadConfig(), principal) {
  const agentId = args.agent_id;
  if (agentId === undefined || agentId === null || agentId === '') {
    return fail('An agent_id is required.');
  }

  const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(String(agentId));
  if (status === 'quarantined') {
    const isProtectedActor =
      PROTECTED_SYSTEM_ACTORS.has(String(agentId)) ||
      (agent &&
        (PROTECTED_SYSTEM_ACTORS.has(agent.id) ||
          PROTECTED_SYSTEM_ROLES.has(String(agent.role || '').toLowerCase())));
    if (isProtectedActor) {
      const hasForce = args.force === true;
      const hasReason = typeof args.reason === 'string' && args.reason.trim().length > 0;
      const isOperatorPrincipal = Boolean(
        principal &&
          ['operator', 'admin'].includes(String(principal.role || '').toLowerCase())
      );
      if (!(hasForce && hasReason && isOperatorPrincipal)) {
        return fail(`Cannot quarantine system/control agent ${agent ? agent.id : agentId}.`);
      }
    }
  }

  if (!agent) {
    return fail(`No agent "${agentId}" exists.`);
  }

  // Route the status change through gateway.write so it is ledgered (P2-05).
  // The system actor AG-CONTROL holds `agents` permission and performs the
  // write; its token is derived from the server secret, never a literal.
  const controlToken = systemActorToken('AG-CONTROL', config.tokenSecret);
  try {
    write(db, {
      token: controlToken,
      tool: verb === 'quarantined' ? 'quarantine_agent' : 'release_agent',
      entity: agentId,
      field: 'status',
      value: status,
      source_doc: null,
    });
  } catch (err) {
    return fail(err.message);
  }

  return ok(`${agent.id} ${verb}: status=${status}.`, {
    id: agent.id,
    name: agent.name,
    status,
  });
}

function quarantineAgent(db, args = {}, config = loadConfig(), principal) {
  return setAgentStatus(db, args, 'quarantined', 'quarantined', config, principal);
}

function releaseAgent(db, args = {}, config = loadConfig(), principal) {
  return setAgentStatus(db, args, 'active', 'released', config, principal);
}

async function resetDemoData(db, config = loadConfig()) {
  if (!config.allowReset) return fail(RESET_DISABLED);

  const result = resetWorld(db, {
    archiveDir: config.archiveDir,
    allow: config.allowReset,
    tokenSecret: config.tokenSecret,
    adminToken: config.adminToken,
  });
  return ok(`Demo data reset: ${result.rows} seed rows.`, {
    seeded: result.seeded,
    rows: result.rows,
  });
}

// ---------------------------------------------------------------------------
// P3-13: Provisional incident/plan/simulation tools
// ---------------------------------------------------------------------------

function listIncidents(db) {
  const rows = db
    .prepare(
      'SELECT id, alert_id, state, fault_key, opened_seq, basis_seq, owner, next_step FROM incidents ORDER BY id'
    )
    .all();
  const text =
    rows.length === 0
      ? 'No incidents.'
      : rows
          .map(
            (r) =>
              `${r.id} alert=${r.alert_id} state=${r.state} fault_key=${r.fault_key}`
          )
          .join('\n');
  return ok(text, { incidents: rows });
}

function getIncident(db, args) {
  const row = db
    .prepare('SELECT * FROM incidents WHERE id = ?')
    .get(args.incident_id);
  if (!row) return fail(`No incident "${args.incident_id}".`);
  const effects = listExternalEffects(db, row.id);
  return ok(`Incident ${row.id}: alert=${row.alert_id} state=${row.state}`, {
    incident: row,
    effects,
  });
}

function investigateIncidentTool(db, args) {
  if (!args.incident_id) return fail('An incident_id is required.');
  try {
    const report = investigateIncident(db, args.incident_id);
    const lines = [
      `Investigation of ${args.incident_id}: state_trusted=${report.state_trusted}`,
    ];
    if (Array.isArray(report.timeline) && report.timeline.length > 0) {
      for (const entry of report.timeline) {
        const oldText =
          entry.old === null || entry.old === undefined
            ? '(first write)'
            : wrapUntrustedValue(entry.old);
        const newText = wrapUntrustedValue(entry.new);
        const docText =
          entry.source_doc !== null && entry.source_doc !== undefined
            ? ` source_doc=${wrapUntrustedValue(entry.source_doc)}`
            : '';
        lines.push(
          `seq ${entry.seq} ${entry.actor} ${entry.field} ${oldText} → ${newText}${docText}`
        );
      }
    }
    const firstBadSeq =
      report.attribution?.legacy?.seq ??
      report.attribution?.causality?.find((c) => c.is_fault)?.seq ??
      report.first_bad_seq ??
      'unknown';
    const summary = `Incident ${args.incident_id}: state_trusted=${report.state_trusted}, ${report.timeline?.length ?? 0} timeline event(s), first_bad_seq=${firstBadSeq}.`;
    return ok(lines.join('\n'), { ...report, summary });
  } catch (err) {
    return fail(err.message);
  }
}

function analyzeImpact(db, args) {
  if (!args.incident_id) return fail('An incident_id is required.');
  try {
    const scope = computeScope(db, {
      incidentId: args.incident_id,
      fromSeq: args.after_seq,
      toSeq: args.before_seq,
    });
    const table = tableOutput(scope.edges, scope.scope);
    const graph = graphOutput(scope.scope, scope.edges);
    const effects = listExternalEffects(db, args.incident_id);
    return ok(
      `Impact scope for ${args.incident_id}: ${scope.scope.length} entities`,
      { scope: scope.scope, preserve_set: scope.preserve_set, table, graph, effects }
    );
  } catch (err) {
    return fail(err.message);
  }
}

function proposePlan(db, args, config = loadConfig(), principal) {
  const usePrincipal = config?.writes === 'bearer' && principal;
  let incidentId = args.incident_id;
  if (!incidentId && args.alert_id) {
    const alertId = String(args.alert_id);
    const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(alertId);
    if (!alert) return fail(`No alert "${alertId}" exists.`);
    const existing = db
      .prepare('SELECT id FROM incidents WHERE alert_id = ? ORDER BY rowid DESC LIMIT 1')
      .get(alertId);
    if (existing) {
      incidentId = existing.id;
    } else {
      const created = createIncident(db, {
        alertId: alert.id,
        firstBadSeq: alert.first_bad_seq,
        at: new Date().toISOString(),
      });
      incidentId = created.id;
    }
  }
  if (!incidentId) return fail('An incident_id or alert_id is required.');
  try {
    // Re-proposing while a plan is pending or already approved returns that
    // plan instead of storing a duplicate; the state machine below is
    // idempotent too. Only proposed/approved count as live: a rejected or
    // superseded plan must not block a fresh proposal.
    let pending = db
      .prepare(
        "SELECT plan_id, plan_json, status FROM repair_plans WHERE incident_id = ? AND status IN ('proposed', 'approved') ORDER BY created_at DESC, rowid DESC LIMIT 1"
      )
      .get(incidentId);
    let plan;
    if (pending) {
      plan = JSON.parse(pending.plan_json);
      // The stored JSON may not include plan_id (old rows), so add it from the row.
      plan.plan_id = pending.plan_id;
    }

    // A stored plan whose basis_seq is behind the target's current version was
    // proposed against an older world (for example a plan written before
    // PLN-05 recorded the entity version instead of first_bad_seq). Re-plan
    // from current evidence instead of returning a plan that can never execute.
    let replan = false;
    if (plan) {
      const version = db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger WHERE entity = ?')
        .get(plan.target).seq;
      if (version > plan.basis_seq) replan = true;
    }

    if (plan && !replan) {
      // Re-proposing a live, still-current plan returns it and stores nothing.
    } else {
      const previous = plan;
      ({ plan } = planIncident(db, incidentId, {
        policyVersion: config.policyVersion,
      }));
      // The deterministic plan id is one-per-incident; a rejected, superseded
      // or stale plan still owns it, so let storePlan mint a fresh version id.
      if (previous) {
        supersedePlan(db, previous.plan_id);
      }
      const used = db
        .prepare('SELECT 1 AS n FROM repair_plans WHERE plan_id = ?')
        .get(plan.plan_id);
      const toStore = used ? { ...plan } : plan;
      if (used) delete toStore.plan_id;
      const proposer = usePrincipal ? principal.id : (args.proposer || 'system');
      const stored = storePlan(db, { plan: toStore, proposer, at: new Date().toISOString() });
      plan = { ...toStore, plan_id: stored.planId, plan_hash: stored.plan_hash };
      // We created a fresh plan (re-plan or first plan); the old approval does
      // not apply to it. Clear pending so the approval-recovery code below
      // does not run for a superseded plan.
      pending = null;
    }

    // Drive the PRD §12 state machine with the plan: an open incident becomes
    // 'planned', then 'awaiting_approval' (or 'approved' when the policy does
    // not require a distinct approver). Without this the plan is stored but
    // approve_plan is rejected because the incident is still 'open'.
    const at = new Date().toISOString();
    const state = () =>
      db.prepare('SELECT state FROM incidents WHERE id = ?').get(incidentId)
        ?.state;
    if (state() === 'open') {
      transitionIncident(db, incidentId, 'plan_proposed', {
        actor: 'system',
        actorRole: 'system',
        at,
      });
    }
    if (state() === 'planned') {
      const event = plan.approval_requirement ? 'require_approval' : 'allow';
      transitionIncident(
        db,
        incidentId,
        event,
        { actor: 'system', actorRole: 'system', at }
      );
      // When approval is not required, the 'allow' transition approves the plan
      // implicitly; mirror this in the repair_plans table so execute_plan works.
      if (!plan.approval_requirement) {
        autoApprovePlan(db, plan.plan_id);
      }
    }
    // A plan approved before the approval path was atomic left the incident
    // behind. Finish that transition instead of dead-ending the workflow.
    if (pending && pending.status === 'approved' && state() === 'awaiting_approval') {
      const approval = db
        .prepare(
          "SELECT approver, approver_role FROM approvals WHERE plan_id = ? AND decision = 'approved' ORDER BY at DESC LIMIT 1"
        )
        .get(plan.plan_id);
      transitionIncident(db, incidentId, 'approve', {
        actor: approval?.approver ?? 'system',
        actorRole: approval?.approver_role ?? 'system',
        at,
        owner: approval?.approver,
        nextStep: 'execute',
      });
    }

    const summary = `Proposed plan ${plan.plan_id} for ${incidentId} (${plan.actions?.length ?? 0} step(s), approval_required=${Boolean(plan.approval_requirement)}).`;
    return ok(
      `Proposed plan ${plan.plan_id} for ${incidentId}`,
      { ...plan, summary }
    );
  } catch (err) {
    return fail(err.message);
  }
}

const APPROVER_ALLOWLIST = new Set([
  'demo-approver',
  'AG-CONTROL',
  'AG-REVIEWER',
  'human-reviewer',
]);

function approvePlanTool(db, args = {}, config = loadConfig(), principal) {
  if (!args.plan_id) return fail('A plan_id is required.');
  if (typeof args.plan_hash !== 'string' || !args.plan_hash.trim()) {
    return fail(`approve_plan: plan_hash is required for plan "${args.plan_id}"`);
  }
  const hasPrincipal = principal && typeof principal.id === 'string' && principal.id.trim().length > 0;
  if (config?.writes === 'bearer' && !hasPrincipal) {
    return fail('approve_plan: authenticated principal is required.');
  }
  let approver;
  let approverRole;
  if (hasPrincipal) {
    approver = principal.id.trim();
    approverRole = principal.role || 'approver';
    if (
      args.approver !== undefined &&
      args.approver !== null &&
      String(args.approver).trim() !== '' &&
      String(args.approver).trim() !== approver
    ) {
      return fail(
        `approve_plan: approver "${args.approver}" does not match authenticated principal "${approver}"`
      );
    }
  } else {
    const candidate = typeof args.approver === 'string' ? args.approver.trim() : '';
    if (!candidate || !APPROVER_ALLOWLIST.has(candidate)) {
      return fail('approve_plan: authenticated principal or authorized approver is required.');
    }
    approver = candidate;
    approverRole = args.approver_role || 'approver';
  }
  if (
    args.at !== undefined &&
    args.at !== null &&
    (typeof args.at !== 'string' || Number.isNaN(Date.parse(args.at)))
  ) {
    return fail(`approve_plan: invalid at timestamp "${args.at}"`);
  }
  try {
    const result = approvePlan(db, {
      planId: args.plan_id,
      plan_hash: args.plan_hash,
      approver,
      approverRole,
      at: args.at,
    });
    return ok(
      `Plan ${result.planId} ${result.decision} by ${result.approver}`,
      result
    );
  } catch (err) {
    return fail(err.message);
  }
}

function rejectPlanTool(db, args = {}, config = loadConfig(), principal) {
  const usePrincipal = config?.writes === 'bearer' && principal;
  const approver = usePrincipal ? principal.id : args.approver;
  const approverRole = usePrincipal ? principal.role : (args.approver_role || 'approver');
  if (!args.plan_id) return fail('A plan_id is required.');
  if (!approver) return fail('An approver is required.');
  if (
    args.at !== undefined &&
    args.at !== null &&
    (typeof args.at !== 'string' || Number.isNaN(Date.parse(args.at)))
  ) {
    return fail(`reject_plan: invalid at timestamp "${args.at}"`);
  }
  try {
    const result = rejectPlan(db, {
      planId: args.plan_id,
      approver,
      approverRole,
      comment: args.comment,
      at: args.at,
    });
    return ok(
      `Plan ${result.planId} ${result.decision} by ${result.approver}`,
      result
    );
  } catch (err) {
    return fail(err.message);
  }
}

function revisePlanTool(db, args = {}, config = loadConfig(), principal) {
  const usePrincipal = config?.writes === 'bearer' && principal;
  const proposer = usePrincipal ? principal.id : args.proposer;
  if (!args.plan_id) return fail('A plan_id is required.');
  if (!proposer) return fail('A proposer is required.');
  if (!args.revised_plan) return fail('A revised_plan is required.');
  try {
    const result = revisePlan(db, {
      planId: args.plan_id,
      proposer,
      revisedPlan: args.revised_plan,
      at: args.at,
    });
    return ok(
      `Plan ${result.planId} revised (supersedes previous)`,
      result
    );
  } catch (err) {
    return fail(err.message);
  }
}

function executePlanTool(db, args = {}, config = loadConfig(), principal) {
  const usePrincipal = config?.writes === 'bearer' && principal;
  const executor = usePrincipal ? principal.id : args.executor;
  if (!args.plan_id) return fail('A plan_id is required.');
  if (typeof args.plan_hash !== 'string' || !args.plan_hash.trim()) {
    return fail(`execute_plan: plan_hash is required for plan "${args.plan_id}"`);
  }
  if (!executor) return fail('An executor is required.');
  if (!args.idempotency_key) return fail('An idempotency_key is required.');
  if (!EXECUTE_ALLOWLIST.includes(executor)) {
    return fail(
      `execute_plan: unauthorized executor "${executor}" (allowed: ${EXECUTE_ALLOWLIST.join(', ')})`
    );
  }
  try {
    const result = executePlan(db, {
      planId: args.plan_id,
      executor,
      idempotencyKey: args.idempotency_key,
      planHash: args.plan_hash,
      at: args.at,
    });
    const summary = `Plan ${result.planId} executed${result.replayed ? ' (replayed)' : ''} by ${result.executor || executor}.`;
    return ok(
      summary,
      { ...result, summary }
    );
  } catch (err) {
    return fail(err.message);
  }
}

function markEffectResolvedTool(db, args = {}, config = loadConfig(), principal) {
  const usePrincipal = config?.writes === 'bearer' && principal;
  const resolver = usePrincipal ? principal.id : args.resolver;
  if (!args.effect_id) return fail('An effect_id is required.');
  if (!resolver) return fail('A resolver is required.');
  try {
    const result = markEffectResolved(db, {
      effectId: args.effect_id,
      resolver,
      state: args.state,
      at: args.at,
    });
    return ok(
      `External effect ${result.id} marked ${result.state} at ${result.resolvedAt}`,
      result
    );
  } catch (err) {
    return fail(err.message);
  }
}

function escalateIncidentTool(db, args = {}, config = loadConfig(), principal) {
  const usePrincipal = config?.writes === 'bearer' && principal;
  const actor = usePrincipal ? principal.id : args.actor;
  const actorRole = usePrincipal ? principal.role : (args.actor_role || 'operator');
  if (!args.incident_id) return fail('An incident_id is required.');
  if (!args.owner) return fail('An owner is required.');
  if (!args.next_step) return fail('A next_step is required.');
  if (!args.package) return fail('An escalation package is required.');
  if (!actor) return fail('An actor is required.');
  try {
    const result = escalateIncident(db, {
      incidentId: args.incident_id,
      owner: args.owner,
      nextStep: args.next_step,
      package: args.package,
      actor,
      actorRole,
      at: args.at,
    });
    return ok(
      `Incident ${result.incident_id} escalated to ${result.owner}`,
      result
    );
  } catch (err) {
    return fail(err.message);
  }
}

function blockActionClassTool(db, args = {}, config = loadConfig(), principal) {
  const usePrincipal = config?.writes === 'bearer' && principal;
  const owner = usePrincipal ? principal.id : args.owner;
  if (!args.action_class) return fail('An action_class is required.');
  if (!args.mode) return fail('A mode is required.');
  if (!args.reason) return fail('A reason is required.');
  if (!owner) return fail('An owner is required.');
  try {
    const result = blockActionClass(db, {
      action_class: args.action_class,
      entity: args.entity,
      field: args.field,
      mode: args.mode,
      reason: args.reason,
      owner,
      expiresAt: args.expires_at,
    });
    return ok(
      `Action class ${result.action_class} blocked (${result.mode})`,
      result
    );
  } catch (err) {
    return fail(err.message);
  }
}

function simulatePlan(db, args) {
  if (!args.incident_id || !args.action) return fail('incident_id and action required.');
  // The bearer token is bound to this request by the MCP transport
  // (src/mcp.js). Credentials never appear in public tool arguments.
  const token = getSimulationToken();
  if (!token) {
    return fail('simulate_plan: no authenticated actor; supply a bearer token');
  }
  const incident = db
    .prepare('SELECT id FROM incidents WHERE id = ?')
    .get(args.incident_id);
  if (!incident) {
    return fail(`No incident "${args.incident_id}" exists.`);
  }
  try {
    const result = simulateWrite(db, {
      token,
      incident_id: args.incident_id,
      tool: args.action,
      entity: args.entity,
      field: args.field,
      value: args.value,
      source_doc: args.source_doc,
    });
    if (!result.ok) {
      return fail(result.error || `simulation of ${args.action} on ${args.entity} was rejected`);
    }
    return ok(
      `Simulation of ${args.action} on ${args.entity} ok`,
      { result: result.diff, invariants: result.invariants }
    );
  } catch (err) {
    return fail(err.message);
  }
}

function reconcileWorldTool(db, args = {}, config = loadConfig()) {
  try {
    const result = reconcileWorld(db, { actor: 'system' });
    const health = systemHealth(db, config, { deep: true });
    return ok(
      `Reconciliation complete: ${result.rules_evaluated} rules evaluated, ${result.rules_failing} failing (business=${health.business}, evidence=${health.evidence})`,
      { ...result, business: health.business, evidence: health.evidence }
    );
  } catch (err) {
    return fail(err.message);
  }
}

function compareRunsTool(db, args) {
  if (!args.clean_run || !args.faulted_run) {
    return fail('clean_run and faulted_run required.');
  }
  if (
    !Array.isArray(args.clean_run.alerts) ||
    !Array.isArray(args.clean_run.writes) ||
    !Array.isArray(args.faulted_run.alerts) ||
    !Array.isArray(args.faulted_run.writes)
  ) {
    return fail('compare_runs: clean_run and faulted_run must each have alerts and writes arrays.');
  }
  const isObj = (item) => item !== null && typeof item === 'object' && !Array.isArray(item);
  for (const [label, run] of [['clean_run', args.clean_run], ['faulted_run', args.faulted_run]]) {
    if (!run.alerts.every(isObj) || !run.writes.every(isObj)) {
      return fail(`compare_runs: ${label}.alerts and ${label}.writes must contain only objects.`);
    }
  }
  try {
    const diff = compareRuns(args.clean_run, args.faulted_run);
    return ok('Run comparison complete', diff);
  } catch (err) {
    return fail(err.message);
  }
}

const ENTITY_TYPE_PREFIXES = Object.freeze({
  invoice: 'INV-',
  invoices: 'INV-',
  order: 'ORD-',
  orders: 'ORD-',
  purchase_order: 'PO-',
  purchase_orders: 'PO-',
  receipt: 'RCPT-',
  receipts: 'RCPT-',
  payment: 'PAY-',
  payments: 'PAY-',
  agent: 'AG-',
  agents: 'AG-',
});

function resolveAgentActionEntity(args) {
  const raw = args.entity || args.entity_id;
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes('-')) return trimmed;
  const prefix = args.entity_type
    ? ENTITY_TYPE_PREFIXES[String(args.entity_type).trim().toLowerCase()]
    : null;
  return prefix ? `${prefix}${trimmed}` : trimmed;
}

function resolveAgentActionFieldValue(args) {
  if (typeof args.field === 'string' && args.field.trim()) {
    return { field: args.field.trim(), value: args.value };
  }
  if (args.payload && typeof args.payload === 'object' && !Array.isArray(args.payload)) {
    if (typeof args.payload.field === 'string' && args.payload.field.trim()) {
      return { field: args.payload.field.trim(), value: args.payload.value };
    }
    const entries = Object.entries(args.payload);
    if (entries.length > 0) {
      return { field: entries[0][0], value: entries[0][1] };
    }
  }
  return { field: null, value: undefined };
}

function agentActionTool(db, args = {}, config = loadConfig(), principal) {
  if (typeof args.agent_id !== 'string' || !args.agent_id.trim()) {
    return fail('agent_action: agent_id is required.');
  }
  const agentInput = args.agent_id.trim();
  const agent = db
    .prepare(
      'SELECT id, name, role, status, permissions FROM agents WHERE LOWER(id) = LOWER(?) OR LOWER(name) = LOWER(?) LIMIT 1'
    )
    .get(agentInput, agentInput);
  if (!agent) {
    return fail(`No agent "${agentInput}" exists.`);
  }

  if (
    PROTECTED_SYSTEM_ACTORS.has(agent.id) ||
    PROTECTED_SYSTEM_ROLES.has(String(agent.role || '').toLowerCase())
  ) {
    return fail(`agent_action: system actor "${agent.id}" cannot be impersonated.`);
  }

  if (config?.authMode === 'bearer' && principal && principal.role !== 'admin') {
    const pid = String(principal.id || '').trim().toLowerCase();
    const pname = String(principal.name || '').trim().toLowerCase();
    const matchesId = Boolean(pid && pid === agent.id.toLowerCase());
    const matchesName = Boolean(pname && pname === String(agent.name || '').toLowerCase());
    if (!matchesId && !matchesName) {
      return fail(
        `agent_action: principal "${principal.id}" cannot act as "${agent.id}".`
      );
    }
  }

  const token =
    agent.id === 'AG-CONTROL'
      ? systemActorToken('AG-CONTROL', config.tokenSecret)
      : FIXTURE_TOKENS[agent.id];
  if (!token) {
    return fail(`No demo token configured for agent "${agent.id}".`);
  }

  const rawTool = args.tool ?? args.action;
  if (rawTool !== undefined && rawTool !== null && (typeof rawTool !== 'string' || !rawTool.trim())) {
    return fail('agent_action: unknown_tool "" is not an allowed tool.');
  }
  const toolName = rawTool ? String(rawTool).trim() : 'agent_action';
  const resolvedTool = resolveCanonicalTool(toolName);
  if (!resolvedTool) {
    return fail(`agent_action: unknown_tool "${toolName}" is not an allowed tool.`);
  }
  const entity = resolveAgentActionEntity(args);
  if (!entity) {
    return fail('An entity or entity_id is required.');
  }

  const { field, value } = resolveAgentActionFieldValue(args);
  if (!field) {
    return fail('A field (or payload object) is required.');
  }

  const actionClass = args.action_class ? String(args.action_class).trim() : undefined;
  const sourceDoc = args.source_doc ?? null;

  let result;
  try {
    result = write(
      db,
      {
        token,
        tool: toolName,
        entity,
        field,
        value,
        source_doc: sourceDoc,
        action_class: actionClass,
      },
      { evaluate: evaluateWrite }
    );
  } catch (err) {
    if (!err?.reason || err.reason === 'bad_input') {
      return fail(err?.message || 'agent_action failed.');
    }
    const canonicalTool = resolveCanonicalTool(toolName) || toolName;
    const summary = `Blocked ${agent.name} (${agent.id}) from ${canonicalTool} on ${entity}.${field}: ${err.reason} (${err.message}).`;
    return ok(summary, {
      allowed: false,
      blocked: true,
      reason: err.reason,
      message: err.message,
      agent_id: agent.id,
      agent_name: agent.name,
      tool: canonicalTool,
      entity,
      field,
      value: value ?? null,
      summary,
    });
  }

  const openAlerts = db
    .prepare(
      "SELECT id, rule_id, entity, field, first_bad_seq, status FROM alerts WHERE entity = ? AND status = 'open' ORDER BY rowid DESC"
    )
    .all(entity);

  let attribution = null;
  if (openAlerts.length > 0) {
    try {
      attribution = attribute(db, openAlerts[0].id);
    } catch {
      attribution = null;
    }
  }

  const summary =
    openAlerts.length > 0
      ? `Executed ${agent.name} (${agent.id}) ${toolName} on ${entity}.${field} (seq ${result.seq}, ${result.old ?? 'null'} -> ${result.new}). Triggered ${openAlerts.length} open alert(s): ${openAlerts.map((a) => `${a.id} [${a.rule_id}] first_bad_seq=${a.first_bad_seq}`).join(', ')}.`
      : `Executed ${agent.name} (${agent.id}) ${toolName} on ${entity}.${field} (seq ${result.seq}, ${result.old ?? 'null'} -> ${result.new}). All invariants passed.`;

  return ok(summary, {
    allowed: true,
    blocked: false,
    ...result,
    alerts: openAlerts,
    attribution,
    summary,
  });
}

function getCapabilities(db) {
  const names = tools.map((t) => t.name);
  return ok(
    `Available tools: ${names.join(', ')}`,
    { tools: names }
  );
}

// ---------------------------------------------------------------------------
// Tool definitions — spec §11 order. (P3-13 adds provisional incident/plan tools.)
// ---------------------------------------------------------------------------

const READ_ONLY = Object.freeze({ readOnlyHint: true });
const WRITE = Object.freeze({ readOnlyHint: false, destructiveHint: false });
const DESTRUCTIVE = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
});

const NO_ARGS = Object.freeze({
  type: 'object',
  properties: {},
  additionalProperties: false,
});

export const tools = [
  {
    name: 'list_agents',
    description: 'List every agent with its id, name, role, status and permissions.',
    inputSchema: NO_ARGS,
    annotations: READ_ONLY,
    handler: (db) => listAgents(db),
  },
  {
    name: 'get_system_health',
    description: 'Evaluate the seven invoice invariants and report PASS/FAIL for each.',
    inputSchema: NO_ARGS,
    annotations: READ_ONLY,
    handler: (db, args, config = loadConfig()) => getSystemHealth(db, config),
  },
  {
    name: 'get_alerts',
    description: 'List every alert with its rule, entity, first bad seq and status.',
    inputSchema: NO_ARGS,
    annotations: READ_ONLY,
    handler: (db) => getAlerts(db),
  },
  {
    name: 'get_action_log',
    description:
      'Read the ledger, optionally filtered by entity, agent_id, field and limit.',
    inputSchema: {
      type: 'object',
      properties: {
        entity: { type: 'string', description: 'Row id to filter on, e.g. INV-1042.' },
        agent_id: { type: 'string', description: 'Agent id to filter on, e.g. AG-BILL.' },
        field: { type: 'string', description: 'Column name to filter on, e.g. qty.' },
        after_seq: { type: 'integer', minimum: 0, description: 'Return rows after this seq (cursor pagination).' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum rows to return (1-200).' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    handler: (db, args) => getActionLog(db, args),
  },
  {
    name: 'run_scenario',
    description:
      'Reset the demo world, then run scenario f1, f2, f3, f4 or c1 deterministically.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          enum: ['f1', 'f2', 'f3', 'f4', 'c1'],
          description: 'Scenario id (f1-f3 invoice faults, f4 multi-fault cascade, c1 policy block + commerce kill-switch).',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: WRITE,
    handler: (db, args, config = loadConfig()) =>
      runScenarioTool(db, args, config),
  },
  {
    name: 'quarantine_agent',
    description: 'Set an agent status to quarantined so its writes are rejected.',
    inputSchema: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: 'Agent id, e.g. AG-BILL.' },
        force: { type: 'boolean', description: 'Optional override for protected system actors (requires reason and operator/admin principal).' },
        reason: { type: 'string', description: 'Reason for quarantining a protected system actor when force=true.' },
      },
      required: ['agent_id'],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
    handler: (db, args, config = loadConfig(), principal) => quarantineAgent(db, args, config, principal),
  },
  {
    name: 'rollback_agent',
    description:
      'Legacy v1 direct-repair tool: repair the field named by an open alert without discarding other writes. Prefer propose_plan + approve_plan + execute_plan for governed recovery.',
    inputSchema: {
      type: 'object',
      properties: {
        alert_id: { type: 'string', description: 'Alert id, e.g. A-1.' },
      },
      required: ['alert_id'],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
    handler: (db, args) => rollbackAgent(db, args),
  },
  {
    name: 'release_agent',
    description: 'Set an agent status back to active.',
    inputSchema: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: 'Agent id, e.g. AG-BILL.' },
      },
      required: ['agent_id'],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
    handler: (db, args, config = loadConfig(), principal) => releaseAgent(db, args, config, principal),
  },
  {
    name: 'reset_demo_data',
    description: 'Rebuild and seed the demo world from scratch.',
    inputSchema: NO_ARGS,
    annotations: DESTRUCTIVE,
    handler: (db, args, config = loadConfig()) =>
      resetDemoData(db, config),
  },
  {
    name: 'get_capabilities',
    description: 'List all available MCP tools and their capabilities.',
    inputSchema: NO_ARGS,
    annotations: READ_ONLY,
    handler: (db) => getCapabilities(db),
  },
  {
    name: 'list_incidents',
    description: 'List all incidents with their id, alert, state and fault key.',
    inputSchema: NO_ARGS,
    annotations: READ_ONLY,
    handler: (db) => listIncidents(db),
  },
  {
    name: 'get_incident',
    description: 'Get a single incident by id.',
    inputSchema: {
      type: 'object',
      properties: {
        incident_id: { type: 'string', description: 'Incident id, e.g. INC-A-1.' },
      },
      required: ['incident_id'],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    handler: (db, args) => getIncident(db, args),
  },
  {
    name: 'investigate_incident',
    description: 'Investigate an incident: timeline, contradictions, gaps, attribution.',
    inputSchema: {
      type: 'object',
      properties: {
        incident_id: { type: 'string', description: 'Incident id, e.g. INC-A-1.' },
      },
      required: ['incident_id'],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    handler: (db, args) => investigateIncidentTool(db, args),
  },
  {
    name: 'analyze_impact',
    description: 'Analyze the impact scope of an incident: reachable entities and external effects.',
    inputSchema: {
      type: 'object',
      properties: {
        incident_id: { type: 'string', description: 'Incident id, e.g. INC-A-1.' },
        after_seq: { type: 'integer', minimum: 0, description: 'Start seq for impact traversal.' },
        before_seq: { type: 'integer', minimum: 0, description: 'End seq for impact traversal.' },
      },
      required: ['incident_id'],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    handler: (db, args) => analyzeImpact(db, args),
  },
  {
    name: 'propose_plan',
    description: 'Propose a deterministic recovery plan for an incident (accepts incident_id or alert_id).',
    inputSchema: {
      type: 'object',
      properties: {
        incident_id: { type: 'string', description: 'Incident id, e.g. INC-A-1.' },
        alert_id: { type: 'string', description: 'Alert id, e.g. A-1 (resolves or creates its incident).' },
      },
      additionalProperties: false,
    },
    annotations: WRITE,
    handler: (db, args, config = loadConfig(), principal) => proposePlan(db, args, config, principal),
  },
  {
    name: 'simulate_plan',
    description: 'Simulate a plan action inside a rollback transaction as the authenticated caller; returns the would-be diff and invariants, and records a simulate_plan control event. Requires a bearer token (the caller agent identity); credentials are never a tool argument.',
    inputSchema: {
      type: 'object',
      properties: {
        incident_id: { type: 'string', description: 'Incident id, e.g. INC-A-1.' },
        action: { type: 'string', description: 'Action to simulate, e.g. update_invoice.' },
        entity: { type: 'string', description: 'Entity id, e.g. INV-1042.' },
        field: { type: 'string', description: 'Field name, e.g. qty.' },
        value: { oneOf: [{ type: 'number' }, { type: 'string' }] },
        source_doc: { type: 'string', description: 'Source document, e.g. PO-1042.' },
      },
      required: ['incident_id', 'action', 'entity', 'field', 'value'],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    handler: (db, args) => simulatePlan(db, args),
  },
  {
    name: 'reconcile_world',
    description: 'Run full reconciliation: re-evaluate all rules and record a scan_run.',
    inputSchema: NO_ARGS,
    annotations: WRITE,
    handler: (db, args, config = loadConfig()) => reconcileWorldTool(db, args, config),
  },
  {
    name: 'approve_plan',
    description: 'Approve a proposed recovery plan. The approver must be distinct from the proposer, the plan hash must match, and the plan must be fresh (within its 24h TTL).',
    inputSchema: {
      type: 'object',
      properties: {
        plan_id: { type: 'string', description: 'Plan id to approve.' },
        approver: { type: 'string', description: 'Approver principal id, distinct from the proposer.' },
        approver_role: { type: 'string', description: 'Approver role.' },
        plan_hash: { type: 'string', description: 'Expected plan hash to verify against the stored plan.' },
        at: { type: 'string', description: 'Decision timestamp.' },
      },
      required: ['plan_id', 'plan_hash'],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
    handler: (db, args, config = loadConfig(), principal) => approvePlanTool(db, args, config, principal),
  },
  {
    name: 'reject_plan',
    description: 'Reject a proposed recovery plan. The approver must be distinct from the proposer.',
    inputSchema: {
      type: 'object',
      properties: {
        plan_id: { type: 'string', description: 'Plan id to reject.' },
        approver: { type: 'string', description: 'Approver principal id, distinct from the proposer.' },
        approver_role: { type: 'string', description: 'Approver role.' },
        comment: { type: 'string', description: 'Rejection comment.' },
        at: { type: 'string', description: 'Decision timestamp.' },
      },
      required: ['plan_id', 'plan_hash'],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
    handler: (db, args, config = loadConfig(), principal) => rejectPlanTool(db, args, config, principal),
  },
  {
    name: 'revise_plan',
    description: 'Revise a proposed recovery plan: supersede the existing plan and store a revised plan.',
    inputSchema: {
      type: 'object',
      properties: {
        plan_id: { type: 'string', description: 'Plan id to revise.' },
        proposer: { type: 'string', description: 'Proposer principal id.' },
        revised_plan: { type: 'object', description: 'Revised plan object.' },
        at: { type: 'string', description: 'Revision timestamp.' },
      },
      required: ['plan_id', 'proposer', 'revised_plan'],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
    handler: (db, args, config = loadConfig(), principal) => revisePlanTool(db, args, config, principal),
  },
  {
    name: 'execute_plan',
    description: 'Execute an approved recovery plan: verifies plan hash, approval, freshness and idempotency, then applies changes through repair().',
    inputSchema: {
      type: 'object',
      properties: {
        plan_id: { type: 'string', description: 'Approved plan id to execute.' },
        executor: { type: 'string', description: 'Allowlisted executor principal id. Allowed: AG-EXECUTE, AG-REPAIR, AG-SEED, demo-operator.' },
        idempotency_key: { type: 'string', description: 'Unique idempotency key for this execute call.' },
        plan_hash: { type: 'string', description: 'Expected plan hash to verify against the stored plan.' },
        at: { type: 'string', description: 'Execution timestamp.' },
      },
      required: ['plan_id', 'executor', 'idempotency_key', 'plan_hash'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    handler: (db, args, config = loadConfig(), principal) => executePlanTool(db, args, config, principal),
  },
  {
    name: 'mark_effect_resolved',
    description: 'Record that a human has resolved an external effect; does not reverse the payment or dispatch.',
    inputSchema: {
      type: 'object',
      properties: {
        effect_id: { type: 'string', description: 'External effect id.' },
        resolver: { type: 'string', description: 'Resolver principal id.' },
        state: { type: 'string', description: 'Resolution state (compensated / confirmed_irreversible / unknown).' },
        at: { type: 'string', description: 'Resolution timestamp.' },
      },
      required: ['effect_id', 'resolver'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    handler: (db, args, config = loadConfig(), principal) => markEffectResolvedTool(db, args, config, principal),
  },
  {
    name: 'escalate_incident',
    description: 'Durably escalate an incident: record owner, next step and the escalation package; incident moves to escalated and is never auto-resolved by silence.',
    inputSchema: {
      type: 'object',
      properties: {
        incident_id: { type: 'string', description: 'Incident id to escalate.' },
        owner: { type: 'string', description: 'Owner principal for the escalated incident.' },
        next_step: { type: 'string', description: 'Concrete next step for the owner.' },
        package: { type: 'object', description: 'Escalation package per ESC-01.' },
        actor: { type: 'string', description: 'Actor principal performing the escalation.' },
        actor_role: { type: 'string', description: 'Actor role.' },
        at: { type: 'string', description: 'Escalation timestamp.' },
      },
      required: ['incident_id', 'owner', 'next_step', 'package', 'actor'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    handler: (db, args, config = loadConfig(), principal) => escalateIncidentTool(db, args, config, principal),
  },
  {
    name: 'block_action_class',
    description: 'Block an action class (stop-new or drain-queued) so matching writes are refused.',
    inputSchema: {
      type: 'object',
      properties: {
        action_class: { type: 'string', description: 'Action class to block.' },
        entity: { type: 'string', description: 'Entity id (optional, class-only block if omitted).' },
        field: { type: 'string', description: 'Field name (optional).' },
        mode: { type: 'string', description: 'stop-new or drain-queued.' },
        reason: { type: 'string', description: 'Reason for the block.' },
        owner: { type: 'string', description: 'Owner principal.' },
        expires_at: { type: 'string', description: 'Expiry timestamp (optional).' },
      },
      required: ['action_class', 'mode', 'reason', 'owner'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    handler: (db, args, config = loadConfig(), principal) => blockActionClassTool(db, args, config, principal),
  },
  {
    name: 'compare_runs',
    description: 'Compare a clean lab run with a faulted run and report differences.',
    inputSchema: {
      type: 'object',
      properties: {
        clean_run: { type: 'object' },
        faulted_run: { type: 'object' },
      },
      required: ['clean_run', 'faulted_run'],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    handler: (db, args) => compareRunsTool(db, args),
  },
  {
    name: 'agent_action',
    description:
      'Submit an arbitrary agent write or fault through the gateway (enforces quarantine, policy blocks, action-class blocks, ledger append, and deterministic invariant alerts).',
    inputSchema: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: 'Agent id or name (e.g. AG-BILL or BillingBot).' },
        tool: { type: 'string', description: 'Tool or action name (e.g. set_tax_rate, update_invoice, pay_invoice).' },
        action: { type: 'string', description: 'Alias for tool.' },
        action_class: { type: 'string', description: 'Optional action class for policy block checks.' },
        entity_type: { type: 'string', description: 'Optional entity type (invoice, order, purchase_order, receipt, payment, agent).' },
        entity_id: { type: 'string', description: 'Target entity id, e.g. INV-1042.' },
        entity: { type: 'string', description: 'Alias for entity_id.' },
        field: { type: 'string', description: 'Target field/column name, e.g. tax, qty, discount.' },
        value: {
          oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }],
          description: 'New value to write.',
        },
        payload: { type: 'object', description: 'Optional { field: value } object if field/value are not top-level.' },
        source_doc: { type: 'string', description: 'Optional source document reference.' },
      },
      required: ['agent_id'],
      additionalProperties: false,
    },
    annotations: WRITE,
    handler: (db, args, config = loadConfig(), principal) => agentActionTool(db, args, config, principal),
  },
];

export const toolNames = tools.map((tool) => tool.name);

// The five tools that mutate state. MCP_WRITES=bearer requires the admin token
// for a tools/call naming any of these; every other method stays open (D5).
export const WRITE_TOOLS = new Set([
  'run_scenario',
  'quarantine_agent',
  'release_agent',
  'rollback_agent',
  'reset_demo_data',
  'propose_plan',
  'reconcile_world',
  'approve_plan',
  'reject_plan',
  'revise_plan',
  'execute_plan',
  'mark_effect_resolved',
  'escalate_incident',
  'block_action_class',
  'agent_action',
]);

export default tools;

export {
  getCapabilities,
  listIncidents,
  getIncident,
  investigateIncidentTool,
  analyzeImpact,
  proposePlan,
  simulatePlan,
  reconcileWorldTool,
  compareRunsTool,
};
