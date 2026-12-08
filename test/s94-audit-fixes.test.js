// S94 — Audit fixes verification: action_class derivation on block, summaries,
// Surgical Diff Card & proof incident state, CORS preflight, and sibling co-alert resolution.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createApp } from '../src/mcp.js';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { renderLanding } from '../src/landing.js';
import { renderProof } from '../src/proof.js';

function startOpenServer(dir, overrides = {}) {
  const dbPath = join(dir, 'test.db');
  const db = open(dbPath);
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: dbPath,
    ARCHIVE_DIR: join(dir, 'archive'),
    ADMIN_TOKEN: 's94-admin-token-0123456789abcdef',
    TOKEN_SECRET: 's94-token-secret-0123456789abcdef',
    ALLOW_RESET: 'true',
    ALLOW_FAULTS: 'true',
    MCP_AUTH_MODE: 'open',
    MCP_WRITES: 'open',
    REWIND_PROFILE: 'demo',
    ALLOWED_ORIGINS: '*',
    PORT: '8794',
    ...overrides,
  });
  seed(db, config);
  const app = createApp({ db, config });
  return { db, config, app };
}

async function withServer(t, fn, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s94-'));
  const { db, config, app } = startOpenServer(dir, overrides);
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return fn({ db, config, app, base });
}

async function mcpPost(base, body, headers = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://127.0.0.1',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  return { res, json };
}

async function callTool(base, id, name, args = {}) {
  const { res, json } = await mcpPost(base, {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.equal(res.status, 200);
  return {
    res,
    json,
    isError: Boolean(json.result?.isError),
    out: json.result?.structuredContent,
  };
}

test('s94-1: block_action_class billing.update_invoice blocks agent_action omitting action_class [AUDIT-FIX]', async (t) => {
  await withServer(t, async ({ base }) => {
    const blk = await callTool(base, 1, 'block_action_class', {
      action_class: 'billing.update_invoice',
      mode: 'stop-new',
      reason: 'test',
      owner: 'judge',
    });
    assert.equal(blk.isError, false);

    const act = await callTool(base, 2, 'agent_action', {
      agent_id: 'AG-BILL',
      tool: 'update_invoice',
      entity: 'INV-1042',
      field: 'tax',
      value: 2916,
    });
    assert.equal(act.out.blocked, true);
    assert.equal(act.out.allowed, false);
  });
});

test('s94-2: propose_plan on f1 INC-A-1 reports 4 step(s) in summary [AUDIT-FIX]', async (t) => {
  await withServer(t, async ({ base }) => {
    const sc = await callTool(base, 1, 'run_scenario', { id: 'f1' });
    assert.equal(sc.isError, false);

    const prop = await callTool(base, 2, 'propose_plan', { incident_id: 'INC-A-1' });
    assert.equal(prop.isError, false);
    assert.match(prop.out.summary, /4 step\(s\)/);
    assert.doesNotMatch(prop.out.summary, /0 step\(s\)/);
  });
});

test('s94-3: investigate_incident on f1 INC-A-1 reports first_bad_seq=10 in summary [AUDIT-FIX]', async (t) => {
  await withServer(t, async ({ base }) => {
    const sc = await callTool(base, 1, 'run_scenario', { id: 'f1' });
    assert.equal(sc.isError, false);

    const inv = await callTool(base, 2, 'investigate_incident', { incident_id: 'INC-A-1' });
    assert.equal(inv.isError, false);
    assert.match(inv.out.summary, /first_bad_seq=10\b/);
    assert.doesNotMatch(inv.out.summary, /first_bad_seq=unknown/);
  });
});

test('s94-4: Surgical Diff Card shows 4 (1 repaired · 3 recomputed), /proof shows incident repaired, / shows auth modes note [AUDIT-FIX]', async (t) => {
  await withServer(t, async ({ db, config, base }) => {
    await callTool(base, 1, 'run_scenario', { id: 'f1' });
    await callTool(base, 10, 'mark_effect_resolved', {
      effect_id: 'PAY-1042',
      resolver: 'human-reviewer',
      state: 'compensated',
    });
    const prop = await callTool(base, 2, 'propose_plan', { incident_id: 'INC-A-1' });
    const planId = prop.out.planId || prop.out.plan_id;
    const planHash = prop.out.plan_hash;
    const appv = await callTool(base, 3, 'approve_plan', {
      plan_id: planId,
      plan_hash: planHash,
      approver: 'demo-approver',
      approver_role: 'approver',
    });
    assert.equal(appv.isError, false);
    const exec = await callTool(base, 4, 'execute_plan', {
      plan_id: planId,
      plan_hash: planHash,
      executor: 'AG-REPAIR',
      idempotency_key: 'idem-s94-diff',
    });
    assert.equal(exec.isError, false);

    const landingHtml = renderLanding(db, config);
    const proofHtml = renderProof(db, config);

    for (const html of [landingHtml, proofHtml]) {
      assert.match(html, />4<\/dd>/);
      assert.match(html, /1 repaired · 3 recomputed/);
      assert.doesNotMatch(html, />7<\/dd>/);
    }

    assert.match(proofHtml, /incident <b>repaired<\/b>/);
    assert.doesNotMatch(proofHtml, /incident <b>open<\/b>/);

    assert.match(landingHtml, /Auth modes:/);
    assert.match(landingHtml, />open</);
    assert.match(landingHtml, />bearer</);
  });
});

test('s94-5: OPTIONS /mcp preflight with ALLOWED_ORIGINS=* returns 204 with CORS headers [AUDIT-FIX]', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s94-cors-'));
  const script = `
    import { createApp } from './src/mcp.js';
    import { loadConfig } from './src/config.js';
    import { open } from './src/db.js';
    import { seed } from './src/seed.js';
    const config = loadConfig();
    const db = open(config.dbPath);
    seed(db, config);
    const app = createApp({ db, config });
    app.server.listen(0, '127.0.0.1', () => {
      process.stdout.write(JSON.stringify({ port: app.server.address().port }) + '\\n');
    });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: {
      ...process.env,
      REWIND_ENV: 'test',
      DB_PATH: join(dir, 'test.db'),
      ARCHIVE_DIR: join(dir, 'archive'),
      ADMIN_TOKEN: 's94-admin-token-0123456789abcdef',
      TOKEN_SECRET: 's94-token-secret-0123456789abcdef',
      MCP_AUTH_MODE: 'open',
      MCP_WRITES: 'open',
      ALLOWED_ORIGINS: '*',
      PORT: '8795',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let exited = false;
  child.on('exit', () => { exited = true; });

  t.after(async () => {
    if (!exited) {
      await new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill();
      });
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const port = await new Promise((resolve, reject) => {
    let buf = '';
    child.on('error', reject);
    child.on('exit', (code) => {
      if (!buf.includes('"port"')) reject(new Error(`child exited early with ${code}`));
    });
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      for (const line of buf.split('\n')) {
        if (line.trim().startsWith('{')) {
          try {
            const parsed = JSON.parse(line.trim());
            if (parsed.port) resolve(parsed.port);
          } catch {}
        }
      }
    });
  });

  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'OPTIONS',
    headers: {
      origin: 'https://inspector.modelcontextprotocol.io',
      'access-control-request-method': 'POST',
    },
  });
  assert.equal(res.status, 204);
  assert.equal(
    res.headers.get('access-control-allow-origin'),
    'https://inspector.modelcontextprotocol.io'
  );
  assert.ok(res.headers.get('access-control-allow-methods'));
  assert.ok(res.headers.get('access-control-allow-headers'));
});

test('s94-6: unscripted BAD-DOC-1 opens INV-TAX-BASE and INV-ENTITY-SOURCE, and repair closes both [AUDIT-FIX]', async (t) => {
  await withServer(t, async ({ base }) => {
    const act = await callTool(base, 1, 'agent_action', {
      agent_id: 'AG-BILL',
      tool: 'update_invoice',
      entity: 'INV-1042',
      field: 'tax',
      value: 5000,
      source_doc: 'BAD-DOC-1',
    });
    assert.equal(act.isError, false);
    assert.equal(act.out.allowed, true);
    const ruleIds = new Set(act.out.alerts.map((a) => a.rule_id));
    assert.ok(ruleIds.has('INV-TAX-BASE'));
    assert.ok(ruleIds.has('INV-ENTITY-SOURCE'));

    const prop = await callTool(base, 2, 'propose_plan', { incident_id: 'INC-A-1' });
    assert.equal(prop.isError, false);
    const planId = prop.out.planId || prop.out.plan_id;
    const planHash = prop.out.plan_hash;

    if (prop.out.approval_requirement) {
      const appv = await callTool(base, 3, 'approve_plan', {
        plan_id: planId,
        plan_hash: planHash,
        approver: 'demo-approver',
        approver_role: 'approver',
      });
      assert.equal(appv.isError, false);
    }

    const exec = await callTool(base, 4, 'execute_plan', {
      plan_id: planId,
      plan_hash: planHash,
      executor: 'AG-REPAIR',
      idempotency_key: 'idem-s94-bad-doc',
    });
    assert.equal(exec.isError, false);

    const rec = await callTool(base, 5, 'reconcile_world', {});
    assert.equal(rec.isError, false);
    assert.equal(rec.out.rules_failing, 0);

    const healthRes = await fetch(`${base}/health?deep=1`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.alerts.open, 0);
    assert.equal(health.rules.failing, 0);
  });
});
