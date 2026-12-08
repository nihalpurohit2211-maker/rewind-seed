// ---------------------------------------------------------------------------
// Repair, replay, counterfactual (spec §8)
//
// repair(db, alertId) is deterministic: no model, no loop. It restores the one
// field the alert named, then replays the dependent money fields in a fixed
// order, writing each only when its value actually changes.
//
// The authoritative value always comes from the rule's own reference fields —
// the PO, its contracted rates, and the invoice's own (possibly already
// restored) upstream fields. It is never read from the broken row and never
// guessed. This is what stops the "qty 180 -> net 81,000 looks consistent"
// trap: the net is recomputed from the PO value less the discount.
//
// Money that left an account is never restated: repair touches invoices only,
// never payments. PAY-1042 stays at 95,580.
// ---------------------------------------------------------------------------

import { write } from './gateway.js';
import { isBlocked } from './engine/block.js';
import { evaluateWrite } from './alerts.js';
import { rules } from './rules.js';
import { mintReceipt } from './receipt.js';
import { log } from './log.js';
import { FIXTURE_TOKENS } from './seed.js';

// AG-REPAIR is the sole actor for repair writes (spec §3).
const REPAIR_TOKEN = FIXTURE_TOKENS['AG-REPAIR'];
const REPAIR_TOOL = 'rollback_agent';

// The replay order is fixed by spec §8. `qty` and `unit_price` are not
// dependents of one another, so only the four money-derivation fields replay.
const DEPENDENT_ORDER = ['discount', 'net', 'tax', 'payable'];

function loadInvoiceAndPo(db, invoiceId) {
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
  if (!invoice) {
    throw new Error(`repair: no invoice "${invoiceId}"`);
  }
  const po = db
    .prepare('SELECT * FROM purchase_orders WHERE id = ?')
    .get(invoice.po_id);
  if (!po) {
    throw new Error(`repair: invoice ${invoiceId} has no PO ${invoice.po_id}`);
  }
  return { invoice, po };
}

// The authoritative value for a field, read from the PO/reference fields and
// the invoice's current upstream values. Never from the field being repaired.
function authoritativeValue(db, invoice, po, field) {
  switch (field) {
    case 'qty':
      return po.qty;
    case 'discount':
      return Math.round(po.approved_total * po.discount_rate);
    case 'net':
      return po.approved_total - invoice.discount;
    case 'tax':
      return Math.round(invoice.net * po.tax_rate);
    case 'payable': {
      const { credits } = db
        .prepare(
          "SELECT COALESCE(SUM(amount), 0) AS credits FROM payments WHERE invoice_id = ? AND direction = 'credit'"
        )
        .get(invoice.id);
      return invoice.net + invoice.tax - credits;
    }
    default:
      throw new Error(`repair: no authoritative source for field "${field}"`);
  }
}

// Does this entity have a ledger row for `field` inside the scenario window?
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

/**
 * Repair one alert.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} alertId  e.g. "A-1"
 * @returns {{
 *   alert_id: string,
 *   repaired_field: string,
 *   repaired_seq: number|null,
 *   repaired: number,
 *   preserved: number,
 *   recomputed: number,
 *   lost: number,
 *   snapshot_would_lose: number,
 *   writes: Array<object>,
 *   incident_id: string,
 * }}
 */
export function repair(db, alertId, options = {}) {
  const result = db.transaction(() => repairAtomic(db, alertId, options))();

  // Reached only once the transaction has committed: the restore, the replay,
  // every alert close, the incident row and the receipt all landed together.
  log('info', 'repair.done', {
    alert_id: result.alert_id,
    seqs: result.writes.map((row) => row.seq),
    preserved: result.preserved,
    recomputed: result.recomputed,
    repaired: result.repaired,
    lost: result.lost,
  });

  return result;
}

// The all-or-nothing body of repair(). It never catches what it writes: any
// throw unwinds the whole transaction in repair().
function repairAtomic(db, alertId, options = {}) {
  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(alertId);
  if (!alert) {
    throw new Error(`repair: unknown alert "${alertId}"`);
  }

  const invoiceId = alert.entity;
  const field = alert.field;
  const firstBadSeq = alert.first_bad_seq;

  // The scenario window closes BEFORE any repair write. This is what keeps the
  // repaired write and the replay out of the counterfactual's window count.
  const { windowEnd } = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS windowEnd FROM ledger')
    .get();

  const writes = [];
  let repairedSeq = null;

  const writeField = (fieldToWrite, value, sourceDoc) => {
    const blocked = isBlocked(db, {
      action_class: 'recovery',
      entity: invoiceId,
      field: fieldToWrite,
    });
    if (blocked.blocked) {
      const error = new Error(
        `repair: write blocked by action class "recovery" (${blocked.block.mode}: ${blocked.block.reason})`
      );
      error.code = 'BLOCKED_BY_POLICY';
      error.reason = 'blocked_by_policy';
      error.blockedBy = blocked.block;
      throw error;
    }
    const result = write(
      db,
      {
        token: REPAIR_TOKEN,
        tool: REPAIR_TOOL,
        entity: invoiceId,
        field: fieldToWrite,
        value,
        source_doc: sourceDoc,
        action_class: 'recovery',
      },
      { at: options.at, evaluate: evaluateWrite, internal: true }
    );
    writes.push(result);
    return result;
  };

  // Check policy block before attempting any repair writes on the primary field.
  const primaryBlocked = isBlocked(db, {
    action_class: 'recovery',
    entity: invoiceId,
    field,
  });
  if (primaryBlocked.blocked) {
    const error = new Error(
      `repair: blocked by action class "recovery" on ${invoiceId}.${field} (${primaryBlocked.block.mode}: ${primaryBlocked.block.reason})`
    );
    error.code = 'BLOCKED_BY_POLICY';
    error.reason = 'blocked_by_policy';
    error.blockedBy = primaryBlocked.block;
    throw error;
  }

  // --- Primary restore -----------------------------------------------------
  let { invoice, po } = loadInvoiceAndPo(db, invoiceId);
  const primaryAuthoritative = authoritativeValue(db, invoice, po, field);
  if (invoice[field] !== primaryAuthoritative) {
    const result = writeField(field, primaryAuthoritative, po.id);
    repairedSeq = result.seq;
  }

  // --- Replay dependents in fixed order ------------------------------------
  // Recompute from the CURRENT invoice/PO each time so net sees the restored
  // discount, tax sees the restored net, and payable sees restored net + tax.
  const replayWrites = [];
  for (const dependent of DEPENDENT_ORDER) {
    // A dependent that is the primary field was already handled above.
    if (dependent === field && repairedSeq !== null) continue;

    ({ invoice, po } = loadInvoiceAndPo(db, invoiceId));
    const expected = authoritativeValue(db, invoice, po, dependent);
    if (invoice[dependent] !== expected) {
      replayWrites.push(writeField(dependent, expected, po.id));
    }
  }

  // `recomputed` counts only replay writes whose field actually moved inside
  // the scenario window (the repaired primary write is named separately).
  const recomputed = replayWrites.filter((row) =>
    hasWindowRow(db, invoiceId, row.field, firstBadSeq, windowEnd)
  ).length;

  // --- Close every alert whose rule now passes ------------------------------
  // The evaluate hook has usually already done this; this sweep is the explicit
  // guarantee for any rule the hook did not re-check. There is no closed_at
  // column on alerts (spec gap #2): closing flips status only.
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

  // --- Counterfactual -------------------------------------------------------
  //   repaired   = 1          the field the alert named
  //   recomputed = N          replay writes whose value the window contained
  //   preserved  = window - recomputed - repaired
  //   lost       = 0
  // D2: see PLAN §3. f3 is 15/1/1/0, not the overnight spec's 17.
  // A snapshot restore discards every write after the checkpoint; replay only
  // brings back the derivable ones, so snapshot_would_lose = preserved.
  const windowCount = windowEnd - firstBadSeq + 1;
  const repaired = 1;
  const preserved = windowCount - recomputed - repaired;
  const lost = 0;
  const snapshotWouldLose = preserved;

  // --- Incident -------------------------------------------------------------
  // The row is inserted once; a second, inert repair leaves the original
  // intact. After it exists, mint a receipt over the whole ledger up to the
  // current head and store its id on the incident (spec §9).
  const incidentId = `INC-${alertId}`;
  let receiptId = null;

  if (repairedSeq !== null) {
    const existing = db
      .prepare('SELECT 1 AS present FROM incidents WHERE id = ?')
      .get(incidentId);
    if (!existing) {
      db.prepare(
        `INSERT INTO incidents
           (id, alert_id, repaired_field, repaired_seq, preserved,
            recomputed, lost, receipt, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        incidentId,
        alertId,
        field,
        repairedSeq,
        preserved,
        recomputed,
        lost,
        '',
        new Date().toISOString()
      );
    } else {
      // The incident already exists from alert-open (INC-01). Record this
      // repair against it without disturbing its state machine fields.
      db.prepare(
        `UPDATE incidents
            SET repaired_field = ?, repaired_seq = ?, preserved = ?,
                recomputed = ?, lost = ?, closed_at = ?
          WHERE id = ?`
      ).run(
        field,
        repairedSeq,
        preserved,
        recomputed,
        lost,
        new Date().toISOString(),
        incidentId
      );
    }

    const { head } = db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS head FROM ledger')
      .get();
    const receipt = mintReceipt(db, { from_seq: 1, to_seq: head });
    receiptId = receipt.receipt_id;
    db.prepare('UPDATE incidents SET receipt = ? WHERE id = ?').run(
      receiptId,
      incidentId
    );
  } else {
    // Nothing was written (inert repair): report the receipt already stored.
    const stored = db
      .prepare('SELECT receipt FROM incidents WHERE id = ?')
      .get(incidentId);
    if (stored && stored.receipt) receiptId = stored.receipt;
  }

  return {
    alert_id: alertId,
    repaired_field: field,
    repaired_seq: repairedSeq,
    repaired,
    preserved,
    recomputed,
    lost,
    snapshot_would_lose: snapshotWouldLose,
    writes,
    incident_id: incidentId,
    receipt_id: receiptId,
  };
}

export default repair;
