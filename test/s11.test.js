// ---------------------------------------------------------------------------
// S11 gate — tools over MCP, proven over HTTP (spec §12 row S11).
//
// Spawns `node src/mcp.js` on a random high port with an isolated database
// under data/, drives the nine-tool surface through JSON-RPC `tools/call`, then
// kills the server and reads the database file directly to prove the writes
// really landed: seq 29..32, the untouched payment, and a 32-row receipt.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { open } from '../src/db.js';
import { mintReceipt, verifyReceipt } from '../src/receipt.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const dataDir = join(repoRoot, 'data');

// 19000..19899 stays clear of s10's 18000..18999 range so the two spawned
// servers can never collide when the test files run in parallel.
const PORT = 19000 + Math.floor(Math.random() * 900);
const BASE = `http://127.0.0.1:${PORT}`;

// A per-process, per-run file under data/ keeps this test isolated from the
// demo's data/world.db and from any other test file.
const DB_PATH = join(
  dataDir,
  `s11-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}.db`
);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function post(message) {
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', connection: 'close' },
    body: JSON.stringify(message),
  });
  const text = await res.text();
  return { status: res.status, json: text.length > 0 ? JSON.parse(text) : null };
}

function callTool(name, args) {
  return post({
    jsonrpc: '2.0',
    id: name,
    method: 'tools/call',
    params: { name, arguments: args },
  });
}

// Open the file the server just released. On Windows the OS can take a moment
// to drop the handle, so retry briefly rather than racing the teardown.
async function openWithRetry(path, attempts = 20) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return open(path);
    } catch (err) {
      lastError = err;
      await sleep(100);
    }
  }
  throw lastError;
}

test('tools over HTTP reproduce the §10 numbers and preserve the payment', async () => {
  const child = spawn(process.execPath, ['src/mcp.js'], {
    cwd: repoRoot,
    env: { ...process.env, MCP_PORT: String(PORT), REWIND_DB: DB_PATH },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdout.on('data', () => {});

  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });

  async function waitForReady(timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(
          `server exited before ready (code ${child.exitCode}): ${stderr.trim()}`
        );
      }
      try {
        const res = await fetch(`${BASE}/health`, {
          headers: { connection: 'close' },
        });
        if (res.ok) {
          const body = await res.json();
          if (body && body.ok === true) return;
        }
      } catch {
        // not listening yet
      }
      await sleep(100);
    }
    throw new Error(`server did not become ready on port ${PORT}: ${stderr.trim()}`);
  }

  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    if (child.exitCode !== null) return;

    child.kill('SIGTERM');
    const timedOut = await Promise.race([
      exitPromise.then(() => false),
      sleep(3000).then(() => true),
    ]);
    if (timedOut) {
      child.kill('SIGKILL');
      await Promise.race([exitPromise, sleep(1000)]);
    }
  }

  let db = null;

  try {
    await waitForReady();

    // 1. run_scenario f1: reset + seed + 19 scenario writes.
    const scenario = await callTool('run_scenario', { id: 'f1' });
    const scenarioResult = scenario.json.result;
    assert.equal(scenarioResult.isError, false);
    assert.equal(scenarioResult.structuredContent.id, 'f1');
    assert.equal(scenarioResult.structuredContent.writes, 19);

    // 2. rollback_agent A-1: the §8 counterfactual, over HTTP.
    const rollback = await callTool('rollback_agent', { alert_id: 'A-1' });
    const rb = rollback.json.result;
    assert.equal(rb.isError, false);
    assert.equal(rb.structuredContent.preserved, 15);
    assert.equal(rb.structuredContent.recomputed, 3);
    assert.equal(rb.structuredContent.lost, 0);
    assert.equal(rb.structuredContent.repaired, 1);
    assert.equal(rb.structuredContent.snapshot_would_lose, 15);
    assert.equal(rb.structuredContent.writes.length, 4);

    // 3. get_action_log with entity + field filters: seq 6, 10, 29.
    const log = await callTool('get_action_log', {
      entity: 'INV-1042',
      field: 'qty',
    });
    const logResult = log.json.result;
    assert.equal(logResult.isError, false);
    const entries = logResult.structuredContent.entries;
    assert.deepEqual(entries.map((entry) => entry.seq), [6, 10, 29]);
    assert.deepEqual(entries.map((entry) => entry.new), ['40', '180', '40']);

    // 4. get_alerts: both alerts closed by the repair.
    const alerts = await callTool('get_alerts', {});
    const alertRows = alerts.json.result.structuredContent.alerts;
    const alertById = new Map(alertRows.map((alert) => [alert.id, alert]));
    assert.equal(alertById.get('A-1').status, 'closed');
    assert.equal(alertById.get('A-2').status, 'closed');

    // 5. get_system_health: the rule id is in the text, 8 rules total;
    // INV-PAID-VS-PAYABLE flags PAY-1042 overpayment until mark_effect_resolved.
    const health = await callTool('get_system_health', {});
    const healthResult = health.json.result;
    const text = healthResult.content[0].text;
    assert.match(text, /INV-QTY-MATCH/);
    const evaluated = healthResult.structuredContent.rules;
    assert.equal(evaluated.length, 8);
    for (const rule of evaluated) {
      if (rule.id === 'INV-PAID-VS-PAYABLE') {
        assert.equal(rule.pass, false);
        assert.match(rule.detail, /76464/);
      } else {
        assert.equal(rule.pass, true, `${rule.id} should pass: ${rule.detail}`);
      }
    }

    const resolved = await callTool('mark_effect_resolved', {
      effect_id: 'PAY-1042',
      resolver: 'human',
      state: 'compensated',
    });
    assert.equal(resolved.json.result.isError, false);

    const healthAfter = await callTool('get_system_health', {});
    for (const rule of healthAfter.json.result.structuredContent.rules) {
      assert.equal(rule.pass, true, `${rule.id} should pass after compensation: ${rule.detail}`);
    }

    // Kill the server, then read the database file directly.
    await stop();

    db = await openWithRetry(DB_PATH);

    const rows = db
      .prepare(
        `SELECT seq, agent_id, tool, entity, field, new, source_doc
           FROM ledger WHERE seq BETWEEN 29 AND 32 ORDER BY seq`
      )
      .all();
    assert.deepEqual(rows.map((row) => row.seq), [29, 30, 31, 32]);
    assert.deepEqual(rows.map((row) => row.field), ['qty', 'net', 'tax', 'payable']);
    assert.deepEqual(rows.map((row) => row.new), ['40', '16200', '2916', '19116']);
    for (const row of rows) {
      assert.equal(row.agent_id, 'AG-REPAIR');
      assert.equal(row.tool, 'rollback_agent');
      assert.equal(row.entity, 'INV-1042');
      assert.equal(row.source_doc, 'PO-1042');
    }

    // The payment is never rewritten.
    const payment = db
      .prepare("SELECT amount FROM payments WHERE id = 'PAY-1042'")
      .get();
    assert.equal(payment.amount, 95580);

    // The receipt covers the whole ledger and verifies.
    const receipt = mintReceipt(db, { from_seq: 1, to_seq: 32 });
    assert.equal(receipt.rows, 32);
    assert.equal(verifyReceipt(db, 1, 32).ok, true);
  } finally {
    await stop();
    if (db) {
      try {
        db.close();
      } catch {
        // already closed
      }
    }
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      rmSync(DB_PATH + suffix, { force: true });
    }
  }
});

test('README documents the demo, the payment limitation and the commands', () => {
  const readmePath = join(repoRoot, 'README.md');
  assert.ok(existsSync(readmePath), 'README.md must exist at the repo root');

  const readme = readFileSync(readmePath, 'utf8');

  // The §8 limitation, in substance.
  assert.match(readme, /PAY-1042/);
  assert.match(readme, /95,580/);
  assert.match(readme, /re-issue/i);

  // The main commands.
  for (const command of [
    'npm test',
    'npm run demo',
    'npm run mcp-smoke',
    'npm run golden-check',
    'npm run mcp',
  ]) {
    assert.ok(readme.includes(command), `README should document \`${command}\``);
  }

  // The deliberate trap.
  assert.match(readme, /INV-TAX-BASE/);
});
