// S95 — Red-team re-audit fixes verification: system actor impersonation,
// action_class bypasses, non-integer rupees, clean proof state, and HTTP/CORS headers.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/mcp.js';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { renderProof } from '../src/proof.js';

function startOpenServer(dir, overrides = {}) {
  const dbPath = join(dir, 'test.db');
  const db = open(dbPath);
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: dbPath,
    ARCHIVE_DIR: join(dir, 'archive'),
    ADMIN_TOKEN: 's95-admin-token-0123456789abcdef',
    TOKEN_SECRET: 's95-token-secret-0123456789abcdef',
    ALLOW_RESET: 'true',
    ALLOW_FAULTS: 'true',
    MCP_AUTH_MODE: 'open',
    MCP_WRITES: 'open',
    REWIND_PROFILE: 'demo',
    ALLOWED_ORIGINS: '*',
    PORT: '8795',
    ...overrides,
  });
  seed(db, config);
  const app = createApp({ db, config });
  return { db, config, app };
}

async function withServer(t, fn, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s95-'));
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
    text: json.result?.content?.[0]?.text || '',
  };
}

test('s95-1: CRITICAL-01 agent_action rejects AG-SEED and AG-REPAIR even when AG-BILL is quarantined [REDTEAM-FIX]', async (t) => {
  await withServer(t, async ({ base }) => {
    const q = await callTool(base, 1, 'quarantine_agent', {
      agent_id: 'AG-BILL',
    });
    assert.equal(q.isError, false);

    const seedAct = await callTool(base, 2, 'agent_action', {
      agent_id: 'AG-SEED',
      tool: 'update_invoice',
      entity: 'INV-1017',
      field: 'tax',
      value: 1458,
    });
    assert.equal(seedAct.isError, true);
    assert.match(seedAct.text, /cannot be impersonated/i);

    const repairAct = await callTool(base, 3, 'agent_action', {
      agent_id: 'AG-REPAIR',
      tool: 'update_invoice',
      entity: 'INV-1017',
      field: 'tax',
      value: 1458,
    });
    assert.equal(repairAct.isError, true);
    assert.match(repairAct.text, /cannot be impersonated/i);
  });
});

test('s95-2: HIGH-01 block_action_class covers explicit override, tool alias, and reverse prefix [REDTEAM-FIX]', async (t) => {
  await withServer(t, async ({ base }) => {
    const blk = await callTool(base, 1, 'block_action_class', {
      action_class: 'billing.update_invoice',
      mode: 'stop-new',
      reason: 'redteam bypass A and B',
      owner: 'qa',
    });
    assert.equal(blk.isError, false);

    const bypassA = await callTool(base, 2, 'agent_action', {
      agent_id: 'AG-BILL',
      action_class: 'update_invoice',
      tool: 'update_invoice',
      entity: 'INV-1017',
      field: 'tax',
      value: 1800,
    });
    assert.equal(bypassA.out.blocked, true);
    assert.equal(bypassA.out.allowed, false);

    const bypassB = await callTool(base, 3, 'agent_action', {
      agent_id: 'AG-BILL',
      tool: 'set_invoice',
      entity: 'INV-1017',
      field: 'tax',
      value: 1800,
    });
    assert.equal(bypassB.out.blocked, true);
    assert.equal(bypassB.out.allowed, false);

    const blkShort = await callTool(base, 4, 'block_action_class', {
      action_class: 'update_invoice',
      mode: 'stop-new',
      reason: 'redteam reverse',
      owner: 'qa',
    });
    assert.equal(blkShort.isError, false);

    const reverse = await callTool(base, 5, 'agent_action', {
      agent_id: 'AG-BILL',
      action_class: 'billing.update_invoice',
      tool: 'update_invoice',
      entity: 'INV-1017',
      field: 'tax',
      value: 1800,
    });
    assert.equal(reverse.out.blocked, true);
    assert.equal(reverse.out.allowed, false);
  });
});

test('s95-3: MEDIUM-01 non-integer rupee value is rejected [REDTEAM-FIX]', async (t) => {
  await withServer(t, async ({ base }) => {
    const act = await callTool(base, 1, 'agent_action', {
      agent_id: 'AG-BILL',
      tool: 'update_invoice',
      entity: 'INV-1017',
      field: 'tax',
      value: 12.34,
    });
    assert.equal(act.isError, true);
    assert.match(act.text, /must be an integer/i);
  });
});

test('s95-4: MEDIUM-02 clean reset DB renders clean proof state without open incident text [REDTEAM-FIX]', async (t) => {
  await withServer(t, async ({ base, db, config }) => {
    const rst = await callTool(base, 1, 'reset_demo_data', {});
    assert.equal(rst.isError, false);

    const html = renderProof(db, config);
    assert.match(html, /clean — no open incident\./);
    assert.doesNotMatch(html, /not yet repaired — incident open\./);
  });
});

test('s95-5: LOW-02 CORS Expose-Headers, Accept 406, and health nosniff header [REDTEAM-FIX]', async (t) => {
  await withServer(t, async ({ base }) => {
    const optRes = await fetch(`${base}/mcp`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://127.0.0.1',
        'access-control-request-method': 'POST',
      },
    });
    assert.equal(optRes.status, 204);
    assert.match(optRes.headers.get('access-control-expose-headers') || '', /Mcp-Session-Id/);

    const badAccept = await mcpPost(
      base,
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      { accept: 'text/xml' }
    );
    assert.equal(badAccept.res.status, 406);

    const healthRes = await fetch(`${base}/health?deep=1`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  });
});
