import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, DEV_SECRET } from '../src/config.js';

test('development defaults are valid', () => {
  const config = loadConfig({});
  assert.equal(config.env, 'development');
  assert.equal(config.port, 8790);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.dbPath, './data/world.db');
  assert.equal(config.writes, 'open');
  assert.equal(config.allowReset, true);
  assert.equal(config.tokenSecret, DEV_SECRET);
  assert.equal(config.adminToken, 'dev-admin-token-0000');
  assert.equal(config.logLevel, 'info');
  assert.equal(config.busyTimeoutMs, 5000);
  assert.equal(config.shutdownGraceMs, 10000);
});

test('production without secrets names TOKEN_SECRET and ADMIN_TOKEN', () => {
  assert.throws(
    () => loadConfig({ REWIND_ENV: 'production' }),
    (err) => {
      assert.match(err.message, /TOKEN_SECRET/);
      assert.match(err.message, /ADMIN_TOKEN/);
      return true;
    }
  );
});

test('PORT falls back to MCP_PORT and rejects non-integers', () => {
  assert.equal(loadConfig({ MCP_PORT: '9001' }).port, 9001);
  assert.throws(
    () => loadConfig({ PORT: 'abc' }),
    /PORT must be an integer 1-65535/
  );
});

test('ALLOW_RESET defaults false in production and true otherwise', () => {
  const production = loadConfig({
    REWIND_ENV: 'production',
    TOKEN_SECRET: 'a'.repeat(32),
    ADMIN_TOKEN: 'b'.repeat(16),
  });
  assert.equal(production.allowReset, false);
  assert.equal(loadConfig({}).allowReset, true);
  assert.equal(loadConfig({ ALLOW_RESET: 'false' }).allowReset, false);
});
