// ---------------------------------------------------------------------------
// S2 (P3.2) — tampering is caught two ways
//
// (1) The append-only trigger refuses an in-place UPDATE; the demo script drops
//     the triggers and rewrites seq 12; after a restart both the MCP health tool
//     and GET /health?deep=1 name seq 12.
// (2) The same tamper is caught offline by scripts/verify-chain.mjs, which
//     recomputes the hashes without importing src/.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  start,
  stop,
  restart,
  tool,
  health,
  runScript,
  cleanup,
  ADMIN,
} from './harness.mjs';

async function f1Repair(h) {
  const run = await tool(h, 'run_scenario', { id: 'f1' }, { bearer: ADMIN });
  assert.equal(run.result?.isError, false, run.result?.content?.[0]?.text);

  const repair = await tool(
    h,
    'rollback_agent',
    { alert_id: 'A-1' },
    { bearer: ADMIN }
  );
  assert.equal(
    repair.result?.isError,
    false,
    repair.result?.content?.[0]?.text
  );
}

async function exportRows(h) {
  const res = await tool(h, 'get_action_log', {}, { bearer: ADMIN });
  assert.equal(res.result?.isError, false, res.result?.content?.[0]?.text);
  return res.result.structuredContent.entries;
}

test('S2.1: trigger refuses, demo tamper breaks health at seq 12', async () => {
  const h = await start({ writes: 'bearer' });
  let h2 = null;
  try {
    await f1Repair(h);

    await stop(h, 'SIGTERM');

    const refused = runScript(h, 'scripts/try-tamper.mjs', ['12']);
    assert.equal(refused.code, 0, refused.stderr);
    assert.match(refused.stdout, /append-only/);

    const tampered = runScript(h, 'scripts/tamper-demo.mjs', ['12']);
    assert.equal(tampered.code, 0, tampered.stderr);
    assert.match(tampered.stdout, /tampered seq 12/);

    h2 = (await restart(h)).h2;

    const healthRes = await tool(h2, 'get_system_health', {}, { bearer: ADMIN });
    assert.match(
      healthRes.result.content[0].text,
      /ledger: BROKEN at seq 12/
    );

    const deep = await health(h2, true);
    assert.equal(deep.ledger.intact, false);
    assert.equal(deep.status, 'unhealthy');
    assert.equal(deep.ledger.first_bad_seq, 12);
  } finally {
    await cleanup(h2 ?? h);
  }
});

test('S2.2: offline verifier passes before tamper and fails at seq 12', async () => {
  const h = await start({ writes: 'bearer' });
  let h2 = null;
  try {
    await f1Repair(h);

    const rowsFile = join(h.dir, 'rows.json');

    writeFileSync(rowsFile, JSON.stringify(await exportRows(h)));
    const clean = runScript(h, 'scripts/verify-chain.mjs', [rowsFile]);
    assert.equal(clean.code, 0, clean.stderr);
    assert.match(clean.stdout, /chain ok 32 rows/);

    await stop(h, 'SIGTERM');
    const tampered = runScript(h, 'scripts/tamper-demo.mjs', ['12']);
    assert.equal(tampered.code, 0, tampered.stderr);

    h2 = (await restart(h)).h2;

    writeFileSync(rowsFile, JSON.stringify(await exportRows(h2)));
    const broken = runScript(h2, 'scripts/verify-chain.mjs', [rowsFile]);
    assert.equal(broken.code, 1, broken.stderr);
    assert.match(broken.stdout, /chain broken at seq 12/);
  } finally {
    await cleanup(h2 ?? h);
  }
});
