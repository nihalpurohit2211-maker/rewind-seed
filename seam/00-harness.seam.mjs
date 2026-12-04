import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, cleanup, rpc } from './harness.mjs';
import contract from '../GOLDEN/tools-list.json' with { type: 'json' };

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
    // The surface matches the checked-in tool contract and the nine legacy
    // tools are preserved.
    assert.equal(
      tools.length,
      contract.count,
      `tool count matches the checked-in contract (${contract.count})`
    );
    const names = new Set(tools.map((t) => t.name));
    for (const frozen of contract.frozen_tools) {
      assert.ok(names.has(frozen), `legacy tool ${frozen} is missing from the MCP surface`);
    }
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
