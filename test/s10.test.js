import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tools } from '../src/tools.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

test('mcp-smoke passes all four checks over loopback', () => {
  // A random high port keeps concurrent test files from colliding. REWIND_DB
  // points the spawned server at an isolated in-memory world so this never
  // races the demo's data/world.db.
  const port = 18000 + Math.floor(Math.random() * 1000);

  const result = spawnSync(process.execPath, ['scripts/mcp-smoke.js'], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 60000,
    env: {
      ...process.env,
      MCP_PORT: String(port),
      REWIND_DB: ':memory:',
    },
  });

  assert.equal(
    result.status,
    0,
    `mcp-smoke exited ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`
  );
  assert.match(result.stdout, /mcp-smoke: 4\/4/);
});

test('tools.js exposes exactly the nine tools with the required annotations', () => {
  const expected = [
    'get_action_log',
    'get_alerts',
    'get_system_health',
    'list_agents',
    'quarantine_agent',
    'release_agent',
    'reset_demo_data',
    'rollback_agent',
    'run_scenario',
  ];

  assert.equal(tools.length, 9);
  assert.deepEqual(tools.map((tool) => tool.name).sort(), expected);

  for (const tool of tools) {
    assert.equal(typeof tool.name, 'string');
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 0, `${tool.name} needs a description`);
    assert.equal(typeof tool.inputSchema, 'object');
    assert.equal(typeof tool.handler, 'function');
  }

  const reads = ['list_agents', 'get_system_health', 'get_alerts', 'get_action_log'];
  for (const name of reads) {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.equal(tool.annotations.readOnlyHint, true, `${name} must be readOnly`);
  }

  const destructive = ['quarantine_agent', 'release_agent', 'reset_demo_data'];
  for (const tool of tools) {
    if (destructive.includes(tool.name)) {
      assert.equal(
        tool.annotations.destructiveHint,
        true,
        `${tool.name} must be destructive`
      );
    } else {
      assert.notEqual(
        tool.annotations.destructiveHint,
        true,
        `${tool.name} must not be destructive`
      );
    }
  }
});
