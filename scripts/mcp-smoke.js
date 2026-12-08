// ---------------------------------------------------------------------------
// mcp-smoke — the S10 gate (spec §11)
//
// Spawns `node src/server.js` on MCP_PORT/PORT, waits for GET /health, then
// makes four stateless HTTP requests and asserts the dual-era MCP behaviour:
//
//   1. initialize                -> result.protocolVersion
//   2. tools/list (no init first) -> 9 tools, each name/description/inputSchema
//   3. tools/call get_system_health -> text contains INV-QTY-MATCH
//   4. bogus method               -> error.code === -32601
//
// Prints `mcp-smoke: 4/4` and exits 0 on success, otherwise the failing
// assertion and exit 1. The spawned server is always killed before exit.
//
// No dependencies: node:child_process + the built-in fetch.
// ---------------------------------------------------------------------------

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

const PORT = Number(process.env.MCP_PORT || 8790);
const BASE = `http://127.0.0.1:${PORT}`;
const DEFAULT_PROTOCOL = '2026-07-28';

const smokeDir = process.env.DB_PATH ? null : mkdtempSync(join(tmpdir(), 'rewind-mcp-smoke-'));
const childEnv = {
  ...process.env,
  PORT: String(PORT),
  MCP_PORT: String(PORT),
  ...(smokeDir
    ? {
        DB_PATH: join(smokeDir, 'world.db'),
        ARCHIVE_DIR: join(smokeDir, 'archive'),
      }
    : {}),
};

const child = spawn(process.execPath, ['src/server.js'], {
  cwd: repoRoot,
  env: childEnv,
  stdio: ['ignore', 'pipe', 'pipe'],
});

let childExited = false;
let childExitCode = null;
let childStderr = '';

child.stdout.on('data', () => {});
child.stderr.on('data', (chunk) => {
  childStderr += chunk;
});
child.on('exit', (code) => {
  childExited = true;
  childExitCode = code;
});
child.on('error', (err) => {
  childStderr += `${err.message}\n`;
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForReady(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (childExited) {
      throw new Error(
        `server exited before ready (code ${childExitCode}): ${childStderr.trim()}`
      );
    }
    try {
      const res = await fetch(`${BASE}/health`, {
        headers: { connection: 'close' },
      });
      if (res.ok) {
        const body = await res.json();
        if (body && (body.status === 'ok' || body.ok === true)) return;
      }
    } catch {
      // not listening yet
    }
    await sleep(100);
  }
  throw new Error(`server did not become ready on port ${PORT}`);
}

async function post(message) {
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      connection: 'close',
    },
    body: JSON.stringify(message),
  });
  const text = await res.text();
  let json = null;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`response was not JSON: ${text.slice(0, 200)}`);
    }
  }
  return { status: res.status, json, text };
}

async function stopChild() {
  try {
    if (!childExited) {
      child.kill('SIGTERM');
      const deadline = Date.now() + 3000;
      while (!childExited && Date.now() < deadline) {
        await sleep(50);
      }
      if (!childExited) {
        child.kill('SIGKILL');
      }
    }
  } finally {
    if (smokeDir) {
      try {
        rmSync(smokeDir, { recursive: true, force: true });
      } catch {
        // best-effort temp dir cleanup
      }
    }
  }
}

let passed = 0;
let exitCode = 0;

try {
  await waitForReady();

  // 1. initialize, no session header.
  const init = await post({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: DEFAULT_PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'mcp-smoke', version: '1.0.0' },
    },
  });
  if (!init.json || !init.json.result || !init.json.result.protocolVersion) {
    throw new Error(
      `initialize: expected result.protocolVersion, got ${JSON.stringify(init.json)}`
    );
  }
  passed = 1;

  // 2. tools/list on a fresh request, with no initialize first.
  const list = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const toolList = list.json && list.json.result && list.json.result.tools;
  if (!Array.isArray(toolList) || toolList.length !== 26) {
    throw new Error(
      `tools/list: expected 26 tools, got ${Array.isArray(toolList) ? toolList.length : 'none'}`
    );
  }
  for (const tool of toolList) {
    if (!tool.name || !tool.description || !tool.inputSchema) {
      throw new Error(
        `tools/list: tool ${JSON.stringify(tool && tool.name)} is missing name/description/inputSchema`
      );
    }
  }
  passed = 2;

  // 3. tools/call get_system_health.
  const call = await post({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'get_system_health', arguments: {} },
  });
  const content =
    call.json && call.json.result && call.json.result.content;
  const text =
    Array.isArray(content) && content[0] && typeof content[0].text === 'string'
      ? content[0].text
      : '';
  if (!text.includes('INV-QTY-MATCH')) {
    throw new Error(
      `tools/call get_system_health: text missing INV-QTY-MATCH: ${JSON.stringify(call.json)}`
    );
  }
  passed = 3;

  // 4. bogus method -> JSON-RPC method-not-found.
  const bogus = await post({
    jsonrpc: '2.0',
    id: 4,
    method: 'does/not/exist',
  });
  const code = bogus.json && bogus.json.error && bogus.json.error.code;
  if (code !== -32601) {
    throw new Error(
      `bogus method: expected error.code -32601, got ${JSON.stringify(bogus.json)}`
    );
  }
  passed = 4;

  process.stdout.write('mcp-smoke: 4/4\n');
} catch (err) {
  exitCode = 1;
  process.stdout.write(`mcp-smoke: FAIL after ${passed}/4 — ${err.message}\n`);
}

await stopChild();
process.exitCode = exitCode;

// If some handle lingers, do not hang the gate.
setTimeout(() => process.exit(exitCode), 2000).unref();
