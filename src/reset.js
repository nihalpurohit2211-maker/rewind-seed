// ---------------------------------------------------------------------------
// World reset (D3)
//
// A reset is explicit and archived. Before touching the live world, a file
// database is copied with `VACUUM INTO` (outside any transaction), so the old
// ledger survives as a readable archive. The wipe itself is one transaction:
// the append-only triggers are dropped only inside it, every user table is
// emptied, the seed is replayed, and the triggers are recreated before commit.
// A throw anywhere rolls the wipe back and the `finally` re-checks the triggers.
// ---------------------------------------------------------------------------

import {
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { seedSync } from './seed.js';
import { log } from './log.js';
import {
  CREATE_UPDATE_TRIGGER,
  CREATE_DELETE_TRIGGER,
} from '../migrations/0003_ledger_append_only.js';

const ARCHIVE_KEEP = 5;

const CREATE_UPDATE_IF_MISSING = CREATE_UPDATE_TRIGGER.replace(
  'CREATE TRIGGER ledger_no_update',
  'CREATE TRIGGER IF NOT EXISTS ledger_no_update'
);
const CREATE_DELETE_IF_MISSING = CREATE_DELETE_TRIGGER.replace(
  'CREATE TRIGGER ledger_no_delete',
  'CREATE TRIGGER IF NOT EXISTS ledger_no_delete'
);

const CREATE_CONTROL_UPDATE_TRIGGER =
  "CREATE TRIGGER control_events_no_update BEFORE UPDATE ON control_events BEGIN SELECT RAISE(ABORT,'control_events is append-only'); END";
const CREATE_CONTROL_DELETE_TRIGGER =
  "CREATE TRIGGER control_events_no_delete BEFORE DELETE ON control_events BEGIN SELECT RAISE(ABORT,'control_events is append-only'); END";
const CREATE_CONTROL_UPDATE_IF_MISSING = CREATE_CONTROL_UPDATE_TRIGGER.replace(
  'CREATE TRIGGER control_events_no_update',
  'CREATE TRIGGER IF NOT EXISTS control_events_no_update'
);
const CREATE_CONTROL_DELETE_IF_MISSING = CREATE_CONTROL_DELETE_TRIGGER.replace(
  'CREATE TRIGGER control_events_no_delete',
  'CREATE TRIGGER IF NOT EXISTS control_events_no_delete'
);

// UTC, filename-safe: 2026-11-29T12:34:56.789Z -> 20261129T123456789.
function compactUtcStamp(date = new Date()) {
  return date.toISOString().replace(/[-:.]/g, '').replace('Z', '');
}

function userTables(db) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    )
    .all()
    .map((row) => row.name);
}

function triggerCount(db) {
  return db
    .prepare(
      "SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND (name LIKE 'ledger_no_%' OR name LIKE 'control_events_no_%')"
    )
    .get().n;
}

function dropTriggers(db) {
  db.exec(
    'DROP TRIGGER IF EXISTS ledger_no_update; DROP TRIGGER IF EXISTS ledger_no_delete; DROP TRIGGER IF EXISTS control_events_no_update; DROP TRIGGER IF EXISTS control_events_no_delete;'
  );
}

function hasControlEventsTable(db) {
  return Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='control_events'")
      .get()
  );
}

function createTriggers(db) {
  db.exec(`${CREATE_UPDATE_TRIGGER}; ${CREATE_DELETE_TRIGGER};`);
  if (hasControlEventsTable(db)) {
    db.exec(`${CREATE_CONTROL_UPDATE_TRIGGER}; ${CREATE_CONTROL_DELETE_TRIGGER};`);
  }
}

function ensureTriggers(db) {
  db.exec(`${CREATE_UPDATE_IF_MISSING}; ${CREATE_DELETE_IF_MISSING};`);
  if (hasControlEventsTable(db)) {
    db.exec(`${CREATE_CONTROL_UPDATE_IF_MISSING}; ${CREATE_CONTROL_DELETE_IF_MISSING};`);
  }
}

function pruneArchives(archiveDir, keep = ARCHIVE_KEEP) {
  const files = readdirSync(archiveDir)
    .filter((name) => /^world-.*\.db$/.test(name))
    .map((name) => {
      const path = join(archiveDir, name);
      return { path, mtime: statSync(path).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime || b.path.localeCompare(a.path));

  for (const file of files.slice(keep)) {
    unlinkSync(file.path);
  }
}

function archiveWorld(db, archiveDir) {
  mkdirSync(archiveDir, { recursive: true });
  const stamp = compactUtcStamp();
  const suffix = randomBytes(2).toString('hex');
  const target = join(archiveDir, `world-${stamp}-${suffix}.db`);

  // VACUUM INTO must run outside a transaction and fails if the file exists.
  db.prepare('VACUUM INTO ?').run(target);
  pruneArchives(archiveDir);
  return target;
}

/**
 * Archive (file DBs only) and rebuild the demo world in place.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ archiveDir?: string, allow?: boolean, tokenSecret?: string, adminToken?: string }} [options]
 * @returns {{ ok: true, seeded: boolean, rows: number }}
 */
export function resetWorld(db, { archiveDir, allow, tokenSecret, adminToken } = {}) {
  // The ALLOW_RESET gate lives here, not only in the tool handlers: a refused
  // reset throws before any archive, delete or seed work, leaving the DB intact.
  if (allow !== true) {
    throw new Error(
      `reset: resetWorld requires allow:true (ALLOW_RESET); got ${allow}`
    );
  }

  if (archiveDir && db.name !== ':memory:') {
    archiveWorld(db, archiveDir);
  }

  let result;
  try {
    const reset = db.transaction(() => {
      dropTriggers(db);
      for (const table of userTables(db)) {
        db.prepare(`DELETE FROM ${table}`).run();
      }
      db.prepare('DELETE FROM sqlite_sequence').run();
      const seeded = seedSync(db, { tokenSecret, adminToken });
      createTriggers(db);
      return seeded;
    });
    result = reset.immediate();
  } finally {
    // A throwing seed rolls the transaction back (triggers included), but never
    // trust that: recreate any trigger that is missing before re-checking.
    ensureTriggers(db);
    const expectedTriggers = hasControlEventsTable(db) ? 4 : 2;
    if (triggerCount(db) !== expectedTriggers) {
      throw new Error('reset: append-only triggers missing');
    }
  }

  log('info', 'reset.done');
  return { ok: true, seeded: result.seeded, rows: result.rows };
}

export default resetWorld;
