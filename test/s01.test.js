import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../src/db.js';

test('schema applies and creates seventeen user tables', () => {
  const db = open(':memory:');
  // ledger.seq uses AUTOINCREMENT, so SQLite also creates its internal
  // sqlite_sequence table. Exclude sqlite_% so we count the user tables.
  const { n } = db
    .prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    )
    .get();
  assert.equal(n, 17);
  db.close();
});
