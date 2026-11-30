import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { createIncident } from '../src/engine/incidents.js';
import { recordEffect, markEffectResolved, getEffect, STATES } from '../src/engine/effects.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p405-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
    policyVersion: 'v1',
  });
  return { db, dir };
}

test('effects: f1 records PAY-1042 as pending_human external effect', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  const rows = db.prepare('SELECT * FROM external_effects WHERE target_ref = ?').all('PAY-1042');
  assert.equal(rows.length, 1, 'PAY-1042 recorded once');
  const effect = rows[0];
  assert.equal(effect.incident_id, 'INC-A-1');
  assert.equal(effect.type, 'payment');
  assert.equal(effect.target_ref, 'PAY-1042');
  assert.equal(effect.class, 'irreversible');
  assert.equal(effect.state, 'pending_human');
  assert.equal(effect.owner, 'AG-PAY');
  assert.equal(effect.evidence_ref, 'INV-1042');
});

test('effects: recordEffect and getEffect round-trip', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  const result = recordEffect(db, {
    incidentId: 'INC-A-1',
    type: 'email',
    targetRef: 'EMAIL-999',
    class: 'compensatable',
    owner: 'demo-operator',
    evidenceRef: 'INV-1042',
    state: 'pending_human',
  });
  assert.ok(result.id);
  assert.equal(result.state, 'pending_human');

  const effect = getEffect(db, result.id);
  assert.ok(effect);
  assert.equal(effect.id, result.id);
  assert.equal(effect.state, 'pending_human');
  assert.equal(effect.class, 'compensatable');
});

test('effects: recordEffect rejects invalid state', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.throws(
    () => recordEffect(db, {
      incidentId: 'INC-A-1', type: 'x', targetRef: 'y', class: 'z', owner: 'o', state: 'bogus',
    }),
    /invalid state/
  );
});

test('effects: markEffectResolved changes state and records resolution', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  const result = recordEffect(db, {
    incidentId: 'INC-A-1', type: 'email', targetRef: 'EMAIL-999', class: 'compensatable',
    owner: 'demo-operator', state: 'pending_human',
  });
  const resolved = markEffectResolved(db, { effectId: result.id, resolver: 'demo-operator', state: 'compensated' });
  assert.equal(resolved.state, 'compensated');
  assert.ok(resolved.resolvedAt);

  const effect = getEffect(db, result.id);
  assert.equal(effect.state, 'compensated');
  assert.ok(effect.resolved_at);
});

test('effects: markEffectResolved does not reverse the payment (PAY-1042 untouched)', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  const paymentBefore = db.prepare("SELECT amount FROM payments WHERE id = 'PAY-1042'").get();
  assert.equal(paymentBefore.amount, 95580);

  const effect = db.prepare("SELECT id FROM external_effects WHERE target_ref = 'PAY-1042'").get();
  markEffectResolved(db, { effectId: effect.id, resolver: 'demo-operator', state: 'compensated' });

  const paymentAfter = db.prepare("SELECT amount FROM payments WHERE id = 'PAY-1042'").get();
  assert.equal(paymentAfter.amount, 95580, 'payment not rewritten');
});

test('effects: markEffectResolved rejects unknown effect', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.throws(
    () => markEffectResolved(db, { effectId: 'EFF-NOPE', resolver: 'demo-operator' }),
    /unknown effect/
  );
});

test('effects: STATES contains the four valid states', () => {
  assert.ok(STATES.includes('pending_human'));
  assert.ok(STATES.includes('compensated'));
  assert.ok(STATES.includes('confirmed_irreversible'));
  assert.ok(STATES.includes('unknown'));
  assert.equal(STATES.length, 4);
});
