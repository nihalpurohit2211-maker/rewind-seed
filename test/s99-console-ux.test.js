// S99 — Console overview UX, real operational agents, active incidents quick-action,
// state-aware incident actions, reconcile & resolve-effect POST routes, and strict zero-JS CSP.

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
    ADMIN_TOKEN: 's99-admin-token-0123456789abcdef',
    TOKEN_SECRET: 's99-token-secret-0123456789abcdef',
    ALLOW_RESET: 'true',
    ALLOW_FAULTS: 'true',
    MCP_AUTH_MODE: 'open',
    MCP_WRITES: 'open',
    REWIND_PROFILE: 'demo',
    ALLOWED_ORIGINS: '*',
    PORT: '8799',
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

function getCsrf(res, html) {
  const cookieMatch = (res.headers.get('set-cookie') || '').match(/rewind_csrf=([^;]+)/);
  const inputMatch = html.match(/name="_csrf"\s+value="([^"]+)"/);
  assert.ok(cookieMatch && inputMatch, 'GET must issue rewind_csrf cookie and _csrf input');
  return {
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: `rewind_csrf=${cookieMatch[1]}`,
    },
    field: `_csrf=${encodeURIComponent(inputMatch[1])}`,
  };
}

test('s99: GET /console shows real operational agents (AG-ORD, AG-AUD), interactive mode label, and Reconcile World [DSH-01 DSH-02]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s99-ui-'));
  const { db, app } = startOpenServer(dir);

  try {
    const base = await listenServer(app);
    const res = await fetch(`${base}/console`);
    assert.equal(res.status, 200);
    const html = await res.text();

    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /onclick\s*=|onchange\s*=/i);

    assert.match(html, /interactive \(open\)/);
    assert.match(html, /AG-ORD/);
    assert.match(html, /AG-AUD/);
    assert.doesNotMatch(html, /AG-ORDERS/);
    assert.match(html, /action="\/console\/actions\/reconcile"/);
    assert.match(html, /details-card/);
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('s99: run f1 surfaces Active & recent incidents card on /console and state-aware incident actions + resolve-effect [DSH-02]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s99-flow-'));
  const { db, app } = startOpenServer(dir);

  try {
    const base = await listenServer(app);
    const initRes = await fetch(`${base}/console`);
    const initHtml = await initRes.text();
    const csrf = getCsrf(initRes, initHtml);

    // Run f1 scenario via console POST
    const f1Res = await fetch(`${base}/console/actions/run-scenario`, {
      method: 'POST',
      headers: csrf.headers,
      body: `id=f1&${csrf.field}`,
      redirect: 'manual',
    });
    assert.equal(f1Res.status, 303);

    // Overview now shows Active & recent incidents with Inspect & Repair link
    const ovRes = await fetch(`${base}/console`);
    assert.equal(ovRes.status, 200);
    const ovHtml = await ovRes.text();
    assert.match(ovHtml, /Active &amp; recent incidents/);
    assert.match(ovHtml, /Inspect &amp; Repair/);
    assert.match(ovHtml, /\/console\/incidents\/INC-A-1/);

    // Reconcile World POST works cleanly
    const recRes = await fetch(`${base}/console/actions/reconcile`, {
      method: 'POST',
      headers: csrf.headers,
      body: csrf.field,
      redirect: 'manual',
    });
    assert.equal(recRes.status, 303);
    assert.match(recRes.headers.get('location') || '', /^\/console\?notice=/);

    // Incident detail shows both header actions and state-aware controls
    const incRes = await fetch(`${base}/console/incidents/INC-A-1`);
    assert.equal(incRes.status, 200);
    const incHtml = await incRes.text();
    assert.match(incHtml, /All incidents/);
    assert.match(incHtml, /Proof Exhibit/);
    assert.match(incHtml, /btn btn-sm btn-primary" type="submit">1\. Investigate/);

    // Propose -> Approve -> Execute -> Resolve Effect PAY-1042
    for (const step of ['investigate', 'propose', 'approve', 'execute']) {
      const r = await fetch(`${base}/console/incidents/INC-A-1/${step}`, {
        method: 'POST',
        headers: csrf.headers,
        body: csrf.field,
        redirect: 'manual',
      });
      assert.equal(r.status, 303);
    }

    const postExecInc = await fetch(`${base}/console/incidents/INC-A-1`);
    const postExecHtml = await postExecInc.text();
    assert.match(postExecHtml, /action="\/console\/incidents\/INC-A-1\/resolve-effect"/);
    assert.match(postExecHtml, /Resolve Effect \(PAY-1042\)/);

    const effMatch = postExecHtml.match(/name="effect_id"\s+value="([^"]+)"/);
    assert.ok(effMatch, 'Expected effect_id hidden input for PAY-1042');

    const resolveRes = await fetch(`${base}/console/incidents/INC-A-1/resolve-effect`, {
      method: 'POST',
      headers: csrf.headers,
      body: `effect_id=${encodeURIComponent(effMatch[1])}&${csrf.field}`,
      redirect: 'manual',
    });
    assert.equal(resolveRes.status, 303);
    assert.match(resolveRes.headers.get('location') || '', /^\/console\/incidents\/INC-A-1\?notice=/);
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('s99: /demo storefront, /demo/api/run, /demo/incident_ticket.html and /console + / links work end to end [DSH-01]', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-s99-demo-'));
  const { db, app } = startOpenServer(dir);

  try {
    const base = await listenServer(app);
    const rootHtml = await (await fetch(`${base}/`)).text();
    assert.match(rootHtml, /href="\/demo"/);

    const consoleHtml = await (await fetch(`${base}/console`)).text();
    assert.match(consoleHtml, /href="\/demo"/);

    const storeRes = await fetch(`${base}/demo`);
    assert.equal(storeRes.status, 200);
    const storeHtml = await storeRes.text();
    assert.match(storeHtml, /BRAUN-STUDIO HARDWARE/);

    const runRes = await fetch(`${base}/demo/api/run`, { method: 'POST' });
    assert.equal(runRes.status, 200);
    const runJson = await runRes.json();
    assert.equal(runJson.ok, true);
    assert.equal(runJson.summary.rootAgent, 'AG-BILL');
    assert.equal(runJson.summary.finalStock, 80);

    const ticketRes = await fetch(`${base}/demo/incident_ticket.html`);
    assert.equal(ticketRes.status, 200);
    const ticketHtml = await ticketRes.text();
    assert.match(ticketHtml, /VERIFIED REWOUND/);
    assert.doesNotMatch(ticketHtml, /<script/i);
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
