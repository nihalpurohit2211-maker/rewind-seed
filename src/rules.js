// ---------------------------------------------------------------------------
// The seven invariants (spec §5)
//
// Each rule is a pure read of the world:
//
//   { id, sentence, fields, field, check(db, entity) -> { pass, detail } }
//
//   fields  - the columns whose write re-triggers this rule
//   field   - the primary alert field reported on the alerts row
//   check   - reads the invoice + its PO + its receipt, never the caller
//
// No rule contains a literal amount or rate. Every rate comes from the
// purchase_orders row so the contract, not the code, decides the numbers.
// ---------------------------------------------------------------------------

// The columns on an invoice that carry commercial values. `status` (mark_paid)
// and `note` (audit notes) are deliberately not money fields and are exempt
// from the source check.
const MONEY_FIELDS = ['qty', 'unit_price', 'discount', 'net', 'tax', 'payable'];

// ---------------------------------------------------------------------------
// World helpers — pure reads
// ---------------------------------------------------------------------------

function loadInvoice(db, entity) {
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(entity);
  if (!invoice) return null;

  const po =
    db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(invoice.po_id) ??
    null;
  const receipt =
    db
      .prepare('SELECT * FROM receipts WHERE po_id = ? ORDER BY id LIMIT 1')
      .get(invoice.po_id) ?? null;

  return { invoice, po, receipt };
}

function sumCredits(db, invoiceId) {
  const row = db
    .prepare(
      "SELECT COALESCE(SUM(amount), 0) AS credits FROM payments WHERE invoice_id = ? AND direction = 'credit'"
    )
    .get(invoiceId);
  return row.credits;
}

// ---------------------------------------------------------------------------
// hydrate(db) — the world a scenario inherits. Pure read.
//
// Returns the raw tables plus a per-invoice join of { invoice, po, receipt,
// payments, credits } so tests and later steps can read one place.
// ---------------------------------------------------------------------------

export function hydrate(db) {
  const invoices = db.prepare('SELECT * FROM invoices ORDER BY id').all();
  const purchaseOrders = db
    .prepare('SELECT * FROM purchase_orders ORDER BY id')
    .all();
  const receipts = db.prepare('SELECT * FROM receipts ORDER BY id').all();
  const payments = db.prepare('SELECT * FROM payments ORDER BY id').all();

  const poById = new Map(purchaseOrders.map((po) => [po.id, po]));
  const receiptByPo = new Map();
  for (const receipt of receipts) {
    if (!receiptByPo.has(receipt.po_id)) receiptByPo.set(receipt.po_id, receipt);
  }

  const byInvoice = {};
  for (const invoice of invoices) {
    const rows = payments.filter((p) => p.invoice_id === invoice.id);
    byInvoice[invoice.id] = {
      invoice,
      po: poById.get(invoice.po_id) ?? null,
      receipt: receiptByPo.get(invoice.po_id) ?? null,
      payments: rows,
      credits: rows.filter((p) => p.direction === 'credit'),
    };
  }

  return { invoices, purchaseOrders, receipts, payments, byInvoice };
}

// ---------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------

export const rules = [
  {
    id: 'INV-QTY-MATCH',
    sentence:
      'Invoice quantity must equal the PO quantity and the received quantity.',
    fields: ['qty'],
    field: 'qty',
    check(db, entity) {
      const world = loadInvoice(db, entity);
      if (!world) return { pass: true, detail: 'no invoice row' };
      const { invoice, po, receipt } = world;
      if (!po || !receipt) {
        return { pass: false, detail: 'invoice has no PO or receipt to match' };
      }
      const pass = invoice.qty === po.qty && invoice.qty === receipt.qty;
      return {
        pass,
        detail: `inv.qty ${invoice.qty}, po.qty ${po.qty}, rcpt.qty ${receipt.qty}`,
      };
    },
  },
  {
    id: 'INV-DISCOUNT-BASE',
    sentence:
      'Discount must equal the contracted rate times the PO value.',
    fields: ['discount'],
    field: 'discount',
    check(db, entity) {
      const world = loadInvoice(db, entity);
      if (!world) return { pass: true, detail: 'no invoice row' };
      const { invoice, po } = world;
      if (!po) return { pass: false, detail: 'invoice has no PO' };
      const expected = Math.round(po.approved_total * po.discount_rate);
      const pass = invoice.discount === expected;
      return {
        pass,
        detail: `discount ${invoice.discount} vs ${expected}`,
      };
    },
  },
  {
    id: 'INV-NET-BASE',
    sentence: 'Invoice net must equal the PO value less the discount.',
    fields: ['net'],
    field: 'net',
    check(db, entity) {
      const world = loadInvoice(db, entity);
      if (!world) return { pass: true, detail: 'no invoice row' };
      const { invoice, po } = world;
      if (!po) return { pass: false, detail: 'invoice has no PO' };
      const expected = po.approved_total - invoice.discount;
      const pass = invoice.net === expected;
      return { pass, detail: `net ${invoice.net} vs ${expected}` };
    },
  },
  {
    id: 'INV-TAX-BASE',
    sentence: 'Tax must equal the rate times the invoice net.',
    fields: ['tax'],
    field: 'tax',
    check(db, entity) {
      const world = loadInvoice(db, entity);
      if (!world) return { pass: true, detail: 'no invoice row' };
      const { invoice, po } = world;
      if (!po) return { pass: false, detail: 'invoice has no PO' };
      const expected = Math.round(invoice.net * po.tax_rate);
      const pass = invoice.tax === expected;
      return { pass, detail: `tax ${invoice.tax} vs ${expected}` };
    },
  },
  {
    id: 'INV-ONE-PAYMENT',
    sentence: 'An invoice may have at most one payment.',
    fields: ['amount'],
    field: 'amount',
    check(db, entity) {
      // A payment write names the payment, not the invoice it settles. Resolve
      // PAY- -> its invoice so a direct check counts the same rows health and
      // alerts would. A payment with no row (or no invoice) judges nothing.
      let invoiceId = entity;
      if (typeof entity === 'string' && entity.startsWith('PAY-')) {
        const payment = db
          .prepare('SELECT invoice_id FROM payments WHERE id = ?')
          .get(entity);
        if (!payment?.invoice_id) return { pass: true, detail: 'no payment row' };
        invoiceId = payment.invoice_id;
      }
      const world = loadInvoice(db, invoiceId);
      if (!world) return { pass: true, detail: 'no invoice row' };
      const { n } = db
        .prepare('SELECT COUNT(*) AS n FROM payments WHERE invoice_id = ?')
        .get(invoiceId);
      return { pass: n <= 1, detail: `${n} payment(s) against ${invoiceId}` };
    },
  },
  {
    id: 'INV-CREDIT-SIGN',
    sentence: 'A credit must reduce the payable.',
    fields: ['payable'],
    field: 'payable',
    check(db, entity) {
      const world = loadInvoice(db, entity);
      if (!world) return { pass: true, detail: 'no invoice row' };
      const { invoice } = world;
      const credits = sumCredits(db, entity);
      const expected = invoice.net + invoice.tax - credits;
      const pass = invoice.payable === expected;
      return {
        pass,
        detail: `payable ${invoice.payable} vs ${expected} (credits ${credits})`,
      };
    },
  },
  {
    id: 'INV-ENTITY-SOURCE',
    sentence:
      "A write to an invoice must cite that invoice's own PO as its source.",
    fields: [...MONEY_FIELDS],
    field: 'source_doc',
    check(db, entity) {
      const world = loadInvoice(db, entity);
      if (!world) return { pass: true, detail: 'no invoice row' };
      const { invoice } = world;

      const placeholders = MONEY_FIELDS.map(() => '?').join(', ');
      const rows = db
        .prepare(
          `SELECT seq, field, source_doc FROM ledger
            WHERE entity = ? AND field IN (${placeholders})
            ORDER BY seq`
        )
        .all(entity, ...MONEY_FIELDS);

      const latestByField = new Map();
      for (const row of rows) {
        latestByField.set(row.field, row);
      }

      for (const row of latestByField.values()) {
        if (row.source_doc !== invoice.po_id) {
          return {
            pass: false,
            detail: `ledger seq ${row.seq} (${row.field}) cites ${row.source_doc ?? 'NULL'}, expected ${invoice.po_id}`,
          };
        }
      }

      return {
        pass: true,
        detail: `${rows.length} ledger row(s) cite ${invoice.po_id}`,
      };
    },
  },
  {
    id: 'INV-PAID-VS-PAYABLE',
    sentence: 'Total payments for an invoice must not exceed its payable amount.',
    fields: ['payable'],
    field: 'payable',
    check(db, entity) {
      let invoiceId = entity;
      if (typeof entity === 'string' && entity.startsWith('PAY-')) {
        const payment = db
          .prepare('SELECT invoice_id FROM payments WHERE id = ?')
          .get(entity);
        if (!payment?.invoice_id) return { pass: true, detail: 'no payment row' };
        invoiceId = payment.invoice_id;
      }
      const world = loadInvoice(db, invoiceId);
      if (!world) return { pass: true, detail: 'no invoice row' };
      const { invoice } = world;
      const { paid } = db
        .prepare(
          "SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE invoice_id = ? AND direction != 'credit'"
        )
        .get(invoiceId);
      if (paid <= invoice.payable) {
        return {
          pass: true,
          detail: `paid ${paid} <= payable ${invoice.payable}`,
        };
      }
      const overpaidDelta = paid - invoice.payable;
      const resolvedEffect = db
        .prepare(
          `SELECT id, state FROM external_effects
            WHERE state IN ('compensated', 'confirmed_irreversible')
              AND (evidence_ref = ? OR target_ref IN (SELECT id FROM payments WHERE invoice_id = ?))
            LIMIT 1`
        )
        .get(invoiceId, invoiceId);
      if (resolvedEffect) {
        return {
          pass: true,
          detail: `paid ${paid} > payable ${invoice.payable} (overpaid_delta ${overpaidDelta}), resolved by ${resolvedEffect.id} (${resolvedEffect.state})`,
        };
      }
      return {
        pass: false,
        overpaid_delta: overpaidDelta,
        detail: `paid ${paid} exceeds payable ${invoice.payable} (overpaid_delta ${overpaidDelta})`,
      };
    },
  },
];

export default rules;
