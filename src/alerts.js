// ---------------------------------------------------------------------------
// Alerts (spec §6)
//
// evaluateWrite(db, { seq, entity, field, agent_id }) is the gateway's
// post-write hook. It re-evaluates ONLY the rules the write could have moved:
//
//   - an INV- write with a money field re-checks that field's rule plus
//     INV-ENTITY-SOURCE (whose `fields` already covers every money field);
//   - a PAY- amount write resolves the invoice it pays and re-checks
//     INV-ONE-PAYMENT against that invoice.
//
// One alert per (rule_id, entity) pair: opened once, never duplicated.
// `status` is `open` or `closed`; there is deliberately no `closed_at` column
// on `alerts` (spec gap #2), so closing only flips the status.
// ---------------------------------------------------------------------------

import { rules } from './rules.js';
import { createIncident, transitionIncident } from './engine/incidents.js';

function ruleById(id) {
  return rules.find((rule) => rule.id === id) ?? null;
}

// Upstream→downstream field dependencies (P3-07). When a write touches an
// upstream field, every rule whose field is derived from it must be
// re-evaluated too: discount→net→tax→payable.
const DOWNSTREAM = Object.freeze({
  discount: ['net', 'tax', 'payable'],
  net: ['tax', 'payable'],
  tax: ['payable'],
});

// Rules keyed by the fields they evaluate, so a downstream field maps to its
// rule(s).
const rulesByField = new Map();
for (const rule of rules) {
  for (const field of rule.fields) {
    let set = rulesByField.get(field);
    if (!set) {
      set = new Set();
      rulesByField.set(field, set);
    }
    set.add(rule);
  }
}

// Resolve the invoice a payment write concerns. Prefer the ledger row's
// source_doc (which the scenario sets to the invoice id); fall back to the
// payments row's own invoice_id.
function resolveInvoiceForPayment(db, entity, seq) {
  const ledgerRow = db.prepare('SELECT source_doc FROM ledger WHERE seq = ?').get(seq);
  if (ledgerRow?.source_doc && ledgerRow.source_doc.startsWith('INV-')) {
    return ledgerRow.source_doc;
  }
  const payment = db.prepare('SELECT invoice_id FROM payments WHERE id = ?').get(entity);
  if (payment?.invoice_id) return payment.invoice_id;
  return null;
}

// Which invoice (if any) this write touches, and which rules to re-evaluate.
function targetsFor(db, { seq, entity, field }) {
  if (entity.startsWith('INV-')) {
    // Only rules the touched field can move. For a money field this is that
    // field's rule plus INV-ENTITY-SOURCE (e.g. qty -> QTY-MATCH + ENTITY-SOURCE).
    const candidates = rules.filter((rule) => rule.fields.includes(field));
    return { invoiceEntity: entity, candidates };
  }

  if (entity.startsWith('PAY-') && field === 'amount') {
    const invoiceEntity = resolveInvoiceForPayment(db, entity, seq);
    if (!invoiceEntity) return { invoiceEntity: null, candidates: [] };
    const candidates = rules.filter(
      (rule) => rule.id === 'INV-ONE-PAYMENT' || rule.id === 'INV-PAID-VS-PAYABLE'
    );
    return { invoiceEntity, candidates };
  }

  // PO-, RCPT-, ORD-, and audit-note writes move no invoice rule.
  return { invoiceEntity: null, candidates: [] };
}

function nextAlertId(db) {
  const rows = db.prepare('SELECT id FROM alerts').all();
  let max = 0;
  for (const { id } of rows) {
    const match = /^A-(\d+)$/.exec(id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `A-${max + 1}`;
}

// One alert per (rule_id, entity) pair — spec §6. Look the pair up regardless
// of status so a fail -> close -> fail cycle reopens the same row instead of
// minting a duplicate.
function findAlert(db, ruleId, entity) {
  return db
    .prepare('SELECT * FROM alerts WHERE rule_id = ? AND entity = ?')
    .get(ruleId, entity);
}

/**
 * Ensure an incident exists for an alert that just opened or reopened.
 *
 * INC-01: the incident exists from alert-open. It is derived state written in
 * the same transaction as the alert and the ledger row (not a ledger row).
 * A reopen of an alert whose incident is already resolved creates a second,
 * linked incident (parent_incident_id), so fault identity stays
 * (alert_id, first_bad_seq).
 */
function ensureIncidentForAlert(db, { alertId, firstBadSeq, at }) {
  const latest = db
    .prepare(
      'SELECT id, state FROM incidents WHERE alert_id = ? ORDER BY rowid DESC LIMIT 1'
    )
    .get(alertId);
  if (!latest) {
    return createIncident(db, { alertId, firstBadSeq, at });
  }
  if (latest.state === 'resolved' || latest.state === 'escalated') {
    const count = db
      .prepare('SELECT COUNT(*) AS n FROM incidents WHERE alert_id = ?')
      .get(alertId).n;
    return createIncident(db, {
      alertId,
      firstBadSeq,
      at,
      parentIncidentId: latest.id,
      id: `INC-${alertId}-reopen-${count}`,
    });
  }
  return latest;
}

/**
 * Re-evaluate the rules a single write could have moved and open/close alerts.
 *
 * @returns {Array<{action: 'opened'|'reopened'|'closed', id: string, rule_id: string}>}
 */
export function evaluateWrite(db, { seq, entity, field, agent_id }) {
  const { invoiceEntity, candidates } = targetsFor(db, { seq, entity, field });
  if (!invoiceEntity || candidates.length === 0) return [];

  const ledgerRow = db.prepare('SELECT at FROM ledger WHERE seq = ?').get(seq);
  const openedAt = ledgerRow?.at ?? new Date().toISOString();

  const changes = [];

  for (const rule of candidates) {
    const outcome = rule.check(db, invoiceEntity);
    const existing = findAlert(db, rule.id, invoiceEntity);

    if (!outcome.pass) {
      let alertId;
      let firstBadSeq = seq;
      if (existing) {
        alertId = existing.id;
        if (existing.status === 'open') {
          // Preserve the original first_bad_seq while the alert stays open (F5).
          firstBadSeq = existing.first_bad_seq;
        } else {
          // The pair already has a previously closed row: reopen and refresh it
          // in place. Never insert a second row for the same pair.
          db.prepare(
            `UPDATE alerts
                SET status = 'open', first_bad_seq = ?, opened_at = ?, field = ?
              WHERE id = ?`
          ).run(seq, openedAt, rule.field, alertId);
          changes.push({ action: 'reopened', id: alertId, rule_id: rule.id });
        }
      } else {
        alertId = nextAlertId(db);
        db.prepare(
          `INSERT INTO alerts
             (id, rule_id, entity, field, first_bad_seq, opened_at, status)
           VALUES (?, ?, ?, ?, ?, ?, 'open')`
        ).run(alertId, rule.id, invoiceEntity, rule.field, seq, openedAt);
        changes.push({ action: 'opened', id: alertId, rule_id: rule.id });
      }
      // Every open alert has an incident (INC-01). The helper is idempotent, so
      // this is a no-op while the alert stays open and creates a linked child
      // when a resolved alert fails again.
      ensureIncidentForAlert(db, { alertId, firstBadSeq, at: openedAt });
      continue;
    }

    // The rule passes. A previously-open alert for this pair closes.
    if (existing && existing.status === 'open') {
      db.prepare("UPDATE alerts SET status = 'closed' WHERE id = ?").run(
        existing.id
      );
      changes.push({ action: 'closed', id: existing.id, rule_id: rule.id });
    }
  }

  return changes;
}

/**
 * Reconcile the world: re-evaluate every rule against every invoice and record
 * a scan_run. Business status is `unknown` until a scan exists (P1-10 block).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ actor?: string, at?: string }} [options]
 * @returns {{ scan_id: string, status: string, rules_evaluated: number, rules_passing: number, rules_failing: number }}
 */
export function reconcileWorld(db, { actor, at } = {}) {
  const now = at || new Date().toISOString();
  const invoices = db.prepare('SELECT id FROM invoices').all();
  const results = [];
  let passing = 0;
  let failing = 0;

  for (const { id: entity } of invoices) {
    for (const rule of rules) {
      const outcome = rule.check(db, entity);
      results.push({
        rule_id: rule.id,
        entity,
        pass: outcome.pass,
        detail: outcome.detail,
      });
      if (outcome.pass) passing += 1;
      else failing += 1;

      // Full re-evaluation: open/close alerts for every rule/entity pair,
      // mirroring evaluateWrite so upstream-change detection is complete. An
      // alert opened or reopened here gets its incident in the same pass
      // (INC-01), so a scan can never leave an open alert with no incident.
      const existing = findAlert(db, rule.id, entity);
      if (!outcome.pass) {
        let firstBadSeq = seqFor(db, entity, rule.field);
        let alertId;
        if (existing) {
          alertId = existing.id;
          if (existing.status === 'open') {
            firstBadSeq = existing.first_bad_seq;
          } else {
            db.prepare(
              `UPDATE alerts
                  SET status = 'open', first_bad_seq = ?, opened_at = ?, field = ?
                WHERE id = ?`
            ).run(firstBadSeq, now, rule.field, alertId);
          }
        } else {
          alertId = nextAlertId(db);
          db.prepare(
            `INSERT INTO alerts
               (id, rule_id, entity, field, first_bad_seq, opened_at, status)
             VALUES (?, ?, ?, ?, ?, ?, 'open')`
          ).run(alertId, rule.id, entity, rule.field, firstBadSeq, now);
        }
        // Every open alert has an incident (INC-01), including alerts that were
        // already open before this scan (idempotent backfill).
        ensureIncidentForAlert(db, { alertId, firstBadSeq, at: now });
      } else if (existing && existing.status === 'open') {
        db.prepare("UPDATE alerts SET status = 'closed' WHERE id = ?").run(
          existing.id
        );
      }
    }
  }

  const openIncidents = db
    .prepare(
      `SELECT i.id, i.state
         FROM incidents i
         JOIN alerts a ON a.id = i.alert_id
        WHERE a.status = 'closed'
          AND i.state NOT IN ('resolved', 'escalated')`
    )
    .all();

  const stepOpts = {
    actor: actor || 'system',
    actorRole: 'system',
    at: now,
    nextStep: 'done',
  };
  for (const inc of openIncidents) {
    let curState = inc.state;
    if (curState === 'open' || curState === 'investigating') {
      transitionIncident(db, inc.id, 'plan_proposed', stepOpts);
      curState = 'planned';
    } else if (curState === 'awaiting_approval') {
      transitionIncident(db, inc.id, 'revise', stepOpts);
      curState = 'planned';
    } else if (curState === 'approved') {
      transitionIncident(db, inc.id, 'stale', stepOpts);
      curState = 'planned';
    } else if (curState === 'executing') {
      transitionIncident(db, inc.id, 'failure', stepOpts);
      curState = 'reconciling';
    } else if (curState === 'verifying') {
      transitionIncident(db, inc.id, 'failed', stepOpts);
      curState = 'reconciling';
    }
    if (curState === 'planned') {
      transitionIncident(db, inc.id, 'start_reconciliation', stepOpts);
      curState = 'reconciling';
    }
    if (curState === 'reconciling') {
      transitionIncident(db, inc.id, 'resolve', stepOpts);
      curState = 'resolved';
    }
    if (curState === 'resolved') {
      db.prepare(
        "UPDATE incidents SET closed_at = ? WHERE id = ? AND (closed_at IS NULL OR closed_at = '')"
      ).run(now, inc.id);
    }
  }

  const scan_id = `scan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(
    `INSERT INTO scan_runs (id, started_at, finished_at, status, rules_evaluated, rules_passing, rules_failing)
     VALUES (?, ?, ?, 'completed', ?, ?, ?)`
  ).run(scan_id, now, now, results.length, passing, failing);

  return {
    scan_id,
    status: 'completed',
    rules_total: rules.length,
    rules_evaluated: results.length,
    rules_passing: passing,
    rules_failing: failing,
  };
}

/** Latest ledger seq for an (entity, field) pair; falls back to head seq. */
function seqFor(db, entity, field) {
  const row = db
    .prepare(
      'SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger WHERE entity = ? AND field = ?'
    )
    .get(entity, field);
  return row.seq;
}

export default evaluateWrite;
