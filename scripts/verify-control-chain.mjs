import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

const GENESIS_HASH = '0'.repeat(64);

function canonical(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonical).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return (
    '{' +
    keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',') +
    '}'
  );
}

function sha256(text) {
  return createHmac('sha256', '').update(text).digest('hex');
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const dbPath = process.argv[2];
if (!dbPath) {
  fail('usage: node scripts/verify-control-chain.mjs <db-path>');
}

let db;
try {
  const { default: Database } = await import('better-sqlite3');
  db = new Database(dbPath);
  db.pragma('busy_timeout = 5000');
} catch (err) {
  fail(`verify-control-chain: cannot open ${dbPath}: ${err.message}`);
}

let prev = GENESIS_HASH;
let seq = 0;
let firstBad = null;
try {
  const rows = db.prepare('SELECT * FROM control_events ORDER BY rowid').all();
  for (const row of rows) {
    seq += 1;
    const body = {
      event_type: row.event_type,
      actor: row.actor,
      actor_role: row.actor_role,
      ref_type: row.ref_type,
      ref_id: row.ref_id,
      payload: row.payload,
      at: row.at,
    };
    const hash = sha256(canonical(body) + prev);
    if (row.prev_hash !== prev || row.hash !== hash) {
      firstBad = seq;
      break;
    }
    prev = row.hash;
  }
} finally {
  try {
    db.close();
  } catch {
    // best effort
  }
}

if (firstBad) {
  fail(`verify-control-chain: control chain broken at control event ${firstBad}`);
}
process.stdout.write(`verify-control-chain: control chain intact (${seq} events)\n`);
process.exit(0);
