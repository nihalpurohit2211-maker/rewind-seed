#!/usr/bin/env node
// ---------------------------------------------------------------------------
// verify-chain — recompute a ledger hash chain offline (P3.2)
//
// usage: node scripts/verify-chain.mjs <rows.json>
//
// Reads a JSON array of ledger rows (as exported by get_action_log or
// scripts/dump-ledger.mjs) and independently recomputes every hash. It imports
// nothing from src/, so it is a second opinion rather than the same code path
// agreeing with itself.
//
// Hash (spec §13):
//   sha256( prev_hash|seq|agent_id|authority|tool|entity|field|old|new|at|source_doc )
//   null/undefined -> \N, first prev_hash -> 64 zeros, contiguous seq from 1.
//
// Exit 0: `chain ok <n> rows head <hash>`
// Exit 1: `chain broken at seq <n>`
// ---------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const HASH_FIELDS = [
  'prev_hash',
  'seq',
  'agent_id',
  'authority',
  'tool',
  'entity',
  'field',
  'old',
  'new',
  'at',
  'source_doc',
];

const ZERO_HASH = '0'.repeat(64);

function computeRowHash(row) {
  const parts = HASH_FIELDS.map((key) => {
    const value = row[key];
    return value === null || value === undefined ? '\\N' : String(value);
  });
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

function broken(seq) {
  process.stdout.write(`chain broken at seq ${seq}\n`);
  process.exit(1);
}

const file = process.argv[2];
if (!file) {
  process.stderr.write(
    'verify-chain: usage: node scripts/verify-chain.mjs <rows.json>\n'
  );
  process.exit(1);
}

let rows;
try {
  rows = JSON.parse(readFileSync(file, 'utf8'));
} catch (err) {
  process.stderr.write(`verify-chain: cannot read ${file}: ${err.message}\n`);
  process.exit(1);
}

if (!Array.isArray(rows)) {
  process.stderr.write(`verify-chain: ${file} is not a JSON array\n`);
  process.exit(1);
}

let expectedSeq = 1;
let headHash = ZERO_HASH;

for (const row of rows) {
  // 1. The sequence must be contiguous from 1.
  if (row.seq !== expectedSeq) {
    broken(expectedSeq);
  }

  // 2. The stored hash must equal a fresh recomputation from the columns.
  if (computeRowHash(row) !== row.hash) {
    broken(row.seq);
  }

  // 3. prev_hash must link to the previous row, or 64 zeros for row 1.
  const expectedPrev = expectedSeq === 1 ? ZERO_HASH : headHash;
  if (row.prev_hash !== expectedPrev) {
    broken(row.seq);
  }

  headHash = row.hash;
  expectedSeq += 1;
}

process.stdout.write(`chain ok ${rows.length} rows head ${headHash}\n`);
process.exit(0);
