import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { write } from '../src/gateway.js';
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

test('P3-01: incidents are written by repair() in its own transaction, not via gateway.write', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p301-incident-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const before = db.prepare('SELECT COUNT(*) AS n FROM incidents').get().n;
  assert.equal(before, 0, 'no incidents before repair');

  const result = repair(db, 'A-1');
  assert.ok(result.incident_id, 'repair created an incident');
  assert.equal(result.incident_id, 'INC-A-1');

  const incident = db.prepare('SELECT * FROM incidents WHERE id = ?').get('INC-A-1');
  assert.ok(incident, 'incident row persisted');
  assert.equal(incident.alert_id, 'A-1');
  assert.equal(incident.repaired_field, 'qty');

  // The incident is not a ledger row.
  const ledgerRow = db.prepare('SELECT * FROM ledger WHERE entity = ?').get('INC-A-1');
  assert.equal(ledgerRow, undefined, 'incident is not recorded as a ledger row');
});
