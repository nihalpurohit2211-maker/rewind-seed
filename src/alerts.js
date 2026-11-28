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

function ruleById(id) {
  return rules.find((rule) => rule.id === id) ?? null;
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
    const onePayment = ruleById('INV-ONE-PAYMENT');
    return { invoiceEntity, candidates: onePayment ? [onePayment] : [] };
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
 * Re-evaluate the rules a single write could have moved and open/close alerts.
 *
 * @returns {Array<{action: 'opened'|'closed', id: string, rule_id: string}>}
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
      if (existing) {
        // The pair already has a row (open or previously closed): reopen and
        // refresh it in place. Never insert a second row for the same pair.
        db.prepare(
          `UPDATE alerts
              SET status = 'open', first_bad_seq = ?, opened_at = ?, field = ?
            WHERE id = ?`
        ).run(seq, openedAt, rule.field, existing.id);
        changes.push({ action: 'reopened', id: existing.id, rule_id: rule.id });
      } else {
        const id = nextAlertId(db);
        db.prepare(
          `INSERT INTO alerts
             (id, rule_id, entity, field, first_bad_seq, opened_at, status)
           VALUES (?, ?, ?, ?, ?, ?, 'open')`
        ).run(id, rule.id, invoiceEntity, rule.field, seq, openedAt);
        changes.push({ action: 'opened', id, rule_id: rule.id });
      }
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

export default evaluateWrite;
