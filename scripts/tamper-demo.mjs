#!/usr/bin/env node
// ---------------------------------------------------------------------------
// tamper-demo — deliberately break the ledger for the demo (P3.2)
//
// usage: node scripts/tamper-demo.mjs <seq>
//
// This is the only script that writes the ledger outside the gateway. It drops
// both append-only triggers and rewrites one `new` value, so the next health
// check and the offline verifier can both name the row that broke. It refuses
// to run in production unless ALLOW_TAMPER_DEMO=true.
// ---------------------------------------------------------------------------

import Database from 'better-sqlite3';
import { loadConfig } from '../src/config.js';

const allowed =
  process.env.REWIND_ENV !== 'production' ||
  process.env.ALLOW_TAMPER_DEMO === 'true';
if (!allowed) {
  process.stderr.write(
    'tamper-demo: refused (REWIND_ENV=production; set ALLOW_TAMPER_DEMO=true to override)\n'
  );
  process.exit(1);
}

const seq = Number(process.argv[2]);
if (!Number.isInteger(seq)) {
  process.stderr.write(
    'tamper-demo: usage: node scripts/tamper-demo.mjs <seq>\n'
  );
  process.exit(1);
}

const dbPath = process.env.DB_PATH ?? loadConfig().dbPath;
const db = new Database(dbPath);
db.pragma('busy_timeout = 5000');

try {
  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.exec('DROP TRIGGER IF EXISTS ledger_no_delete');

  const info = db
    .prepare('UPDATE ledger SET "new" = \'999999\' WHERE seq = ?')
    .run(seq);

  if (info.changes !== 1) {
    process.stderr.write(`tamper-demo: no ledger row at seq ${seq}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`tampered seq ${seq}\n`);
    process.exitCode = 0;
  }
} catch (err) {
  process.stderr.write(`tamper-demo: ${err.message}\n`);
  process.exitCode = 1;
} finally {
  db.close();
}
