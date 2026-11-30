import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { ledgerToEnvelope, ingestEvidence, markUnknown, getEvidence } from '../src/engine/evidence.js';
import { INVOICE_AUTHORITY, authorityFor, isAuthorized } from '../src/domains/invoice.js';

test('ledgerToEnvelope turns a ledger row into a canonical envelope', () => {
  const row = {
    seq: 10,
    agent_id: 'AG-BILL',
    entity: 'INV-1042',
    field: 'qty',
    old: 40,
    new: 180,
    at: '2026-11-28T00:00:00.000Z',
    tool: 'update_invoice',
    source_doc: 'ORD-1042',
  };
  const env = ledgerToEnvelope(row);
  assert.equal(env.evidence_id, 'ledger:seq-10');
  assert.equal(env.source_system, 'ledger');
  assert.equal(env.source_event_id, 'seq-10');
  assert.equal(env.state, 'observed');
  assert.equal(env.envelope.seq, 10);
  assert.equal(env.envelope.agent_id, 'AG-BILL');
  assert.equal(env.envelope.field, 'qty');
});

test('ingestEvidence is idempotent on (source_system, source_event_id) [INC-04]', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p305-evidence-'));
  const db = open(join(dir, 'world.db'));
  try {
    const first = ingestEvidence(db, {
      source_system: 'erp',
      source_event_id: 'evt-1',
      envelope: { foo: 1 },
      state: 'observed',
    });
    assert.equal(first.inserted, true);
    assert.equal(first.state, 'observed');

    const dup = ingestEvidence(db, {
      source_system: 'erp',
      source_event_id: 'evt-1',
      envelope: { foo: 2 },
      state: 'corroborated',
    });
    assert.equal(dup.inserted, false, 'duplicate not re-inserted');
    assert.equal(dup.state, 'observed', 'original state kept');

    const got = getEvidence(db, first.evidence_id);
    assert.equal(got.envelope.foo, 1, 'original envelope kept');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unknown marking and evidence states [EVD-02]', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p305-states-'));
  const db = open(join(dir, 'world.db'));
  try {
    ingestEvidence(db, {
      source_system: 'erp',
      source_event_id: 'evt-state',
      envelope: { x: 1 },
      state: 'corroborated',
    });
    const marked = markUnknown(db, 'erp:evt-state');
    assert.equal(marked.state, 'unknown');

    const got = getEvidence(db, 'erp:evt-state');
    assert.equal(got.state, 'unknown');

    assert.equal(getEvidence(db, 'nope:id'), undefined, 'missing evidence is undefined');
    assert.equal(isValidState('observed'), true);
    assert.equal(isValidState('bogus'), false);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function isValidState(state) {
  return ['observed', 'corroborated', 'inferred', 'contradicted', 'stale', 'missing', 'untrusted', 'unknown'].includes(state);
}

test('invoice authority map: approver distinct from operator [SEC-04 SEC-05]', () => {
  assert.equal(isAuthorized('approve_po', 'approver'), true);
  assert.equal(isAuthorized('approve_po', 'operator'), false);
  assert.equal(isAuthorized('update_invoice', 'operator'), true);
  assert.equal(isAuthorized('update_invoice', 'observer'), false);
  assert.equal(isAuthorized('note', 'observer'), true);
  assert.equal(isAuthorized('nonexistent_action', 'admin'), false);

  const approverRoles = authorityFor('approve_po');
  assert.ok(approverRoles.has('approver'));
  assert.ok(!approverRoles.has('operator'));
  assert.ok(approverRoles.has('admin'));

  assert.equal(INVOICE_AUTHORITY.approve_po.has('operator'), false);
  assert.equal(INVOICE_AUTHORITY.approve_po.has('approver'), true);
});
