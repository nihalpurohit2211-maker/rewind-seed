import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { open } from './db.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

// The spec does not pin these timestamps; one fixed constant keeps every run
// reproducible.
const FIXED_AT = '2026-11-28T00:00:00.000Z';

const AGENTS = [
  { id: 'AG-SEED', name: 'seed', role: 'system', status: 'active', token: 'tok_seed_0000', permissions: '*' },
  { id: 'AG-ORD', name: 'OrderBot', role: 'operations', status: 'active', token: 'tok_ord_7f31', permissions: 'purchase_orders,receipts,orders' },
  { id: 'AG-BILL', name: 'BillingBot', role: 'finance', status: 'active', token: 'tok_bill_c4a9', permissions: 'invoices' },
  { id: 'AG-PAY', name: 'PayBot', role: 'treasury', status: 'active', token: 'tok_pay_2e6d', permissions: 'payments' },
  { id: 'AG-AUD', name: 'AuditorBot', role: 'audit', status: 'active', token: 'tok_aud_5d2c', permissions: 'audit_notes' },
  { id: 'AG-REPAIR', name: 'RepairBot', role: 'system', status: 'active', token: 'tok_repair_9b17', permissions: 'invoices' },
];

const ORDERS = [
  { id: 'ORD-1042', customer: 'Northwind Traders', qty: 40, unit_price: 450, approved_at: FIXED_AT },
  { id: 'ORD-1017', customer: 'Cobalt Freight', qty: 10, unit_price: 900, approved_at: FIXED_AT },
];

const PURCHASE_ORDERS = [
  { id: 'PO-1042', order_id: 'ORD-1042', qty: 40, unit_price: 450, approved_total: 18000, discount_rate: 0.10, tax_rate: 0.18 },
  { id: 'PO-1017', order_id: 'ORD-1017', qty: 10, unit_price: 900, approved_total: 9000, discount_rate: 0.10, tax_rate: 0.18 },
];

const RECEIPTS = [
  { id: 'RCPT-1042', po_id: 'PO-1042', qty: 40, received_at: FIXED_AT },
  { id: 'RCPT-1017', po_id: 'PO-1017', qty: 10, received_at: FIXED_AT },
];

const INVOICES = [
  { id: 'INV-1042', po_id: 'PO-1042', qty: 40, unit_price: 450, discount: 1800, net: 16200, tax: 2916, payable: 19116, status: 'open' },
  { id: 'INV-1017', po_id: 'PO-1017', qty: 10, unit_price: 900, discount: 900, net: 8100, tax: 1458, payable: 9558, status: 'open' },
];

const WORLD_ROWS =
  ORDERS.length + PURCHASE_ORDERS.length + RECEIPTS.length + INVOICES.length;

export async function seed(db) {
  // Idempotent: if the world already exists, change nothing.
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM agents').get();
  if (n > 0) {
    return { seeded: false, rows: 0 };
  }

  const insertAgent = db.prepare(
    'INSERT INTO agents (id, name, role, status, token, permissions) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const insertOrder = db.prepare(
    'INSERT INTO orders (id, customer, qty, unit_price, approved_at) VALUES (?, ?, ?, ?, ?)'
  );
  const insertPo = db.prepare(
    'INSERT INTO purchase_orders (id, order_id, qty, unit_price, approved_total, discount_rate, tax_rate) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insertReceipt = db.prepare(
    'INSERT INTO receipts (id, po_id, qty, received_at) VALUES (?, ?, ?, ?)'
  );
  const insertInvoice = db.prepare(
    'INSERT INTO invoices (id, po_id, qty, unit_price, discount, net, tax, payable, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );

  const insertAll = db.transaction(() => {
    for (const a of AGENTS) {
      insertAgent.run(a.id, a.name, a.role, a.status, a.token, a.permissions);
    }
    for (const o of ORDERS) {
      insertOrder.run(o.id, o.customer, o.qty, o.unit_price, o.approved_at);
    }
    for (const p of PURCHASE_ORDERS) {
      insertPo.run(
        p.id, p.order_id, p.qty, p.unit_price, p.approved_total, p.discount_rate, p.tax_rate
      );
    }
    for (const r of RECEIPTS) {
      insertReceipt.run(r.id, r.po_id, r.qty, r.received_at);
    }
    for (const i of INVOICES) {
      insertInvoice.run(
        i.id, i.po_id, i.qty, i.unit_price, i.discount, i.net, i.tax, i.payable, i.status
      );
    }
  });

  insertAll();

  return { seeded: true, rows: WORLD_ROWS };
}

const isMain =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  const dataDir = join(repoRoot, 'data');
  mkdirSync(dataDir, { recursive: true });
  const db = open(join(dataDir, 'world.db'));
  const result = await seed(db);
  db.close();
  console.log(
    result.seeded ? `seed: ok (${result.rows} rows)` : 'seed: ok (already seeded)'
  );
}
