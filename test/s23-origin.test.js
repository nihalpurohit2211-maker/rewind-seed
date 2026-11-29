// ---------------------------------------------------------------------------
// S23 — Origin and Host allowlists (W1.1).
//
// Four in-process cases against one `createApp` on port 0 and a temp database:
//   1. an evil Origin is refused with 403;
//   2. an evil Host header is refused with 403 (node:http, because fetch cannot
//      override Host);
//   3. a request with no Origin passes with 200;
//   4. the production Origin passes with 200.
// ---------------------------------------------------------------------------

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { createApp } from '../src/mcp.js';

const ADMIN_TOKEN = 's23-admin-token-0123456789';
const TOKEN_SECRET = 's23-test-token-secret-0123456789abcdef';

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 's23', version: '0' },
  },
};

let dir;
let db;
let app;
let base;
let port;

function listen(application) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      application.server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      application.server.removeListener('error', onError);
      resolve(application.server.address().port);
    };
    application.server.once('error', onError);
    application.server.once('listening', onListening);
    application.server.listen(0, '127.0.0.1');
  });
}

async function post(headers = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(initialize),
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    json: text.length > 0 ? JSON.parse(text) : null,
  };
}

// GET with an explicit Host, for the platform-probe exemption (W1.1b).
function getWithHost(host, path) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method: 'GET', headers: { host } },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode,
            headers: res.headers,
            json: text.length > 0 ? JSON.parse(text) : null,
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

// node:http lets the test set Host explicitly; fetch forbids overriding it.
function postWithHost(host) {
  const body = JSON.stringify(initialize);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          host,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode,
            headers: res.headers,
            json: text.length > 0 ? JSON.parse(text) : null,
          });
        });
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rewind-s23-origin-'));
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_WRITES: 'open',
    ADMIN_TOKEN,
    TOKEN_SECRET,
    ALLOW_RESET: 'true',
    LOG_LEVEL: 'error',
  });
  db = open(config.dbPath, config);
  await seed(db);
  app = createApp({ db, config });
  port = await listen(app);
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  await app.close();
  try {
    db.close();
  } catch {
    // already closed
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('evil Origin is refused with 403', async () => {
  const res = await post({ origin: 'https://evil.example' });
  assert.equal(res.status, 403);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  assert.equal(res.json.error.code, -32000);
});

test('evil Host header is refused with 403', async () => {
  const res = await postWithHost('evil.example');
  assert.equal(res.status, 403);
  assert.match(res.headers['content-type'] ?? '', /application\/json/);
  assert.equal(res.json.error.code, -32000);
});

test('a request with no Origin passes with 200', async () => {
  const res = await post();
  assert.equal(res.status, 200);
  assert.ok(res.json.result);
  assert.equal(typeof res.json.result.protocolVersion, 'string');

  // W1.1b: the platform health probe presents the machine's internal Host.
  // GET /health is exempt (200), but every other path keeps the guard, so the
  // same internal Host on POST /mcp is still refused (403).
  const internalHost = '172.19.0.2:8080';
  const health = await getWithHost(internalHost, '/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.status, 'ok');

  const guarded = await postWithHost(internalHost);
  assert.equal(guarded.status, 403);
});

test('the production Origin passes with 200', async () => {
  const res = await post({ origin: 'https://rewind-ledger.fly.dev' });
  assert.equal(res.status, 200);
  assert.ok(res.json.result);
  assert.equal(typeof res.json.result.protocolVersion, 'string');
});
