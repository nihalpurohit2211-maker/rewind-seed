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
    try {
      const at = new Date(clock()).toISOString();
      const result = write(db, {
        ...input,
        source_doc: input.source_doc || null,
      }, {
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

/**
 * compare_runs: compare two run results and return the differences.
 *
 * @param {object} cleanRun - result from a clean run
 * @param {object} faultedRun - result from a faulted run
 * @returns {{ alertDiff: any[], writeDiff: object[] }}
 */
export function compareRuns(cleanRun, faultedRun) {
  const cleanAlertIds = cleanRun.alerts.map((a) => a.id || a.error);
  const faultedAlertIds = faultedRun.alerts.map((a) => a.id || a.error);
  const alertDiff = faultedAlertIds.filter((id) => !cleanAlertIds.includes(id));

  const cleanWriteKeys = cleanRun.writes.map(
    (w) => `${w.entity}:${w.field}:${w.new}`
  );
  const writeDiff = faultedRun.writes.filter(
    (w) => !cleanWriteKeys.includes(`${w.entity}:${w.field}:${w.new}`)
  );

  return { alertDiff, writeDiff };
}

export default { runScenario, compareRuns };
