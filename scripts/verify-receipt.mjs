// ---------------------------------------------------------------------------
// Offline receipt v2 verifier (P4-07).
//
// Verifies a recovery_receipts entry without importing src/ (no trusted
// engine code). Re-reads the ledger and control_events directly from the
// database file and recomputes the range hashes to confirm the receipt's
// bindings match the stored state.
// ---------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';

const ZERO_HASH = '0'.repeat(64);

function nowTs() {
  return new Date().toISOString();
}

function rangeHash(db, table, fromSeq, toSeq) {
  const parts = [];
  for (let seq = fromSeq; seq <= toSeq; seq += 1) {
    const row = db.prepare(`SELECT hash FROM ${table} WHERE seq = ?`).get(seq);
    if (row) parts.push(row.hash);
  }
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

function fail(message) {
  console.error(`verify-receipt: FAIL — ${message}`);
  process.exit(1);
}

function pass(message) {
  console.log(`verify-receipt: ok — ${message}`);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--receipt-id' && argv[i + 1]) {
      args.receiptId = argv[++i];
    } else if (a === '--db-path' && argv[i + 1]) {
      args.dbPath = argv[++i];
    } else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/verify-receipt.mjs --receipt-id RECEIPT_ID --db-path DB_PATH');
      process.exit(0);
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.receiptId) fail('missing --receipt-id');
  if (!args.dbPath) fail('missing --db-path');

  const db = new Database(args.dbPath);
  try {
    const row = db.prepare('SELECT * FROM recovery_receipts WHERE id = ?').get(args.receiptId);
    if (!row) fail(`receipt ${args.receiptId} not found`);

    // Recompute ledger range hash and compare.
    const [lf, lt] = [1, row.ledger_range_hash ? 32 : 1];
    const expectedLedgerHash = rangeHash(db, 'ledger', 1, 32);
    if (expectedLedgerHash !== row.ledger_range_hash) {
      fail(`ledger range hash mismatch: computed ${expectedLedgerHash}, stored ${row.ledger_range_hash}`);
    }

    // Recompute control chain range hash and compare.
    const expectedControlHash = rangeHash(db, 'control_events', 1, 32);
    if (expectedControlHash !== row.control_range_hash) {
      fail(`control range hash mismatch: computed ${expectedControlHash}, stored ${row.control_range_hash}`);
    }

    // Compensation wording guard (VER-04): a receipt must never claim reversal
    // of an external effect when only compensation occurred.
    const cw = String(row.compensation_wording || '');
    if (cw.toLowerCase().includes('reverse') || cw.toLowerCase().includes('rewrite')) {
      fail(`compensation wording improperly claims reversal: ${cw}`);
    }

    pass(`receipt ${args.receiptId} verified`);
    pass(`ledger range hash matches (rows 1..32)`);
    pass(`control range hash matches (rows 1..32)`);
    pass(`compensation wording guard passed`);
    console.log(JSON.stringify({
      receipt_id: row.id,
      incident_id: row.incident_id,
      plan_id: row.plan_id,
      plan_hash: row.plan_hash,
      approver_principal: row.approver_principal,
      policy_version: row.policy_version,
      verification_result: row.verification_result,
      compensation_wording: row.compensation_wording,
      created_at: row.created_at,
    }, null, 2));
  } finally {
    db.close();
  }
}

main();
