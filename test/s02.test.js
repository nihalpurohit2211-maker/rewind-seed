import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const dataDir = join(repoRoot, 'data');
const dbPath = join(dataDir, 'test.db');

rmSync(dbPath, { force: true });
mkdirSync(dataDir, { recursive: true });

const db = open(dbPath);
await seed(db);

function invoice(id) {
  return db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
}

function totalRows(d) {
  const tables = ['agents', 'orders', 'purchase_orders', 'receipts', 'invoices'];
  return tables.reduce(
    (sum, table) => sum + d.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n,
    0
  );
}

test('INV-1042 unit_price is 450', () => {
  assert.equal(invoice('INV-1042').unit_price, 450);
});

test('INV-1042 discount is 1800', () => {
  assert.equal(invoice('INV-1042').discount, 1800);
});

test('INV-1042 net is 16200', () => {
  assert.equal(invoice('INV-1042').net, 16200);
});

test('INV-1042 tax is 2916', () => {
  assert.equal(invoice('INV-1042').tax, 2916);
});

test('INV-1042 payable is 19116', () => {
  assert.equal(invoice('INV-1042').payable, 19116);
});

test('INV-1017 net is 8100', () => {
  assert.equal(invoice('INV-1017').net, 8100);
});

test('INV-1017 payable is 9558', () => {
  assert.equal(invoice('INV-1017').payable, 9558);
});

test('seed twice leaves the same total row count', async () => {
  const fresh = open(':memory:');
  await seed(fresh);
  const before = totalRows(fresh);
  await seed(fresh);
  const after = totalRows(fresh);
  assert.equal(after, before);
  fresh.close();
});
