import { createHash } from 'node:crypto';

// ---------------------------------------------------------------------------
// Hash chain (spec §9)
//
//   prev_hash | seq | agent_id | authority | tool | entity | field | old |
//   new | at | source_doc
//
// NULL is encoded as the two characters \N. sha256, lowercase hex.
// ---------------------------------------------------------------------------

const HASH_FIELDS = [
  'prev_hash',
  'seq',
  'agent_id',
  'authority',
  'tool',
  'entity',
  'field',
  'old',
  'new',
  'at',
  'source_doc',
];

export function computeRowHash(row) {
  const parts = HASH_FIELDS.map((key) => {
    const value = row[key];
    return value === null || value === undefined ? '\\N' : String(value);
  });
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

// ---------------------------------------------------------------------------
// Entity / field -> target table
// ---------------------------------------------------------------------------

const PREFIX_TABLES = [
  ['ORD-', 'orders'],
  ['PO-', 'purchase_orders'],
  ['RCPT-', 'receipts'],
  ['INV-', 'invoices'],
  ['PAY-', 'payments'],
];

// Columns a write may target. The entity id itself is never a writable field.
const TABLE_COLUMNS = {
  orders: ['customer', 'qty', 'unit_price', 'approved_at'],
  purchase_orders: ['order_id', 'qty', 'unit_price', 'approved_total', 'discount_rate', 'tax_rate'],
  receipts: ['po_id', 'qty', 'received_at'],
  invoices: ['po_id', 'qty', 'unit_price', 'discount', 'net', 'tax', 'payable', 'status'],
  payments: ['invoice_id', 'amount', 'direction', 'paid_at'],
  audit_notes: ['entity', 'note', 'at'],
};

const INTEGER_COLUMNS = new Set([
  'qty',
  'unit_price',
  'approved_total',
  'discount',
  'net',
  'tax',
  'payable',
  'amount',
]);

function targetTableFor(entity, field) {
  // Spec gap #4: a note always lands in audit_notes, keyed by the ledger entity.
  if (field === 'note') return 'audit_notes';

  for (const [prefix, table] of PREFIX_TABLES) {
    if (entity.startsWith(prefix)) return table;
  }
  throw new Error(`gateway: cannot resolve a table for entity "${entity}"`);
}

function assertWritableColumn(table, field) {
  const columns = TABLE_COLUMNS[table];
  if (!columns || !columns.includes(field)) {
    throw new Error(`gateway: "${field}" is not a writable column on ${table}`);
  }
}

// ---------------------------------------------------------------------------
// Authorisation
// ---------------------------------------------------------------------------

function assertPermission(agent, table, tool, field) {
  const permissions = String(agent.permissions || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  if (permissions.includes('*') || permissions.includes(table)) return;

  // Spec gap #3: PayBot may mark an invoice paid even though it only holds
  // `payments`. This is the single explicit exception; everything else is
  // rejected.
  const markPaidException =
    tool === 'mark_paid' &&
    table === 'invoices' &&
    field === 'status' &&
    agent.id === 'AG-PAY';

  if (markPaidException) return;

  throw new Error(
    `gateway: agent ${agent.id} has no permission to write ${table}.${field}`
  );
}

// ---------------------------------------------------------------------------
// World writes
// ---------------------------------------------------------------------------

function coerceValue(field, value) {
  if (value === null || value === undefined) return value;
  return INTEGER_COLUMNS.has(field) ? Number(value) : value;
}

function defaultsFor(table, entity, field, value, source_doc, at) {
  switch (table) {
    case 'payments':
      return {
        id: entity,
        invoice_id: source_doc ?? '',
        amount: field === 'amount' ? Number(value) : 0,
        direction: 'debit',
        paid_at: at,
      };
    case 'invoices':
      return {
        id: entity,
        po_id: source_doc ?? '',
        qty: 0,
        unit_price: 0,
        discount: 0,
        net: 0,
        tax: 0,
        payable: 0,
        status: 'open',
      };
    case 'orders':
      return {
        id: entity,
        customer: '',
        qty: 0,
        unit_price: 0,
        approved_at: at,
      };
    case 'purchase_orders':
      return {
        id: entity,
        order_id: source_doc ?? '',
        qty: 0,
        unit_price: 0,
        approved_total: 0,
        discount_rate: 0,
        tax_rate: 0,
      };
    case 'receipts':
      return {
        id: entity,
        po_id: source_doc ?? '',
        qty: 0,
        received_at: at,
      };
    default:
      throw new Error(`gateway: no row defaults for ${table}`);
  }
}

function createRow(db, { table, entity, field, value, source_doc, at }) {
  const row = defaultsFor(table, entity, field, value, source_doc, at);
  row[field] = value;

  const columns = Object.keys(row);
  const sql =
    `INSERT INTO ${table} (${columns.join(', ')}) ` +
    `VALUES (${columns.map(() => '?').join(', ')})`;
  db.prepare(sql).run(...columns.map((column) => row[column]));
}

function applyWorldWrite(db, { table, entity, field, value, source_doc, at, seq }) {
  // audit_notes is append-only: every note is its own AN-<seq> row.
  if (table === 'audit_notes') {
    db.prepare(
      'INSERT INTO audit_notes (id, entity, note, at) VALUES (?, ?, ?, ?)'
    ).run(`AN-${seq}`, entity, String(value), at);
    return;
  }

  const stored = coerceValue(field, value);
  const exists = db.prepare(`SELECT 1 AS present FROM ${table} WHERE id = ?`).get(entity);

  if (exists) {
    db.prepare(`UPDATE ${table} SET ${field} = ? WHERE id = ?`).run(stored, entity);
    return;
  }

  createRow(db, { table, entity, field, value: stored, source_doc, at });
}

// ---------------------------------------------------------------------------
// write()
// ---------------------------------------------------------------------------

export function write(db, input, options = {}) {
  const { token, tool, entity, field } = input;
  const { value, source_doc } = input;

  if (!token) throw new Error('gateway: a token is required');
  if (!tool) throw new Error('gateway: a tool name is required');
  if (!entity) throw new Error('gateway: an entity is required');
  if (!field) throw new Error('gateway: a field is required');

  // The token is the only way in. agent_id and authority come from this row,
  // never from the caller.
  const agent = db.prepare('SELECT * FROM agents WHERE token = ?').get(token);
  if (!agent) {
    throw new Error(`gateway: unknown token "${token}"`);
  }
  if (agent.status !== 'active') {
    throw new Error(
      `gateway: agent ${agent.id} is ${agent.status}, not active; write rejected`
    );
  }

  const table = targetTableFor(entity, field);
  assertWritableColumn(table, field);
  assertPermission(agent, table, tool, field);

  const at = options.at ?? new Date().toISOString();

  const run = db.transaction(() => {
    // `old` is only read when this (entity, field) has been written before.
    // A first write therefore records NULL even if a directly-seeded world row
    // already carried a value — that is what makes seq 6 a genuine first write.
    const prior = db
      .prepare(
        'SELECT seq FROM ledger WHERE entity = ? AND field = ? ORDER BY seq DESC LIMIT 1'
      )
      .get(entity, field);

    let old = null;
    if (prior && table !== 'audit_notes') {
      const current = db
        .prepare(`SELECT ${field} AS value FROM ${table} WHERE id = ?`)
        .get(entity);
      if (current && current.value !== null && current.value !== undefined) {
        old = String(current.value);
      }
    }

    const { nextSeq } = db
      .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS nextSeq FROM ledger')
      .get();

    const last = db.prepare('SELECT hash FROM ledger ORDER BY seq DESC LIMIT 1').get();
    const prev_hash = last ? last.hash : '0'.repeat(64);

    const newValue =
      value === null || value === undefined ? null : String(value);

    const hash = computeRowHash({
      prev_hash,
      seq: nextSeq,
      agent_id: agent.id,
      authority: agent.token,
      tool,
      entity,
      field,
      old,
      new: newValue,
      at,
      source_doc: source_doc ?? null,
    });

    applyWorldWrite(db, { table, entity, field, value, source_doc, at, seq: nextSeq });

    db.prepare(
      `INSERT INTO ledger
         (seq, agent_id, authority, tool, entity, field, old, new, at, source_doc, prev_hash, hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      nextSeq,
      agent.id,
      agent.token,
      tool,
      entity,
      field,
      old,
      newValue,
      at,
      source_doc ?? null,
      prev_hash,
      hash
    );

    // S4 rule-evaluation hook. S3 never supplies it.
    if (typeof options.evaluate === 'function') {
      options.evaluate(db, { seq: nextSeq, entity, field, agent_id: agent.id });
    }

    return {
      seq: nextSeq,
      hash,
      agent_id: agent.id,
      authority: agent.token,
      tool,
      entity,
      field,
      old,
      new: newValue,
    };
  });

  return run();
}
