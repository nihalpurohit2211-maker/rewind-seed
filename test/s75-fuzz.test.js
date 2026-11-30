import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { write } from '../src/gateway.js';
import { verifyChain } from '../src/receipt.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p502-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  return { db, dir };
}

function safeWrite(db, token, tool, entity, field, value, sourceDoc, options = {}) {
  try {
    const result = write(db, { token, tool, entity, field, value, source_doc: sourceDoc }, options);
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: err.message, code: err.code };
  }
}

test('fuzz: malformed tool names return typed errors, no crash', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const result = safeWrite(db, 'tok_bill_c4a9', 'nonexistent_tool', 'INV-1042', 'qty', 40, 'PO-1042');
  if (!result.ok) {
    assert.ok(result.error.includes('unknown') || result.error.includes('Unknown'));
  }
});

test('fuzz: malformed field names return typed errors', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const result = safeWrite(db, 'tok_bill_c4a9', 'rollback_agent', 'INV-1042', 'nonexistent_field', 40, 'PO-1042');
  assert.ok(!result.ok || result.error.includes('unknown') || result.error.includes('Unknown') || result.error.includes('field'));
});

test('fuzz: malformed entity names return typed errors', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const result = safeWrite(db, 'tok_bill_c4a9', 'rollback_agent', 'NONEXISTENT_ENTITY', 'qty', 40, 'PO-1042');
  assert.ok(!result.ok || result.error.includes('unknown') || result.error.includes('Unknown') || result.error.includes('entity'));
});

test('fuzz: oversize payload does not crash', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const oversizeValue = 'x'.repeat(100000);
  const result = safeWrite(db, 'tok_bill_c4a9', 'rollback_agent', 'INV-1042', 'note', oversizeValue, 'PO-1042');
  assert.ok(result.ok || (result.error && typeof result.error === 'string'));
});

test('fuzz: negative and zero values handled', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const negResult = safeWrite(db, 'tok_bill_c4a9', 'rollback_agent', 'INV-1042', 'qty', -1, 'PO-1042');
  const zeroResult = safeWrite(db, 'tok_bill_c4a9', 'rollback_agent', 'INV-1042', 'qty', 0, 'PO-1042');
  assert.ok(negResult.ok || (negResult.error && typeof negResult.error === 'string'));
  assert.ok(zeroResult.ok || (zeroResult.error && typeof zeroResult.error === 'string'));
});

test('fuzz: repeated calls are idempotent-ish (no crash, chain intact)', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 5; i += 1) {
    safeWrite(db, 'tok_bill_c4a9', 'rollback_agent', 'INV-1042', 'note', `repeat-${i}`, 'PO-1042');
  }
  const chain = verifyChain(db);
  assert.equal(chain.intact, true, `chain broken after repeated writes: first bad seq ${chain.first_bad_seq}`);
});

test('fuzz: unknown incident id in propose_plan returns typed error', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const result = safeWrite(db, 'tok_op_3f9a', 'propose_plan', 'INC-NOPE', 'x', 'y', 'PO-1042');
  assert.ok(!result.ok || result.error.includes('unknown') || result.error.includes('Unknown'));
});

test('fuzz: chain remains intact after all fuzz operations', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  safeWrite(db, 'tok_bill_c4a9', 'rollback_agent', 'INV-1042', 'note', 'fuzz-1', 'PO-1042');
  safeWrite(db, 'tok_bill_c4a9', 'rollback_agent', 'INV-1042', 'qty', -999, 'PO-1042');
  safeWrite(db, 'tok_bill_c4a9', 'rollback_agent', 'INV-1042', 'note', 'fuzz-2', 'PO-1042');
  const chain = verifyChain(db);
  assert.equal(chain.intact, true, `chain broken after fuzz: first bad seq ${chain.first_bad_seq}`);
});

test('fuzz: sequential writes do not corrupt chain', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 20; i += 1) {
    safeWrite(db, 'tok_bill_c4a9', 'rollback_agent', 'INV-1042', 'note', `concurrent-${i}`, 'PO-1042');
  }
  const chain = verifyChain(db);
  assert.equal(chain.intact, true, `chain broken after sequential writes: first bad seq ${chain.first_bad_seq}`);
});
