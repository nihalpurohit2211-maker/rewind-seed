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
import { write } from './gateway.js';
import { systemActorToken } from './seed.js';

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

function getActionLog(db, args = {}) {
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
  if (clauses.length > 0) sql += ` WHERE ${clauses.join(' AND ')}`;
  sql += ' ORDER BY l.seq';

  if (args.limit !== undefined && args.limit !== null) {
    const limit = Number(args.limit);
    if (!Number.isInteger(limit) || limit < 0) {
      return fail('limit must be a non-negative integer.');
    }
    sql += ' LIMIT ?';
    params.push(limit);
  }

  const entries = db.prepare(sql).all(...params).map((row) => ({
    ...row,
    principal_id: row.principal_id ?? null,
    request_id: row.request_id ?? null,
  }));

  const text =
    entries.length === 0
      ? 'No ledger entries.'
      : entries
          .map((row) => {
            const oldText = row.old === null ? '(first write)' : row.old;
            return `seq ${row.seq} ${row.agent_id} ${row.entity}.${row.field} ${oldText} → ${row.new}`;
          })
          .join('\n');

  return ok(text, { entries });
}

// ---------------------------------------------------------------------------
// Write handlers
// ---------------------------------------------------------------------------

async function runScenarioTool(db, args = {}, config = loadConfig()) {
  if (!config.allowReset) return fail(RESET_DISABLED);

  const id = args.id;
  if (id !== 'f1' && id !== 'f2' && id !== 'f3') {
    return fail('id must be one of f1, f2, or f3.');
  }

  resetWorld(db, { archiveDir: config.archiveDir, allow: config.allowReset });
  const summary = runScenario(db, id);

  return ok(`Scenario ${summary.id} ran: ${summary.writes} writes.`, summary);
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

  return ok(text, { ...result, attribution, counterfactual, receipt });
}

function setAgentStatus(db, args, status, verb, config = loadConfig()) {
  const agentId = args.agent_id;
  if (agentId === undefined || agentId === null || agentId === '') {
    return fail('An agent_id is required.');
  }

  const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(String(agentId));
  if (!agent) {
    return fail(`No agent "${agentId}" exists.`);
  }

  // Route the status change through gateway.write so it is ledgered (P2-05).
  // The system actor AG-CONTROL holds `agents` permission and performs the
  // write; its token is derived from the server secret, never a literal.
  const controlToken = systemActorToken('AG-CONTROL', config.tokenSecret);
  write(db, {
    token: controlToken,
    tool: verb === 'quarantined' ? 'quarantine_agent' : 'release_agent',
    entity: agentId,
    field: 'status',
    value: status,
    source_doc: null,
  });

  return ok(`${agent.id} ${verb}: status=${status}.`, {
    id: agent.id,
    name: agent.name,
    status,
  });
}

function quarantineAgent(db, args = {}, config = loadConfig()) {
  return setAgentStatus(db, args, 'quarantined', 'quarantined', config);
}

function releaseAgent(db, args = {}, config = loadConfig()) {
  return setAgentStatus(db, args, 'active', 'released', config);
}

async function resetDemoData(db, config = loadConfig()) {
  if (!config.allowReset) return fail(RESET_DISABLED);

  const result = resetWorld(db, {
    archiveDir: config.archiveDir,
    allow: config.allowReset,
  });
  return ok(`Demo data reset: ${result.rows} seed rows.`, {
    seeded: result.seeded,
    rows: result.rows,
  });
}

// ---------------------------------------------------------------------------
// Tool definitions — spec §11 order.
//
// Reads carry readOnlyHint:true. destructiveHint:true is set ONLY on
// quarantine_agent, release_agent and reset_demo_data.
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
        limit: { type: 'integer', minimum: 0, description: 'Maximum rows to return.' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    handler: (db, args) => getActionLog(db, args),
  },
  {
    name: 'run_scenario',
    description:
      'Reset the demo world, then run scenario f1, f2 or f3 deterministically.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', enum: ['f1', 'f2', 'f3'], description: 'Scenario id.' },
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
      },
      required: ['agent_id'],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
    handler: (db, args, config = loadConfig()) => quarantineAgent(db, args, config),
  },
  {
    name: 'rollback_agent',
    description:
      'Repair the field named by an open alert without discarding other writes.',
    inputSchema: {
      type: 'object',
      properties: {
        alert_id: { type: 'string', description: 'Alert id, e.g. A-1.' },
      },
      required: ['alert_id'],
      additionalProperties: false,
    },
    annotations: WRITE,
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
    handler: (db, args, config = loadConfig()) => releaseAgent(db, args, config),
  },
  {
    name: 'reset_demo_data',
    description: 'Rebuild and seed the demo world from scratch.',
    inputSchema: NO_ARGS,
    annotations: DESTRUCTIVE,
    handler: (db, args, config = loadConfig()) =>
      resetDemoData(db, config),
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
]);

export default tools;
