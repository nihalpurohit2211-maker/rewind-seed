import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { createIncident, transitionIncident } from '../src/engine/incidents.js';
import { escalateIncident, validatePackage, PACKAGE_FIELDS } from '../src/engine/escalate.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p409-'));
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

const ESCALATION_PACKAGE = {
  known: ['INV-1042.qty broken at seq 10'],
  inferred: ['provider dispatch may have occurred'],
  unknown: ['provider current state'],
  next_authoritative_source: 'provider API',
  remaining_strategies: ['compensate', 're-issue payment'],
  prior_strategies_failed: ['restore'],
  decision_needed: 'whether to compensate or re-issue',
  options: [
    { id: 'compensate', consequence: 'credit customer', risk: 'low' },
    { id: 'reissue', consequence: 'new payment', risk: 'medium' },
  ],
  recommended_option: 'compensate',
  writes_blocked: ['pay_invoice', 'mark_paid'],
  tasks_may_continue: ['investigate', 'notify_customer'],
};

test('escalation: PACKAGE_FIELDS contains all ESC-01 fields', () => {
  assert.ok(PACKAGE_FIELDS.includes('known'));
  assert.ok(PACKAGE_FIELDS.includes('inferred'));
  assert.ok(PACKAGE_FIELDS.includes('unknown'));
  assert.ok(PACKAGE_FIELDS.includes('next_authoritative_source'));
  assert.ok(PACKAGE_FIELDS.includes('remaining_strategies'));
  assert.ok(PACKAGE_FIELDS.includes('prior_strategies_failed'));
  assert.ok(PACKAGE_FIELDS.includes('decision_needed'));
  assert.ok(PACKAGE_FIELDS.includes('options'));
  assert.ok(PACKAGE_FIELDS.includes('recommended_option'));
  assert.ok(PACKAGE_FIELDS.includes('writes_blocked'));
  assert.ok(PACKAGE_FIELDS.includes('tasks_may_continue'));
  assert.equal(PACKAGE_FIELDS.length, 11);
});

test('escalation: validatePackage accepts a complete package', () => {
  const pkg = validatePackage(ESCALATION_PACKAGE);
  assert.ok(pkg);
  assert.equal(pkg.recommended_option, 'compensate');
});

test('escalation: validatePackage rejects incomplete package', () => {
  const bad = { ...ESCALATION_PACKAGE };
  delete bad.options;
  assert.throws(() => validatePackage(bad), /missing fields/);
});

test('escalation: validatePackage rejects empty options', () => {
  const bad = { ...ESCALATION_PACKAGE, options: [] };
  assert.throws(() => validatePackage(bad), /non-empty/);
});

test('escalation: validatePackage rejects missing recommended_option', () => {
  const bad = { ...ESCALATION_PACKAGE, recommended_option: '' };
  assert.throws(() => validatePackage(bad), /recommended_option/);
});

test('escalation: escalateIncident records owner and next step, transitions to escalated', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const result = escalateIncident(db, {
    incidentId: 'INC-A-1',
    owner: 'AG-OPERATOR',
    nextStep: 'contact provider',
    package: ESCALATION_PACKAGE,
    actor: 'demo-operator',
    actorRole: 'operator',
  });
  assert.ok(result.escalation_id);
  assert.equal(result.incident_id, 'INC-A-1');
  assert.equal(result.owner, 'AG-OPERATOR');
  assert.equal(result.next_step, 'contact provider');

  const incident = db
    .prepare('SELECT state, owner, next_step FROM incidents WHERE id = ?')
    .get('INC-A-1');
  assert.equal(incident.state, 'escalated');
  assert.equal(incident.owner, 'AG-OPERATOR');
  assert.equal(incident.next_step, 'contact provider');

  const event = db
    .prepare(
      `SELECT * FROM control_events WHERE event_type = 'escalate_incident' ORDER BY rowid DESC LIMIT 1`
    )
    .get();
  assert.ok(event);
  assert.equal(event.actor, 'demo-operator');
  assert.equal(JSON.parse(event.payload).owner, 'AG-OPERATOR');
  assert.equal(JSON.parse(event.payload).next_step, 'contact provider');
});

test('escalation: escalateIncident rejects unknown incident', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.throws(
    () =>
      escalateIncident(db, {
        incidentId: 'INC-NOPE',
        owner: 'AG-OPERATOR',
        nextStep: 'x',
        package: ESCALATION_PACKAGE,
        actor: 'demo-operator',
        actorRole: 'operator',
      }),
    /unknown incident/
  );
});

test('escalation: escalation cannot execute or grant permission (ESC-03)', async () => {
  // The escalate module must not import execute or gateway.
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/engine/escalate.js', import.meta.url), 'utf8');
  assert.ok(!src.includes("'../engine/execute'"), 'escalate must not import execute');
  assert.ok(!src.includes("'../gateway'"), 'escalate must not import gateway');
});
