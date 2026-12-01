import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { write } from '../src/gateway.js';
import { evaluateWrite, reconcileWorld } from '../src/alerts.js';
import { transitionIncident } from '../src/engine/incidents.js';
import { FIXTURE_TOKENS } from '../src/seed.js';
import { repair } from '../src/repair.js';

test('P3-01: alerts are opened inside gateway.write (evaluate hook, same transaction)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p301-alert-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  await runScenario(db, 'f1');

  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get('A-1');
  assert.ok(alert, 'alert A-1 opened by gateway.write evaluate hook');
  assert.equal(alert.first_bad_seq, 10);
  assert.equal(alert.status, 'open');
});

test('P3-01: a rolled-back gateway.write also rolls back the alert it would open', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p301-rollback-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // An evaluate hook that throws rolls back the whole gateway.write transaction,
  // including any alert the hook would have opened.
  assert.throws(
    () =>
      write(db, {
        token: FIXTURE_TOKENS['AG-BILL'],
        tool: 'update_invoice',
        entity: 'INV-1042',
        field: 'qty',
        value: 999,
        source_doc: 'PO-1042',
      }, { evaluate: () => { throw new Error('boom'); } }),
    /boom/
  );

  const head = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
  assert.equal(head, 9, 'rolled-back write left no ledger row');
  const alertCount = db.prepare('SELECT COUNT(*) AS n FROM alerts').get().n;
  assert.equal(alertCount, 0, 'rolled-back write opened no alert');
});

test('P3-04: incidents are created at alert-open inside gateway.write, not as ledger rows [INC-01]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p301-incident-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // One incident per alert-open, created in the same transaction as the alert.
  const incidents = db
    .prepare('SELECT id, alert_id, state FROM incidents ORDER BY id')
    .all();
  assert.deepEqual(
    incidents.map((i) => i.id),
    ['INC-A-1', 'INC-A-2'],
    'f1 opened one incident per alert'
  );
  assert.equal(incidents[0].alert_id, 'A-1');
  assert.equal(incidents[0].state, 'open');

  const opened = db
    .prepare("SELECT COUNT(*) AS n FROM control_events WHERE event_type = 'incident_opened'")
    .get().n;
  assert.equal(opened, 2, 'one incident_opened control event per alert-open');

  // The incident is not a ledger row.
  const ledgerRow = db.prepare('SELECT * FROM ledger WHERE entity = ?').get('INC-A-1');
  assert.equal(ledgerRow, undefined, 'incident is not recorded as a ledger row');

  // repair() records its outcome on the incident that already exists.
  const result = repair(db, 'A-1');
  assert.equal(result.incident_id, 'INC-A-1');
  const incident = db.prepare('SELECT * FROM incidents WHERE id = ?').get('INC-A-1');
  assert.equal(incident.repaired_field, 'qty');
  assert.equal(incident.repaired_seq, 29);
  assert.equal(incident.preserved, 15);
});

test('P3-04: a reopened alert starts a second, linked incident [INC-01]', async (t) => {
  const db = open(':memory:');
  await seed(db);
  t.after(() => db.close());

  const bill = (field, value) => ({
    token: FIXTURE_TOKENS['AG-BILL'],
    tool: 'update_invoice',
    entity: 'INV-1042',
    field,
    value,
    source_doc: 'PO-1042',
  });

  // Break qty: A-1 opens and INC-A-1 is created with it.
  write(db, bill('qty', 180), { evaluate: evaluateWrite });
  const first = db.prepare("SELECT * FROM incidents WHERE alert_id = 'A-1'").all();
  assert.equal(first.length, 1);
  assert.equal(first[0].id, 'INC-A-1');

  // The repair flow resolves INC-A-1 and the rule fix closes A-1.
  transitionIncident(db, 'INC-A-1', 'plan_proposed', {});
  transitionIncident(db, 'INC-A-1', 'start_reconciliation', {});
  transitionIncident(db, 'INC-A-1', 'resolve', {});
  write(db, {
    token: FIXTURE_TOKENS['AG-REPAIR'],
    tool: 'rollback_agent',
    entity: 'INV-1042',
    field: 'qty',
    value: 40,
    source_doc: 'PO-1042',
  }, { evaluate: evaluateWrite });
  assert.equal(db.prepare("SELECT status FROM alerts WHERE id = 'A-1'").get().status, 'closed');

  // Break it again: the alert reopens and the new fault gets its own incident,
  // linked to the one it replaced.
  write(db, bill('qty', 180), { evaluate: evaluateWrite });
  const incidents = db
    .prepare("SELECT * FROM incidents WHERE alert_id = 'A-1' ORDER BY rowid")
    .all();
  assert.equal(incidents.length, 2, 'reopen creates a second incident');
  assert.equal(incidents[1].parent_incident_id, 'INC-A-1');
  assert.notEqual(incidents[1].fault_key, incidents[0].fault_key);
});

test('P3-04: reconcile_world backfills an incident for an alert that is already open [INC-01]', async (t) => {
  const db = open(':memory:');
  await seed(db);
  t.after(() => db.close());

  // A world from before INC-01 was wired: the alert is open, no incident.
  write(db, {
    token: FIXTURE_TOKENS['AG-BILL'],
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 180,
    source_doc: 'PO-1042',
  }, { evaluate: evaluateWrite });
  db.prepare("DELETE FROM incidents WHERE alert_id = 'A-1'").run();

  const result = reconcileWorld(db);
  assert.ok(result.rules_failing >= 1, 'the scan still sees the failing rule');
  const incident = db.prepare("SELECT * FROM incidents WHERE alert_id = 'A-1'").get();
  assert.ok(incident, 'the scan backfilled the incident for the open alert');
  assert.equal(incident.state, 'open');
});
