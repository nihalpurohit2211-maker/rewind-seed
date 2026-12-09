// Lightweight E-Commerce Store & Ops Backend (demo/server.mjs)
// Serves demo/store.html, demo/incident_ticket.html, and live state synchronized with Rewind's real MCP server.

import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const catalog = JSON.parse(readFileSync(join(here, 'assets', 'catalog.json'), 'utf8'));

export const DEFAULT_DEMO_PORT = Number(process.env.DEMO_PORT || 4100);
export const DEFAULT_MCP_URL = process.env.MCP_URL || 'http://127.0.0.1:3000';

function initialState(mcpUrl) {
  return {
    mcpUrl,
    phase: 'baseline',
    banner: 'BASELINE CLEAN · All agents active · Gateway monitoring enabled',
    bannerTone: 'sage',
    skus: structuredClone(catalog.skus),
    orders: structuredClone(catalog.baselineOrders),
    payoutQueue: [],
    events: [],
    mcpHealth: null,
    mcpAlerts: [],
    mcpAgents: [],
    ticketReady: existsSync(join(here, 'incident_ticket.html')),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchMcpSnapshot(mcpUrl) {
  try {
    const [hRes, aRes, agRes] = await Promise.all([
      fetch(`${mcpUrl}/health?deep=1`),
      fetch(`${mcpUrl}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_alerts', arguments: {} } }),
      }),
      fetch(`${mcpUrl}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_agents', arguments: {} } }),
      }),
    ]);
    const health = hRes.ok ? await hRes.json() : null;
    const alertsJson = aRes.ok ? await aRes.json() : null;
    const agentsJson = agRes.ok ? await agRes.json() : null;
    return {
      health,
      alerts: alertsJson?.result?.structuredContent?.alerts ?? [],
      agents: agentsJson?.result?.structuredContent?.agents ?? [],
    };
  } catch {
    return null;
  }
}

export function createDemoServer({ mcpUrl = DEFAULT_MCP_URL } = {}) {
  let state = initialState(mcpUrl);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const path = url.pathname;

    if (req.method === 'GET' && (path === '/' || path === '/store.html')) {
      const html = readFileSync(join(here, 'store.html'), 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && path === '/incident_ticket.html') {
      const ticketPath = join(here, 'incident_ticket.html');
      if (!existsSync(ticketPath)) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('incident_ticket.html has not been generated yet. Run demo/run_demo.mjs first.');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(readFileSync(ticketPath, 'utf8'));
      return;
    }

    if (req.method === 'GET' && path === '/api/state') {
      const snap = await fetchMcpSnapshot(state.mcpUrl);
      if (snap) {
        state.mcpHealth = snap.health;
        state.mcpAlerts = snap.alerts;
        state.mcpAgents = snap.agents;
      }
      state.ticketReady = existsSync(join(here, 'incident_ticket.html'));
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(state));
      return;
    }

    if (req.method === 'POST' && path === '/api/reset') {
      state = initialState(mcpUrl);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && path === '/api/state') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const patch = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      state = { ...state, ...patch, updatedAt: new Date().toISOString() };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const server = createDemoServer();
  server.listen(DEFAULT_DEMO_PORT, '127.0.0.1', () => {
    console.log(`Rewind E-Commerce Demo Store listening on http://127.0.0.1:${DEFAULT_DEMO_PORT} (MCP: ${DEFAULT_MCP_URL})`);
  });
}
