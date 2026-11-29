import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { open } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { migrations } from '../migrations/index.js';

const LATEST = migrations.at(-1).id;

const dir = mkdtempSync(join(tmpdir(), 'rewind-migrate-'));
const schema = readFileSync(new URL('../src/schema.sql', import.meta.url), 'utf8');

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

function userTables(db) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);
}

test('fresh file database migrates to the last migration and has 10 tables', () => {
  const db = open(join(dir, 'fresh.db'));
  try {
    assert.equal(db.pragma('user_version', { simple: true }), LATEST);
    assert.equal(userTables(db).length, 10);
  } finally {
    db.close();
  }
});

test('legacy v0 database with baseline tables is adopted and its ledger row survives', () => {
  const path = join(dir, 'legacy.db');
  const raw = new Database(path);
  raw.exec(schema);
  raw
    .prepare(
      'INSERT INTO ledger (agent_id, authority, tool, entity, field, old, new, at, source_doc, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run('A-1', 'authority', 'set_field', 'invoices', 'qty', '1', '2', '2026-01-01T00:00:00Z', 'doc', 'genesis', 'hash-1');
  raw.pragma('user_version = 0');
  raw.close();

  const db = open(path);
  try {
    assert.equal(db.pragma('user_version', { simple: true }), LATEST);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, 1);
  } finally {
    db.close();
  }
});

test('v0 database with an unknown table is refused', () => {
  const path = join(dir, 'unknown.db');
  const db = new Database(path);
  try {
    db.exec(schema);
    db.exec('CREATE TABLE foo (id TEXT PRIMARY KEY)');
    db.pragma('user_version = 0');
    assert.throws(() => migrate(db), /unrecognised database/);
  } finally {
    db.close();
  }
});

test('reopening the same file is a no-op', () => {
  const path = join(dir, 'reopen.db');
  const first = open(path);
  const version = first.pragma('user_version', { simple: true });
  const tables = userTables(first).join(',');
  first.close();

  const second = open(path);
  try {
    assert.equal(second.pragma('user_version', { simple: true }), version);
    assert.equal(userTables(second).join(','), tables);
  } finally {
    second.close();
  }
});

test('a failing migration rolls back the version and its DDL', () => {
  const path = join(dir, 'failing.db');
  const db = new Database(path);
  try {
    assert.equal(db.pragma('user_version', { simple: true }), 0);
    const list = [
      {
        id: 1,
        name: 'boom',
        up(d) {
          d.exec('CREATE TABLE partial (id TEXT PRIMARY KEY)');
          throw new Error('boom');
        },
      },
    ];
    assert.throws(() => migrate(db, {}, list), /boom/);
    assert.equal(db.pragma('user_version', { simple: true }), 0);
    assert.equal(userTables(db).includes('partial'), false);
  } finally {
    db.close();
  }
});
