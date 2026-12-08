// ---------------------------------------------------------------------------
// Health surface (R3, R8)
//
// One cheap snapshot answers "is this process alive and does the world look
// sane?" without walking the ledger. `?deep=1` adds the full hash-chain walk.
//
// The rule evaluation lives here so the MCP tool and GET /health can never
// disagree about what the seven invariants say. The tool's text lines are
// unchanged; it reads the non-enumerable `entity`/`evaluated` fields that do
// not serialise into the HTTP body.
// ---------------------------------------------------------------------------

import pkg from '../package.json' with { type: 'json' };
import { verifyChain } from './receipt.js';
import { verifyControlChain } from './control.js';
import { rules } from './rules.js';
import { FIXTURE_TOKENS } from './seed.js';
import { hashToken } from './tokens.js';
import { snapshot } from './counters.js';

const ZERO_HASH = '0'.repeat(64);
const HEALTH_ENTITY = 'INV-1042';

// Evaluate every rule against the health entity (or the first invoice when the
// seed's entity is gone). Shared by the tool and the HTTP route.
export function evaluateRules(db) {
  const entity =
    db.prepare('SELECT 1 AS present FROM invoices WHERE id = ?').get(HEALTH_ENTITY)
      ? HEALTH_ENTITY
      : db.prepare('SELECT id FROM invoices ORDER BY id LIMIT 1').get()?.id ?? null;

  const evaluated = rules.map((rule) => {
    const outcome = rule.check(db, entity);
    return {
      id: rule.id,
      pass: outcome.pass,
      detail: outcome.detail,
    };
  });

  return { entity, rules: evaluated };
}

// Cheap ledger summary: row count and head, no chain walk. `intact` stays null
// so a caller can tell "not checked" from "checked and broken".
function shallowLedger(db) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM ledger').get();
  const head = db
    .prepare('SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1')
    .get();
  return {
    rows: n,
    head_seq: head ? head.seq : 0,
    head_hash: head ? head.hash : ZERO_HASH,
    intact: null,
  };
}

// Full chain walk, reduced to the public ledger shape. The raw verifyChain
// result stays attached non-enumerably for the MCP tool's structuredContent.
function deepLedger(db) {
  const chain = verifyChain(db);
  const ledger = {
    rows: chain.rows,
    head_seq: chain.head_seq,
    head_hash: chain.head_hash,
    intact: chain.intact,
  };
  if (chain.intact === false) ledger.first_bad_seq = chain.first_bad_seq;
  if (chain.skipped) ledger.skipped = chain.skipped;
  Object.defineProperty(ledger, 'chain', { value: chain, enumerable: false });
  return ledger;
}

export function ledgerHealth(db, { deep = false } = {}) {
  return deep ? deepLedger(db) : shallowLedger(db);
}

// Count seeded fixture agents: an agent whose stored hash matches one of the
// demo tokens under this process's token secret.
export function fixtureAgentCount(db, config) {
  const hashes = new Set(
    Object.values(FIXTURE_TOKENS).map((token) =>
      hashToken(token, config.tokenSecret)
    )
  );
  return db
    .prepare('SELECT token FROM agents')
    .all()
    .filter((row) => hashes.has(row.token)).length;
}

export function deriveHealth(db, health) {
  const ledgerBroken = health.ledger?.intact === false;
  const controlBroken = health.control?.intact === false;
  const intact = !ledgerBroken && !controlBroken;
  const rulesFailing = health.rules?.failing ?? 0;
  const alertsOpen = health.alerts?.open ?? 0;

  let status = 'ok';
  if (!intact) {
    status = 'unhealthy';
  } else if (rulesFailing > 0 || alertsOpen > 0) {
    status = 'degraded';
  }
  const ok = intact && rulesFailing === 0 && alertsOpen === 0;

  const scanRow = db
    .prepare(
      'SELECT COALESCE(finished_at, started_at) AS at FROM scan_runs ORDER BY COALESCE(finished_at, started_at) DESC, rowid DESC LIMIT 1'
    )
    .get();
  const reconciled_at = scanRow?.at ?? null;

  let business = 'unknown';
  if (rulesFailing > 0) {
    business = 'failing';
  } else if (reconciled_at && rulesFailing === 0 && alertsOpen === 0) {
    business = 'healthy';
  }

  return {
    ...health,
    status,
    ok,
    business,
    reconciled_at,
  };
}

export function systemHealth(db, config, { deep = false } = {}) {
  const report = evaluateRules(db);
  const ledger = ledgerHealth(db, { deep });
  const open = db
    .prepare("SELECT COUNT(*) AS n FROM alerts WHERE status = 'open'")
    .get().n;

  const failingCount = report.rules.filter((rule) => !rule.pass).length;
  let control = null;

  // Evidence is unverified unless a deep chain walk (or fresh checkpoint)
  // backs it; a skipped walk never counts as verified. Business status is
  // unknown until a reconciliation scan has run.
  let evidence = 'unverified';
  if (deep) {
    const ctrl = verifyControlChain(db);
    control = {
      rows: ctrl.count,
      intact: ctrl.ok,
    };
    if (ctrl.ok === false) {
      control.first_bad_seq = ctrl.first_bad_seq;
    }
    if (ledger.intact === null) {
      evidence = 'unverified';
    } else if (ledger.intact === true && ctrl.ok === true) {
      evidence = 'verified';
    } else {
      evidence = 'broken';
    }
  }

  const health = deriveHealth(db, {
    status: 'ok',
    ok: true,
    business: 'unknown',
    reconciled_at: null,
    evidence,
    version: pkg.version,
    env: config.env,
    schema_version: db.pragma('user_version', { simple: true }),
    uptime_s: Math.floor(process.uptime()),
    db: { journal_mode: db.pragma('journal_mode', { simple: true }) },
    rules: {
      total: report.rules.length,
      failing: failingCount,
    },
    alerts: { open },
    ledger,
    ...(control ? { control } : {}),
    auth: {
      writes: config.writes,
      fixture_agents: fixtureAgentCount(db, config),
    },
    counters: snapshot(),
  });

  // A prod world must never accept resets; if it does, say so on the health
  // surface instead of silently accepting it.
  if (config.allowReset === true) health.warnings = ['reset_enabled'];

  // The MCP tool needs the detailed report; non-enumerable fields keep the
  // HTTP JSON exactly the shape the plan pins.
  Object.defineProperties(health, {
    entity: { value: report.entity, enumerable: false },
    evaluated: { value: report.rules, enumerable: false },
  });

  return health;
}

export default systemHealth;
