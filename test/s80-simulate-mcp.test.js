import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed, FIXTURE_TOKENS } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/mcp.js';

const BILL = FIXTURE_TOKENS['AG-BILL'];
const AUD = FIXTURE_TOKENS['AG-AUD'];

function listen(app) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      app.server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      app.server.removeListener('error', onError);
      resolve(app.server.address().port);
    };
    app.server.once('error', onError);
    app.server.once('listening', onListening);
    app.server.listen(0, '127.0.0.1');
  });
}

async function post(base, message, headers = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(message),
  });
  const text = await res.text();
  return { status: res.status, json: text.length > 0 ? JSON.parse(text) : null };
}

function call(name, args) {
  return { jsonrpc: '2.0', id: name, method: 'tools/call', params: { name, arguments: args } };
}

async function setup(dir) {
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_WRITES: 'bearer',
    ALLOW_RESET: 'true',
    LOG_LEVEL: 'error',
  });
  const db = open(config.dbPath, config);
  await seed(db);
  await runScenario(db, 'f1');
  const app = createApp({ db, config });
  const port = await listen(app);
  return { app, db, config, base: `http://127.0.0.1:${port}` };
}

test('simulate_plan: valid preview shows old and proposed values and persists nothing', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s80-valid-'));
  const { app, db, base } = await setup(dir);
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const beforeQty = db.prepare('SELECT qty FROM invoices WHERE id = ?').get('INV-1042').qty;
  const beforeRows = db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;
  const beforeHead = db.prepare('SELECT hash FROM ledger ORDER BY seq DESC LIMIT 1').get().hash;

  const res = await post(base, call('simulate_plan', {
    incident_id: 'INC-A-1',
    action: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 9999,
    source_doc: 'PO-1042',
  }), { authorization: `Bearer ${BILL}` });

  assert.equal(res.status, 200);
  assert.equal(res.json.error, undefined, JSON.stringify(res.json.error));
  const result = res.json.result;
  assert.equal(result.isError, false, result.content ? result.content[0].text : 'no result');
  const diff = result.structuredContent.result;
  assert.ok(diff, 'a diff must be present for a valid preview');
  assert.equal(diff.entity, 'INV-1042');
  assert.equal(diff.field, 'qty');
  assert.equal(String(diff.old), String(beforeQty), 'old value is the current value');
  assert.equal(String(diff.new), '9999', 'new value is the proposed value');
  assert.equal(result.structuredContent.invariants.head_seq_unchanged, true);
  assert.equal(result.structuredContent.invariants.head_hash_unchanged, true);

  assert.equal(db.prepare('SELECT qty FROM invoices WHERE id = ?').get('INV-1042').qty, beforeQty);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, beforeRows);
  assert.equal(db.prepare('SELECT hash FROM ledger ORDER BY seq DESC LIMIT 1').get().hash, beforeHead);
});

test('simulate_plan: invalid target produces a clear tool error and persists nothing', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s80-invalid-'));
  const { app, db, base } = await setup(dir);
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const beforeRows = db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;
  const beforeHead = db.prepare('SELECT hash FROM ledger ORDER BY seq DESC LIMIT 1').get().hash;

  const res = await post(base, call('simulate_plan', {
    incident_id: 'INC-A-1',
    action: 'update_invoice',
    entity: 'NO-SUCH-ENTITY',
    field: 'qty',
    value: 1,
    source_doc: 'PO-1042',
  }), { authorization: `Bearer ${BILL}` });

  assert.equal(res.status, 200);
  const result = res.json.result;
  assert.equal(result.isError, true, 'an invalid simulation must be a tool error');
  assert.ok(result.content ? result.content[0].text : false, 'the error must carry a clear message');

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, beforeRows);
  assert.equal(db.prepare('SELECT hash FROM ledger ORDER BY seq DESC LIMIT 1').get().hash, beforeHead);
});

test('simulate_plan: unauthorized actor produces a clear tool error', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s80-unauth-'));
  const { app, db, base } = await setup(dir);
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const beforeRows = db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;
  const beforeHead = db.prepare('SELECT hash FROM ledger ORDER BY seq DESC LIMIT 1').get().hash;

  const res = await post(base, call('simulate_plan', {
    incident_id: 'INC-A-1',
    action: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 1,
    source_doc: 'PO-1042',
  }), { authorization: `Bearer ${AUD}` });

  assert.equal(res.status, 200);
  const result = res.json.result;
  assert.equal(result.isError, true, 'an unauthorized simulation must be a tool error');
  assert.ok(result.content ? result.content[0].text : false, 'the error must carry a clear message');

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, beforeRows);
  assert.equal(db.prepare('SELECT hash FROM ledger ORDER BY seq DESC LIMIT 1').get().hash, beforeHead);
});

test('simulate_plan: no bearer token produces a clear tool error', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s80-notoken-'));
  const { app, db, base } = await setup(dir);
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const beforeRows = db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;

  const res = await post(base, call('simulate_plan', {
    incident_id: 'INC-A-1',
    action: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 1,
    source_doc: 'PO-1042',
  }));

  assert.equal(res.status, 200);
  const result = res.json.result;
  assert.equal(result.isError, true, 'a simulation without an actor must be a tool error');
  assert.match(result.content[0].text, /no authenticated actor/);

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, beforeRows);
});
