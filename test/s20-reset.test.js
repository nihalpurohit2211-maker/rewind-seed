import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { verifyChain } from '../src/receipt.js';
import { resetWorld } from '../src/reset.js';

const dir = mkdtempSync(join(tmpdir(), 'rewind-reset-'));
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

test('UPDATE ledger is rejected as append-only', async () => {
  const db = await fresh('update.db');

  assert.throws(
    () => db.prepare("UPDATE ledger SET new = 'x' WHERE seq = 1").run(),
    /ledger is append-only/
  );
});

test('DELETE FROM ledger is rejected as append-only', async () => {
  const db = await fresh('delete.db');

  assert.throws(
    () => db.prepare('DELETE FROM ledger WHERE seq = 1').run(),
    /ledger is append-only/
  );
});

test('resetWorld archives the file DB, then rebuilds a verified 9-row ledger with both triggers [OPS-05]', async () => {
  const db = await fresh('reset.db');
  const archiveDir = join(dir, 'archive');

  const oldHead = db.prepare('SELECT MAX(seq) AS seq FROM ledger').get().seq;
  assert.equal(oldHead, 9);

  const result = resetWorld(db, { archiveDir, allow: true });
  assert.equal(result.ok, true);

  const archives = readdirSync(archiveDir).filter((name) =>
    /^world-.*\.db$/.test(name)
  );
  assert.equal(archives.length, 1);

  const archive = new Database(join(archiveDir, archives[0]), {
    readonly: true,
  });
  try {
    assert.equal(archive.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, 9);
    assert.equal(
      archive.prepare('SELECT MAX(seq) AS seq FROM ledger').get().seq,
      oldHead
    );
  } finally {
    archive.close();
  }

  const chain = verifyChain(db);
  assert.equal(chain.intact, true);
  assert.equal(chain.rows, 9);
  assert.equal(chain.head_seq, 9);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, 9);
  assert.equal(db.prepare('SELECT MIN(seq) AS seq FROM ledger').get().seq, 1);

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
