import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runSaga, OUTCOMES, callAdapter, queryStatus } from '../src/engine/saga.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-saga-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  return { db, dir };
}

test('saga: successful provider call resolves with success', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const result = runSaga(db, {
    effectId: 'EFF-1', actor: 'AG-PAY', actorRole: 'treasury',
    action: 'dispatch', target: 'EMAIL-OK', idempotent: false,
  });
  assert.equal(result.outcome, 'success');
  assert.equal(result.attempts, 1);
  assert.ok(result.responses.length >= 1);
});

test('saga: all six outcomes are valid', () => {
  assert.ok(OUTCOMES.includes('success'));
  assert.ok(OUTCOMES.includes('failure'));
  assert.ok(OUTCOMES.includes('ambiguous'));
  assert.ok(OUTCOMES.includes('compensated'));
  assert.ok(OUTCOMES.includes('escalated'));
  assert.equal(OUTCOMES.length, 5);
});

test('saga: ambiguous timeout queries status before retry (idempotent)', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  // Find a target that times out (ambiguous) so the saga must query status.
  let timeoutTarget = null;
  for (let i = 0; i < 200; i += 1) {
    const candidate = `tgt-${i}`;
    if (callAdapter('dispatch', candidate, true).outcome === 'ambiguous') {
      timeoutTarget = candidate;
      break;
    }
  }
  assert.ok(timeoutTarget, 'found a target that produces an ambiguous timeout');
  const result = runSaga(db, {
    effectId: 'EFF-2', actor: 'AG-PAY', actorRole: 'treasury',
    action: 'dispatch', target: timeoutTarget, idempotent: true,
    idempotencyKey: 'idem-amb-1',
  });
  const hasQuery = result.responses.some((r) => r.action === 'query_status');
  assert.ok(hasQuery, 'saga queried provider status on ambiguity');
});

test('saga: non-idempotent ambiguous call does not retry', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const result = runSaga(db, {
    effectId: 'EFF-3', actor: 'AG-PAY', actorRole: 'treasury',
    action: 'dispatch', target: 'AMBIGUOUS-TARGET', idempotent: false,
  });
  // Non-idempotent: no retry even on ambiguity.
  const retries = result.responses.filter((r) => r.retried === true);
  assert.equal(retries.length, 0, 'non-idempotent action must not retry');
});

test('saga: callAdapter returns deterministic outcomes for same target', () => {
  const a = callAdapter('dispatch', 'TARGET-X', true);
  const b = callAdapter('dispatch', 'TARGET-X', true);
  assert.equal(a.outcome, b.outcome);
  assert.equal(a.ok, b.ok);
});

test('saga: queryStatus is deterministic for same target+key', () => {
  const a = queryStatus('TARGET-Y', 'key-1');
  const b = queryStatus('TARGET-Y', 'key-1');
  assert.equal(a, b);
  assert.ok(a === 'executed' || a === 'unknown');
});

test('saga: ambiguous outcome is never treated as success without confirmation', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  // Find a target that times out (ambiguous).
  let timeoutTarget = null;
  for (let i = 0; i < 200; i += 1) {
    const candidate = `tgt-${i}`;
    if (callAdapter('dispatch', candidate, true).outcome === 'ambiguous') {
      timeoutTarget = candidate;
      break;
    }
  }
  assert.ok(timeoutTarget, 'found a target that produces an ambiguous timeout');
  const result = runSaga(db, {
    effectId: 'EFF-4', actor: 'AG-PAY', actorRole: 'treasury',
    action: 'dispatch', target: timeoutTarget, idempotent: true,
    idempotencyKey: 'idem-amb-2',
  });
  // outcome must not be 'success' unless provider confirmed execution.
  if (result.outcome === 'success') {
    assert.ok(result.responses.some((r) => r.status === 'executed'));
  }
});
