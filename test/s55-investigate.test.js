import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import {
  investigateIncident,
  attributeV2,
  INVESTIGATION_SCHEMA,
  validateReport,
} from '../src/engine/investigate.js';
import { createIncident } from '../src/engine/incidents.js';
import { attribute } from '../src/attribution.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p308-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  // Create an incident at alert-open so investigation has something to examine.
  createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });
  return { db, dir };
}

test('investigate_incident produces a schema-valid report [DET-03]', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const report = investigateIncident(db, 'INC-A-1');

  assert.equal(report.incident_id, 'INC-A-1');
  assert.equal(typeof report.state_trusted, 'boolean');
  assert.ok(Array.isArray(report.timeline));
  assert.ok(Array.isArray(report.contradictions));
  assert.ok(Array.isArray(report.gaps));
  assert.ok(report.attribution);
  assert.ok(Array.isArray(report.next_queries));

  const errors = validateReport(report);
  assert.equal(errors.length, 0, `report validation errors: ${errors.join(', ')}`);
});

test('attributeV2 extends legacy attribute with causality [DET-03]', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const v2 = attributeV2(db, 'INC-A-1');
  const legacy = attribute(db, 'A-1');

  assert.equal(v2.legacy.agent_id, legacy.agent_id);
  assert.equal(v2.legacy.seq, legacy.seq);
  assert.equal(v2.legacy.confidence, legacy.confidence);
  assert.ok(Array.isArray(v2.causality));
  assert.ok(v2.causality.length > 0);
  assert.ok(Array.isArray(v2.evidence_ids));
  assert.ok(v2.evidence_ids.length > 0);

  const last = v2.causality[v2.causality.length - 1];
  assert.equal(last.is_fault, true);
});

test('legacy attribute() is untouched [DET-03]', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const result = attribute(db, 'A-1');
  assert.equal(result.agent_id, 'AG-BILL');
  assert.equal(result.seq, 10);
  assert.equal(result.confidence, 1.0);
  assert.equal(result.tool, 'update_invoice');
});
