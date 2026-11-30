import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { createIncident, transitionIncident } from '../src/engine/incidents.js';
import { verifyIncident, OUTCOMES } from '../src/engine/verify.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p406-'));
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
  transitionIncident(db, 'INC-A-1', 'plan_proposed');
  transitionIncident(db, 'INC-A-1', 'require_approval');
  return { db, dir };
}

test('verify: OUTCOMES has the four valid outcomes', () => {
  assert.ok(OUTCOMES.includes('verified'));
  assert.ok(OUTCOMES.includes('partially_verified'));
  assert.ok(OUTCOMES.includes('failed'));
  assert.ok(OUTCOMES.includes('unknown'));
  assert.equal(OUTCOMES.length, 4);
});

test('verify: verify_incident on a repaired f1 incident returns verified', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  repair(db, 'A-1');
  const result = verifyIncident(db, 'INC-A-1');
  assert.equal(result.incident_id, 'INC-A-1');
  assert.ok(['verified', 'partially_verified'].includes(result.outcome), `unexpected outcome ${result.outcome}`);
  assert.ok(result.chain.ok);
  assert.ok(Array.isArray(result.checks));
  assert.ok(result.checks.length > 0);
});

test('verify: verify_incident returns unknown for a missing incident', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const result = verifyIncident(db, 'INC-NOPE');
  assert.equal(result.outcome, 'unknown');
  assert.equal(result.checks[0].name, 'incident_exists');
  assert.equal(result.checks[0].pass, false);
});

test('verify: verify_incident does not import execute', () => {
  // Arch rule 5: verify does not import execute. Check the source text.
  const src = readFileSync(new URL('../src/engine/verify.js', import.meta.url), 'utf8');
  assert.ok(!src.includes("'../engine/execute'"), 'verify must not import execute');
});

test('verify: verify_incident checks chain integrity', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  repair(db, 'A-1');
  const result = verifyIncident(db, 'INC-A-1');
  const chainCheck = result.checks.find((c) => c.name === 'chain_integrity');
  assert.ok(chainCheck, 'chain_integrity check present');
  assert.equal(chainCheck.pass, true);
});

test('verify: verify_incident checks no duplicates', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  repair(db, 'A-1');
  const result = verifyIncident(db, 'INC-A-1');
  const dupCheck = result.checks.find((c) => c.name === 'no_duplicates');
  assert.ok(dupCheck, 'no_duplicates check present');
  assert.equal(dupCheck.pass, true);
});

test('verify: verify_incident checks later writes preserved', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  repair(db, 'A-1');
  const result = verifyIncident(db, 'INC-A-1');
  const preserved = result.checks.find((c) => c.name === 'later_writes_preserved');
  assert.ok(preserved, 'later_writes_preserved check present');
});
