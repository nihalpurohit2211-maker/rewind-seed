import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { createApp } from '../src/mcp.js';
import { reconcileWorld } from '../src/alerts.js';
import { verifyControlChain } from '../src/control.js';
import { tools } from '../src/tools.js';

function handler(name) {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`unknown tool ${name}`);
  return tool.handler;
}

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

async function freshServer(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s98-'));
  const dbPath = join(dir, 'world.db');
  const config = loadConfig({
    REWIND_ENV: 'test',
    LOG_LEVEL: 'error',
    DB_PATH: dbPath,
    ARCHIVE_DIR: join(dir, 'archive'),
    ADMIN_TOKEN: 's98-admin-token-0123456789abcdef',
    TOKEN_SECRET: 's98-token-secret-0123456789abcdef',
    ALLOW_RESET: 'true',
    MCP_AUTH_MODE: 'open',
    MCP_WRITES: 'open',
    REWIND_PROFILE: 'demo',
    ...overrides,
  });
  const db = open(dbPath, config);
  await seed(db);
  const app = createApp({ db, config });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await app.close();
    try {
      db.close();
    } catch {
      // already closed
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  return { dir, db, config, app, base };
}

async function getCsrf(base) {
  const res = await fetch(`${base}/console`);
  assert.equal(res.status, 200);
  const html = await res.text();
  const cookieMatch = (res.headers.get('set-cookie') || '').match(/rewind_csrf=([^;]+)/);
  const inputMatch = html.match(/name="_csrf"\s+value="([^"]+)"/);
  assert.ok(cookieMatch && inputMatch, 'GET /console must issue rewind_csrf cookie and _csrf input');
  return {
    cookie: `rewind_csrf=${cookieMatch[1]}`,
    token: inputMatch[1],
  };
}

test('s98 [C-5]: /health?deep=1 returns 503 and ok:false when control_events is tampered', async (t) => {
  const { db, base } = await freshServer(t);

  // Healthy baseline
  const healthy = await fetch(`${base}/health?deep=1`);
  assert.equal(healthy.status, 200);
  const healthyJson = await healthy.json();
  assert.equal(healthyJson.ok, true);
  assert.equal(healthyJson.status, 'ok');
  assert.equal(healthyJson.control.intact, true);
  assert.equal(healthyJson.ledger.intact, true);

  // Tamper control_events hash directly
  db.exec('DROP TRIGGER IF EXISTS control_events_no_update');
  db.prepare(
    "UPDATE control_events SET hash = '0000000000000000000000000000000000000000000000000000000000000000' WHERE rowid = 1"
  ).run();

  const tampered = await fetch(`${base}/health?deep=1`);
  assert.equal(tampered.status, 503);
  const tamperedJson = await tampered.json();
  assert.equal(tamperedJson.ok, false);
  assert.equal(tamperedJson.status, 'unhealthy');
  assert.equal(tamperedJson.control.intact, false);
  assert.equal(tamperedJson.evidence, 'broken');
});

test('s98 [H-3]: reconcileWorld resolves open incidents after rollback closes alerts', async (t) => {
  const { db, config } = await freshServer(t);

  const runRes = await handler('run_scenario')(db, { id: 'f1' }, config);
  assert.notEqual(runRes.isError, true);

  const openBefore = db
    .prepare("SELECT id, state FROM incidents WHERE state = 'open'")
    .all();
  assert.ok(openBefore.length > 0, 'f1 must open incidents');

  // Rollback closes alerts but leaves incidents in open state
  const rbRes = await handler('rollback_agent')(db, { alert_id: 'A-1' }, config);
  assert.notEqual(rbRes.isError, true);

  const rec = reconcileWorld(db, { actor: 'AG-CONTROL' });
  assert.ok(rec.rules_evaluated > 0);

  // All incidents whose alerts were closed by the rollback must now be resolved
  for (const prev of openBefore) {
    const row = db
      .prepare('SELECT id, state, closed_at FROM incidents WHERE id = ?')
      .get(prev.id);
    assert.equal(row.state, 'resolved', `incident ${prev.id} must be resolved after reconcileWorld`);
    assert.ok(row.closed_at && row.closed_at.length > 0, `incident ${prev.id} must have closed_at`);
  }

  const chain = verifyControlChain(db);
  assert.equal(chain.ok, true, 'control chain must remain intact after reconcileWorld resolves incidents');
});

test('s98 [H-5]: console Location notice header is sanitized and capped well below 50KB', async (t) => {
  const { base } = await freshServer(t);
  const csrf = await getCsrf(base);

  const hugeEntity = 'INV-' + 'X'.repeat(50000) + '\r\nX-Injected: evil\x00\x07';
  const body = new URLSearchParams({
    _csrf: csrf.token,
    agent_id: 'BillingBot',
    tool: 'update_invoice',
    entity_type: 'invoice',
    entity_id: hugeEntity,
    field: 'qty',
    value: '1',
  });

  const res = await fetch(`${base}/console/actions/agent-action`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: csrf.cookie,
    },
    body: body.toString(),
    redirect: 'manual',
  });

  assert.equal(res.status, 303);
  const location = res.headers.get('location') || '';
  assert.ok(location.startsWith('/console?notice='), `unexpected Location: ${location}`);
  assert.ok(location.length < 2000, `Location header too large: ${location.length} bytes`);
  assert.ok(!/[\r\n\x00-\x1f\x7f]/.test(location), 'Location must not contain CR/LF/control chars');

  const parsed = new URL(location, base);
  const notice = parsed.searchParams.get('notice') || '';
  assert.ok(notice.length <= 500, `decoded notice must be <= 500 chars, got ${notice.length}`);
  assert.ok(!/[\r\n\x00-\x1f\x7f]/.test(notice), 'decoded notice must not contain CR/LF/control chars');

  // Valid short console action still redirects with intact notice
  const okBody = new URLSearchParams({
    _csrf: csrf.token,
    id: 'f1',
  });
  const okRes = await fetch(`${base}/console/actions/run-scenario`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: csrf.cookie,
    },
    body: okBody.toString(),
    redirect: 'manual',
  });
  assert.equal(okRes.status, 303);
  const okLoc = okRes.headers.get('location') || '';
  assert.ok(okLoc.startsWith('/console?notice='));
  const okNotice = new URL(okLoc, base).searchParams.get('notice') || '';
  assert.ok(okNotice.length > 0);
});
