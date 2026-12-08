#!/usr/bin/env node
// ---------------------------------------------------------------------------
// preflight — eight self-checks before a demo or a deploy (W1.7)
//
// `node scripts/preflight.mjs` proves the working tree can do the eight things
// the demo depends on, in order, and prints one PASS/FAIL line per check:
//
//   1. tests        the node:test suite passes with fail 0
//   2. seam         the process seam passes 10/10
//   3. golden       the §10 transcript matches GOLDEN/demo.txt
//   4. origin-403   an evil Origin is refused
//   5. host-403     an evil Host is refused; the platform health probe is not
//   6. receipt      f1 + repair mints and verifies a 32-row receipt
//   7. quarantine   a quarantined agent's write is rejected
//   8. routes       /, /proof, /nope and a bad tools/call behave
//
// Every database this script opens itself lives under os.tmpdir() and is
// deleted afterwards; it never opens the repo's data/ directory. Zero
// dependencies: node: builtins and this repo's own modules only.
// ---------------------------------------------------------------------------

import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed, FIXTURE_TOKENS } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { mintReceipt, verifyReceipt } from '../src/receipt.js';
import { write } from '../src/gateway.js';
import { tools } from '../src/tools.js';
import { createApp } from '../src/mcp.js';
import { setSink } from '../src/log.js';

const TOTAL = 8;
// The exact number of in-process tests the suite must report; bump when a test
// file is added or removed. A green `fail 0` is not enough: deleting a test
// file lowers the pass count and must fail check 1.
const EXPECTED_TESTS = 457;
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

// Development config keeps the fixture tokens usable and needs no admin token.
// Operational logs are silenced so the PASS/FAIL lines are the only output.
process.env.REWIND_ENV = 'development';
setSink(() => {});

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'preflight', version: '0' },
  },
};

// ---------------------------------------------------------------------------
// Output + failure plumbing
// ---------------------------------------------------------------------------

class CheckFailure extends Error {
  constructor(index, name, reason) {
    super(reason);
    this.index = index;
    this.checkName = name;
    this.reason = reason;
  }
}

function fail(index, name, reason) {
  throw new CheckFailure(index, name, reason);
}

function pass(index, name, observed) {
  process.stdout.write(`PASS ${index}/${TOTAL} ${name} (${observed})\n`);
}

// The last match wins: a test runner prints an interim and a final summary, and
// the final one is the count we report.
function lastNumber(text, pattern) {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  let last = null;
  let match;
  while ((match = re.exec(text)) !== null) {
    last = Number(match[1]);
    if (match.index === re.lastIndex) re.lastIndex += 1;
  }
  return last;
}

function tail(text, max = 400) {
  const trimmed = String(text ?? '').trim();
  return trimmed.length > max ? `…${trimmed.slice(-max)}` : trimmed;
}

// ---------------------------------------------------------------------------
// Child processes — a deadline, then the whole tree is killed
// ---------------------------------------------------------------------------

function killTree(child) {
  if (!child || child.pid === undefined) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
      });
    } else {
      child.kill('SIGKILL');
    }
  } catch (err) {
    // Best effort: the process may already have exited.
    void err;
  }
}

function runNode(args, { timeoutMs = 300000, cwd = repoRoot } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: process.env,
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer = null;

    const settle = (code, signal, error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code, signal, error, stdout, stderr, timedOut });
    };

    timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => settle(null, null, error));
    child.on('close', (code, signal) => settle(code, signal, null));
  });
}

// ---------------------------------------------------------------------------
// Temp databases — under os.tmpdir(), never the repo's data/
// ---------------------------------------------------------------------------

function makeTempDir(label) {
  return mkdtempSync(join(tmpdir(), `rewind-preflight-${label}-`));
}

function removeDir(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

function closeDb(db) {
  if (!db) return;
  try {
    db.close();
  } catch (err) {
    // Already closed.
    void err;
  }
}

function tempConfig(dbPath) {
  return loadConfig({
    ...process.env,
    REWIND_ENV: 'development',
    DB_PATH: dbPath,
    MCP_WRITES: 'open',
    LOG_LEVEL: 'error',
  });
}

// ---------------------------------------------------------------------------
// In-process HTTP helpers
// ---------------------------------------------------------------------------

function listen(app) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      app.server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      app.server.removeListener('error', onError);
      resolve(app.server.address().port);
    };
    app.server.once('error', onError);
    app.server.once('listening', onListening);
    app.server.listen(0, '127.0.0.1');
  });
}

function requestHttp(port, { method, path, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: { connection: 'close', ...headers },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          if (text.length > 0) {
            try {
              json = JSON.parse(text);
            } catch (err) {
              // Non-JSON body is fine here; callers assert on status.
              void err;
            }
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (body === undefined) req.end();
    else req.end(body);
  });
}

// ---------------------------------------------------------------------------
// The eight checks
// ---------------------------------------------------------------------------

async function main() {
  const cleanups = [];

  try {
    // 1. tests -------------------------------------------------------------
    const tests = await runNode(['--test'], { timeoutMs: 300000 });
    if (tests.timedOut) fail(1, 'tests', 'node --test timed out after 300s');
    if (tests.error) {
      fail(1, 'tests', `node --test failed to start: ${tests.error.message}`);
    }
    const testOut = `${tests.stdout}\n${tests.stderr}`;
    const testPass = lastNumber(testOut, /\bpass (\d+)\b/);
    const testFail = lastNumber(testOut, /\bfail (\d+)\b/);
    if (tests.code !== 0) {
      fail(1, 'tests', `node --test exited ${tests.code}: ${tail(tests.stderr)}`);
    }
    if (testFail !== 0) {
      fail(1, 'tests', `node --test reported fail ${testFail ?? 'none'}, expected fail 0`);
    }
    if (!Number.isInteger(testPass) || testPass < 1) {
      fail(1, 'tests', 'node --test printed no "pass N" line');
    }
    if (testPass < EXPECTED_TESTS) {
      fail(
        1,
        'tests',
        `node --test reported pass ${testPass}, expected at least ${EXPECTED_TESTS}`
      );
    }
    pass(1, 'tests', `${testPass} pass`);

    // 2. seam --------------------------------------------------------------
    const seam = await runNode(['scripts/run-seam.mjs', 'process'], {
      timeoutMs: 300000,
    });
    if (seam.timedOut) fail(2, 'seam', 'seam run timed out after 300s');
    if (seam.error) {
      fail(2, 'seam', `seam failed to start: ${seam.error.message}`);
    }
    const seamOut = `${seam.stdout}\n${seam.stderr}`;
    const seamPass = lastNumber(seamOut, /\bpass (\d+)\b/);
    if (seam.code !== 0) {
      fail(2, 'seam', `seam exited ${seam.code}: ${tail(seam.stderr)}`);
    }
    if (seamPass !== 13) {
      fail(2, 'seam', `seam reported pass ${seamPass ?? 'none'}, expected pass 13`);
    }
    pass(2, 'seam', `${seamPass} pass`);

    // 3. golden ------------------------------------------------------------
    const golden = await runNode(['scripts/golden-check.js'], {
      timeoutMs: 120000,
    });
    if (golden.timedOut) fail(3, 'golden', 'golden-check timed out after 120s');
    if (golden.error) {
      fail(3, 'golden', `golden-check failed to start: ${golden.error.message}`);
    }
    if (golden.code !== 0) {
      fail(
        3,
        'golden',
        `golden-check exited ${golden.code}: ${tail(golden.stderr)}`
      );
    }
    if (!golden.stdout.includes('golden: ok')) {
      fail(3, 'golden', `golden-check printed no "golden: ok": ${tail(golden.stdout)}`);
    }
    pass(3, 'golden', 'golden: ok');

    // One shared app + DB for checks 4, 5 and 8. The DB is seed + f1
    // unrepaired, so /proof shows the live 28-row ledger.
    const appDir = makeTempDir('app');
    cleanups.push(() => removeDir(appDir));
    const appDbPath = join(appDir, 'world.db');
    const appConfig = tempConfig(appDbPath);
    const appDb = open(appDbPath, appConfig);
    cleanups.push(() => closeDb(appDb));
    await seed(appDb);
    runScenario(appDb, 'f1');
    const app = createApp({ db: appDb, config: appConfig });
    cleanups.push(async () => {
      try {
        app.server.closeAllConnections();
      } catch (err) {
        // Older runtimes may not have closeAllConnections.
        void err;
      }
      await app.close();
    });
    const port = await listen(app);
    const base = `http://127.0.0.1:${port}`;

    // 4. origin-403 --------------------------------------------------------
    const originRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil.example',
      },
      body: JSON.stringify(INITIALIZE),
    });
    await originRes.text();
    if (originRes.status !== 403) {
      fail(4, 'origin-403', `evil Origin expected 403, got ${originRes.status}`);
    }
    pass(4, 'origin-403', '403');

    // 5. host-403 ----------------------------------------------------------
    const initBody = JSON.stringify(INITIALIZE);
    const evilHost = await requestHttp(port, {
      method: 'POST',
      path: '/mcp',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(initBody),
        host: 'evil.example',
      },
      body: initBody,
    });
    if (evilHost.status !== 403) {
      fail(
        5,
        'host-403',
        `evil Host POST /mcp expected 403, got ${evilHost.status}`
      );
    }
    const health = await requestHttp(port, {
      method: 'GET',
      path: '/health',
      headers: { host: '172.19.0.2:8080' },
    });
    if (health.status !== 200) {
      fail(
        5,
        'host-403',
        `internal Host GET /health expected 200, got ${health.status}`
      );
    }
    pass(5, 'host-403', 'mcp 403, health 200');

    // 6. receipt -----------------------------------------------------------
    const receiptDir = makeTempDir('receipt');
    let receiptDb = null;
    try {
      const receiptDbPath = join(receiptDir, 'world.db');
      receiptDb = open(receiptDbPath, tempConfig(receiptDbPath));
      await seed(receiptDb);
      runScenario(receiptDb, 'f1');
      repair(receiptDb, 'A-1');
      const receipt = mintReceipt(receiptDb, { from_seq: 1, to_seq: 32 });
      const verified = verifyReceipt(receiptDb, 1, 32);
      if (receipt.receipt_id !== 'R-1-32') {
        fail(
          6,
          'receipt',
          `receipt id was ${receipt.receipt_id}, expected R-1-32`
        );
      }
      if (verified.ok !== true) {
        fail(6, 'receipt', `verifyReceipt ok was ${verified.ok}, expected true`);
      }
      if (verified.rows !== 32) {
        fail(
          6,
          'receipt',
          `verifyReceipt rows was ${verified.rows}, expected 32`
        );
      }
      pass(6, 'receipt', 'R-1-32, 32 rows verified');
    } finally {
      closeDb(receiptDb);
      removeDir(receiptDir);
    }

    // 7. quarantine --------------------------------------------------------
    const quarantineDir = makeTempDir('quarantine');
    let quarantineDb = null;
    try {
      const quarantineDbPath = join(quarantineDir, 'world.db');
      const quarantineConfig = tempConfig(quarantineDbPath);
      quarantineDb = open(quarantineDbPath, quarantineConfig);
      await seed(quarantineDb);
      const quarantine = tools.find((tool) => tool.name === 'quarantine_agent');
      if (!quarantine) {
        fail(7, 'quarantine', 'quarantine_agent is missing from src/tools.js');
      }
      const result = await quarantine.handler(
        quarantineDb,
        { agent_id: 'AG-BILL' },
        quarantineConfig
      );
      if (result.isError) {
        fail(
          7,
          'quarantine',
          `quarantine_agent failed: ${result.content?.[0]?.text ?? 'no text'}`
        );
      }
      let rejection = null;
      try {
        write(quarantineDb, {
          token: FIXTURE_TOKENS['AG-BILL'],
          tool: 'update_invoice',
          entity: 'INV-1042',
          field: 'qty',
          value: 1,
        });
      } catch (err) {
        rejection = err;
      }
      if (!rejection) {
        fail(7, 'quarantine', 'write with tok_bill_c4a9 was accepted, expected rejection');
      }
      if (rejection.reason !== 'agent_quarantined') {
        fail(
          7,
          'quarantine',
          `write rejected with reason ${rejection.reason}, expected agent_quarantined`
        );
      }
      pass(7, 'quarantine', 'agent_quarantined');
    } finally {
      closeDb(quarantineDb);
      removeDir(quarantineDir);
    }

    // 8. routes ------------------------------------------------------------
    const root = await fetch(`${base}/`);
    const rootType = root.headers.get('content-type') ?? '';
    const rootBody = await root.text();
    if (root.status !== 200) {
      fail(8, 'routes', `GET / expected 200, got ${root.status}`);
    }
    if (!rootType.startsWith('text/html')) {
      fail(8, 'routes', `GET / content-type was ${rootType}, expected text/html`);
    }
    if (!rootBody.includes('Rewind')) {
      fail(8, 'routes', 'GET / body did not contain "Rewind"');
    }

    const proof = await fetch(`${base}/proof`);
    const proofType = proof.headers.get('content-type') ?? '';
    const proofBody = await proof.text();
    if (proof.status !== 200) {
      fail(8, 'routes', `GET /proof expected 200, got ${proof.status}`);
    }
    if (!proofType.startsWith('text/html')) {
      fail(8, 'routes', `GET /proof content-type was ${proofType}, expected text/html`);
    }
    if (!proofBody.includes('28 rows')) {
      fail(8, 'routes', 'GET /proof body did not contain "28 rows"');
    }
    if (!proofBody.includes('incident open')) {
      fail(8, 'routes', 'GET /proof body did not contain "incident open"');
    }

    const nope = await fetch(`${base}/nope`);
    await nope.text();
    if (nope.status !== 404) {
      fail(8, 'routes', `GET /nope expected 404, got ${nope.status}`);
    }

    const callRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'entity-42',
        method: 'tools/call',
        params: { name: 'get_action_log', arguments: { entity: 42 } },
      }),
    });
    const callText = await callRes.text();
    let callJson = null;
    try {
      callJson = JSON.parse(callText);
    } catch (err) {
      // A non-JSON body cannot carry result.isError; the assertion below fails.
      void err;
    }
    if (!callJson || callJson.result?.isError !== true) {
      fail(
        8,
        'routes',
        `get_action_log entity 42 isError was ${callJson?.result?.isError}, expected true`
      );
    }
    if (callText.includes('-32603')) {
      fail(8, 'routes', 'get_action_log entity 42 body contained -32603');
    }
    pass(8, 'routes', '/ 200, /proof 200, /nope 404, entity 42 isError');

    process.stdout.write(`PASS ${TOTAL}/${TOTAL}\n`);
    process.exitCode = 0;
  } catch (err) {
    if (err instanceof CheckFailure) {
      process.stdout.write(
        `FAIL ${err.index}/${TOTAL} ${err.checkName} — ${err.reason}\n`
      );
    } else {
      process.stdout.write(`FAIL 0/${TOTAL} preflight — ${err.message}\n`);
    }
    process.exitCode = 1;
  } finally {
    for (const cleanup of cleanups.reverse()) {
      try {
        await cleanup();
      } catch (err) {
        // Cleanup is best effort; the exit code already records the result.
        void err;
      }
    }
  }
}

await main();
