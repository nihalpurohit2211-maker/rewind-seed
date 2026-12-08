// S96 — Upgraded white-theme /console interactive controls, kill switch, block-class, source_doc injection, and strict CSP.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/mcp.js';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';

function startOpenServer(dir) {
  const dbPath = join(dir, 'test.db');
  const db = open(dbPath);
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: dbPath,
    ARCHIVE_DIR: join(dir, 'archive'),
    ADMIN_TOKEN: 's96-admin-token-0123456789abcdef',
    TOKEN_SECRET: 's96-token-secret-0123456789abcdef',
    ALLOW_RESET: 'true',
    ALLOW_FAULTS: 'true',
    MCP_AUTH_MODE: 'open',
    MCP_WRITES: 'open',
    REWIND_PROFILE: 'demo',
    ALLOWED_ORIGINS: '*',
    PORT: '8796',
  });
  seed(db, config);
  const app = createApp({ db, config });
  return { db, config, app };
}

async function listenServer(app) {
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${app.server.address().port}`;
}

test('s96: GET /console renders white-theme panels, diff card, all scenarios, kill switch, forms, and strict zero-JS CSP [DSH-01 DSH-02]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s96-ui-'));
  const { db, app } = startOpenServer(dir);

  try {
    const base = await listenServer(app);
    const res = await fetch(`${base}/console`);
    assert.equal(res.status, 200);

    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /form-action 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);

    const html = await res.text();
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /onclick\s*=|onchange\s*=/i);

    assert.match(html, /\.control-grid/);
    assert.match(html, /\.agent-grid/);
    assert.match(html, /Scenario Lab/);
    assert.match(html, /Live Kill Switch/);
    assert.match(html, /Before vs\. After · Surgical Ledger Diff/);

    for (const scenarioId of ['f1', 'f2', 'f3', 'f4', 'c1']) {
      assert.match(html, new RegExp(`name="id" value="${scenarioId}"`));
    }

    assert.match(html, /action="\/console\/actions\/quarantine"/);
    assert.match(html, /Quarantine<\/button>/);
    assert.match(html, /action="\/console\/actions\/block-class"/);
    assert.match(html, /action="\/console\/actions\/agent-action"/);
    assert.match(html, /name="source_doc"/);
    assert.match(html, /name="action_class"/);
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('s96: POST /console/actions/quarantine and /release toggle AG-BILL state and UI button [LED-02 DSH-02]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s96-quar-'));
  const { db, app } = startOpenServer(dir);

  try {
    const base = await listenServer(app);
    const initRes = await fetch(`${base}/console`);
    assert.equal(initRes.status, 200);
    const initHtml = await initRes.text();
    const cookieMatch = (initRes.headers.get('set-cookie') || '').match(/rewind_csrf=([^;]+)/);
    const inputMatch = initHtml.match(/name="_csrf"\s+value="([^"]+)"/);
    assert.ok(cookieMatch && inputMatch, 'GET /console must issue rewind_csrf cookie and _csrf input');
    const csrfHeaders = {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: `rewind_csrf=${cookieMatch[1]}`,
    };
    const csrfField = `_csrf=${encodeURIComponent(inputMatch[1])}`;

    const qRes = await fetch(`${base}/console/actions/quarantine`, {
      method: 'POST',
      headers: csrfHeaders,
      body: `agent_id=AG-BILL&reason=s96+quarantine&${csrfField}`,
      redirect: 'manual',
    });
    assert.equal(qRes.status, 303);
    const qLoc = qRes.headers.get('location') || '';
    assert.match(qLoc, /^\/console\?notice=/);

    const agentAfterQ = db.prepare("SELECT status FROM agents WHERE id = 'AG-BILL'").get();
    assert.equal(agentAfterQ.status, 'quarantined');

    const consoleAfterQ = await fetch(`${base}${qLoc}`);
    assert.equal(consoleAfterQ.status, 200);
    const htmlAfterQ = await consoleAfterQ.text();
    assert.match(htmlAfterQ, /action="\/console\/actions\/release"/);
    assert.match(htmlAfterQ, /Release<\/button>/);

    const rRes = await fetch(`${base}/console/actions/release`, {
      method: 'POST',
      headers: csrfHeaders,
      body: `agent_id=AG-BILL&reason=s96+release&${csrfField}`,
      redirect: 'manual',
    });
    assert.equal(rRes.status, 303);
    const rLoc = rRes.headers.get('location') || '';
    assert.match(rLoc, /^\/console\?notice=/);

    const agentAfterR = db.prepare("SELECT status FROM agents WHERE id = 'AG-BILL'").get();
    assert.equal(agentAfterR.status, 'active');
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('s96: POST /console/actions/block-class blocks subsequent agent-action with notice-err [POL-01 DSH-02]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s96-block-'));
  const { db, app } = startOpenServer(dir);

  try {
    const base = await listenServer(app);
    const initRes = await fetch(`${base}/console`);
    assert.equal(initRes.status, 200);
    const initHtml = await initRes.text();
    const cookieMatch = (initRes.headers.get('set-cookie') || '').match(/rewind_csrf=([^;]+)/);
    const inputMatch = initHtml.match(/name="_csrf"\s+value="([^"]+)"/);
    assert.ok(cookieMatch && inputMatch, 'GET /console must issue rewind_csrf cookie and _csrf input');
    const csrfHeaders = {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: `rewind_csrf=${cookieMatch[1]}`,
    };
    const csrfField = `_csrf=${encodeURIComponent(inputMatch[1])}`;

    const blockRes = await fetch(`${base}/console/actions/block-class`, {
      method: 'POST',
      headers: csrfHeaders,
      body: `action_class=billing.update_invoice&entity=INV-1042&field=tax&mode=stop-new&reason=s96+policy+block&${csrfField}`,
      redirect: 'manual',
    });
    assert.equal(blockRes.status, 303);

    const activeBlock = db.prepare("SELECT id, action_class FROM block_action_classes WHERE action_class = 'billing.update_invoice'").get();
    assert.ok(activeBlock, 'expected active policy block for billing.update_invoice');

    const actionRes = await fetch(`${base}/console/actions/agent-action`, {
      method: 'POST',
      headers: csrfHeaders,
      body: `agent_id=AG-BILL&tool=update_invoice&entity_id=INV-1042&field=tax&value=999&action_class=billing.update_invoice&${csrfField}`,
      redirect: 'manual',
    });
    assert.equal(actionRes.status, 303);
    const loc = actionRes.headers.get('location') || '';
    assert.match(loc, /^\/console\?notice=/);

    const noticePage = await fetch(`${base}${loc}`);
    assert.equal(noticePage.status, 200);
    const noticeHtml = await noticePage.text();
    assert.match(noticeHtml, /notice-banner notice-err/);
    assert.match(noticeHtml, /Blocked/i);
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('s96: POST /console/actions/agent-action forwards source_doc=BAD-DOC-1 and opens INV-ENTITY-SOURCE [DET-01 DSH-02]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s96-srcdoc-'));
  const { db, app } = startOpenServer(dir);

  try {
    const base = await listenServer(app);
    const initRes = await fetch(`${base}/console`);
    assert.equal(initRes.status, 200);
    const initHtml = await initRes.text();
    const cookieMatch = (initRes.headers.get('set-cookie') || '').match(/rewind_csrf=([^;]+)/);
    const inputMatch = initHtml.match(/name="_csrf"\s+value="([^"]+)"/);
    assert.ok(cookieMatch && inputMatch, 'GET /console must issue rewind_csrf cookie and _csrf input');
    const csrfHeaders = {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: `rewind_csrf=${cookieMatch[1]}`,
    };
    const csrfField = `_csrf=${encodeURIComponent(inputMatch[1])}`;

    const res = await fetch(`${base}/console/actions/agent-action`, {
      method: 'POST',
      headers: csrfHeaders,
      body: `agent_id=AG-BILL&tool=update_invoice&entity_id=INV-1042&field=tax&value=5000&source_doc=BAD-DOC-1&${csrfField}`,
      redirect: 'manual',
    });
    assert.equal(res.status, 303);
    const loc = res.headers.get('location') || '';
    assert.match(loc, /^\/console\?notice=/);

    const alert = db.prepare("SELECT id, rule_id, status FROM alerts WHERE rule_id = 'INV-ENTITY-SOURCE' AND status = 'open'").get();
    assert.ok(alert, 'expected open INV-ENTITY-SOURCE alert when source_doc=BAD-DOC-1');
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
