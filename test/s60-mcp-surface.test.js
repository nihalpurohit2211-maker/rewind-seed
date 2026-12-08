import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import {
  getCapabilities,
  listIncidents,
  getIncident,
  investigateIncidentTool,
  analyzeImpact,
  proposePlan,
  simulatePlan,
  reconcileWorldTool,
  compareRunsTool,
} from '../src/tools.js';
import { simulationContext } from '../src/engine/simulate.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p313-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  return { db, dir };
}

test('tools/list returns all 26 tools', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const names = getCapabilities(db).structuredContent.tools;
  assert.ok(names.includes('get_capabilities'));
  assert.ok(names.includes('list_incidents'));
  assert.ok(names.includes('get_incident'));
  assert.ok(names.includes('investigate_incident'));
  assert.ok(names.includes('analyze_impact'));
  assert.ok(names.includes('propose_plan'));
  assert.ok(names.includes('simulate_plan'));
  assert.ok(names.includes('reconcile_world'));
  assert.ok(names.includes('compare_runs'));
  // Original 9 still present
  assert.ok(names.includes('list_agents'));
  assert.ok(names.includes('get_system_health'));
  assert.ok(names.includes('get_alerts'));
  assert.ok(names.includes('get_action_log'));
  assert.ok(names.includes('run_scenario'));
  assert.ok(names.includes('quarantine_agent'));
  assert.ok(names.includes('release_agent'));
  assert.ok(names.includes('rollback_agent'));
  assert.ok(names.includes('reset_demo_data'));
  // Phase 4 additions
  assert.ok(names.includes('approve_plan'));
  assert.ok(names.includes('reject_plan'));
  assert.ok(names.includes('revise_plan'));
  assert.ok(names.includes('execute_plan'));
  assert.ok(names.includes('mark_effect_resolved'));
  assert.ok(names.includes('escalate_incident'));
  assert.ok(names.includes('block_action_class'));
  assert.ok(names.includes('agent_action'));
  assert.equal(names.length, 26);
});

test('list_incidents returns incidents', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const result = listIncidents(db);
  assert.equal(result.isError, false);
  assert.ok(Array.isArray(result.structuredContent.incidents));
});

test('get_incident returns incident by id', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Create an incident first
  const { createIncident } = await import('../src/engine/incidents.js');
  createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });

  const result = getIncident(db, { incident_id: 'INC-A-1' });
  assert.equal(result.isError, false);
  assert.equal(result.structuredContent.incident.id, 'INC-A-1');

  const missing = getIncident(db, { incident_id: 'INC-NONEXISTENT' });
  assert.equal(missing.isError, true);
});

test('investigate_incident returns investigation report', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const { createIncident } = await import('../src/engine/incidents.js');
  createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });

  const result = investigateIncidentTool(db, { incident_id: 'INC-A-1' });
  assert.equal(result.isError, false);
  assert.ok(result.structuredContent.incident_id);
  assert.equal(typeof result.structuredContent.state_trusted, 'boolean');
  assert.ok(Array.isArray(result.structuredContent.timeline));
  assert.ok(Array.isArray(result.structuredContent.contradictions));
  assert.ok(Array.isArray(result.structuredContent.gaps));
  assert.ok(Array.isArray(result.structuredContent.next_queries));
});

test('analyze_impact returns impact scope', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const { createIncident } = await import('../src/engine/incidents.js');
  createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });

  const result = analyzeImpact(db, { incident_id: 'INC-A-1' });
  assert.equal(result.isError, false);
  assert.ok(Array.isArray(result.structuredContent.scope));
  assert.ok(Array.isArray(result.structuredContent.preserve_set));
});

test('propose_plan returns a deterministic plan', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const { createIncident } = await import('../src/engine/incidents.js');
  createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });

  const result = proposePlan(db, { incident_id: 'INC-A-1' });
  assert.equal(result.isError, false);
  assert.ok(result.structuredContent.plan_id);
  assert.equal(result.structuredContent.incident_id, 'INC-A-1');
  assert.ok(Array.isArray(result.structuredContent.actions));
  assert.equal(result.structuredContent.actions.length, 4);
  assert.ok(
    result.structuredContent.basis_seq >= 10,
    'basis_seq is the target entity version at planning time'
  );
  assert.equal(typeof result.structuredContent.plan_hash, 'string');
  assert.equal(result.structuredContent.plan_hash.length, 64);
});

test('simulate_plan requires an authenticated actor', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // No request-scoped bearer token is bound, so the preview is refused.
  const result = simulatePlan(db, {
    incident_id: 'INC-A-1',
    action: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 9999,
    source_doc: 'PO-1042',
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /no authenticated actor/);
});

test('simulate_plan returns diff and invariants when an actor is bound', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const beforeQty = db.prepare('SELECT qty FROM invoices WHERE id = ?').get('INV-1042').qty;
  const result = simulationContext.run('tok_bill_c4a9', () =>
    simulatePlan(db, {
      incident_id: 'INC-A-1',
      action: 'update_invoice',
      entity: 'INV-1042',
      field: 'qty',
      value: 9999,
      source_doc: 'PO-1042',
    })
  );
  assert.equal(result.isError, false, result.content ? result.content[0].text : 'no result');
  const diff = result.structuredContent.result;
  assert.ok(diff, 'a diff must be present for a valid preview');
  assert.equal(diff.entity, 'INV-1042');
  assert.equal(diff.field, 'qty');
  assert.equal(String(diff.old), String(beforeQty), 'old value is the current value');
  assert.equal(String(diff.new), '9999', 'new value is the proposed value');
  assert.equal(result.structuredContent.invariants.head_seq_unchanged, true);
  assert.equal(result.structuredContent.invariants.head_hash_unchanged, true);
});

test('reconcile_world runs full re-evaluation', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const result = reconcileWorldTool(db, {});
  assert.equal(result.isError, false);
  assert.ok(typeof result.structuredContent.rules_evaluated === 'number');
  assert.ok(typeof result.structuredContent.rules_failing === 'number');
});

test('compare_runs compares two runs', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const cleanRun = {
    alerts: [{ id: 'A-1', rule_id: 'INV-QTY-MATCH' }],
    writes: [{ entity: 'INV-1042', field: 'qty', new: 40 }],
  };
  const faultedRun = {
    alerts: [
      { id: 'A-1', rule_id: 'INV-QTY-MATCH' },
      { id: 'A-2', rule_id: 'INV-NET-BASE' },
    ],
    writes: [
      { entity: 'INV-1042', field: 'qty', new: 400 },
      { entity: 'INV-1042', field: 'net', new: 16200 },
    ],
  };

  const result = compareRunsTool(db, { clean_run: cleanRun, faulted_run: faultedRun });
  assert.equal(result.isError, false);
  assert.ok(Array.isArray(result.structuredContent.alertDiff));
  assert.ok(Array.isArray(result.structuredContent.writeDiff));
  assert.ok(
    result.structuredContent.alertDiff.includes('A-2'),
    'A-2 should be in alert diff'
  );
});
