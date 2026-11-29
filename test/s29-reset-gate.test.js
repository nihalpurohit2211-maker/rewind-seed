import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { resetWorld } from '../src/reset.js';

const dir = mkdtempSync(join(tmpdir(), 'rewind-reset-gate-'));
const opened = [];

async function fresh(name) {
  const db = open(join(dir, name));
  await seed(db);
  opened.push(db);
  return db;
}

after(() => {
  for (const db of opened) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

test('resetWorld without allow:true throws and leaves the ledger untouched', async () => {
  const db = await fresh('refused.db');

  const beforeHead = db.prepare('SELECT MAX(seq) AS seq FROM ledger').get().seq;
  const beforeRows = db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;

  assert.throws(() => resetWorld(db, { allow: false }), /allow/);

  const afterHead = db.prepare('SELECT MAX(seq) AS seq FROM ledger').get().seq;
  const afterRows = db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;
  assert.equal(afterHead, beforeHead);
  assert.equal(afterRows, beforeRows);

  // The refused reset must not have touched the append-only triggers either.
  const triggers = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND name IN ('ledger_no_update','ledger_no_delete')"
    )
    .all();
  assert.equal(triggers.length, 2);

  // And an in-place UPDATE is still refused by the trigger's append-only rule.
  assert.throws(
    () => db.prepare('UPDATE ledger SET new = ? WHERE seq = ?').run('tampered', beforeHead),
    /append-only/
  );
});

test('resetWorld with allow:true archives and reseeds 9 rows with both triggers', async () => {
  const db = await fresh('allowed.db');
  const archiveDir = join(dir, 'archive');

  const result = resetWorld(db, { archiveDir, allow: true });
  assert.equal(result.ok, true);

  const archives = readdirSync(archiveDir).filter((name) =>
    /^world-.*\.db$/.test(name)
  );
  assert.equal(archives.length, 1);

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, 9);

  const triggers = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'ledger_no_%' ORDER BY name"
    )
    .all();
  assert.deepEqual(
    triggers.map((row) => row.name),
    ['ledger_no_delete', 'ledger_no_update']
  );
});
