// ---------------------------------------------------------------------------
// Local MCP endpoint (spec §11)
//
// A hand-rolled, loopback-only HTTP stand-in for the MCP transport. No SDK:
// this file is the only thing that would be swapped for `@modelcontextprotocol/
// server` tomorrow, and the tools in src/tools.js would not move.
//
//   GET  /health  -> 200 { ok: true }
//   POST /mcp     -> one JSON-RPC 2.0 object, dual-era:
//                      initialize                (2025 flow)
//                      notifications/initialized (202, empty)
//                      tools/list                (2026 stateless flow)
//                      tools/call                (delegates to src/tools.js)
//                      ping
//                      anything else             -> -32601
//
// Response always sets MCP-Protocol-Version to the request's header value, or
// 2026-07-28 when absent. The server binds 127.0.0.1 only.
// ---------------------------------------------------------------------------

import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { open } from './db.js';
import { seed } from './seed.js';
import { tools } from './tools.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const dataDir = join(repoRoot, 'data');

const DEFAULT_PROTOCOL = '2026-07-28';
const HOST = '127.0.0.1';
const PORT = Number(process.env.MCP_PORT || 8790);

// data/world.db by default. REWIND_DB lets the test runner point the smoke
// server at an isolated database (or :memory:) so it never races the demo.
const dbPath = process.env.REWIND_DB || join(dataDir, 'world.db');

if (dbPath !== ':memory:') {
  mkdirSync(dirname(dbPath), { recursive: true });
}

const db = open(dbPath);

// Idempotent: seeds only when the ledger is empty, so get_system_health works
// on a brand-new database without a separate setup step.
await seed(db);

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function protocolFor(req) {
  const value = req.headers['mcp-protocol-version'];
  return typeof value === 'string' && value.length > 0 ? value : DEFAULT_PROTOCOL;
}

function sendJson(res, status, body, protocol) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'MCP-Protocol-Version': protocol,
  });
  res.end(payload);
}

function sendEmpty(res, status, protocol) {
  res.writeHead(status, { 'MCP-Protocol-Version': protocol });
  res.end();
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error('request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function errorResult(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

// ---------------------------------------------------------------------------
// JSON-RPC dispatch
// ---------------------------------------------------------------------------

async function dispatch(message, req, res, protocol) {
  const id = message && Object.prototype.hasOwnProperty.call(message, 'id')
    ? message.id
    : null;

  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    sendJson(
      res,
      200,
      { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } },
      protocol
    );
    return;
  }

  const params = message.params ?? {};

  switch (message.method) {
    case 'initialize': {
      const requested =
        (typeof params.protocolVersion === 'string' && params.protocolVersion) ||
        protocol;
      sendJson(
        res,
        200,
        {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: requested,
            capabilities: { tools: {} },
            serverInfo: { name: 'rewind', version: '0.1.0' },
          },
        },
        protocol
      );
      return;
    }

    case 'notifications/initialized':
      sendEmpty(res, 202, protocol);
      return;

    case 'tools/list':
      sendJson(
        res,
        200,
        {
          jsonrpc: '2.0',
          id,
          result: {
            tools: tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema,
              annotations: tool.annotations,
            })),
          },
        },
        protocol
      );
      return;

    case 'tools/call': {
      const name = params.name;
      const args = params.arguments ?? {};
      const tool = tools.find((candidate) => candidate.name === name);

      let result;
      if (!tool) {
        result = errorResult(`Unknown tool "${name}".`);
      } else {
        try {
          result = await tool.handler(db, args);
        } catch (err) {
          // A tool failure is a tool result, never a crash or a stack trace.
          result = errorResult(`Tool "${name}" failed: ${err.message}`);
        }
      }

      sendJson(res, 200, { jsonrpc: '2.0', id, result }, protocol);
      return;
    }

    case 'ping':
      sendJson(res, 200, { jsonrpc: '2.0', id, result: {} }, protocol);
      return;

    default:
      sendJson(
        res,
        200,
        {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: 'Method not found' },
        },
        protocol
      );
  }
}

// ---------------------------------------------------------------------------
// Request routing
// ---------------------------------------------------------------------------

async function handle(req, res) {
  const protocol = protocolFor(req);

  let url;
  try {
    url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
  } catch {
    sendJson(res, 400, { ok: false }, protocol);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    sendJson(res, 200, { ok: true }, protocol);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/mcp') {
    let raw;
    try {
      raw = await readBody(req);
    } catch {
      sendJson(
        res,
        200,
        { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
        protocol
      );
      return;
    }

    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      sendJson(
        res,
        200,
        { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
        protocol
      );
      return;
    }

    await dispatch(message, req, res, protocol);
    return;
  }

  sendJson(res, 404, { ok: false, error: 'not found' }, protocol);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: err.message }, protocolFor(req));
    } else {
      res.end();
    }
  });
});

server.on('error', (err) => {
  process.stderr.write(`mcp: ${err.message}\n`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`mcp: listening on http://${HOST}:${PORT}\n`);
});

function shutdown() {
  server.close(() => {
    try {
      db.close();
    } catch {
      // already closed
    }
    process.exit(0);
  });
  // Do not hang if a keep-alive socket refuses to drain.
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
