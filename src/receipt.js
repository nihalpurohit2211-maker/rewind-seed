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
 * A window must be a pair of integers inside the ledger: `from >= 1`,
 * `to >= from`, and `to <= MAX(seq)`. An empty ledger has no valid window.
 */
function assertWindow(db, from, to) {
  const head = db.prepare('SELECT MAX(seq) AS max_seq FROM ledger').get().max_seq;
  const valid =
    Number.isInteger(from) &&
    Number.isInteger(to) &&
    from >= 1 &&
    to >= from &&
    head !== null &&
    to <= head;

  if (!valid) {
    const err = new Error(`receipt: invalid window ${from}..${to}`);
    err.code = 'invalid_range';
    throw err;
  }
}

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
  // predecessor is absent the chain is already broken at the window's first
  // row (the null baseline can never match a stored prev_hash).
  let baseline = null;
  let anchored = true;
  if (fromSeq > 1) {
    const prev = db
      .prepare('SELECT hash FROM ledger WHERE seq = ?')
      .get(fromSeq - 1);
    if (prev) baseline = prev.hash;
    else anchored = false;
  }

  let checked = 0;
  for (let seq = fromSeq; seq <= toSeq; seq += 1) {
    const row = db.prepare('SELECT * FROM ledger WHERE seq = ?').get(seq);

    // A gap in the window is a break: the chain is no longer contiguous.
    if (!row) {
      return { ok: false, verified, checked, anchored, first_bad_seq: seq };
    }

    checked += 1;

    // 1. The stored hash must equal a fresh recomputation from the columns.
    if (computeRowHash(row) !== row.hash) {
      return { ok: false, verified, checked, anchored, first_bad_seq: seq };
    }

    // 2. The prev_hash link must point at the previous row's hash.
    const expectedPrev =
      verified.length === 0
        ? fromSeq === 1
          ? ZERO_HASH
          : baseline
        : verified[verified.length - 1].hash;

    if (row.prev_hash !== expectedPrev) {
      return { ok: false, verified, checked, anchored, first_bad_seq: seq };
    }
    verified.push(row);
  }

  return { ok: true, verified, checked, anchored };
}

/**
 * Mint a receipt over `ledger` rows from_seq..to_seq.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ from_seq: number, to_seq: number }} window
 * @returns {{ receipt_id: string, hash: string, rows: number, summary: string }}
 */
export function mintReceipt(db, { from_seq, to_seq }) {
  assertWindow(db, from_seq, to_seq);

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
 * @returns {{ ok: boolean, rows: number, window: number, first_bad_seq?: number }}
 */
export function verifyReceipt(db, from, to) {
  assertWindow(db, from, to);

  const walk = walkChain(db, from, to);
  const window = to - from + 1;

  const base = walk.ok
    ? { ok: true, rows: walk.verified.length }
    : { ok: false, rows: walk.checked, first_bad_seq: walk.first_bad_seq };

  // `window`, `window_anchored`, `window_rows` and `rows_examined` stay
  // non-enumerable so the existing deep-equal contract ({ ok, rows }) is
  // preserved while callers can still read them.
  Object.defineProperties(base, {
    window: { value: window, enumerable: false },
    window_anchored: { value: walk.anchored, enumerable: false },
    window_rows: { value: window, enumerable: false },
    rows_examined: { value: walk.checked, enumerable: false },
  });

  return base;
}

// A ledger this large is not walked on demand; the health check reports that
// the full chain was skipped rather than blocking the tool call.
const MAX_CHAIN_ROWS = 100000;

/**
 * Verify the entire ledger from seq 1 without minting a receipt.
 *
 * The rules are the same ones `walkChain` uses: contiguous sequence from 1, a
 * stored hash that matches a fresh recomputation, a prev_hash that links to the
 * previous row, and 64 zeros for the first row.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {{
 *   intact: boolean|null,
 *   rows: number,
 *   head_seq: number,
 *   head_hash: string,
 *   first_bad_seq?: number,
 *   skipped?: string,
 *   checked_at: string,
 * }}
 */
export function verifyChain(db) {
  const checked_at = new Date().toISOString();
  const { n: total } = db.prepare('SELECT COUNT(*) AS n FROM ledger').get();

  if (total === 0) {
    return {
      intact: true,
      rows: 0,
      head_seq: 0,
      head_hash: ZERO_HASH,
      checked_at,
    };
  }

  if (total > MAX_CHAIN_ROWS) {
    const head = db
      .prepare('SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1')
      .get();
    return {
      intact: null,
      skipped: 'large',
      rows: total,
      head_seq: head ? head.seq : 0,
      head_hash: head ? head.hash : ZERO_HASH,
      checked_at,
    };
  }

  let rows = 0;
  let head_seq = 0;
  let head_hash = ZERO_HASH;
  let expectedSeq = 1;

  for (const row of db.prepare('SELECT * FROM ledger ORDER BY seq').iterate()) {
    // 1. The sequence must be contiguous from 1.
    if (row.seq !== expectedSeq) {
      return {
        intact: false,
        rows,
        head_seq,
        head_hash,
        first_bad_seq: expectedSeq,
        checked_at,
      };
    }

    // 2. The stored hash must equal a fresh recomputation from the columns.
    if (computeRowHash(row) !== row.hash) {
      return {
        intact: false,
        rows,
        head_seq,
        head_hash,
        first_bad_seq: row.seq,
        checked_at,
      };
    }

    // 3. prev_hash must link to the previous row, or 64 zeros for row 1.
    const expectedPrev = expectedSeq === 1 ? ZERO_HASH : head_hash;
    if (row.prev_hash !== expectedPrev) {
      return {
        intact: false,
        rows,
        head_seq,
        head_hash,
        first_bad_seq: row.seq,
        checked_at,
      };
    }

    rows += 1;
    head_seq = row.seq;
    head_hash = row.hash;
    expectedSeq += 1;
  }

  return { intact: true, rows, head_seq, head_hash, checked_at };
}

export default mintReceipt;
