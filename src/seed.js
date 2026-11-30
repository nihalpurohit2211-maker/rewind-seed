import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { open } from './db.js';
import { write } from './gateway.js';
import { hashToken } from './tokens.js';
import { ensureDefaultPolicy } from './engine/policy.js';
import { DEV_SECRET } from './config.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

// The spec does not pin these timestamps; one fixed constant keeps every run
// reproducible.
const FIXED_AT = '2026-11-28T00:00:00.000Z';

// DEMO FIXTURES ONLY: scripted actors use these; rotate or never expose
export const FIXTURE_TOKENS = Object.freeze({
  'AG-SEED': 'tok_seed_0000',
  'AG-ORD': 'tok_ord_7f31',
  'AG-BILL': 'tok_bill_c4a9',
  'AG-PAY': 'tok_pay_2e6d',
  'AG-AUD': 'tok_aud_5d2c',
  'AG-REPAIR': 'tok_repair_9b17',
});

const AGENTS = [
  { id: 'AG-SEED', name: 'seed', role: 'system', status: 'active', token: FIXTURE_TOKENS['AG-SEED'], permissions: '*' },
  { id: 'AG-ORD', name: 'OrderBot', role: 'operations', status: 'active', token: FIXTURE_TOKENS['AG-ORD'], permissions: 'purchase_orders,receipts,orders' },
  { id: 'AG-BILL', name: 'BillingBot', role: 'finance', status: 'active', token: FIXTURE_TOKENS['AG-BILL'], permissions: 'invoices' },
  { id: 'AG-PAY', name: 'PayBot', role: 'treasury', status: 'active', token: FIXTURE_TOKENS['AG-PAY'], permissions: 'payments' },
  { id: 'AG-AUD', name: 'AuditorBot', role: 'audit', status: 'active', token: FIXTURE_TOKENS['AG-AUD'], permissions: 'audit_notes' },
  { id: 'AG-REPAIR', name: 'RepairBot', role: 'system', status: 'active', token: FIXTURE_TOKENS['AG-REPAIR'], permissions: 'invoices' },
  { id: 'AG-CONTROL', name: 'ControlBot', role: 'system', status: 'active', token: null, permissions: 'agents' },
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

// The nine seed events, in exact spec §3 order. They are ledger rows 1-9 and
// they are what gives a repair a "last valid value" to restore.
const SEED_EVENTS = [
  { tool: 'approve_po', entity: 'PO-1042', field: 'qty', value: 40, source_doc: 'ORD-1042' },
  { tool: 'approve_po', entity: 'PO-1042', field: 'unit_price', value: 450, source_doc: 'ORD-1042' },
  { tool: 'approve_po', entity: 'PO-1042', field: 'approved_total', value: 18000, source_doc: 'ORD-1042' },
  { tool: 'update_invoice', entity: 'INV-1042', field: 'unit_price', value: 450, source_doc: 'PO-1042' },
  { tool: 'receive_po', entity: 'RCPT-1042', field: 'qty', value: 40, source_doc: 'PO-1042' },
  { tool: 'update_invoice', entity: 'INV-1042', field: 'qty', value: 40, source_doc: 'PO-1042' },
  { tool: 'update_invoice', entity: 'INV-1042', field: 'discount', value: 1800, source_doc: 'PO-1042' },
  { tool: 'update_invoice', entity: 'INV-1042', field: 'net', value: 16200, source_doc: 'PO-1042' },
  { tool: 'update_invoice', entity: 'INV-1042', field: 'tax', value: 2916, source_doc: 'PO-1042' },
];

// The seed body is fully synchronous. `seedSync` exists so resetWorld can run
// it inside its own transaction: a throw must roll the reset back, and an async
// function would turn a throw into a rejected promise the transaction never sees.
export function seedSync(db, { profile = 'demo', tokenSecret, adminToken } = {}) {
  // Spec §3 note: idempotency is decided by the ledger. If any event has been
  // recorded, the world is already seeded; change nothing.
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM ledger').get();
  if (n > 0) {
    return { seeded: false, rows: 0 };
  }
  if (profile === 'none') {
    return seedNone(db, { tokenSecret, adminToken });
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
      const token = a.token === null ? systemActorToken(a.id, tokenSecret ?? DEV_SECRET) : a.token;
      insertAgent.run(a.id, a.name, a.role, a.status, hashToken(token), a.permissions);
    }
    bootstrapAdminPrincipal(db, adminToken, tokenSecret);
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

  // The world exists; now replay the nine events through the gateway so the
  // ledger (and its hash chain) is the record of how it got there.
  for (const event of SEED_EVENTS) {
    write(
      db,
      {
        token: FIXTURE_TOKENS['AG-SEED'],
        tool: event.tool,
        entity: event.entity,
        field: event.field,
        value: event.value,
        source_doc: event.source_doc,
      },
      { at: FIXED_AT }
    );
  }

  // Seed the default recovery policy (content-hash versioned, audited).
  ensureDefaultPolicy(db);

  const rows = db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;
  return { seeded: true, rows };
}

// Bootstrap the admin principal from ADMIN_TOKEN, hashed at rest. Idempotent
// via INSERT OR IGNORE, so it is safe to re-run after a reset wipes the
// principals table (P2-12 keeps seam/05's admin bearer working across resets).
export function bootstrapAdminPrincipal(db, adminToken, tokenSecret) {
  if (!adminToken || !tokenSecret) return;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO principals (id, name, role, token_hash, active, created_at, last_used_at)
     VALUES (?, 'admin', 'admin', ?, 1, ?, NULL)`
  ).run('admin', hashToken(adminToken, tokenSecret), now);
}

// The 'none' profile seeds only the bootstrap principal and system actors,
// with tokens derived from the server secret (no fixture literals, no world
// data, no ledger events). Migration 0004 already bootstraps the admin
// principal from ADMIN_TOKEN; this is idempotent.
function seedNone(db, { tokenSecret, adminToken } = {}) {
  const now = new Date().toISOString();
  const insertPrincipal = db.prepare(
    `INSERT OR IGNORE INTO principals (id, name, role, token_hash, active, created_at, last_used_at)
     VALUES (?, ?, ?, ?, 1, ?, NULL)`
  );
  if (adminToken && tokenSecret) {
    const token = systemActorToken('admin', tokenSecret);
    insertPrincipal.run('admin', 'admin', 'admin', hashToken(token, tokenSecret), now);
  }
  if (tokenSecret) {
    for (const actor of ['AG-REPAIR', 'AG-CONTROL']) {
      const token = systemActorToken(actor, tokenSecret);
      insertPrincipal.run(actor, actor, 'system', hashToken(token, tokenSecret), now);
    }
  }
  const rows = db.prepare('SELECT COUNT(*) AS n FROM principals').get().n;
  return { seeded: true, rows };
}

// Derive a system-actor token from the server secret, never a source literal.
export function systemActorToken(actorId, tokenSecret) {
  return createHmac('sha256', tokenSecret).update(`rewind-system-actor:${actorId}`).digest('hex');
}

export async function seed(db, options = {}) {
  return seedSync(db, options);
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
