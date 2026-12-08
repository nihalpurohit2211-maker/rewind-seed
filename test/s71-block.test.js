import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { blockActionClass, isBlocked, MODES } from '../src/engine/block.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p410-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  return { db, dir };
}

test('block: MODES contains stop-new and drain-queued', () => {
  assert.ok(MODES.includes('stop-new'));
  assert.ok(MODES.includes('drain-queued'));
  assert.equal(MODES.length, 2);
});

test('block: blockActionClass and isBlocked round-trip', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const result = blockActionClass(db, {
    action_class: 'restore',
    entity: 'INV-1042',
    field: 'qty',
    mode: 'stop-new',
    reason: 'containment during investigation',
    owner: 'AG-OPERATOR',
  });
  assert.ok(result.id);
  assert.equal(result.action_class, 'restore');
  assert.equal(result.mode, 'stop-new');

  const blocked = isBlocked(db, { action_class: 'restore', entity: 'INV-1042', field: 'qty' });
  assert.ok(blocked.blocked);
  assert.equal(blocked.block.mode, 'stop-new');
  assert.equal(blocked.block.reason, 'containment during investigation');
});

test('block: class-only block matches any entity/field', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  blockActionClass(db, {
    action_class: 'recompute',
    mode: 'drain-queued',
    reason: 'drain only',
    owner: 'AG-OPERATOR',
  });

  const blocked1 = isBlocked(db, { action_class: 'recompute', entity: 'INV-1042', field: 'net' });
  assert.ok(blocked1.blocked);
  assert.equal(blocked1.block.mode, 'drain-queued');

  const blocked2 = isBlocked(db, { action_class: 'recompute', entity: 'INV-1017', field: 'qty' });
  assert.ok(blocked2.blocked);
});

test('block: no block when no matching class', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const blocked = isBlocked(db, { action_class: 'restore', entity: 'INV-1042', field: 'qty' });
  assert.equal(blocked.blocked, false);
  assert.equal(blocked.block, undefined);
});

test('block: invalid mode throws', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.throws(
    () => blockActionClass(db, {
      action_class: 'restore',
      mode: 'bogus',
      reason: 'x',
      owner: 'AG-OPERATOR',
    }),
    /invalid mode/
  );
});

test('block: gateway.write refuses blocked write', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  blockActionClass(db, {
    action_class: 'restore',
    entity: 'INV-1042',
    field: 'qty',
    mode: 'stop-new',
    reason: 'containment',
    owner: 'AG-OPERATOR',
  });

  const { write } = await import('../src/gateway.js');
  assert.throws(
    () => write(db, {
      token: 'tok_bill_c4a9',
      tool: 'rollback_agent',
      entity: 'INV-1042',
      field: 'qty',
      value: 40,
      action_class: 'restore',
    }),
    /blocked/
  );
});

test('block: gateway.write derives action_class from tool when omitted', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  blockActionClass(db, {
    action_class: 'restore',
    entity: 'INV-1042',
    field: 'qty',
    mode: 'stop-new',
    reason: 'containment',
    owner: 'AG-OPERATOR',
  });

  // Write without action_class still derives "restore" from rollback_agent and is blocked.
  const { write } = await import('../src/gateway.js');
  assert.throws(
    () => write(db, {
      token: 'tok_bill_c4a9',
      tool: 'rollback_agent',
      entity: 'INV-1042',
      field: 'qty',
      value: 40,
    }),
    /blocked/
  );

  // Unblocked tool (update_invoice) on the same entity/field is still allowed.
  const result = write(db, {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 40,
  });
  assert.equal(result.seq, 10); // seq 10 is the next after seed (9 rows)
});
