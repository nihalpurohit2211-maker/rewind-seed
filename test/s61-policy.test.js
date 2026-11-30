import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import {
  defaultPolicy,
  ensureDefaultPolicy,
  getPolicy,
  setPolicy,
  RUBRIC,
  OUTCOME_MATRIX,
  DEFAULT_MODE,
} from '../src/engine/policy.js';
import { createIncident } from '../src/engine/incidents.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p401-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  return { db, dir };
}

test('policy: default policy has content hash, rubric and mode', (t) => {
  const policy = defaultPolicy({ version: 'v1', createdBy: 'AG-CONTROL' });
  assert.equal(policy.name, 'default');
  assert.equal(policy.version, 'v1');
  assert.equal(policy.mode, DEFAULT_MODE);
  assert.equal(typeof policy.content_hash, 'string');
  assert.equal(policy.content_hash.length, 64);
  assert.ok(/^[0-9a-f]{64}$/.test(policy.content_hash));
  assert.ok(policy.rubric);
  assert.ok(RUBRIC.low && RUBRIC.medium && RUBRIC.high);
  assert.ok(OUTCOME_MATRIX['medium risk']);
});

test('policy: content hash is deterministic and content-dependent', () => {
  const a = defaultPolicy({ version: 'v1' });
  const b = defaultPolicy({ version: 'v1' });
  assert.equal(a.content_hash, b.content_hash, 'same content -> same hash');
  const c = defaultPolicy({ version: 'v2' });
  assert.notEqual(a.content_hash, c.content_hash, 'different version -> different hash');
});

test('policy: ensureDefaultPolicy inserts and is idempotent', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p401-'));
  const db = open(join(dir, 'world.db'));
  // open() migrates to latest (policies table exists); no seed yet.
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  const first = ensureDefaultPolicy(db);
  assert.equal(first.inserted, true, 'first call inserts the default policy');
  assert.equal(first.policy.version, 'v1');
  assert.equal(first.policy.mode, 'plan_only');

  const second = ensureDefaultPolicy(db);
  assert.equal(second.inserted, false, 'second call is idempotent (no re-insert)');

  const row = db.prepare('SELECT * FROM policies WHERE version = ?').get('v1');
  assert.ok(row);
  assert.equal(row.content_hash, first.policy.content_hash);
});

test('policy: getPolicy retrieves stored policy', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  ensureDefaultPolicy(db);

  const got = getPolicy(db, 'v1');
  assert.ok(got);
  assert.equal(got.version, 'v1');
  assert.equal(got.content_hash, got.content_hash);
  assert.equal(getPolicy(db, 'nope'), null);
});

test('policy: setPolicy versions a new policy and audits it', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  ensureDefaultPolicy(db);

  const before = db
    .prepare('SELECT COUNT(*) AS n FROM control_events')
    .get().n;
  const result = setPolicy(db, {
    name: 'strict',
    version: 'v2',
    mode: 'controlled_recovery',
    rubric: RUBRIC,
    createdBy: 'AG-CONTROL',
  });
  assert.equal(result.policy.version, 'v2');
  assert.equal(result.policy.mode, 'controlled_recovery');
  assert.equal(result.policy.content_hash.length, 64);

  const after = db
    .prepare('SELECT COUNT(*) AS n FROM control_events')
    .get().n;
  assert.equal(after, before + 1, 'policy versioning audited as a control event');

  const dup = () =>
    setPolicy(db, { name: 'strict', version: 'v2', mode: 'observe_only', rubric: RUBRIC, createdBy: 'AG-CONTROL' });
  assert.throws(dup, /already exists/);
});

test('policy: incident pins the policy version it was evaluated against', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  ensureDefaultPolicy(db);

  const incident = createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
    policyVersion: 'v1',
  });
  assert.equal(incident.id, 'INC-A-1');

  const row = db.prepare('SELECT policy_version FROM incidents WHERE id = ?').get('INC-A-1');
  assert.equal(row.policy_version, 'v1', 'incident pinned to policy version');
});
