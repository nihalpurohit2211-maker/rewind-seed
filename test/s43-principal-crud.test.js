import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import {
  createPrincipal,
  listPrincipals,
  rotatePrincipal,
  deactivatePrincipal,
  authenticatePrincipal,
} from '../src/principals.js';

test('principal CRUD and rotation [SEC-03]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s43-crud-'));
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    TOKEN_SECRET: 's43-crud-token-secret-0123456789abcdef',
    ADMIN_TOKEN: 's43-crud-admin-token-0123456789',
    LOG_LEVEL: 'error',
  });
  const db = open(config.dbPath, config);
  await seed(db);
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const p = createPrincipal(db, {
    id: 'P-CRUD', name: 'Crud', role: 'operator', token: 'tok-crud-0001',
  }, config);
  assert.equal(p.id, 'P-CRUD');
  assert.equal(p.role, 'operator');
  assert.equal(p.active, true);

  const list = listPrincipals(db).map((x) => x.id);
  assert.ok(list.includes('P-CRUD'));
  assert.ok(list.includes('admin'));

  const got = getPrincipalCheck(db, 'P-CRUD');
  assert.equal(got.role, 'operator');

  const rotated = rotatePrincipal(db, 'P-CRUD', 'tok-crud-0002', config);
  assert.equal(rotated.id, 'P-CRUD');
  assert.equal(authenticatePrincipal(db, 'tok-crud-0001', config), undefined);
  assert.equal(authenticatePrincipal(db, 'tok-crud-0002', config)?.id, 'P-CRUD');

  const deact = deactivatePrincipal(db, 'P-CRUD');
  assert.equal(deact.active, false);
  assert.equal(authenticatePrincipal(db, 'tok-crud-0002', config), undefined);

  assert.throws(
    () => createPrincipal(db, { id: 'P-BAD', name: 'X', role: 'bogus', token: 't' }, config),
    (err) => err.message.includes('invalid role')
  );
});

test('inactive principal cannot authenticate [SEC-03]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s43-inactive-'));
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    TOKEN_SECRET: 's43-inactive-token-secret-0123456789abcdef',
    ADMIN_TOKEN: 's43-inactive-admin-token-0123456789',
    LOG_LEVEL: 'error',
  });
  const db = open(config.dbPath, config);
  await seed(db);
  createPrincipal(db, {
    id: 'P-INACTIVE', name: 'Inactive', role: 'observer', token: 'tok-inactive-0001',
  }, config);
  assert.equal(authenticatePrincipal(db, 'tok-inactive-0001', config)?.id, 'P-INACTIVE');
  deactivatePrincipal(db, 'P-INACTIVE');
  assert.equal(authenticatePrincipal(db, 'tok-inactive-0001', config), undefined);
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function getPrincipalCheck(db, id) {
  return db.prepare('SELECT id, role, active FROM principals WHERE id = ?').get(id);
}
