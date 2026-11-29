// ---------------------------------------------------------------------------
// S5 (P3.4) — writes serialize correctly under load (D11)
//
// (1) Twenty parallel `rollback_agent A-1` calls over HTTP produce exactly one
//     repair; the other nineteen are refused, the head lands at 32 and the
//     deep chain stays intact.
// (2) Four `scripts/hammer.mjs` processes write 200 rows to ORD-1042.qty
//     concurrently with the live server. Every child reports no errors, the
//     head grows by exactly 200, seq is contiguous, and each row's `old` is the
//     previous such row's `new` — the documented answer to "two agents write
//     the same field at once".
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  start,
  tool,
  health,
  runScript,
  cleanup,
  ADMIN,
} from './harness.mjs';

const head = async (h) => (await health(h)).ledger.head_seq;

// A real child process, not spawnSync: the four must run at the same time.
function spawnHammer(h, token, count, entity, field) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['scripts/hammer.mjs', token, String(count), entity, field],
      {
        env: h.env,
        cwd: process.cwd(),
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('S5.1: twenty parallel repairs produce exactly one repair', async () => {
  const h = await start({ writes: 'bearer' });
  try {
    const run = await tool(h, 'run_scenario', { id: 'f1' }, { bearer: ADMIN });
    assert.equal(run.result?.isError, false, run.result?.content?.[0]?.text);

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        tool(h, 'rollback_agent', { alert_id: 'A-1' }, { bearer: ADMIN })
      )
    );

    for (const result of results) {
      assert.equal(result.status, 200, `tools/call returned ${result.status}`);
    }
    const repaired = results.filter((r) => r.result?.isError === false);
    const refused = results.filter((r) => r.result?.isError === true);
    assert.equal(
      repaired.length,
      1,
      `expected exactly 1 successful repair, got ${repaired.length}`
    );
    assert.equal(
      refused.length,
      19,
      `expected 19 refusals, got ${refused.length}`
    );

    assert.equal(await head(h), 32);
    const deep = await health(h, true);
    assert.equal(deep.ledger.intact, true);
  } finally {
    await cleanup(h);
  }
});

test('S5.2: 200 cross-process writes serialize with a contiguous chain', async () => {
  const h = await start({ writes: 'bearer' });
  try {
    const before = await head(h);
    assert.equal(before, 9);

    const children = await Promise.all([
      spawnHammer(h, 'tok_seed_0000', 50, 'ORD-1042', 'qty'),
      spawnHammer(h, 'tok_seed_0000', 50, 'ORD-1042', 'qty'),
      spawnHammer(h, 'tok_ord_7f31', 50, 'ORD-1042', 'qty'),
      spawnHammer(h, 'tok_ord_7f31', 50, 'ORD-1042', 'qty'),
    ]);

    for (const child of children) {
      assert.equal(child.code, 0, `hammer exited ${child.code}: ${child.stderr}`);
      const report = JSON.parse(child.stdout.trim());
      assert.equal(report.written, 50);
      assert.deepEqual(report.errors, []);
    }

    assert.equal(await head(h), before + 200);

    const dump = runScript(h, 'scripts/dump-ledger.mjs');
    assert.equal(dump.code, 0, dump.stderr);
    const rows = JSON.parse(dump.stdout.trim());
    assert.equal(rows.length, before + 200);
    rows.forEach((row, i) => {
      assert.equal(row.seq, i + 1, `ledger seq gap at index ${i}: ${row.seq}`);
    });

    const qty = rows.filter(
      (row) => row.entity === 'ORD-1042' && row.field === 'qty'
    );
    assert.equal(qty.length, 200);
    for (let i = 1; i < qty.length; i += 1) {
      assert.equal(
        qty[i].old,
        qty[i - 1].new,
        `seq ${qty[i].seq} old "${qty[i].old}" != seq ${qty[i - 1].seq} new "${qty[i - 1].new}"`
      );
    }

    const deep = await health(h, true);
    assert.equal(deep.ledger.intact, true);
  } finally {
    await cleanup(h);
  }
});
