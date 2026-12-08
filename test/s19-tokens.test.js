import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { open } from '../src/db.js';
import { seed, FIXTURE_TOKENS } from '../src/seed.js';
import { write } from '../src/gateway.js';
import { hashToken, authorityOf } from '../src/tokens.js';
import { migrations } from '../migrations/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const dir = mkdtempSync(join(tmpdir(), 'rewind-tokens-'));
const opened = [];

async function fresh(name) {
  const db = open(join(dir, `${name}.db`));
  await seed(db);
  opened.push(db);
  return db;
}

after(() => {
  for (const db of opened) {
    try {
      db.close();
    } catch {
      // already closed by a test
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

test('after seed every agents.token is a keyed hash and none is plaintext', async () => {
  const db = await fresh('seed');

  const rows = db.prepare('SELECT id, token FROM agents ORDER BY id').all();
  assert.equal(rows.length, 7);
  const plaintext = new Set(Object.values(FIXTURE_TOKENS));
  for (const row of rows) {
    assert.match(row.token, /^h1:[0-9a-f]{64}$/, `${row.id} token should be hashed`);
    assert.equal(plaintext.has(row.token), false, `${row.id} token must not be plaintext`);
  }
});

test('a fixture plaintext token authenticates and the ledger stores only a hash prefix', async () => {
  const db = await fresh('write');

  const result = write(db, {
    token: FIXTURE_TOKENS['AG-BILL'],
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'tax',
    value: 2916,
    source_doc: 'PO-1042',
  });

  assert.equal(result.agent_id, 'AG-BILL');
  const stored = db.prepare("SELECT token FROM agents WHERE id = 'AG-BILL'").get();
  const row = db.prepare('SELECT authority FROM ledger WHERE seq = ?').get(result.seq);
  assert.equal(row.authority, authorityOf(stored.token));
  assert.match(row.authority, /^h1:[0-9a-f]{12}$/);
  assert.equal(row.authority.includes('tok_'), false);
});

test('a v1 database with plaintext tokens is upgraded on open and still authenticates', async () => {
  const path = join(dir, 'legacy.db');
  const raw = new Database(path);
  raw.exec(readFileSync(new URL('../src/schema.sql', import.meta.url), 'utf8'));
  raw
    .prepare(
      'INSERT INTO agents (id, name, role, status, token, permissions) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run('AG-LEGACY', 'LegacyBot', 'test', 'active', 'tok_legacy_0001', '*');
  raw
    .prepare(
      'INSERT INTO orders (id, customer, qty, unit_price, approved_at) VALUES (?, ?, ?, ?, ?)'
    )
    .run('ORD-9999', 'LegacyCorp', 1, 100, '2026-01-01T00:00:00Z');
  raw.pragma('user_version = 1');
  raw.close();

  const db = open(path);
  opened.push(db);
  assert.equal(db.pragma('user_version', { simple: true }), migrations.at(-1).id);

  const stored = db.prepare("SELECT token FROM agents WHERE id = 'AG-LEGACY'").get();
  assert.match(stored.token, /^h1:[0-9a-f]{64}$/);
  assert.notEqual(stored.token, 'tok_legacy_0001');

  const result = write(db, {
    token: 'tok_legacy_0001',
    tool: 'update_order',
    entity: 'ORD-9999',
    field: 'qty',
    value: 5,
  });
  assert.equal(result.agent_id, 'AG-LEGACY');
  assert.equal(result.authority, authorityOf(stored.token));
});

test('rotating AG-PAY rejects the old token and accepts the new one', async () => {
  const db = await fresh('rotate');
  db.close();

  const path = join(dir, 'rotate.db');
  const out = execFileSync(process.execPath, ['scripts/rotate-token.js', 'AG-PAY'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, DB_PATH: path, LOG_LEVEL: 'error' },
  });
  const match = out.match(/^AG-PAY new token: (\S+)$/m);
  assert.ok(match, `rotation output should name the new token: ${out}`);
  const newToken = match[1];
  assert.notEqual(newToken, FIXTURE_TOKENS['AG-PAY']);

  const reopened = open(path);
  opened.push(reopened);
  reopened
    .prepare(
      'INSERT INTO payments (id, invoice_id, amount, direction, paid_at) VALUES (?, ?, ?, ?, ?)'
    )
    .run('PAY-1042', 'INV-1042', 19116, 'debit', '2026-01-01T00:00:00Z');

  assert.throws(
    () =>
      write(reopened, {
        token: FIXTURE_TOKENS['AG-PAY'],
        tool: 'pay_invoice',
        entity: 'PAY-1042',
        field: 'amount',
        value: 1,
        source_doc: 'INV-1042',
      }),
    (error) => {
      assert.equal(error.reason, 'unknown_token');
      return true;
    }
  );

  const result = write(reopened, {
    token: newToken,
    tool: 'pay_invoice',
    entity: 'PAY-1042',
    field: 'amount',
    value: 1,
    source_doc: 'INV-1042',
  });
  assert.equal(result.agent_id, 'AG-PAY');
});
