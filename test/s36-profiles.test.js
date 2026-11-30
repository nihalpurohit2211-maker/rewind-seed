import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { start } from '../src/server.js';

const TOKEN_SECRET = 's36-profile-token-secret-0123456789abcdef';
const ADMIN_TOKEN = 's36-profile-admin-token-0123456789';

function baseConfig(overrides = {}) {
  return loadConfig({
    REWIND_ENV: 'test',
    PORT: '18790',
    DB_PATH: join(mkdtempSync(join(tmpdir(), 'rewind-s36-')), 'world.db'),
    TOKEN_SECRET,
    ADMIN_TOKEN,
    ALLOW_RESET: 'true',
    LOG_LEVEL: 'error',
    ...overrides,
  });
}

test('REWIND_PROFILE defaults to demo, accepts demo|none, rejects others', () => {
  assert.equal(baseConfig().profile, 'demo');
  assert.equal(baseConfig({ REWIND_PROFILE: 'none' }).profile, 'none');
  assert.equal(baseConfig({ REWIND_PROFILE: 'demo' }).profile, 'demo');
  assert.throws(
    () => baseConfig({ REWIND_PROFILE: 'bad' }),
    (err) => err.message.includes('REWIND_PROFILE') && true
  );
});

test('none profile seeds bootstrap principal and system actors only', async (t) => {
  const config = baseConfig({ REWIND_PROFILE: 'none' });
  const dir = dirname(config.dbPath);
  const db = open(config.dbPath, config);
  await seed(db, {
    profile: 'none',
    tokenSecret: config.tokenSecret,
    adminToken: config.adminToken,
  });

  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const principals = db.prepare('SELECT id, role FROM principals ORDER BY id').all();
  assert.equal(principals.length, 3, 'bootstrap admin + AG-REPAIR + AG-CONTROL');
  assert.deepEqual(
    principals.map((p) => p.id).sort(),
    ['AG-CONTROL', 'AG-REPAIR', 'admin']
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM principals').get().n, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agents').get().n, 0);
});

test('server start refuses production with ALLOW_RESET enabled', async () => {
  const env = {
    REWIND_ENV: 'production',
    PORT: '18791',
    DB_PATH: join(mkdtempSync(join(tmpdir(), 'rewind-s36-prod-')), 'world.db'),
    TOKEN_SECRET: TOKEN_SECRET,
    ADMIN_TOKEN: ADMIN_TOKEN,
    ALLOW_RESET: 'true',
    LOG_LEVEL: 'error',
  };
  await assert.rejects(
    () => start(env),
    (err) => err.message.includes('production refuses to start') && true
  );
});

test('server start refuses production with ALLOW_FAULTS enabled', async () => {
  const env = {
    REWIND_ENV: 'production',
    PORT: '18792',
    DB_PATH: join(mkdtempSync(join(tmpdir(), 'rewind-s36-prodf-')), 'world.db'),
    TOKEN_SECRET: TOKEN_SECRET,
    ADMIN_TOKEN: ADMIN_TOKEN,
    ALLOW_FAULTS: 'true',
    LOG_LEVEL: 'error',
  };
  await assert.rejects(
    () => start(env),
    (err) => err.message.includes('production refuses to start') && true
  );
});
