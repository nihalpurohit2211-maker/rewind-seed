// ---------------------------------------------------------------------------
// Console technical dashboard & /api/safety + /api/activity tests [DSH-02 DSH-03]
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { open } from '../src/db.js';
import { seedSync, FIXTURE_TOKENS } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { renderConsole, renderApi } from '../src/console.js';
import { createPrincipal } from '../src/principals.js';

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s85-'));
  const dbPath = join(dir, 'test.sqlite');
  const db = open(dbPath);
  return {
    db,
    cleanup: () => {
      try { db.close(); } catch {}
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const DEMO_CFG = { env: 'development', profile: 'demo', writes: 'open', allowReset: true };

test('console: overview shows dual chain heads, process counters, and kill-switch telemetry [DSH-02]', () => {
  const { db, cleanup } = freshDb();
  try {
    seedSync(db);
    runScenario(db, 'c1');

    const res = renderConsole('/console', db, DEMO_CFG);
    assert.equal(res.status, 200);
    assert.ok(res.body.includes('Dual chain &amp; engine telemetry'));
    assert.ok(res.body.includes('Kill-switches, blocks &amp; external effects'));
    assert.ok(res.body.includes('Ledger chain head'));
    assert.ok(res.body.includes('Control chain head'));
    assert.ok(res.body.includes('Process counters'));
    assert.ok(res.body.includes('payment:PAY-1042.amount'));
    assert.ok(res.body.includes('ks:on=1'));
  } finally {
    cleanup();
  }
});

test('console: activity shows unchecked when chain check skipped, preserves q in export, and renders request_log [DSH-02]', () => {
  const { db, cleanup } = freshDb();
  try {
    seedSync(db);
    db.prepare(
      'INSERT INTO request_log (request_id, principal_id, tool, first_seq, last_seq, ts) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('req-test-123', 'demo-operator', 'update_invoice', 10, 10, '2026-12-05T00:00:00.000Z');

    const res = renderConsole('/console/activity', db, DEMO_CFG, { q: 'req-test-123' });
    assert.equal(res.status, 200);
    assert.ok(res.body.includes('unchecked'), 'activity should show unchecked when shallow health is used');
    assert.ok(res.body.includes('/console/activity?format=json&amp;q=req-test-123'));
    assert.ok(res.body.includes('Request &amp; correlation log'));
    assert.ok(res.body.includes('req-test-123'));
  } finally {
    cleanup();
  }
});

test('api: /api/safety and /api/activity return technical telemetry and enforce bearer auth [DSH-01 DSH-02]', () => {
  const { db, cleanup } = freshDb();
  try {
    seedSync(db);
    runScenario(db, 'c1');

    const safety = renderApi('/api/safety', db, DEMO_CFG);
    assert.equal(safety.status, 200);
    const sJson = JSON.parse(safety.body);
    assert.equal(sJson.ok, true);
    assert.equal(typeof sJson.data.control_chain.ok, 'boolean');
    assert.equal(sJson.data.blocks.length >= 1, true);
    assert.equal(sJson.data.commerce_queues.communications.length >= 1, true);

    const activity = renderApi('/api/activity', db, DEMO_CFG, { q: 'INV-1017' });
    assert.equal(activity.status, 200);
    const aJson = JSON.parse(activity.body);
    assert.equal(aJson.ok, true);
    assert.ok(Array.isArray(aJson.data.ledger));
    assert.ok(Array.isArray(aJson.data.control_events));
    assert.ok(Array.isArray(aJson.data.request_log));

    const prodCfg = { env: 'production', profile: 'prod', writes: 'bearer', allowReset: false, tokenSecret: 'sec' };
    const unauth = renderApi('/api/safety', db, prodCfg);
    assert.equal(unauth.status, 401);

    const tok = 'tok_obs_s85_test';
    createPrincipal(db, { id: 'obs-1', role: 'observer', name: 'Observer', token: tok }, prodCfg);
    const auth = renderApi('/api/safety', db, prodCfg, {}, `Bearer ${tok}`);
    assert.equal(auth.status, 200);
    assert.ok(FIXTURE_TOKENS['AG-SEED']);
  } finally {
    cleanup();
  }
});
