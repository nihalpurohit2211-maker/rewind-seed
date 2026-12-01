import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import {
  createIncident,
  transitionIncident,
  STATES,
  TRANSITIONS,
  illegalTransition,
} from '../src/engine/incidents.js';

const STATE_ORDER = ['open', 'investigating', 'planned', 'awaiting_approval', 'approved', 'executing', 'verifying', 'reconciling', 'resolved', 'escalated'];

function statePath(targetState) {
  const queue = [{ state: 'open', events: [] }];
  const visited = new Set(['open']);

  while (queue.length > 0) {
    const current = queue.shift();
    if (current.state === targetState) return current.events;

    for (const nextState of STATE_ORDER) {
      if (visited.has(nextState)) continue;
      const match = Object.entries(TRANSITIONS[current.state] || {}).find(
        ([, next]) => next === nextState
      );
      if (!match) continue;
      visited.add(nextState);
      queue.push({ state: nextState, events: [...current.events, match[0]] });
    }
  }

  throw new Error(`incidents: no transition path from "open" to "${targetState}"`);
}

function toState(db, incidentId, actor, targetState) {
  let state = 'open';
  for (const event of statePath(targetState)) {
    const result = transitionIncident(db, incidentId, event, { actor, actorRole: 'system' });
    state = result.state;
  }
  return state;
}

test('incidents: exhaustive state x event matrix transitions correctly [INC-01]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p304-matrix-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // For every legal (state, event) transition, put an incident in `state`,
  // apply `event`, and confirm it lands in `nextState` with one control event.
  for (const [state, event, nextState] of Object.entries(TRANSITIONS).flatMap(
    ([s, evts]) =>
      Object.entries(evts).map(([e, n]) => [s, e, n])
  )) {
    try {
      runCombo(db, state, event, nextState);
    } catch (err) {
      throw new Error(`combo ${state}--${event}->${nextState}: ${err.message}`);
    }
  }
});

function runCombo(db, state, event, nextState) {
  const incident = createIncident(db, {
    alertId: `A-M-${state}-${event}`,
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });
  assert.equal(incident.state, 'open');
  assert.equal(incident.faultKey, `A-M-${state}-${event}:10`);
  assert.equal(incident.controlEvent.event_type, 'incident_opened');

  if (state !== 'open') {
    toState(db, incident.id, 'AG-CONTROL', state);
    const stored = db
      .prepare('SELECT state FROM incidents WHERE id = ?')
      .get(incident.id);
    assert.equal(stored.state, state);
  }

  const result = transitionIncident(db, incident.id, event, {
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });
  if (event === 'reopen') {
    // Reopen keeps the original incident resolved and creates a linked child.
    assert.equal(result.state, 'resolved');
    assert.ok(result.childIncident, 'reopen creates a linked child incident');
  } else {
    assert.equal(result.state, nextState, `${state} --${event}-> ${nextState}`);
    assert.equal(result.event, event);
    assert.equal(result.controlEvent.event_type, `incident_${event}`);
    assert.equal(result.controlEvent.payload.from, state);
    assert.equal(result.controlEvent.payload.to, nextState);
  }

  const stored2 = db
    .prepare('SELECT state FROM incidents WHERE id = ?')
    .get(incident.id);
  assert.equal(stored2.state, event === 'reopen' ? 'resolved' : nextState);
}

test('incidents: illegal transitions throw illegal_transition [INC-01]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p304-illegal-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);

  const incident = createIncident(db, {
    alertId: 'A-ILLEGAL',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });

  assert.throws(
    () => transitionIncident(db, incident.id, 'resolve'),
    (err) => err.code === 'ILLEGAL_TRANSITION'
  );
  assert.throws(
    () => transitionIncident(db, incident.id, 'start_reconciliation'),
    (err) => err.code === 'ILLEGAL_TRANSITION'
  );

  const planned = transitionIncident(db, incident.id, 'plan_proposed');
  assert.throws(
    () => transitionIncident(db, planned.id, 'plan_proposed'),
    (err) => err.code === 'ILLEGAL_TRANSITION'
  );

  const reconciled = transitionIncident(
    db,
    transitionIncident(db, planned.id, 'start_reconciliation').id,
    'resolve'
  );
  assert.throws(
    () => transitionIncident(db, reconciled.id, 'plan_proposed'),
    (err) => err.code === 'ILLEGAL_TRANSITION'
  );

  assert.throws(
    () => transitionIncident(db, 'INC-NOPE', 'resolve'),
    (err) => err.code === 'UNKNOWN_INCIDENT'
  );

  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('incidents: reopen of a resolved alert creates a second linked incident [INC-01]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p304-reopen-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);

  const first = createIncident(db, {
    alertId: 'A-REOPEN',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });
  const resolved = transitionIncident(
    db,
    transitionIncident(
      db,
      transitionIncident(db, first.id, 'plan_proposed').id,
      'start_reconciliation'
    ).id,
    'resolve'
  );
  assert.equal(resolved.state, 'resolved');

  const reopened = transitionIncident(db, resolved.id, 'reopen', {
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });
  assert.equal(reopened.state, 'resolved');
  assert.ok(reopened.childIncident, 'reopen creates a linked child incident');

  const child = db
    .prepare('SELECT * FROM incidents WHERE id = ?')
    .get(reopened.childIncident);
  assert.ok(child, 'child incident row persisted');
  assert.equal(child.state, 'open');
  assert.equal(child.parent_incident_id, resolved.id);
  assert.equal(child.fault_key, `A-REOPEN:10`);

  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('incidents: f1 ledger rows unchanged (seq 10-28) after incident creation [INC-01]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p304-f1-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const rowsBefore = db
    .prepare('SELECT seq FROM ledger WHERE seq BETWEEN 10 AND 28 ORDER BY seq')
    .all();
  assert.equal(rowsBefore.length, 19, 'f1 ledger rows 10-28 present');

  // INC-01: the incident exists from alert-open, derived inside the same
  // gateway transaction as the alert and the ledger row.
  createIncident(db, {
    alertId: 'A-99',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });

  const rowsAfter = db
    .prepare('SELECT seq FROM ledger WHERE seq BETWEEN 10 AND 28 ORDER BY seq')
    .all();
  assert.deepEqual(rowsAfter, rowsBefore, 'f1 ledger rows 10-28 unchanged');
});
