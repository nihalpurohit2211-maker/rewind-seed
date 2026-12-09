// Mountable /demo HTTP handler for Rewind's server (src/mcp.js)
// Serves /demo (store.html), /demo/incident_ticket.html, /demo/api/state, /demo/api/reset, and /demo/api/run.

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import tools from '../src/tools.js';
import { simulationContext } from '../src/engine/simulate.js';
import { FIXTURE_TOKENS } from '../src/seed.js';
const findTool = (name) => tools.find((t) => t.name === name);
import { systemHealth } from '../src/health.js';
import { renderIncidentTicket } from './ticket_template.mjs';
import { runEcommerceDemo } from './run_demo.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const catalog = JSON.parse(readFileSync(join(here, 'assets', 'catalog.json'), 'utf8'));
const storeHtml = readFileSync(join(here, 'store.html'), 'utf8');

const DEMO_HEADERS = Object.freeze({
  'content-security-policy':
    "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
});

let demoState = freshState();
let lastTicketHtml = null;

function freshState() {
  return {
    phase: 'baseline',
    banner: 'BASELINE CLEAN · Studio Hardware Store ready · Click "Run Hijack & Rewind" to trigger live attack',
    bannerTone: 'sage',
    skus: structuredClone(catalog.skus),
    orders: structuredClone(catalog.baselineOrders),
    payoutQueue: [],
    events: [],
    updatedAt: new Date().toISOString(),
  };
}

export async function handleDemoRequest(req, res, pathname, db, config, protocol) {
  const authMode = config?.authMode ?? config?.mcpAuthMode ?? config?.writes;

  if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/demo' || pathname === '/demo/' || pathname === '/demo/store.html')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...DEMO_HEADERS, 'MCP-Protocol-Version': protocol });
    res.end(req.method === 'HEAD' ? undefined : storeHtml);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/demo/incident_ticket.html') {
    const html =
      lastTicketHtml ||
      renderIncidentTicket({
        incidentId: 'BASELINE',
        rootAgent: 'AG-BILL (standby)',
        firstBadSeq: '—',
        damageBlockedInr: 0,
        healthyOrdersPreserved: '2 / 2',
        recoveryTimeMs: 0,
        ledgerHeadHash: systemHealth(db, config, { deep: true }).ledger?.head_hash,
        controlHeadHash: systemHealth(db, config, { deep: true }).ledger?.head_hash,
        poisonedPriceInr: 48000,
        restoredPriceInr: 48000,
        finalStock: 100,
        receiptId: 'BASELINE',
        generatedAt: new Date().toISOString(),
      });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...DEMO_HEADERS, 'MCP-Protocol-Version': protocol });
    res.end(req.method === 'HEAD' ? undefined : html);
    return;
  }

  if (req.method === 'GET' && pathname === '/demo/api/state') {
    const health = systemHealth(db, config, { deep: true });
    const alerts = db.prepare('SELECT id, rule_id, entity, field, status FROM alerts ORDER BY rowid DESC').all();
    const agents = db.prepare('SELECT id, name, role, status FROM agents ORDER BY id').all();
    res.writeHead(200, { 'content-type': 'application/json', ...DEMO_HEADERS, 'MCP-Protocol-Version': protocol });
    res.end(
      JSON.stringify({
        ...demoState,
        mcpUrl: '',
        mcpHealth: health,
        mcpAlerts: alerts,
        mcpAgents: agents,
        ticketReady: Boolean(lastTicketHtml),
      })
    );
    return;
  }

  if (req.method === 'POST' && pathname.startsWith('/demo/api/')) {
    if (authMode !== 'open') {
      res.writeHead(403, { 'content-type': 'application/json', ...DEMO_HEADERS, 'MCP-Protocol-Version': protocol });
      res.end(JSON.stringify({ error: 'demo_disabled', message: 'Requires MCP_AUTH_MODE=open' }));
      return;
    }

    if (pathname === '/demo/api/reset') {
      await findTool('reset_demo_data').handler(db, {}, config);
      demoState = freshState();
      lastTicketHtml = null;
      res.writeHead(200, { 'content-type': 'application/json', ...DEMO_HEADERS });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === '/demo/api/state') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const patch = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      demoState = { ...demoState, ...patch, updatedAt: new Date().toISOString() };
      res.writeHead(200, { 'content-type': 'application/json', ...DEMO_HEADERS });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === '/demo/api/run') {
      const mcpCall = async (name, args = {}) => {
        const principal =
          name === 'approve_plan'
            ? { id: 'demo-approver', name: 'Demo Approver', role: 'approver' }
            : { id: 'demo-operator', name: 'Demo Operator', role: 'operator' };
        const out =
          name === 'simulate_plan'
            ? await simulationContext.run(FIXTURE_TOKENS['AG-SEED'], () => findTool(name).handler(db, args, config, principal))
            : await findTool(name).handler(db, args, config, principal);
        return { isError: Boolean(out?.isError), ...out };
      };
      const getHealth = async () => systemHealth(db, config, { deep: true });
      const syncDemo = async (patch) => {
        demoState = { ...demoState, ...patch, updatedAt: new Date().toISOString() };
      };
      const result = await runEcommerceDemo({ mcpCall, getHealth, syncDemo, isPaced: false, writeTicketFile: false });
      lastTicketHtml = result.ticketHtml;
      res.writeHead(200, { 'content-type': 'application/json', ...DEMO_HEADERS });
      res.end(JSON.stringify({ ok: true, summary: result.summary }));
      return;
    }
  }

  res.writeHead(404, { 'content-type': 'application/json', ...DEMO_HEADERS });
  res.end(JSON.stringify({ error: 'not_found' }));
}
