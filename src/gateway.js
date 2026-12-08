import { createHash } from 'node:crypto';
import { log } from './log.js';
import { hashToken, authorityOf } from './tokens.js';
import { isBlocked } from './engine/block.js';

// ---------------------------------------------------------------------------
// Rejections
//
// A rejected write always carries one of these four reasons, both as the
// `reason` property on the thrown error and in the `write.rejected` log line.
// ---------------------------------------------------------------------------

export const REJECTION_REASONS = Object.freeze({
  UNKNOWN_TOKEN: 'unknown_token',
  AGENT_QUARANTINED: 'agent_quarantined',
  NO_PERMISSION: 'no_permission',
  BAD_INPUT: 'bad_input',
  BLOCKED_BY_POLICY: 'blocked_by_policy',
});

const REJECTION_REASON_VALUES = new Set(Object.values(REJECTION_REASONS));

export function actionClassFor(tool) {
  switch (tool) {
    case 'pay_invoice':
    case 'mark_paid':
      return 'payment';
    case 'rollback_agent':
    case 'restore':
      return 'restore';
    case 'recompute':
      return 'recompute';
    case 'reconstruct':
      return 'reconstruct';
    case 'compensate':
      return 'compensate';
    default:
      return tool;
  }
}

const AGENT_DOMAIN_PREFIX = Object.freeze({
  'AG-BILL': 'billing',
  'AG-ORD': 'orders',
  'AG-PAY': 'payments',
  'AG-AUD': 'audit',
});

const TOOL_DOMAIN_PREFIX = Object.freeze({
  update_invoice: 'billing',
  approve_po: 'orders',
  receive_po: 'orders',
  pay_invoice: 'payments',
  mark_paid: 'payments',
});

const TABLE_ACTION_CLASSES = Object.freeze({
  invoices: ['update_invoice', 'billing.update_invoice'],
  orders: ['update_order', 'orders.update_order'],
  payments: ['pay_invoice', 'payment', 'payments.pay_invoice'],
  shipments: ['update_shipment', 'shipping.update_shipment'],
  comms: ['send_comms', 'comms.send_comms'],
});

function reject(reason, message) {
  const error = new Error(message);
  error.reason = reason;
  return error;
}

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

export const rowHash = computeRowHash;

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
  purchase_orders: ['order_id', 'qty', 'unit_price', 'approved_total'],
  receipts: ['po_id', 'qty', 'received_at'],
  invoices: ['qty', 'unit_price', 'discount', 'net', 'tax', 'payable', 'status'],
  payments: ['invoice_id', 'amount', 'direction', 'paid_at'],
  audit_notes: ['entity', 'note', 'at'],
  agents: ['status'],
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

// Every column whose value must be numeric, whether it is stored as INTEGER or
// REAL. The rates are REAL on purchase_orders (schema §5) but are validated
// exactly like the integer money columns.
const NUMERIC_COLUMNS = new Set([...INTEGER_COLUMNS, 'discount_rate', 'tax_rate']);

function targetTableFor(entity, field) {
  // Spec gap #4: a note always lands in audit_notes, keyed by the ledger entity.
  if (field === 'note') return 'audit_notes';

  // System actors are keyed by agent id (AG-...) and their status is writable
  // through the gateway so quarantine/release are ledgered (P2-05).
  if (entity.startsWith('AG-') && field === 'status') return 'agents';

  for (const [prefix, table] of PREFIX_TABLES) {
    if (entity.startsWith(prefix)) return table;
  }
  throw reject(
    REJECTION_REASONS.BAD_INPUT,
    `gateway: cannot resolve a table for entity "${entity}"`
  );
}

function assertWritableColumn(table, field) {
  const columns = TABLE_COLUMNS[table];
  if (!columns || !columns.includes(field)) {
    throw reject(
      REJECTION_REASONS.BAD_INPUT,
      `gateway: "${field}" is not a writable column on ${table}`
    );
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

  throw reject(
    REJECTION_REASONS.NO_PERMISSION,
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

// ---------------------------------------------------------------------------
// Input sanitization & numeric bounds
// ---------------------------------------------------------------------------

export const MAX_QTY = 100000;
export const MAX_AMOUNT = 100000000;

const NON_NEGATIVE_COLUMNS = new Set(['qty', 'discount', 'tax', 'payable', 'amount']);
const AMOUNT_COLUMNS = new Set([
  'unit_price',
  'approved_total',
  'discount',
  'net',
  'tax',
  'payable',
  'amount',
]);

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const INJECTION_PATTERNS = [
  /<script/i,
  /\bjavascript\s*:/i,
  /\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above)\s+instructions\b/i,
  /(?:^|[\s\n])system\s*:/i,
  /<\|(?:im_start|im_end|system|user|assistant)\|>/i,
  /\[\/?INST\]/i,
  /<<\/?SYS>>/i,
];

export function sanitizeTextField(value, fieldName = 'text') {
  if (value === null || value === undefined) return value;

  const str = typeof value === 'string' ? value : String(value);
  const ctrlMatch = CONTROL_CHAR_RE.exec(str);
  if (ctrlMatch) {
    const code = ctrlMatch[0].charCodeAt(0).toString(16).padStart(2, '0');
    throw reject(
      REJECTION_REASONS.BAD_INPUT,
      `gateway: ${fieldName} contains disallowed control character (0x${code})`
    );
  }

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(str)) {
      throw reject(
        REJECTION_REASONS.BAD_INPUT,
        `gateway: ${fieldName} contains disallowed instruction-injection payload (got ${JSON.stringify(str.slice(0, 80))})`
      );
    }
  }

  return str;
}

// A numeric column accepts a finite number or a string that parses to one.
// Empty/whitespace strings, booleans, and NaN/Infinity are bad input and are
// rejected before the transaction opens.
function assertNumericValue(entity, field, value) {
  if (value === null || value === undefined) return;

  const isEmptyString = typeof value === 'string' && value.trim() === '';
  const isBoolean = typeof value === 'boolean';
  const num = Number(value);
  const isFiniteNumber = !isEmptyString && !isBoolean && Number.isFinite(num);

  if (!isFiniteNumber) {
    throw reject(
      REJECTION_REASONS.BAD_INPUT,
      `gateway: value "${value}" for ${entity}.${field} is not a number`
    );
  }

  if (!Number.isInteger(num)) {
    throw reject(
      REJECTION_REASONS.BAD_INPUT,
      `gateway: value ${num} for ${entity}.${field} must be an integer`
    );
  }

  if (NON_NEGATIVE_COLUMNS.has(field) && num < 0) {
    throw reject(
      REJECTION_REASONS.BAD_INPUT,
      `gateway: value ${num} for ${entity}.${field} must be non-negative`
    );
  }

  if (field === 'qty' && num > MAX_QTY) {
    throw reject(
      REJECTION_REASONS.BAD_INPUT,
      `gateway: value ${num} for ${entity}.${field} exceeds MAX_QTY (${MAX_QTY})`
    );
  }

  if (AMOUNT_COLUMNS.has(field) && Math.abs(num) > MAX_AMOUNT) {
    throw reject(
      REJECTION_REASONS.BAD_INPUT,
      `gateway: value ${num} for ${entity}.${field} exceeds MAX_AMOUNT (${MAX_AMOUNT})`
    );
  }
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

  // Steps 1-3 of T§3 — token resolution, status, permission, and input
  // validation — stay outside the transaction: a rejection writes nothing, so
  // there is nothing to roll back. Every rejection carries a `reason` and is
  // logged once, here.
  let agent;
  let table;

  try {
    if (!token) {
      throw reject(REJECTION_REASONS.BAD_INPUT, 'gateway: a token is required');
    }
    if (!tool) {
      throw reject(REJECTION_REASONS.BAD_INPUT, 'gateway: a tool name is required');
    }
    if (!entity) {
      throw reject(REJECTION_REASONS.BAD_INPUT, 'gateway: an entity is required');
    }
    if (typeof entity !== 'string' || entity.length === 0) {
      throw reject(
        REJECTION_REASONS.BAD_INPUT,
        `gateway: entity must be a non-empty string, got ${typeof entity} ${JSON.stringify(entity)}`
      );
    }
    if (!field) {
      throw reject(REJECTION_REASONS.BAD_INPUT, 'gateway: a field is required');
    }
    if (typeof field !== 'string' || field.length === 0) {
      throw reject(
        REJECTION_REASONS.BAD_INPUT,
        `gateway: field must be a non-empty string, got ${typeof field} ${JSON.stringify(field)}`
      );
    }

    // The token is the only way in. agent_id and authority come from this row,
    // never from the caller. Only the keyed hash is stored, so the presented
    // token is hashed before the lookup.
    agent = db.prepare('SELECT * FROM agents WHERE token = ?').get(hashToken(token));
    if (!agent) {
      throw reject(
        REJECTION_REASONS.UNKNOWN_TOKEN,
        `gateway: unknown token "${token}"`
      );
    }
    if (agent.status !== 'active') {
      throw reject(
        REJECTION_REASONS.AGENT_QUARANTINED,
        `gateway: agent ${agent.id} is ${agent.status}, not active; write rejected`
      );
    }

    table = targetTableFor(entity, field);
    assertWritableColumn(table, field);
    assertPermission(agent, table, tool, field);

    if (source_doc !== undefined && source_doc !== null) {
      sanitizeTextField(source_doc, 'source_doc');
    }
    if (!NUMERIC_COLUMNS.has(field) && typeof value === 'string') {
      sanitizeTextField(value, field);
    }

    if (NUMERIC_COLUMNS.has(field)) {
      assertNumericValue(entity, field, value);
    }

    // P4-10: block_action_class check — refuse writes matching a blocked class.
    const rawActionClass = input.action_class;
    const explicitActionClass =
      rawActionClass !== undefined && rawActionClass !== null
        ? String(rawActionClass).trim().toLowerCase()
        : '';
    const derivedClass = String(actionClassFor(tool) || '').trim().toLowerCase();
    const rolePrefix = agent?.role ? String(agent.role).trim().toLowerCase() : '';
    const domainPrefix =
      AGENT_DOMAIN_PREFIX[agent?.id] ||
      TOOL_DOMAIN_PREFIX[String(tool || '').trim().toLowerCase()] ||
      '';
    const toolLower = tool ? String(tool).trim().toLowerCase() : '';
    const candidates = [...new Set([
      explicitActionClass,
      derivedClass,
      rolePrefix && derivedClass ? `${rolePrefix}.${derivedClass}` : '',
      rolePrefix && toolLower ? `${rolePrefix}.${toolLower}` : '',
      domainPrefix && derivedClass ? `${domainPrefix}.${derivedClass}` : '',
      domainPrefix && toolLower ? `${domainPrefix}.${toolLower}` : '',
      ...(TABLE_ACTION_CLASSES[table] || []),
    ].filter(Boolean))];
    for (const actionClass of candidates) {
      const blocked = isBlocked(db, { action_class: actionClass, entity, field });
      if (blocked.blocked) {
        const error = new Error(
          `gateway: write blocked by action class "${actionClass}" (${blocked.block.mode}: ${blocked.block.reason})`
        );
        error.reason = 'blocked_by_policy';
        error.blockedBy = blocked.block;
        log('warn', 'write.rejected', {
          reason: 'blocked_by_policy',
          agent_id: agent?.id,
          entity,
          field,
          tool,
          block: blocked.block,
        });
        throw error;
      }
    }
  } catch (error) {
    // Only a rejection we built is logged and annotated. An infrastructure or
    // DB error carries no reason: rethrow it untouched so it is never mistaken
    // for a bad_input rejection.
    if (!REJECTION_REASON_VALUES.has(error?.reason)) throw error;
    log('warn', 'write.rejected', {
      reason: error.reason,
      agent_id: agent?.id,
      entity,
      field,
      tool,
    });
    throw error;
  }

  const at = options.at ?? new Date().toISOString();

  // Steps 4-7 of T§3 — read old, write the world, append the ledger row,
  // evaluate rules and open/close alerts — are one immediate transaction. A
  // failure anywhere in the block leaves no trace: the world row, the ledger
  // row, and any alert change all roll back together.
  const result = db.transaction(() => {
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

    // D4: the ledger records a prefix of the stored hash, never the plaintext
    // token or a prefix of it.
    const authority = authorityOf(agent.token);

    const hash = computeRowHash({
      prev_hash,
      seq: nextSeq,
      agent_id: agent.id,
      authority,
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
      authority,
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
      authority,
      tool,
      entity,
      field,
      old,
      new: newValue,
    };
  }).immediate();

  log('info', 'write.ok', {
    seq: result.seq,
    agent_id: result.agent_id,
    entity,
    field,
    tool,
  });

  return result;
}
