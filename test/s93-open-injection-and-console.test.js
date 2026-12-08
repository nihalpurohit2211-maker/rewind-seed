// S93 — Open MCP unscripted fault injection, pre-dispatch block, live landing/proof diff, and /console POST walkthrough.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/mcp.js';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { renderLanding, renderSurgicalDiffCard } from '../src/landing.js';
import { renderProof } from '../src/proof.js';
import { tools } from '../src/tools.js';

function startOpenServer(dir) {
  const dbPath = join(dir, 'test.db');
  const db = open(dbPath);
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: dbPath,
    ARCHIVE_DIR: join(dir, 'archive'),
    ADMIN_TOKEN: 's93-admin-token-0123456789abcdef',
    TOKEN_SECRET: 's93-token-secret-0123456789abcdef',
    ALLOW_RESET: 'true',
    ALLOW_FAULTS: 'true',
    MCP_AUTH_MODE: 'open',
    MCP_WRITES: 'open',
    REWIND_PROFILE: 'demo',
    ALLOWED_ORIGINS: '*',
    PORT: '8793',
  });
  seed(db, config);
  const app = createApp({ db, config });
  return { db, config, app };
}

async function mcpPost(base, body, origin = 'http://127.0.0.1') {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin,
    },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  return { res, json };
}

test('s93: unscripted agent_action over open MCP, pre-dispatch block after quarantine/block, and additive summary [MCP-01 POL-01]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s93-mcp-'));
  const { db, app } = startOpenServer(dir);
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const base = `http://127.0.0.1:${app.server.address().port}`;

    const init = await mcpPost(base, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 's93-judge', version: '1.0' },
      },
    });
    assert.equal(init.res.status, 200);

    const list = await mcpPost(base, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    assert.equal(list.res.status, 200);
    assert.equal(list.json.result.tools.length, 26);
    assert.ok(list.json.result.tools.some((t) => t.name === 'agent_action'));

    // Unscripted fault injection via agent_action over open MCP (no Bearer token)
    const inject = await mcpPost(base, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'agent_action',
        arguments: {
          agent_id: 'BillingBot',
          tool: 'set_tax_rate',
          entity_type: 'invoice',
          entity_id: 'INV-1042',
          field: 'tax',
          value: 888,
        },
      },
    });
    assert.equal(inject.res.status, 200);
    const injectOut = inject.json.result.structuredContent;
    assert.equal(injectOut.allowed, true);
    assert.equal(injectOut.blocked, false);
    assert.equal(injectOut.agent_id, 'AG-BILL');
    assert.ok(Array.isArray(injectOut.alerts) && injectOut.alerts.length >= 1);
    assert.equal(typeof injectOut.summary, 'string');
    assert.ok(injectOut.summary.length > 0);

    // Block action class and verify pre-dispatch block
    const blockCls = await mcpPost(base, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'block_action_class',
        arguments: {
          action_class: 'set_tax_rate',
          entity: 'INV-1042',
          field: 'tax',
          mode: 'stop-new',
          reason: 's93 policy block',
          owner: 's93-admin',
        },
      },
    });
    assert.equal(blockCls.res.status, 200);
    assert.equal(blockCls.json.result.isError, false);

    const blockedByPolicy = await mcpPost(base, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'agent_action',
        arguments: {
          agent_id: 'BillingBot',
          tool: 'set_tax_rate',
          entity_type: 'invoice',
          entity_id: 'INV-1042',
          field: 'tax',
          value: 777,
        },
      },
    });
    assert.equal(blockedByPolicy.res.status, 200);
    const policyOut = blockedByPolicy.json.result.structuredContent;
    assert.equal(policyOut.allowed, false);
    assert.equal(policyOut.blocked, true);
    assert.equal(typeof policyOut.summary, 'string');
    assert.match(policyOut.summary, /Blocked/);

    // Quarantine AG-BILL and verify pre-dispatch block
    const quar = await mcpPost(base, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'quarantine_agent',
        arguments: { agent_id: 'AG-BILL' },
      },
    });
    assert.equal(quar.res.status, 200);
    assert.equal(quar.json.result.isError, false);

    const blockedByQuar = await mcpPost(base, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'agent_action',
        arguments: {
          agent_id: 'BillingBot',
          tool: 'set_tax_rate',
          entity_type: 'invoice',
          entity_id: 'INV-1017',
          field: 'tax',
          value: 500,
        },
      },
    });
    assert.equal(blockedByQuar.res.status, 200);
    const quarOut = blockedByQuar.json.result.structuredContent;
    assert.equal(quarOut.allowed, false);
    assert.equal(quarOut.blocked, true);
    assert.equal(quarOut.reason, 'agent_quarantined');
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('s93: landing.js live counters (heldComms, heldShips, executedPlans) and renderSurgicalDiffCard on / and /proof [DSH-02 PROOF-01]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s93-landing-'));
  const dbPath = join(dir, 'test.db');
  const db = open(dbPath);
  seed(db);
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: dbPath,
    ARCHIVE_DIR: join(dir, 'archive'),
    ADMIN_TOKEN: 's93-admin-token-0123456789abcdef',
    TOKEN_SECRET: 's93-token-secret-0123456789abcdef',
    ALLOW_RESET: 'true',
  });

  try {
    // 1. Run c1 to populate heldComms and heldShips and verify landing.js live counters
    const c1 = await tools.find((t) => t.name === 'run_scenario').handler(db, { id: 'c1' }, config);
    assert.equal(typeof c1.structuredContent.summary, 'string');

    const heldComms = db.prepare("SELECT COUNT(*) AS n FROM c_communications WHERE kill_switch = 'on' OR status = 'blocked'").get().n;
    const heldShips = db.prepare("SELECT COUNT(*) AS n FROM c_shipments WHERE kill_switch = 'on' OR status = 'blocked'").get().n;
    assert.ok(heldComms >= 1);
    assert.ok(heldShips >= 1);

    const landingC1 = renderLanding(db, config);
    assert.match(landingC1, new RegExp(`${heldComms + heldShips} dispatches held`));

    // 2. Run f1 (and mark downstream PAY-1042 resolved so H-1 verification passes) and execute a repair plan
    await tools.find((t) => t.name === 'run_scenario').handler(db, { id: 'f1' }, config);
    tools.find((t) => t.name === 'mark_effect_resolved').handler(db, {
      effect_id: 'PAY-1042',
      resolver: 'human-reviewer',
      state: 'compensated',
    }, config);
    const inc = db.prepare("SELECT id FROM incidents WHERE state = 'open' ORDER BY id LIMIT 1").get();
    assert.ok(inc);

    const inv = tools.find((t) => t.name === 'investigate_incident').handler(db, { incident_id: inc.id }, config);
    assert.equal(typeof inv.structuredContent.summary, 'string');

    const prop = tools.find((t) => t.name === 'propose_plan').handler(db, { incident_id: inc.id, proposer: 's93-op' }, config);
    assert.equal(prop.isError, false, prop.content?.[0]?.text);
    assert.equal(typeof prop.structuredContent.summary, 'string');

    if (prop.structuredContent.approval_requirement) {
      const appv = tools.find((t) => t.name === 'approve_plan').handler(db, {
        plan_id: prop.structuredContent.plan_id,
        plan_hash: prop.structuredContent.plan_hash,
        approver: 'demo-approver',
        reason: 's93 approve',
      }, config);
      if (appv.isError) throw new Error('approve_plan failed: ' + JSON.stringify(appv));
    }

    const exec = tools.find((t) => t.name === 'execute_plan').handler(db, {
      plan_id: prop.structuredContent.plan_id,
      plan_hash: prop.structuredContent.plan_hash,
      executor: 'demo-operator',
      idempotency_key: 's93-exec-1',
    }, config);
    assert.equal(exec.isError, false);
    assert.equal(typeof exec.structuredContent.summary, 'string');

    const executedPlans = db.prepare("SELECT COUNT(DISTINCT ref_id) AS n FROM control_events WHERE event_type = 'execute_plan'").get().n;
    assert.ok(executedPlans >= 1);

    const landingHtml = renderLanding(db, config);
    assert.match(landingHtml, new RegExp(`${executedPlans} repairs`));
    assert.match(landingHtml, /Before vs\. After · Surgical Ledger Diff/);
    assert.match(landingHtml, /Surgically Repaired/);

    const diffCard = renderSurgicalDiffCard(db);
    assert.match(diffCard, /Before vs\. After · Surgical Ledger Diff/);

    const proofHtml = renderProof(db, config);
    assert.match(proofHtml, /Before vs\. After · Surgical Ledger Diff/);
    assert.match(proofHtml, /Surgically Repaired/);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('s93: /console zero-JS POST walkthrough (f1 -> investigate -> propose -> approve -> execute -> /proof) [DSH-02 EXE-01]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s93-walk-'));
  const { db, app } = startOpenServer(dir);
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const overview = await fetch(`${base}/console`);
    assert.equal(overview.status, 200);
    const overviewHtml = await overview.text();
    const cookieMatch = (overview.headers.get('set-cookie') || '').match(/rewind_csrf=([^;]+)/);
    const inputMatch = overviewHtml.match(/name="_csrf"\s+value="([^"]+)"/);
    assert.ok(cookieMatch && inputMatch, 'GET /console must issue rewind_csrf cookie and _csrf input');
    const csrfHeaders = {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: `rewind_csrf=${cookieMatch[1]}`,
    };
    const csrfField = `_csrf=${encodeURIComponent(inputMatch[1])}`;

    // 1. Run f1 via POST /console/actions/run-scenario
    const r1 = await fetch(`${base}/console/actions/run-scenario`, {
      method: 'POST',
      headers: csrfHeaders,
      body: `id=f1&${csrfField}`,
      redirect: 'manual',
    });
    assert.equal(r1.status, 303);

    const inc = db.prepare("SELECT id FROM incidents WHERE state = 'open' ORDER BY id LIMIT 1").get();
    assert.ok(inc, 'f1 should open an incident');
    const incPath = `/console/incidents/${encodeURIComponent(inc.id)}`;

    // 2. Investigate
    const r2 = await fetch(`${base}${incPath}/investigate`, {
      method: 'POST',
      headers: csrfHeaders,
      body: csrfField,
      redirect: 'manual',
    });
    assert.equal(r2.status, 303);

    // 3. Propose
    const r3 = await fetch(`${base}${incPath}/propose`, {
      method: 'POST',
      headers: csrfHeaders,
      body: csrfField,
      redirect: 'manual',
    });
    assert.equal(r3.status, 303);

    // 4. Approve
    const r4 = await fetch(`${base}${incPath}/approve`, {
      method: 'POST',
      headers: csrfHeaders,
      body: csrfField,
      redirect: 'manual',
    });
    assert.equal(r4.status, 303);

    // 5. Execute
    const r5 = await fetch(`${base}${incPath}/execute`, {
      method: 'POST',
      headers: csrfHeaders,
      body: csrfField,
      redirect: 'manual',
    });
    assert.equal(r5.status, 303);

    // 6. Verify /proof reflects Surgically Repaired
    const proofRes = await fetch(`${base}/proof`);
    assert.equal(proofRes.status, 200);
    const proofHtml = await proofRes.text();
    assert.match(proofHtml, /Before vs\. After · Surgical Ledger Diff/);
    assert.match(proofHtml, /Surgically Repaired/);
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
