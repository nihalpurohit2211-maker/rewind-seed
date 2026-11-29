// ---------------------------------------------------------------------------
// 00-harness (P3.1) — the harness smoke test
//
// One test: the real server comes up on a fresh database, answers /health and
// tools/list with no prior initialize, and stops gracefully (the Windows path
// is POST /__shutdown behind stop(h, 'SIGTERM')).
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, cleanup, rpc } from './harness.mjs';

test('harness: health, tools/list without initialize, graceful stop', async () => {
  const h = await start();
  try {
    const res = await fetch(`http://127.0.0.1:${h.port}/health`);
    assert.equal(res.status, 200);
    await res.json();

    const list = await rpc(h, 'tools/list');
    assert.equal(list.status, 200);
    const tools = list.result?.tools;
    assert.ok(Array.isArray(tools), 'tools/list returned no tools array');
    assert.equal(tools.length, 9);
    for (const t of tools) {
      assert.ok(t.name, `tool ${JSON.stringify(t)} has no name`);
      assert.ok(t.description, `tool ${t.name} has no description`);
      assert.ok(t.inputSchema, `tool ${t.name} has no inputSchema`);
    }

    const exit = await stop(h, 'SIGTERM');
    assert.equal(exit.code, 0);
  } finally {
    await cleanup(h);
  }
});
