// ---------------------------------------------------------------------------
// S22 — the health surface and graceful shutdown (R3, R8).
//
// Three tests:
//   1. shallow GET /health carries every pinned key, with intact null;
//   2. GET /health?deep=1 verifies the f1+repair chain (32 rows) intact;
//   3. a spawned `node src/server.js` exits 0 on the platform's shutdown path
//      and POST /__shutdown is 404 in production.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { loadConfig, DEV_SECRET } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { reconcileWorld } from '../src/alerts.js';
import { markEffectResolved } from '../src/engine/effects.js';
import { createApp } from '../src/mcp.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

const ADMIN_TOKEN = 's22-admin-token-0123456789';
const TOKEN_SECRET = 's22-test-token-secret-0123456789abcdef';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function listen(app) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      app.server.removeListener('listening', onListening);
      reject(err);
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

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function testConfig(dir, name, env = 'test', overrides = {}) {
  return loadConfig({
    REWIND_ENV: env,
    DB_PATH: join(dir, name),
    ADMIN_TOKEN,
    // seed() hashes fixture tokens with the process env's secret (D-022), so
    // the config must use the same one for fixture_agents to match.
    TOKEN_SECRET: process.env.TOKEN_SECRET || DEV_SECRET,
    LOG_LEVEL: 'error',
    ...overrides,
  });
}

async function getJson(url) {
  const res = await fetch(url, { headers: { connection: 'close' } });
  const text = await res.text();
  return { status: res.status, body: text.length > 0 ? JSON.parse(text) : null };
}

test('shallow /health has every pinned key with intact null', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s22-shallow-'));
  const config = testConfig(dir, 'world.db');
  const db = open(config.dbPath, config);
  await seed(db);
  const app = createApp({ db, config });
  const port = await listen(app);

  t.after(async () => {
    await app.close();
    try {
      db.close();
    } catch {
      // already closed
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const { status, body } = await getJson(`http://127.0.0.1:${port}/health`);

  assert.equal(status, 200);
  for (const key of [
    'status',
    'ok',
    'version',
    'env',
    'schema_version',
    'uptime_s',
    'db',
    'rules',
    'alerts',
    'ledger',
    'auth',
    'counters',
  ]) {
    assert.ok(key in body, `health is missing "${key}"`);
  }

  assert.equal(body.status, 'ok');
  assert.equal(body.ok, true);
  assert.equal(body.version, '0.1.0');
  assert.equal(body.env, 'test');
  assert.equal(body.schema_version, 13);
  assert.equal(typeof body.uptime_s, 'number');
  assert.equal(body.db.journal_mode, 'wal');

  assert.equal(body.rules.total, 8);
  assert.equal(body.rules.failing, 0);
  assert.equal(body.alerts.open, 0);

  assert.equal(body.ledger.intact, null);
  assert.equal(body.ledger.rows, 9);
  assert.equal(body.ledger.head_seq, 9);
  assert.match(body.ledger.head_hash, /^[0-9a-f]{64}$/);

  assert.equal(body.auth.writes, 'open');
  assert.equal(body.auth.fixture_agents, 6);
  assert.deepEqual(Object.keys(body.counters).sort(), [
    'mcp_denied',
    'writes_ok',
    'writes_rejected',
  ]);
  // Test env leaves resets on by default, so the health surface warns.
  assert.deepEqual(body.warnings, ['reset_enabled']);
});

test('shallow /health omits warnings when ALLOW_RESET is off', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s22-no-warn-'));
  const config = testConfig(dir, 'world.db', 'test', { ALLOW_RESET: 'false' });
  const db = open(config.dbPath, config);
  await seed(db);
  const app = createApp({ db, config });
  const port = await listen(app);

  t.after(async () => {
    await app.close();
    try {
      db.close();
    } catch {
      // already closed
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const { status, body } = await getJson(`http://127.0.0.1:${port}/health`);

  assert.equal(status, 200);
  assert.equal(body.status, 'ok');
  assert.equal(body.ok, true);
  assert.ok(!('warnings' in body), 'health must not warn when resets are off');
});

test('deep /health verifies the f1+repair chain intact', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s22-deep-'));
  const config = testConfig(dir, 'world.db');
  const db = open(config.dbPath, config);
  await seed(db);
  runScenario(db, 'f1');
  repair(db, 'A-1');
  const app = createApp({ db, config });
  const port = await listen(app);

  t.after(async () => {
    await app.close();
    try {
      db.close();
    } catch {
      // already closed
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // Before PAY-1042 compensation, INV-PAID-VS-PAYABLE fails so deep=1 returns 503.
  const preComp = await getJson(
    `http://127.0.0.1:${port}/health?deep=1`
  );
  assert.equal(preComp.status, 503);
  assert.equal(preComp.body.ok, false);
  assert.equal(preComp.body.status, 'degraded');
  assert.equal(preComp.body.ledger.intact, true);

  markEffectResolved(db, { effectId: 'PAY-1042', resolver: 'human', state: 'compensated' });
  reconcileWorld(db);

  const { status, body } = await getJson(
    `http://127.0.0.1:${port}/health?deep=1`
  );

  assert.equal(status, 200);
  assert.equal(body.ledger.intact, true);
  assert.equal(body.status, 'ok');
  assert.equal(body.ok, true);
  assert.equal(body.ledger.rows, 32);
  assert.equal(body.ledger.head_seq, 32);
  assert.equal(body.schema_version, 13);
  assert.equal(body.db.journal_mode, 'wal');
});

test('spawned server shuts down gracefully and /__shutdown is production-404', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s22-spawn-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PORT: String(port),
      MCP_PORT: String(port),
      REWIND_ENV: 'development',
      DB_PATH: join(dir, 'world.db'),
      ADMIN_TOKEN,
      TOKEN_SECRET,
      LOG_LEVEL: 'info',
      SHUTDOWN_GRACE_MS: '4000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });

  let prodApp = null;
  let prodDb = null;

  t.after(async () => {
    if (prodApp) {
      try {
        await prodApp.close();
      } catch {
        // already closed
      }
    }
    if (prodDb) {
      try {
        prodDb.close();
      } catch {
        // already closed
      }
    }
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await Promise.race([exitPromise, sleep(1000)]);
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  async function waitForHealth(timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(
          `server exited before ready (code ${child.exitCode}): ${stderr.trim()}`
        );
      }
      try {
        const res = await fetch(`${base}/health`, {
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
    throw new Error(`server did not become ready on port ${port}: ${stderr.trim()}`);
  }

  await waitForHealth();

  // Production must not expose the dev shutdown route, even with the token.
  const prodConfig = testConfig(dir, 'prod.db', 'production');
  prodDb = open(prodConfig.dbPath, prodConfig);
  await seed(prodDb);
  prodApp = createApp({
    db: prodDb,
    config: prodConfig,
    onShutdown: () => {
      throw new Error('production /__shutdown must never invoke shutdown');
    },
  });
  const prodPort = await listen(prodApp);
  const prodRes = await fetch(`http://127.0.0.1:${prodPort}/__shutdown`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${ADMIN_TOKEN}`,
      connection: 'close',
    },
  });
  assert.equal(prodRes.status, 404);

  // The platform's real shutdown path.
  if (process.platform === 'win32') {
    const res = await fetch(`${base}/__shutdown`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ADMIN_TOKEN}`,
        connection: 'close',
      },
    });
    assert.equal(res.status, 202);
  } else {
    child.kill('SIGTERM');
  }

  const exited = await Promise.race([
    exitPromise,
    sleep(5000).then(() => null),
  ]);
  assert.ok(exited, 'server did not exit within 5 s');
  assert.equal(exited.code, 0, `server exited with ${JSON.stringify(exited)}`);
  assert.match(stdout, /server\.shutdown\.complete/);
});
