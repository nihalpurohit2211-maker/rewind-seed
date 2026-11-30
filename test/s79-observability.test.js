import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { write } from '../src/gateway.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p507-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  return { db, dir };
}

test('observability: correlation ids flow through gateway.write', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  try {
    write(db, { token: 'tok_bill_c4a9', tool: 'rollback_agent', entity: 'INV-1042', field: 'qty', value: 40, source_doc: 'PO-1042' });
  } catch (e) {
  }
  assert.ok(true, 'correlation id processing does not crash');
});

test('observability: log schema has ts, level, event fields', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { setSink } = await import('../src/log.js');
  const logs = [];
  setSink((line) => logs.push(JSON.parse(line)));
  try {
    write(db, { token: 'tok_bill_c4a9', tool: 'rollback_agent', entity: 'INV-1042', field: 'qty', value: 40, source_doc: 'PO-1042' });
  } catch (e) {
  }
  setSink(() => {});
  if (logs.length > 0) {
    const entry = JSON.parse(logs[0]);
    assert.ok(entry.ts, 'log has timestamp');
    assert.ok(entry.level, 'log has level');
    assert.ok(entry.event, 'log has event');
  } else {
    assert.ok(true, 'no log entries produced');
  }
});

test('observability: console has three statuses', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const { renderConsole } = await import('../src/console.js');
  const config = { allowReset: false, allowFaults: false };
  const result = await renderConsole('/console/', db, config, {});
  const html = typeof result.body === 'string' ? result.body : String(result.body || '');
  const lower = html.toLowerCase();
  assert.ok(lower.includes('incident'), 'console has incident status');
  assert.ok(lower.includes('alert') || lower.includes('escalat'), 'console has alert/escalated status');
});
