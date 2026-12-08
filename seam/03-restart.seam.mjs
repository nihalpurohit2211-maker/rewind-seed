// ---------------------------------------------------------------------------
// S3 (P3.3) — state survives a graceful stop and a hard kill
//
// (1) After f1 + the A-1 repair, a graceful stop/restart leaves the deep health
//     snapshot, the full ledger, both alerts and the agent list byte-identical
//     (apart from fields that are per-process by design).
// (2) After f1 with no repair, a SIGKILL loses nothing: the ledger is still
//     intact at 28 rows, both alerts stay open and the repair still succeeds.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  start,
  restart,
  tool,
  health,
  cleanup,
  ADMIN,
} from './harness.mjs';
import { migrations } from '../migrations/index.js';

const expectedSchema = migrations.at(-1).id;

async function call(h, name, args = {}) {
  const res = await tool(h, name, args, { bearer: ADMIN });
  assert.equal(res.result?.isError, false, res.result?.content?.[0]?.text);
  return res.result.structuredContent;
}

// The deep health body mixes durable state with per-process values. `uptime_s`
// is wall-clock per process, and `counters` is the in-memory counter set that
// resets on restart by design (D-032); every other field must survive intact.
function durableHealth(body) {
  const copy = structuredClone(body);
  delete copy.uptime_s;
  delete copy.counters;
  return copy;
}

test('S3.1: graceful restart preserves the whole world', async () => {
  const h = await start({ writes: 'bearer' });
  let h2 = null;
  try {
    await call(h, 'run_scenario', { id: 'f1' });
    const repair = await call(h, 'rollback_agent', { alert_id: 'A-1' });
    assert.equal(repair.receipt.rows, 32);

    const healthBefore = await health(h, true);
    assert.equal(healthBefore.ledger.rows, 32);
    assert.equal(healthBefore.ledger.head_seq, 32);
    assert.equal(typeof healthBefore.ledger.head_hash, 'string');
    assert.equal(healthBefore.ledger.head_hash.length, 64);
    assert.equal(healthBefore.ledger.intact, true);
    assert.equal(healthBefore.db.journal_mode, 'wal');
    assert.equal(healthBefore.schema_version, expectedSchema);

    const logBefore = (await call(h, 'get_action_log')).entries;
    assert.equal(logBefore.length, 32);

    const alertsBefore = (await call(h, 'get_alerts')).alerts;
    assert.deepEqual(
      alertsBefore.map((a) => ({ id: a.id, status: a.status })),
      [
        { id: 'A-1', status: 'closed' },
        { id: 'A-2', status: 'closed' },
        { id: 'A-3', status: 'open' },
      ]
    );

    const agentsBefore = (await call(h, 'list_agents')).agents;
    assert.equal(agentsBefore.length, 7);
    for (const agent of agentsBefore) {
      assert.equal(
        Object.hasOwn(agent, 'token'),
        false,
        `list_agents leaked a token for ${agent.id}`
      );
    }

    const { exit, h2: restarted } = await restart(h, 'SIGTERM');
    h2 = restarted;
    // win32 receives the graceful path via POST /__shutdown; POSIX via SIGTERM.
    assert.equal(exit.code, 0, `graceful stop exited ${JSON.stringify(exit)}`);

    assert.deepEqual(
      durableHealth(await health(h2, true)),
      durableHealth(healthBefore)
    );
    assert.deepEqual((await call(h2, 'get_action_log')).entries, logBefore);
    assert.deepEqual((await call(h2, 'get_alerts')).alerts, alertsBefore);
    assert.deepEqual((await call(h2, 'list_agents')).agents, agentsBefore);
  } finally {
    await cleanup(h2 ?? h);
  }
});

test('S3.2: SIGKILL loses no rows and the repair still works', async () => {
  const h = await start({ writes: 'bearer' });
  let h2 = null;
  try {
    await call(h, 'run_scenario', { id: 'f1' });

    const { exit, h2: restarted } = await restart(h, 'SIGKILL');
    h2 = restarted;
    if (process.platform === 'win32') {
      // Windows ignores the signal name, so the exit signal may be null; prove
      // the abrupt kill actually ended the old process.
      assert.ok(
        exit.code !== null || exit.signal !== null,
        `SIGKILL did not terminate the server: ${JSON.stringify(exit)}`
      );
    } else {
      assert.equal(exit.signal, 'SIGKILL');
    }

    const deep = await health(h2, true);
    assert.equal(deep.ledger.rows, 28);
    assert.equal(deep.ledger.intact, true);

    const alerts = (await call(h2, 'get_alerts')).alerts;
    assert.deepEqual(
      alerts.map((a) => ({ id: a.id, status: a.status })),
      [
        { id: 'A-1', status: 'open' },
        { id: 'A-2', status: 'open' },
      ]
    );

    const repair = await call(h2, 'rollback_agent', { alert_id: 'A-1' });
    assert.equal(repair.receipt.rows, 32);
    assert.equal(repair.receipt.verified, true);
  } finally {
    await cleanup(h2 ?? h);
  }
});
