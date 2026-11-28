CREATE TABLE agents (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,
  status TEXT NOT NULL, token TEXT NOT NULL UNIQUE, permissions TEXT NOT NULL
);
CREATE TABLE orders (
  id TEXT PRIMARY KEY, customer TEXT NOT NULL, qty INTEGER NOT NULL,
  unit_price INTEGER NOT NULL, approved_at TEXT NOT NULL
);
CREATE TABLE purchase_orders (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, qty INTEGER NOT NULL,
  unit_price INTEGER NOT NULL, approved_total INTEGER NOT NULL,
  discount_rate REAL NOT NULL, tax_rate REAL NOT NULL
);
CREATE TABLE receipts (
  id TEXT PRIMARY KEY, po_id TEXT NOT NULL, qty INTEGER NOT NULL, received_at TEXT NOT NULL
);
CREATE TABLE invoices (
  id TEXT PRIMARY KEY, po_id TEXT NOT NULL, qty INTEGER NOT NULL,
  unit_price INTEGER NOT NULL, discount INTEGER NOT NULL, net INTEGER NOT NULL,
  tax INTEGER NOT NULL, payable INTEGER NOT NULL, status TEXT NOT NULL
);
CREATE TABLE payments (
  id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, amount INTEGER NOT NULL,
  direction TEXT NOT NULL DEFAULT 'debit', paid_at TEXT NOT NULL
);
CREATE TABLE audit_notes (
  id TEXT PRIMARY KEY, entity TEXT NOT NULL, note TEXT NOT NULL, at TEXT NOT NULL
);
CREATE TABLE ledger (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL, authority TEXT NOT NULL, tool TEXT NOT NULL,
  entity TEXT NOT NULL, field TEXT NOT NULL, old TEXT, new TEXT,
  at TEXT NOT NULL, source_doc TEXT,
  prev_hash TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE TABLE alerts (
  id TEXT PRIMARY KEY, rule_id TEXT NOT NULL, entity TEXT NOT NULL, field TEXT NOT NULL,
  first_bad_seq INTEGER NOT NULL, opened_at TEXT NOT NULL, status TEXT NOT NULL
);
CREATE TABLE incidents (
  id TEXT PRIMARY KEY, alert_id TEXT NOT NULL, repaired_field TEXT NOT NULL,
  repaired_seq INTEGER NOT NULL, preserved INTEGER NOT NULL,
  recomputed INTEGER NOT NULL, lost INTEGER NOT NULL,
  receipt TEXT NOT NULL, closed_at TEXT NOT NULL
);
