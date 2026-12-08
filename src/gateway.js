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

export const TOOL_REGISTRY = Object.freeze({
  update_invoice: Object.freeze(['agent_action', 'set_invoice', 'adjust_invoice']),
  set_tax_rate: Object.freeze([]),
  pay_invoice: Object.freeze([]),
  mark_paid: Object.freeze([]),
  approve_po: Object.freeze([]),
  receive_po: Object.freeze([]),
  update_order: Object.freeze([]),
  update_shipment: Object.freeze(['hold_shipment', 'release_shipment']),
  send_comms: Object.freeze(['hold_comms', 'draft_comms']),
  rollback_agent: Object.freeze([]),
  restore: Object.freeze([]),
  recompute: Object.freeze([]),
  reconstruct: Object.freeze([]),
  compensate: Object.freeze([]),
  note: Object.freeze([]),
  quarantine_agent: Object.freeze([]),
  release_agent: Object.freeze([]),
});

const TOOL_ALIAS_MAP = (() => {
  const map = new Map();
  for (const [canonical, aliases] of Object.entries(TOOL_REGISTRY)) {
    map.set(canonical, canonical);
    for (const alias of aliases) {
      map.set(alias, canonical);
    }
  }
  return map;
})();

export function resolveCanonicalTool(tool) {
  if (typeof tool !== 'string') return null;
  const normalized = tool.trim().toLowerCase();
  if (!normalized) return null;
  return TOOL_ALIAS_MAP.get(normalized) ?? null;
}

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
  invoices: ['qty', 'unit_price', 'discount', 'net', 'tax'],
  payments: ['invoice_id', 'amount', 'direction', 'paid_at'],
  audit_notes: ['entity', 'note', 'at'],
  agents: ['status'],
};

// Internal scenario/repair/execute callers may still update derived invoice fields.
const INTERNAL_TABLE_COLUMNS = {
  ...TABLE_COLUMNS,
  invoices: [...TABLE_COLUMNS.invoices, 'payable', 'status'],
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

function assertWritableColumn(table, field, internal = false) {
  const columns = (internal ? INTERNAL_TABLE_COLUMNS : TABLE_COLUMNS)[table];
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
    (tool === 'mark_paid' || tool === 'pay_invoice') &&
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
export const MAX_SOURCE_DOC_LENGTH = 2000;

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

function createInternalRow(db, { table, entity, field, stored, source_doc, at }) {
  if (table === 'payments') {
    const row = {
      id: entity,
      invoice_id: source_doc || 'INV-1042',
      amount: 0,
      direction: 'debit',
      paid_at: at,
      [field]: stored,
    };
    db.prepare(
      'INSERT INTO payments (id, invoice_id, amount, direction, paid_at) VALUES (?, ?, ?, ?, ?)'
    ).run(row.id, row.invoice_id, row.amount, row.direction, row.paid_at);
    return;
  }
  throw reject(
    REJECTION_REASONS.BAD_INPUT,
    `gateway: entity "${entity}" does not exist in table "${table}"`
  );
}

function applyWorldWrite(db, { table, entity, field, value, source_doc, at, seq, internal = false }) {
  // audit_notes is append-only: every note is its own AN-<seq> row.
  if (table === 'audit_notes') {
    db.prepare(
      'INSERT INTO audit_notes (id, entity, note, at) VALUES (?, ?, ?, ?)'
    ).run(`AN-${seq}`, entity, String(value), at);
    return;
  }

  const stored = coerceValue(field, value);
  const exists = db.prepare(`SELECT 1 AS present FROM ${table} WHERE id = ?`).get(entity);

  if (!exists) {
    if (internal) {
      createInternalRow(db, { table, entity, field, stored, source_doc, at });
      return;
    }
    throw reject(
      REJECTION_REASONS.BAD_INPUT,
      `gateway: entity "${entity}" does not exist in table "${table}"`
    );
  }

  db.prepare(`UPDATE ${table} SET ${field} = ? WHERE id = ?`).run(stored, entity);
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
  let canonicalTool;

  try {
    if (!token) {
      throw reject(REJECTION_REASONS.BAD_INPUT, 'gateway: a token is required');
    }
    if (!tool) {
      throw reject(REJECTION_REASONS.BAD_INPUT, 'gateway: a tool name is required');
    }
    if (typeof tool !== 'string' || tool.trim().length === 0) {
      throw reject(
        REJECTION_REASONS.BAD_INPUT,
        `gateway: tool must be a non-empty string, got ${typeof tool} ${JSON.stringify(tool)}`
      );
    }
    canonicalTool = resolveCanonicalTool(tool);
    if (!canonicalTool) {
      throw reject(REJECTION_REASONS.BAD_INPUT, `gateway: unknown tool "${tool}"`);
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
    sanitizeTextField(entity, 'entity');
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
    const entityPattern =
      table === 'agents' ? /^AG-[A-Z0-9_-]+$/ : /^[A-Z]+-\d+[A-Z0-9-]*(?:-[A-Z0-9]+)*$/;
    if (!entityPattern.test(entity)) {
      throw reject(
        REJECTION_REASONS.BAD_INPUT,
        `gateway: invalid entity id format "${entity}"`
      );
    }
    assertWritableColumn(table, field, options.internal === true);
    assertPermission(agent, table, canonicalTool, field);

    if (source_doc !== undefined && source_doc !== null) {
      const sanitizedDoc = sanitizeTextField(source_doc, 'source_doc');
      if (sanitizedDoc.length > MAX_SOURCE_DOC_LENGTH) {
        throw reject(
          REJECTION_REASONS.BAD_INPUT,
          `gateway: source_doc exceeds maximum length of ${MAX_SOURCE_DOC_LENGTH} characters (got ${sanitizedDoc.length})`
        );
      }
    }
    if (!NUMERIC_COLUMNS.has(field) && typeof value === 'string') {
      sanitizeTextField(value, field);
    }

    if (NUMERIC_COLUMNS.has(field)) {
      assertNumericValue(entity, field, value);
    }

    if (table === 'payments') {
      if (typeof source_doc !== 'string' || source_doc.trim().length === 0) {
        throw reject(
          REJECTION_REASONS.BAD_INPUT,
          `gateway: payments write for ${entity} requires source_doc`
        );
      }
    }

    if (table !== 'audit_notes' && table !== 'orders') {
      const exists = db.prepare(`SELECT 1 AS present FROM ${table} WHERE id = ?`).get(entity);
      if (!exists) {
        if (table === 'payments' && (canonicalTool === 'pay_invoice' || canonicalTool === 'mark_paid')) {
          const invoiceExists = db
            .prepare('SELECT 1 AS present FROM invoices WHERE id = ?')
            .get(source_doc.trim());
          if (!invoiceExists) {
            throw reject(
              REJECTION_REASONS.BAD_INPUT,
              `gateway: cannot create payment ${entity}; referenced invoice "${source_doc}" does not exist`
            );
          }
        } else {
          throw reject(
            REJECTION_REASONS.BAD_INPUT,
            `gateway: entity "${entity}" does not exist in ${table}`
          );
        }
      }
    }

    // P4-10: block_action_class check — refuse writes matching a blocked class.
    const rawActionClass = input.action_class;
    const explicitActionClass =
      rawActionClass !== undefined && rawActionClass !== null
        ? String(rawActionClass).trim().toLowerCase()
        : '';
    const derivedClass = String(actionClassFor(canonicalTool) || '').trim().toLowerCase();
    const rolePrefix = agent?.role ? String(agent.role).trim().toLowerCase() : '';
    const domainPrefix =
      AGENT_DOMAIN_PREFIX[agent?.id] ||
      TOOL_DOMAIN_PREFIX[canonicalTool] ||
      '';
    const toolLower = canonicalTool.toLowerCase();
    const candidates = [...new Set([
      explicitActionClass,
      derivedClass,
      rolePrefix && derivedClass ? `${rolePrefix}.${derivedClass}` : '',
      rolePrefix && toolLower ? `${rolePrefix}.${toolLower}` : '',
      domainPrefix && derivedClass ? `${domainPrefix}.${derivedClass}` : '',
      domainPrefix && toolLower ? `${domainPrefix}.${toolLower}` : '',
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
          tool: canonicalTool,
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
      tool: canonicalTool ?? tool,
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
      tool: canonicalTool,
      entity,
      field,
      old,
      new: newValue,
      at,
      source_doc: source_doc ?? null,
    });

    applyWorldWrite(db, {
      table,
      entity,
      field,
      value,
      source_doc,
      at,
      seq: nextSeq,
      internal: options.internal === true,
    });

    db.prepare(
      `INSERT INTO ledger
         (seq, agent_id, authority, tool, entity, field, old, new, at, source_doc, prev_hash, hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      nextSeq,
      agent.id,
      authority,
      canonicalTool,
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
      tool: canonicalTool,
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
    tool: canonicalTool,
  });

  return result;
}
