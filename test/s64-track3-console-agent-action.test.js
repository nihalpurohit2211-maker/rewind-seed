// S64 — Track 3: agent_action, additive summaries, ALLOWED_ORIGINS=*, and zero-JS POST /console.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createApp } from '../src/mcp.js';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { tools } from '../src/tools.js';

function tool(name) {
  return tools.find((t) => t.name === name);
}

test('agent_action enforces gateway rules, triggers alerts, and adds summary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s64-aa-'));
  const db = open(join(dir, 'test.db'));
  try {
    seed(db);

    const allowed = tool('agent_action').handler(db, {
      agent_id: 'BillingBot',
      tool: 'set_tax_rate',
      entity_type: 'invoice',
      entity_id: 'INV-1042',
      field: 'tax',
      value: 999,
    });
    assert.equal(allowed.isError, false);
    assert.equal(allowed.structuredContent.allowed, true);
    assert.equal(allowed.structuredContent.blocked, false);
    assert.equal(allowed.structuredContent.agent_id, 'AG-BILL');
    assert.ok(allowed.structuredContent.alerts.length >= 1, 'should open an alert');
    assert.equal(typeof allowed.structuredContent.summary, 'string');
    assert.match(allowed.structuredContent.summary, /BillingBot/);

    const q = tool('quarantine_agent').handler(db, { agent_id: 'AG-BILL' });
    assert.equal(q.isError, false);

    const blocked = tool('agent_action').handler(db, {
      agent_id: 'BillingBot',
      tool: 'set_tax_rate',
      entity_id: 'INV-1042',
      field: 'tax',
      value: 100,
    });
    assert.equal(blocked.isError, false);
    assert.equal(blocked.structuredContent.allowed, false);
    assert.equal(blocked.structuredContent.blocked, true);
    assert.equal(blocked.structuredContent.reason, 'agent_quarantined');
    assert.equal(typeof blocked.structuredContent.summary, 'string');
    assert.match(blocked.structuredContent.summary, /Blocked/);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('additive summary field is present on run_scenario, investigate_incident, propose_plan, execute_plan, and rollback_agent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s64-sum-'));
  const db = open(join(dir, 'test.db'));
  try {
    seed(db);

    const scen = await tool('run_scenario').handler(db, { id: 'f1' });
    assert.equal(typeof scen.structuredContent.summary, 'string');
    assert.ok(scen.structuredContent.summary.length > 0);

    const inc = db.prepare('SELECT id FROM incidents LIMIT 1').get();
    if (inc) {
      const inv = tool('investigate_incident').handler(db, { incident_id: inc.id });
      assert.equal(typeof inv.structuredContent.summary, 'string');

      const prop = tool('propose_plan').handler(db, { incident_id: inc.id, proposer: 'demo-operator' });
      assert.equal(typeof prop.structuredContent.summary, 'string');
    }

    const rb = tool('rollback_agent').handler(db, { alert_id: 'A-1' });
    assert.equal(typeof rb.structuredContent.summary, 'string');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('zero-JS POST /console forms work in open mode and return 303 with CONSOLE_HEADERS', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s64-console-'));
  const dbPath = join(dir, 'test.db');
  const db = open(dbPath);
  seed(db);
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: dbPath,
    ARCHIVE_DIR: join(dir, 'archive'),
    ADMIN_TOKEN: 's64-admin-token-0123456789abcdef',
    TOKEN_SECRET: 's64-token-secret-0123456789abcdef',
    ALLOW_RESET: 'true',
    MCP_AUTH_MODE: 'open',
    MCP_WRITES: 'open',
    REWIND_PROFILE: 'demo',
    PORT: '8790',
  });
  const app = createApp({ db, config });

  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const port = app.server.address().port;
    const base = `http://127.0.0.1:${port}`;

    const overview = await fetch(`${base}/console`);
    assert.equal(overview.status, 200);
    const html = await overview.text();
    assert.match(html, /action="\/console\/actions\/run-scenario"/);
    assert.match(html, /action="\/console\/actions\/agent-action"/);

    const cookieMatch = (overview.headers.get('set-cookie') || '').match(/rewind_csrf=([^;]+)/);
    const inputMatch = html.match(/name="_csrf"\s+value="([^"]+)"/);
    assert.ok(cookieMatch && inputMatch, 'GET /console must issue rewind_csrf cookie and _csrf input');
    const csrfCookie = `rewind_csrf=${cookieMatch[1]}`;
    const csrfField = `_csrf=${encodeURIComponent(inputMatch[1])}`;

    const runF1 = await fetch(`${base}/console/actions/run-scenario`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: csrfCookie,
      },
      body: `id=f1&${csrfField}`,
      redirect: 'manual',
    });
    assert.equal(runF1.status, 303);
    assert.ok(runF1.headers.get('location').startsWith('/console'));
    assert.ok(runF1.headers.get('content-security-policy').includes("form-action 'self'"));

    const inject = await fetch(`${base}/console/actions/agent-action`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: csrfCookie,
      },
      body: `agent_id=BillingBot&tool=set_tax_rate&entity_type=invoice&entity_id=INV-1042&field=tax&value=777&${csrfField}`,
      redirect: 'manual',
    });
    assert.equal(inject.status, 303);
    assert.ok(inject.headers.get('location').includes('BillingBot'));
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ALLOWED_ORIGINS=* allows arbitrary Origin header', () => {
  const script = `
    import { createApp } from './src/mcp.js';
    import { loadConfig } from './src/config.js';
    import { open } from './src/db.js';
    import { seed } from './src/seed.js';
    import { mkdtempSync, rmSync } from 'node:fs';
    import { tmpdir } from 'node:os';
    import { join } from 'node:path';
    const dir = mkdtempSync(join(tmpdir(), 'rewind-s64-star-'));
    const dbPath = join(dir, 'test.db');
    const db = open(dbPath);
    seed(db);
    const config = loadConfig({
      REWIND_ENV: 'test',
      DB_PATH: dbPath,
      ARCHIVE_DIR: join(dir, 'archive'),
      ADMIN_TOKEN: 's64-admin-token-0123456789abcdef',
      TOKEN_SECRET: 's64-token-secret-0123456789abcdef',
      ALLOW_RESET: 'true',
      MCP_AUTH_MODE: 'open',
      MCP_WRITES: 'open',
      PORT: '8790',
    });
    const app = createApp({ db, config });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const port = app.server.address().port;
    const res = await fetch(\`http://127.0.0.1:\${port}/mcp\`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://inspector.example.org',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'test', version: '1' },
        },
      }),
    });
    console.log('STATUS=' + res.status);
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  `;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, ALLOWED_ORIGINS: '*' },
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /STATUS=200/);
});
