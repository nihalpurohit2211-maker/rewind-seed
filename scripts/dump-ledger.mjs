#!/usr/bin/env node
// ---------------------------------------------------------------------------
// dump-ledger — print the whole ledger as one JSON array (P3.1)
//
// usage: node scripts/dump-ledger.mjs
//
// Opens DB_PATH read-only in effect (no writes are issued) and prints every row
// with the full column set. Used by S2's offline export and S5's old/new check.
// ---------------------------------------------------------------------------

import Database from 'better-sqlite3';
import { loadConfig } from '../src/config.js';

const dbPath = process.env.DB_PATH ?? loadConfig().dbPath;
const db = new Database(dbPath);
db.pragma('busy_timeout = 5000');

let rows;
try {
  rows = db
    .prepare(
      `SELECT seq, agent_id, authority, tool, entity, field, old, new, at,
              source_doc, prev_hash, hash
         FROM ledger
        ORDER BY seq`
    )
    .all();
} finally {
  db.close();
}

process.stdout.write(`${JSON.stringify(rows)}\n`);
