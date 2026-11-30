import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenBucket, rateLimitConfig } from '../src/rate-limit.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { createApp } from '../src/mcp.js';

test('token bucket consumes, refills, and rate limits with an injectable clock [SEC-09]', () => {
  let now = 0;
  const bucket = tokenBucket({ capacity: 2, refillPerSecond: 60, now: () => now });
  assert.equal(bucket.consume(), true);
  assert.equal(bucket.consume(), true);
  assert.equal(bucket.consume(), false, 'bucket empty -> rate limited');
  assert.equal(bucket.consume(), false);
  now += 1000;
  assert.equal(bucket.consume(), true);
  assert.equal(bucket.consume(), true);
  assert.equal(bucket.consume(), false, 'refilled then exhausted again');
});

test('rate limit config: production stricter than demo [SEC-09]', () => {
  const demo = rateLimitConfig({ env: 'development' });
  const prod = rateLimitConfig({ env: 'production' });
  assert.ok(demo.capacity > prod.capacity);
  assert.ok(demo.refillPerSecond >= prod.refillPerSecond);
});

test('HTTP rate limit: second request over a 1-token bucket is 429 / -32002 [SEC-09]', async (t) => {
  process.env.RATE_CAPACITY = '1';
  process.env.RATE_REFILL_PER_SECOND = '0';
  t.after(() => {
    delete process.env.RATE_CAPACITY;
    delete process.env.RATE_REFILL_PER_SECOND;
  });

  const dir = mkdtempSync(join(tmpdir(), 'rewind-s35-rate-'));
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_WRITES: 'bearer',
    ADMIN_TOKEN: 's35-admin-token-0123456789',
    TOKEN_SECRET: 's35-token-secret-0123456789abcdef',
    ALLOW_RESET: 'true',
    LOG_LEVEL: 'error',
  });
  const db = open(config.dbPath, config);
  await seed(db);
  const app = createApp({ db, config });
  const port = await new Promise((resolve, reject) => {
    const onError = (err) => { app.server.removeListener('listening', onListening); reject(err); };
    const onListening = () => { app.server.removeListener('error', onError); resolve(app.server.address().port); };
    app.server.once('error', onError);
    app.server.once('listening', onListening);
    app.server.listen(0, '127.0.0.1');
  });
  const base = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const headers = { 'content-type': 'application/json' };
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

  const first = await fetch(`${base}/mcp`, { method: 'POST', headers, body });
  assert.equal(first.status, 200, 'first request allowed');

  const second = await fetch(`${base}/mcp`, { method: 'POST', headers, body });
  assert.equal(second.status, 429, 'second request rate limited');
  const json = await second.json();
  assert.equal(json.error.code, -32002, 'rate_limited code -32002');
  assert.equal(json.error.message, 'rate_limited');
});
