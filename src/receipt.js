// ---------------------------------------------------------------------------
// Receipt — hash chain over a row window (spec §9)
//
// A receipt is proof that a contiguous window of the ledger has not been
// altered. We walk the window in seq order and, for every row:
//
//   1. recompute its hash from its own columns and require it to equal the
//      stored `hash` (this is what catches a tampered value);
//   2. require its `prev_hash` to equal the previous row's `hash` (this is what
//      catches a row that was replaced or re-ordered).
//
// The hash function is imported from the gateway so the two can never diverge.
// `mintReceipt` aborts loudly on the first break; `verifyReceipt` reports it.
// ---------------------------------------------------------------------------

import { computeRowHash } from './gateway.js';

const ZERO_HASH = '0'.repeat(64);

/**
 * Walk `ledger` from `fromSeq` to `toSeq` in order.
 *
 * @returns {{
 *   ok: boolean,
 *   verified: Array<object>,   // rows that passed, in order
 *   checked: number,           // rows examined (includes the breaking row)
 *   first_bad_seq?: number,
 * }}
 */
function walkChain(db, fromSeq, toSeq) {
  const verified = [];

  // The link baseline for the first row of the window. Row 1 chains from 64
  // zeros; a later window chains from the row immediately before it. If that
  // predecessor is absent there is no baseline to compare against, so the link
  // check is skipped for the first row only.
  let baseline = null;
  if (fromSeq > 1) {
    const prev = db
      .prepare('SELECT hash FROM ledger WHERE seq = ?')
      .get(fromSeq - 1);
    baseline = prev ? prev.hash : null;
  }

  let checked = 0;
  for (let seq = fromSeq; seq <= toSeq; seq += 1) {
    const row = db.prepare('SELECT * FROM ledger WHERE seq = ?').get(seq);

    // A gap in the window is a break: the chain is no longer contiguous.
    if (!row) {
      return { ok: false, verified, checked, first_bad_seq: seq };
    }

    checked += 1;

    // 1. The stored hash must equal a fresh recomputation from the columns.
    if (computeRowHash(row) !== row.hash) {
      return { ok: false, verified, checked, first_bad_seq: seq };
    }

    // 2. The prev_hash link must point at the previous row's hash.
    const expectedPrev =
      verified.length === 0
        ? fromSeq === 1
          ? ZERO_HASH
          : baseline
        : verified[verified.length - 1].hash;

    if (expectedPrev !== null && row.prev_hash !== expectedPrev) {
      return { ok: false, verified, checked, first_bad_seq: seq };
    }

    verified.push(row);
  }

  return { ok: true, verified, checked };
}

/**
 * Mint a receipt over `ledger` rows from_seq..to_seq.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ from_seq: number, to_seq: number }} window
 * @returns {{ receipt_id: string, hash: string, rows: number, summary: string }}
 */
export function mintReceipt(db, { from_seq, to_seq }) {
  const walk = walkChain(db, from_seq, to_seq);

  if (!walk.ok) {
    throw new Error(`receipt: chain broken at seq ${walk.first_bad_seq}`);
  }

  const head = walk.verified[walk.verified.length - 1];

  return {
    receipt_id: `R-${from_seq}-${to_seq}`,
    hash: head ? head.hash : ZERO_HASH,
    rows: walk.verified.length,
    summary: `seq ${from_seq}..${to_seq} · ${walk.verified.length} rows verified`,
  };
}

/**
 * Verify the same window without throwing.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {number} from
 * @param {number} to
 * @returns {{ ok: boolean, rows: number, first_bad_seq?: number }}
 */
export function verifyReceipt(db, from, to) {
  const walk = walkChain(db, from, to);

  if (!walk.ok) {
    return {
      ok: false,
      rows: walk.checked,
      first_bad_seq: walk.first_bad_seq,
    };
  }

  return { ok: true, rows: walk.verified.length };
}

export default mintReceipt;
