// ---------------------------------------------------------------------------
// S30 — the deep health check must fail the platform probe on a broken chain.
//
// S5: Fly's HTTP health check keys on the status code, so a tampered volume
// that still answers 200 passes forever. GET /health?deep=1 must answer 503
// when the chain is broken, while shallow GET /health stays 200.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { reconcileWorld } from '../src/alerts.js';
import { createApp } from '../src/mcp.js';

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

async function getJson(url) {
  const res = await fetch(url, { headers: { connection: 'close' } });
  const text = await res.text();
  return { status: res.status, body: text.length > 0 ? JSON.parse(text) : null };
}

test('deep /health answers 503 when the chain is broken at seq 12', async (t) => {
  const config = loadConfig({ REWIND_ENV: 'test', LOG_LEVEL: 'error' });
  const db = open(':memory:', config);
  await seed(db);
  runScenario(db, 'f1');
  const app = createApp({ db, config });
  const port = await listen(app);

  t.after(async () => {
    await app.close();
    try {
      db.close();
    } catch {
      // already closed
    }
  });

  const base = `http://127.0.0.1:${port}`;

  // 1. Intact f1 world: deep probe walks the chain (intact: true) and returns 503
  //    because f1 has failing rules and open alerts (H1).
  const intact = await getJson(`${base}/health?deep=1`);
  assert.equal(intact.status, 503);
  assert.equal(intact.body.ok, false);
  assert.equal(intact.body.ledger.intact, true);
  assert.equal(intact.body.ledger.rows, 28);

  // 2. Break seq 12 the way the demo does: drop the append-only trigger and
  //    rewrite the row's `new` value. The chain must now fail the deep probe.
  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.prepare("UPDATE ledger SET new = '999999' WHERE seq = 12").run();

  const broken = await getJson(`${base}/health?deep=1`);
  assert.equal(broken.status, 503);
  assert.equal(broken.body.status, 'unhealthy');
  assert.equal(broken.body.ledger.intact, false);
  assert.equal(broken.body.ledger.first_bad_seq, 12);
  // verifyChain (frozen) reports the rows walked before the break: seq 1..11.
  assert.equal(broken.body.ledger.rows, 11);

  // 3. The shallow probe returns 200 (ok: false on f1) without walking the chain.
  const shallow = await getJson(`${base}/health`);
  assert.equal(shallow.status, 200);
  assert.equal(shallow.body.ok, false);
  assert.equal(shallow.body.ledger.rows, 28);
});

test('deep /health intact reports business unknown and evidence verified [LED-05]', async (t) => {
  const config = loadConfig({ REWIND_ENV: 'test', LOG_LEVEL: 'error' });
  const db = open(':memory:', config);
  await seed(db);
  const app = createApp({ db, config });
  const port = await listen(app);

  t.after(async () => {
    await app.close();
    try {
      db.close();
    } catch {
      // already closed
    }
  });

  const base = `http://127.0.0.1:${port}`;
  const intact = await getJson(`${base}/health?deep=1`);

  assert.equal(intact.status, 200);
  assert.equal(intact.body.business, 'unknown', 'business unknown until a scan runs');
  assert.equal(intact.body.evidence, 'verified', 'deep intact walk backs evidence');
});

test('deep /health broken reports evidence broken and never healthy when skipped', async (t) => {
  const config = loadConfig({ REWIND_ENV: 'test', LOG_LEVEL: 'error' });
  const db = open(':memory:', config);
  await seed(db);
  runScenario(db, 'f1');
  const app = createApp({ db, config });
  const port = await listen(app);

  t.after(async () => {
    await app.close();
    try {
      db.close();
    } catch {
      // already closed
    }
  });

  const base = `http://127.0.0.1:${port}`;

  db.exec('DROP TRIGGER IF EXISTS ledger_no_update');
  db.prepare("UPDATE ledger SET new = '999999' WHERE seq = 12").run();

  const broken = await getJson(`${base}/health?deep=1`);

  assert.equal(broken.status, 503);
  assert.equal(broken.body.status, 'unhealthy');
  assert.equal(broken.body.business, 'failing', 'f1 has failing rules');
  assert.equal(broken.body.evidence, 'broken', 'deep walk found the break');
});

test('shallow /health reports business unknown and evidence unverified', async (t) => {
  const config = loadConfig({ REWIND_ENV: 'test', LOG_LEVEL: 'error' });
  const db = open(':memory:', config);
  await seed(db);
  const app = createApp({ db, config });
  const port = await listen(app);

  t.after(async () => {
    await app.close();
    try {
      db.close();
    } catch {
      // already closed
    }
  });

  const base = `http://127.0.0.1:${port}`;
  const shallow = await getJson(`${base}/health`);

  assert.equal(shallow.status, 200);
  assert.equal(shallow.body.ok, true);
  assert.equal(shallow.body.business, 'unknown', 'business unknown until a scan runs');
  assert.equal(shallow.body.evidence, 'unverified', 'no deep walk means unverified evidence');
});

test('deep /health reports a business status once a reconciliation scan exists [LED-05 DET-04]', async (t) => {
  const config = loadConfig({ REWIND_ENV: 'test', LOG_LEVEL: 'error' });
  const db = open(':memory:', config);
  await seed(db);
  reconcileWorld(db);
  const app = createApp({ db, config });
  const port = await listen(app);

  t.after(async () => {
    await app.close();
    try {
      db.close();
    } catch {
      // already closed
    }
  });

  const base = `http://127.0.0.1:${port}`;
  const deep = await getJson(`${base}/health?deep=1`);

  assert.equal(deep.status, 200);
  assert.notEqual(deep.body.business, 'unknown', 'a scan exists, so business is no longer unknown');
  assert.equal(deep.body.business, 'healthy', 'an intact chain with a scan reads healthy');
  assert.equal(deep.body.evidence, 'verified');
});
