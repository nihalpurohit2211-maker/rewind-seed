#!/usr/bin/env node
// ---------------------------------------------------------------------------
// try-tamper — prove the append-only trigger from the host (P3.1)
//
// usage: node scripts/try-tamper.mjs <seq>
//
// Opens DB_PATH and attempts `UPDATE ledger SET new='999999' WHERE seq=?`
// WITHOUT dropping triggers. When SQLite raises `ledger is append-only` this
// prints `append-only <message>` and exits 0. If the UPDATE lands it prints
// `WROTE` and exits 1. This is the only host-independent way to assert the
// trigger, and it is what S2 uses so container mode never reads the DB file
// from the host.
// ---------------------------------------------------------------------------

import Database from 'better-sqlite3';
import { loadConfig } from '../src/config.js';

const seq = Number(process.argv[2]);
if (!Number.isInteger(seq)) {
  process.stderr.write('try-tamper: usage: node scripts/try-tamper.mjs <seq>\n');
  process.exit(1);
}

const dbPath = process.env.DB_PATH ?? loadConfig().dbPath;
const db = new Database(dbPath);
db.pragma('busy_timeout = 5000');

try {
  db.prepare('UPDATE ledger SET "new" = \'999999\' WHERE seq = ?').run(seq);
  process.stdout.write('WROTE\n');
  process.exitCode = 1;
} catch (err) {
  const message = String(err.message);
  if (message.includes('ledger is append-only')) {
    process.stdout.write(`append-only ${message}\n`);
    process.exitCode = 0;
  } else {
    process.stderr.write(`try-tamper: unexpected error: ${message}\n`);
    process.exitCode = 1;
  }
} finally {
  db.close();
}
