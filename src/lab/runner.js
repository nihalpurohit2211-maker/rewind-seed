// ---------------------------------------------------------------------------
// Lab runner (P3-12).
//
// Runs a scenario through the gateway and returns the result (alerts, ledger
// writes). Supports injectable clock and ids for determinism.
// ---------------------------------------------------------------------------

import { open } from '../db.js';
import { seed } from '../seed.js';
import { write } from '../gateway.js';
import { evaluateWrite } from '../alerts.js';

/**
 * Run a scenario (array of write inputs) through the gateway.
 * Returns the result with alerts and ledger writes.
 *
 * @param {object} options
 * @param {string} options.dbPath - path to the SQLite database
 * @param {Array} options.scenario - array of write inputs
 * @param {{ clock?: () => number, idGen?: () => string }} options.injectables
 * @returns {object} result with alerts, writes, and error
 */
export function runScenario({ dbPath, scenario, injectables = {} }) {
  const db = open(dbPath);
  seed(db);

  const clock = injectables.clock || (() => Date.now());
  const idGen = injectables.idGen || (() => Math.random().toString(36).slice(2));

  const alerts = [];
  const writes = [];

  for (const input of scenario) {
    if (!input || input.value === undefined) continue;
    try {
      const at = new Date(clock()).toISOString();
      const result = write(db, {
        ...input,
        source_doc: input.source_doc || null,
      }, {
        at,
        internal: true,
        evaluate: (db2, { seq, entity, field, agent_id }) => {
          evaluateWrite(db2, { seq, entity, field, agent_id });
        },
      });
      writes.push(result);
    } catch (err) {
      alerts.push({ error: err.message, input });
    }
  }

  // Collect alerts raised during the scenario.
  try {
    const dbAlerts = db
      .prepare('SELECT id, rule_id, entity, field, first_bad_seq, status FROM alerts ORDER BY id')
      .all();
    alerts.push(...dbAlerts);
  } catch {
    // alerts table may not exist
  }

  db.close();

  return {
    alerts: alerts.filter((a) => a.rule_id || a.error),
    writes,
    head: writes.length > 0 ? writes[writes.length - 1].seq : 0,
  };
}

function alertKey(alert) {
  if (alert.error) return `error:${alert.error}`;
  return `${alert.rule_id ?? ''}:${alert.entity ?? ''}:${alert.field ?? ''}:${alert.status ?? ''}`;
}

function writeKey(w) {
  return `${w.entity}:${w.field}:${w.new}`;
}

function multisetDiff(primary, secondary, keyFn, projectFn) {
  const counts = new Map();
  for (const item of secondary) {
    const key = keyFn(item);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const diff = [];
  for (const item of primary) {
    const key = keyFn(item);
    const remaining = counts.get(key) || 0;
    if (remaining > 0) {
      counts.set(key, remaining - 1);
    } else {
      diff.push(projectFn(item, key));
    }
  }
  return diff;
}

/**
 * compare_runs: compare two run results and return the differences.
 * Compares alerts by `(rule_id, entity, field, status)` or `error`, and writes
 * by `(entity, field, new)` with multiplicity in both directions.
 *
 * @param {object} cleanRun - result from a clean run
 * @param {object} faultedRun - result from a faulted run
 * @returns {{ alertDiff: any[], writeDiff: object[] }}
 */
export function compareRuns(cleanRun, faultedRun) {
  const cleanAlerts = cleanRun?.alerts ?? [];
  const faultedAlerts = faultedRun?.alerts ?? [];
  const projectAlert = (a, key) => a.id ?? a.error ?? key;
  const alertDiff = [
    ...multisetDiff(faultedAlerts, cleanAlerts, alertKey, projectAlert),
    ...multisetDiff(cleanAlerts, faultedAlerts, alertKey, projectAlert),
  ];

  const cleanWrites = cleanRun?.writes ?? [];
  const faultedWrites = faultedRun?.writes ?? [];
  const writeDiff = [
    ...multisetDiff(faultedWrites, cleanWrites, writeKey, (w) => w),
    ...multisetDiff(cleanWrites, faultedWrites, writeKey, (w) => w),
  ];

  return { alertDiff, writeDiff };
}

export default { runScenario, compareRuns };
