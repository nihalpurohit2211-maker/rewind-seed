import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { seed } from '../src/seed.js';
import { createApp } from '../src/mcp.js';
import { createIncident } from '../src/engine/incidents.js';
import { storePlan } from '../src/engine/approvals.js';
import { write } from '../src/gateway.js';

// ---------------------------------------------------------------------------
// DSH-01..05: the read-only operator console.
//
// The console is served by the same process as /mcp and reads the same SQLite
// world. These tests pin four things the PRD cares about:
//   * every page answers 200 with the shared shell and light theme (DSH-02/05)
//   * the console never writes: ledger and control chain are unchanged (DSH-01)
//   * honest states: empty worlds say so, unknown ids 404 with the shell
//   * every dynamic value is escaped (no injection through entity names)
// ---------------------------------------------------------------------------

const PAGES = [
  '/console',
  '/console/',
  '/console/incidents',
  '/console/world',
  '/console/repairs',
  '/console/compare',
  '/console/receipts',
  '/console/blast',
  '/console/activity',
  '/console/integrations',
  '/console/policies',
  '/console/history',
];

async function freshWorld(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-console-'));
  const config = loadConfig({
    REWIND_ENV: 'test',
    DB_PATH: join(dir, 'world.db'),
    MCP_AUTH_MODE: 'open',
    ALLOW_RESET: 'true',
    ALLOW_FAULTS: 'on',
    TOKEN_SECRET: 'test-token-secret-0123456789abcdefghij',
    ADMIN_TOKEN: 'test-admin-token-0123456789',
    LOG_LEVEL: 'error',
    ...overrides,
  });
  const db = open(config.dbPath, config);
  await seed(db);
  const app = createApp({ db, config });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  return {
    db,
    config,
    base,
    async close() {
      await app.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function insertFault(db, { id = 'A-1042-QTY', entity = 'INV-1042', field = 'qty', firstBadSeq = 6 } = {}) {
  const at = new Date().toISOString();
  db.prepare(
    `INSERT INTO alerts (id, rule_id, entity, field, first_bad_seq, opened_at, status)
     VALUES (?, 'INV-QTY-MATCH', ?, ?, ?, ?, 'open')`
  ).run(id, entity, field, firstBadSeq, at);
  return createIncident(db, {
    alertId: id,
    firstBadSeq,
    actor: 'AG-BILLING',
    actorRole: 'operator',
    at,
  });
}

test('console: every page renders the shared light-theme shell [DSH-02 DSH-04]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  for (const path of PAGES) {
    const res = await fetch(world.base + path);
    const html = await res.text();
    assert.equal(res.status, 200, path + ' should answer 200');
    assert.match(res.headers.get('content-type') ?? '', /text\/html/, path + ' should be HTML');
    assert.match(html, /class="sidebar"/, path + ' should render the left navigation');
    assert.match(html, /--bg: #f8fafc/, path + ' should use the light palette');
    assert.match(html, /read-only console/, path + ' should label itself read-only');
    assert.ok(html.length > 2000, path + ' should render real content');
  }
});

test('console: overview shows the three statuses, invariants and demo banner [DSH-02 DSH-04]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  const html = await (await fetch(world.base + '/console')).text();
  assert.match(html, /System status/);
  assert.match(html, /Business/);
  assert.match(html, /Evidence/);
  assert.match(html, /INV-QTY-MATCH/);
  assert.match(html, /INV-TAX-BASE/);
  assert.match(html, /Demo data\./);
  assert.match(html, /Ledger rows/);
});

test('console: navigation targets all resolve [DSH-02]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  const home = await (await fetch(world.base + '/console')).text();
  const hrefs = [...new Set([...home.matchAll(/href="(\/console[^"]*)"/g)].map((m) => m[1]))];
  assert.ok(hrefs.length >= 10, 'expected the full navigation set, got ' + hrefs.length);
  for (const href of hrefs) {
    const res = await fetch(world.base + href);
    assert.equal(res.status, 200, href + ' should resolve');
  }
});

test('console: an incident renders its ledger timeline and attribution [DSH-02 DSH-03]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  const incident = insertFault(world.db);
  const res = await fetch(world.base + '/console/incidents/' + incident.id);
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /Ledger timeline/);
  assert.match(html, /first bad write/);
  assert.match(html, /Attribution/);
  assert.match(html, /Gaps &amp; contradictions/);
  assert.match(html, /Blast radius/);

  const list = await (await fetch(world.base + '/console/incidents')).text();
  assert.match(list, new RegExp(incident.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('console: unknown routes and incidents 404 without losing the shell', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  for (const path of ['/console/nope', '/console/incidents/INC-DOES-NOT-EXIST']) {
    const res = await fetch(world.base + path);
    const html = await res.text();
    assert.equal(res.status, 404, path);
    assert.match(html, /class="sidebar"/);
    assert.match(html, /Back to overview|Back to incidents/);
  }
});

test('console: the console never writes to the ledger or the control chain [DSH-01]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  insertFault(world.db);
  const before = {
    ledger: world.db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n,
    control: world.db.prepare('SELECT COUNT(*) AS n FROM control_events').get().n,
    alerts: world.db.prepare('SELECT COUNT(*) AS n FROM alerts').get().n,
  };

  for (const path of [...PAGES, '/console/incidents/INC-A-1042-QTY', '/console/blast?incident=INC-A-1042-QTY']) {
    await fetch(world.base + path);
  }

  const after = {
    ledger: world.db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n,
    control: world.db.prepare('SELECT COUNT(*) AS n FROM control_events').get().n,
    alerts: world.db.prepare('SELECT COUNT(*) AS n FROM alerts').get().n,
  };
  assert.deepEqual(after, before, 'rendering the console must not mutate the world');
});

test('console: dynamic values are HTML-escaped [DSH-04]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  insertFault(world.db, {
    id: 'A-XSS',
    entity: '<script>alert(1)</script>',
    field: 'qty',
    firstBadSeq: 6,
  });

  const html = await (await fetch(world.base + '/console/incidents')).text();
  assert.ok(!html.includes('<script>alert(1)</script>'), 'raw script tag must not be rendered');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'escaped form should be present');
});

test('console: receipts export is JSON with the ledger anchor [DSH-02]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  const res = await fetch(world.base + '/console/receipts?format=json');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  const body = JSON.parse(await res.text());
  assert.equal(typeof body.head_seq, 'number');
  assert.match(body.head_hash, /^[0-9a-f]{64}$/);
  assert.ok(Array.isArray(body.receipts));
});

test('console: clean-vs-faulted renders a real twin-run diff with a revert path [DSH-02]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  const res = await fetch(world.base + '/console/compare?run=1');
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /Clean run/);
  assert.match(html, /Faulted run/);
  assert.match(html, /Alert diff/);
  assert.match(html, /Write diff/);
  assert.match(html, /INV-NET-BASE/, 'the faulted twin should raise the net-base invariant');
  assert.match(html, /What the repair does next/, 'the revert path must be rendered');
  assert.match(html, /preserved, never rewritten|Preserve any payment/, 'payments are preserved');
  // The clean twin stays quiet; the faulted twin must not.
  assert.match(html, /Clean run · 4 writes · 0 alerts/);
  assert.match(html, /Faulted run · 4 writes · 1 alerts/);
});

test('console: /api/* is read-only JSON with the same auth as MCP [DSH-01]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  const overview = await fetch(world.base + '/api/overview');
  assert.equal(overview.status, 200);
  assert.match(overview.headers.get('content-type') ?? '', /application\/json/);
  const body = await overview.json();
  assert.equal(body.ok, true);
  assert.equal(body.data.rules.total, 7);
  assert.match(body.data.ledger.head_hash, /^[0-9a-f]{64}$/);

  const incident = insertFault(world.db);
  const list = await (await fetch(world.base + '/api/incidents')).json();
  assert.equal(list.ok, true);
  assert.equal(list.data.count, 1);

  const detail = await (await fetch(world.base + '/api/incidents/' + incident.id)).json();
  assert.equal(detail.ok, true);
  assert.equal(detail.data.incident.id, incident.id);
  assert.ok(Array.isArray(detail.data.investigation.timeline));

  assert.equal((await fetch(world.base + '/api/incidents/INC-NOPE')).status, 404);
  assert.equal((await fetch(world.base + '/api/nope')).status, 404);

  const receipts = await (await fetch(world.base + '/api/receipts')).json();
  assert.equal(receipts.ok, true);
  assert.ok(Array.isArray(receipts.data.receipts));

  const policies = await (await fetch(world.base + '/api/policies')).json();
  assert.equal(policies.ok, true);
  assert.equal(policies.data.rules.length, 7);
});

test('console: /api/* requires a bearer token outside the demo profile [DSH-01]', async (t) => {
  const world = await freshWorld({ MCP_AUTH_MODE: 'bearer' });
  t.after(() => world.close());

  const anonymous = await fetch(world.base + '/api/overview');
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json()).error, 'missing_principal');

  const denied = await fetch(world.base + '/api/overview', {
    headers: { authorization: 'Bearer not-a-real-token' },
  });
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).error, 'unknown_principal');

  const allowed = await fetch(world.base + '/api/overview', {
    headers: { authorization: 'Bearer test-admin-token-0123456789' },
  });
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).ok, true);
});

test('console: empty world states are honest, not fake data [DSH-04]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  const incidents = await (await fetch(world.base + '/console/incidents')).text();
  assert.match(incidents, /No incidents match this view/);

  const repairs = await (await fetch(world.base + '/console/repairs')).text();
  assert.match(repairs, /No plans awaiting approval/);

  const receipts = await (await fetch(world.base + '/console/receipts')).text();
  assert.match(receipts, /No recovery receipts/);
});

test('console: entities page never renders an agent token [SEC-07]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  const agent = world.db.prepare('SELECT token FROM agents LIMIT 1').get();
  const html = await (await fetch(world.base + '/console/world')).text();
  assert.equal(agent ? html.includes(agent.token) : false, false, 'agent token must never be rendered');
  assert.match(html, /INV-1042/);
  assert.match(html, /Purchase orders/);
  assert.match(html, /Payments/);
});

test('console: repair preview shows actions, staleness and the failure path [DSH-03]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  const incident = insertFault(world.db);
  const plan = {
    plan_id: 'plan-' + incident.id,
    incident_id: incident.id,
    strategy: 'recompute',
    diagnosis: 'INV-QTY-MATCH broke INV-1042.qty at seq 6',
    target: 'INV-1042',
    preconditions: ['entity INV-1042 exists', 'alert A-1042-QTY is open'],
    actions: [{ step: 1, action: 'restore', entity: 'INV-1042', field: 'qty', value: 40, basis_seq: 6 }],
    risk: 'low',
    approval_requirement: false,
    postconditions: ['INV-1042.qty equals authoritative value'],
    verification: 're-run all rules after plan execution',
    on_failure: 'escalate to operator',
    external_effects: [],
    action_class: 'recovery',
    basis_seq: 6,
    policy_version: 'v1',
  };
  const stored = storePlan(world.db, { plan, proposer: 'AG-BILL', at: new Date().toISOString() });

  const detail = await (await fetch(world.base + '/console/incidents/' + incident.id)).text();
  assert.match(detail, /Repair preview/);
  assert.match(detail, /restore/);
  assert.match(detail, /Preconditions/);
  assert.match(detail, /What will not be fixed/);
  assert.match(detail, /If it fails/);
  assert.match(detail, /This preview is current/);

  const repairs = await (await fetch(world.base + '/console/repairs')).text();
  assert.match(repairs, new RegExp(stored.planId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(repairs, /Stored plans/);

  // A later write to the plan's target must invalidate the preview.
  write(world.db, {
    token: 'tok_bill_c4a9',
    tool: 'update_invoice',
    entity: 'INV-1042',
    field: 'qty',
    value: 41,
    source_doc: 'PO-1042',
  });
  const stale = await (await fetch(world.base + '/console/incidents/' + incident.id)).text();
  assert.match(stale, /This preview is stale/);
  assert.match(stale, /Propose the plan again/);
});

test('console: policies page lists every deterministic rule [DSH-05]', async (t) => {
  const world = await freshWorld();
  t.after(() => world.close());

  const html = await (await fetch(world.base + '/console/policies')).text();
  for (const id of [
    'INV-QTY-MATCH',
    'INV-DISCOUNT-BASE',
    'INV-NET-BASE',
    'INV-TAX-BASE',
    'INV-ONE-PAYMENT',
    'INV-CREDIT-SIGN',
    'INV-ENTITY-SOURCE',
  ]) {
    assert.ok(html.includes(id), 'policies page should list ' + id);
  }
});
