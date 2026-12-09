// ---------------------------------------------------------------------------
// MCP transport (R1, R2, D5)
//
// The nine tools live in src/tools.js; this file serves them over the official
// `@modelcontextprotocol/server` handler and puts the write-tool auth, request
// size limit and content-type gate in front of it.
//
//   GET  /health          -> 200 health snapshot, or 503 when a deep probe
//                            (?deep=1) finds a broken chain
//   POST /__shutdown      -> 202 (development/test only; admin bearer)
//   POST /mcp             -> buffered JSON-RPC, dual-era via the SDK handler
//   POST /mcp/<secret>    -> same, with the admin token as a capability URL
//   GET  /mcp             -> 405 Allow: POST
//   anything else         -> 404 { error: 'not_found' }
//
// The SDK's legacy (2025-era) stateless leg answers SSE. The frozen s11 test
// and mcp-smoke read the body with JSON.parse, so the edge unwraps the single
// `data:` frame to JSON without re-serialising the JSON-RPC payload. Modern
// 2026-07-28 traffic is forwarded as-is.
//
// `node src/mcp.js` remains a runnable entrypoint (s11 spawns it); it delegates
// to src/server.js so both entrypoints use this transport.
// ---------------------------------------------------------------------------

import http from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Readable } from 'node:stream';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  createMcpHandler,
  McpServer,
  hostHeaderValidationResponse,
  originValidationResponse,
} from '@modelcontextprotocol/server';
import pkg from '../package.json' with { type: 'json' };
import { ALLOWED_HOSTS, ALLOWED_ORIGINS } from './config.js';
import { tools, WRITE_TOOLS } from './tools.js';
import { simulationContext } from './engine/simulate.js';
import { toZod } from './schema-bridge.js';
import { log } from './log.js';
import { authenticatePrincipal } from './principals.js';
import { tokenBucket, rateLimitConfig } from './rate-limit.js';
import { pathTokenAllowed } from './log.js';
import { systemHealth } from './health.js';
import { renderLanding } from './landing.js';
import { renderProof } from './proof.js';
import { renderConsole, renderApi, CONSOLE_HEADERS } from './console.js';
import { handleDemoRequest } from '../demo/mount.mjs';
import { FIXTURE_TOKENS } from './seed.js';
import { generateCheckpoints } from '../scripts/integrity-checkpoints.mjs';

export const DEFAULT_PROTOCOL = '2026-07-28';
export const MAX_BODY = 1024 * 1024;

const PKG_VERSION = pkg.version;
const MCP_PREFIX = '/mcp';

// Hop-by-hop / transport headers the fetch-shaped handler must not receive.
const HOP_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'keep-alive',
  'upgrade',
  'proxy-connection',
]);

// Validated X-Request-Id shape (P2-07): 8-64 chars of [A-Za-z0-9_-].
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// Timing-safe equality over fixed-length digests, so differing lengths cannot
// leak through the comparison time.
const eq = (a, b) =>
  timingSafeEqual(
    createHash('sha256').update(String(a)).digest(),
    createHash('sha256').update(String(b)).digest()
  );

function headSeq(db) {
  return db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
}

// One token bucket per caller key (bearer token identifies the principal;
// client IP is the fallback). Process-wide since this is a single-process server.
const rateBuckets = new Map();

function rateBucketFor(key, config) {
  let bucket = rateBuckets.get(key);
  if (!bucket) {
    bucket = tokenBucket(rateLimitConfig(config));
    rateBuckets.set(key, bucket);
  }
  return bucket;
}

// ---------------------------------------------------------------------------
// Server + handler
// ---------------------------------------------------------------------------

const principalContext = new AsyncLocalStorage();

export function buildServer(db, config) {
  const server = new McpServer({ name: 'rewind', version: PKG_VERSION });

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: toZod(tool.inputSchema),
        annotations: tool.annotations,
      },
      // D-024: handlers keep `(db, args, config)` (with optional 4th `principal`
      // arg in request scope); only the registration is adapted to the SDK's
      // `(args) => result` callback.
      async (args) => tool.handler(db, args, config, principalContext.getStore())
    );
  }

  return server;
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function protocolFor(req) {
  const value = req.headers['mcp-protocol-version'];
  return typeof value === 'string' && value.length > 0 ? value : DEFAULT_PROTOCOL;
}

function isJsonContentType(value) {
  if (typeof value !== 'string') return false;
  return value.split(';')[0].trim().toLowerCase() === 'application/json';
}

function sendJson(res, status, body, protocol, extra = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'connection': 'close',
    'MCP-Protocol-Version': protocol,
    ...extra,
  });
  res.end(payload);
}

function sendEmpty(res, status, protocol, extra = {}) {
  res.writeHead(status, {
    'connection': 'close',
    'MCP-Protocol-Version': protocol,
    ...extra,
  });
  res.end();
}

function corsHeadersFor(req) {
  const origin = req.headers.origin;
  const hasOrigin = typeof origin === 'string' && origin.length > 0;
  if (ALLOWED_ORIGINS.includes('*')) {
    return {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id',
    };
  }
  if (hasOrigin) {
    // Request already passed originValidationResponse(..., ALLOWED_ORIGINS).
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id',
      Vary: 'Origin',
    };
  }
  return {};
}

// Buffer the body up to `limit` bytes. `{ tooLarge: true }` is returned rather
// than thrown so the caller can answer 413 and keep draining the socket.
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settle(resolve, { tooLarge: true });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () =>
      settle(resolve, { tooLarge: false, raw: Buffer.concat(chunks) })
    );
    req.on('error', (err) => settle(reject, err));
  });
}

function findTool(name) {
  return tools.find((t) => t.name === name);
}

const MAX_CONSOLE_NOTICE_LEN = 500;

function sanitizeConsoleNotice(notice) {
  const clean = String(notice ?? '')
    .replace(/[\r\n\x00-\x1f\x7f]+/g, ' ')
    .trim();
  if (clean.length <= MAX_CONSOLE_NOTICE_LEN) return clean;
  return clean.slice(0, MAX_CONSOLE_NOTICE_LEN - 3) + '...';
}

function consoleNoticeLocation(basePath, notice) {
  const safeBase = String(basePath ?? '/console').replace(/[\r\n\x00-\x1f\x7f]/g, '');
  return `${safeBase}?notice=${encodeURIComponent(sanitizeConsoleNotice(notice))}`;
}

function redirectConsole(res, location, protocol) {
  const safeLocation = String(location ?? '/console').replace(/[\r\n\x00-\x1f\x7f]/g, '');
  res.writeHead(303, {
    location: safeLocation,
    ...CONSOLE_HEADERS,
    'MCP-Protocol-Version': protocol,
  });
  res.end();
}

function parseCookies(cookieHeader) {
  const out = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

async function handleConsolePost(req, res, pathname, db, config, protocol) {
  const authMode = config?.authMode ?? config?.mcpAuthMode ?? config?.writes;
  if (authMode !== 'open') {
    res.writeHead(403, {
      'content-type': 'application/json',
      ...CONSOLE_HEADERS,
      'MCP-Protocol-Version': protocol,
    });
    res.end(
      JSON.stringify({
        error: 'console_post_disabled',
        message: 'Interactive console actions require MCP_AUTH_MODE=open',
      })
    );
    return;
  }

  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/x-www-form-urlencoded')) {
    sendJson(res, 415, { error: 'unsupported_media_type' }, protocol, CONSOLE_HEADERS);
    return;
  }

  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite === 'cross-site') {
    sendJson(res, 403, { error: 'csrf_blocked' }, protocol, CONSOLE_HEADERS);
    return;
  }

  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    let originHost = null;
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      originHost = null;
    }
    const reqHost = String(req.headers.host || '').toLowerCase();
    if (!originHost || !reqHost || originHost !== reqHost) {
      sendJson(res, 403, { error: 'csrf_blocked' }, protocol, CONSOLE_HEADERS);
      return;
    }
  }

  const body = await readBody(req, MAX_BODY);
  if (body.tooLarge) {
    sendJson(res, 413, { error: 'payload_too_large' }, protocol);
    return;
  }

  const params = new URLSearchParams(body.raw.toString('utf8'));
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies.rewind_csrf || '';
  const formToken = params.get('_csrf') || '';
  if (!cookieToken || !formToken || !eq(formToken, cookieToken)) {
    sendJson(res, 403, { error: 'csrf_mismatch' }, protocol, CONSOLE_HEADERS);
    return;
  }

  const rest = pathname.replace(/^\/console/, '').replace(/^\/+|\/+$/g, '');
  const segments = rest ? rest.split('/') : [];

  try {
    if (segments[0] === 'actions' && segments[1] === 'run-scenario') {
      const id = (params.get('id') ?? '').trim();
      if (!id) {
        sendJson(
          res,
          400,
          { error: 'missing_scenario_id', message: 'Scenario id is required' },
          protocol,
          CONSOLE_HEADERS
        );
        return;
      }
      const result = await findTool('run_scenario').handler(db, { id }, config);
      const notice = result?.structuredContent?.summary || result?.content?.[0]?.text || `Scenario ${id} ran.`;
      redirectConsole(res, consoleNoticeLocation('/console', notice), protocol);
      return;
    }

    if (segments[0] === 'actions' && segments[1] === 'reset') {
      const result = await findTool('reset_demo_data').handler(db, {}, config);
      const notice = result?.content?.[0]?.text || 'Demo world reset.';
      redirectConsole(res, consoleNoticeLocation('/console', notice), protocol);
      return;
    }

    if (segments[0] === 'actions' && segments[1] === 'agent-action') {
      const rawVal = params.get('value');
      const numVal = rawVal !== null && rawVal.trim() !== '' ? Number(rawVal) : NaN;
      const value = Number.isFinite(numVal) ? numVal : rawVal;
      const sourceDoc = params.get('source_doc') ? params.get('source_doc').trim() : undefined;
      const actionClass = params.get('action_class') ? params.get('action_class').trim() : undefined;
      const result = await findTool('agent_action').handler(
        db,
        {
          agent_id: params.get('agent_id') || 'BillingBot',
          tool: params.get('tool') || params.get('action') || 'agent_action',
          entity_type: params.get('entity_type') || undefined,
          entity_id: params.get('entity_id') || params.get('entity') || '',
          field: params.get('field') || '',
          value,
          source_doc: sourceDoc,
          action_class: actionClass,
        },
        config
      );
      const notice = result?.structuredContent?.summary || result?.content?.[0]?.text || 'Agent action processed.';
      redirectConsole(res, consoleNoticeLocation('/console', notice), protocol);
      return;
    }

    if (segments[0] === 'actions' && segments[1] === 'quarantine') {
      const result = await findTool('quarantine_agent').handler(
        db,
        {
          agent_id: params.get('agent_id') || '',
          reason: params.get('reason') || 'Quarantined via console',
        },
        config,
        DEMO_OPERATOR_PRINCIPAL
      );
      const notice = result?.structuredContent?.summary || result?.content?.[0]?.text || 'Agent quarantined.';
      redirectConsole(res, consoleNoticeLocation('/console', notice), protocol);
      return;
    }

    if (segments[0] === 'actions' && segments[1] === 'release') {
      const result = await findTool('release_agent').handler(
        db,
        {
          agent_id: params.get('agent_id') || '',
          reason: params.get('reason') || 'Released via console',
        },
        config,
        DEMO_OPERATOR_PRINCIPAL
      );
      const notice = result?.structuredContent?.summary || result?.content?.[0]?.text || 'Agent released.';
      redirectConsole(res, consoleNoticeLocation('/console', notice), protocol);
      return;
    }

    if (segments[0] === 'actions' && segments[1] === 'reconcile') {
      const result = await findTool('reconcile_world').handler(
        db,
        {},
        config,
        DEMO_OPERATOR_PRINCIPAL
      );
      const notice = result?.structuredContent?.summary || result?.content?.[0]?.text || 'World reconciled.';
      redirectConsole(res, consoleNoticeLocation('/console', notice), protocol);
      return;
    }

    if (segments[0] === 'actions' && segments[1] === 'block-class') {
      const result = await findTool('block_action_class').handler(
        db,
        {
          action_class: params.get('action_class') || '',
          entity: params.get('entity') || undefined,
          field: params.get('field') || undefined,
          mode: params.get('mode') || 'stop-new',
          reason: params.get('reason') || 'Blocked via console',
          owner: 'demo-operator',
        },
        config,
        DEMO_OPERATOR_PRINCIPAL
      );
      const notice = result?.structuredContent?.summary || result?.content?.[0]?.text || 'Action class blocked.';
      redirectConsole(res, consoleNoticeLocation('/console', notice), protocol);
      return;
    }

    if (segments[0] === 'incidents' && segments[1] && segments[2]) {
      const incidentId = decodeURIComponent(segments[1]);
      const action = segments[2];
      const back = '/console/incidents/' + encodeURIComponent(incidentId);
      let notice = '';

      if (action === 'investigate') {
        const result = await findTool('investigate_incident').handler(
          db,
          { incident_id: incidentId },
          config
        );
        notice = result?.structuredContent?.summary || result?.content?.[0]?.text || 'Investigated.';
      } else if (action === 'propose') {
        const result = await findTool('propose_plan').handler(
          db,
          { incident_id: incidentId, proposer: 'demo-operator' },
          config,
          DEMO_OPERATOR_PRINCIPAL
        );
        notice = result?.structuredContent?.summary || result?.content?.[0]?.text || 'Plan proposed.';
      } else if (action === 'approve') {
        const row = db
          .prepare(
            "SELECT plan_id, plan_hash FROM repair_plans WHERE incident_id = ? AND status = 'proposed' ORDER BY created_at DESC, rowid DESC LIMIT 1"
          )
          .get(incidentId);
        if (!row) {
          notice = `No proposed plan found for ${incidentId}.`;
        } else {
          const result = await findTool('approve_plan').handler(
            db,
            {
              plan_id: row.plan_id,
              plan_hash: row.plan_hash,
              approver: 'demo-approver',
              reason: 'Approved via console',
            },
            config,
            DEMO_APPROVER_PRINCIPAL
          );
          notice = result?.content?.[0]?.text || `Approved ${row.plan_id}.`;
        }
      } else if (action === 'execute') {
        const row = db
          .prepare(
            "SELECT plan_id, plan_hash FROM repair_plans WHERE incident_id = ? AND status = 'approved' ORDER BY created_at DESC, rowid DESC LIMIT 1"
          )
          .get(incidentId);
        if (!row) {
          notice = `No approved plan found for ${incidentId}.`;
        } else {
          const result = await findTool('execute_plan').handler(
            db,
            {
              plan_id: row.plan_id,
              plan_hash: row.plan_hash,
              executor: 'demo-operator',
              idempotency_key: `console-${row.plan_id}-${Date.now()}`,
            },
            config,
            DEMO_OPERATOR_PRINCIPAL
          );
          notice = result?.structuredContent?.summary || result?.content?.[0]?.text || `Executed ${row.plan_id}.`;
        }
      } else if (action === 'resolve-effect') {
        const effectId = (params.get('effect_id') || '').trim();
        if (!effectId) {
          notice = 'Effect id is required.';
        } else {
          const result = await findTool('mark_effect_resolved').handler(
            db,
            {
              effect_id: effectId,
              resolved_by: 'demo-operator',
              evidence_ref: (params.get('evidence_ref') || 'console-manual-review').trim(),
            },
            config,
            DEMO_OPERATOR_PRINCIPAL
          );
          notice = result?.structuredContent?.summary || result?.content?.[0]?.text || `Effect ${effectId} resolved.`;
        }
      } else {
        sendJson(res, 404, { error: 'not_found' }, protocol);
        return;
      }

      redirectConsole(res, consoleNoticeLocation(back, notice), protocol);
      return;
    }

    sendJson(res, 404, { error: 'not_found' }, protocol);
  } catch (err) {
    log('error', 'console.post.error', { message: err.message });
    sendJson(res, 500, { error: 'console_action_failed', message: 'console action failed' }, protocol);
  }
}

function forwardHeaders(req, method) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (HOP_HEADERS.has(key.toLowerCase()) || value === undefined) continue;
    headers[key] = Array.isArray(value) ? value.join(', ') : value;
  }

  // The SDK requires both media types; the response is converted back to JSON
  // below when the legacy leg answers SSE.
  headers.accept = 'application/json, text/event-stream';

  // A modern 2026-07-28 request without this header is answered -32020.
  if (typeof method === 'string' && headers['mcp-method'] === undefined) {
    headers['mcp-method'] = method;
  }

  return headers;
}

function lastDataFrame(text) {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].startsWith('data:')) {
      return lines[i].slice('data:'.length).replace(/^ /, '');
    }
  }
  return '';
}

function allDataFrames(text) {
  const frames = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('data:')) {
      const data = line.slice('data:'.length).replace(/^ /, '');
      if (data) frames.push(data);
    }
  }
  return frames;
}

function normalizeProtocolVersion(bodyStr, protocol) {
  try {
    const parsed = JSON.parse(bodyStr);
    const walk = (node) => {
      if (node && typeof node === 'object' && !Array.isArray(node)) {
        if (typeof node.protocolVersion === 'string') {
          node.protocolVersion = protocol;
        }
        for (const key of Object.keys(node)) {
          walk(node[key]);
        }
      } else if (Array.isArray(node)) {
        for (const item of node) walk(item);
      }
    };
    walk(parsed);
    return JSON.stringify(parsed);
  } catch {
    return bodyStr;
  }
}

async function pipeResponse(res, response, protocol, extra = {}, { batch = false } = {}) {
  const contentType = response.headers.get('content-type') || '';

  if (contentType.includes('text/event-stream')) {
    const text = await response.text();
    let payload;
    if (batch) {
      const frames = allDataFrames(text)
        .map((frame) => {
          try {
            return JSON.parse(frame);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      payload = JSON.stringify(
        frames.length === 1 && Array.isArray(frames[0]) ? frames[0] : frames
      );
    } else {
      // Unwrap the SSE envelope, not the JSON-RPC payload.
      payload = lastDataFrame(text);
    }
    res.writeHead(response.status, {
      'content-type': 'application/json',
      'connection': 'close',
      'MCP-Protocol-Version': protocol,
      ...extra,
    });
    res.end(payload);
    return;
  }

  const headers = {};
  for (const [key, value] of response.headers) {
    if (key.toLowerCase() !== 'mcp-protocol-version') headers[key] = value;
  }
  headers['connection'] = 'close';
  headers['MCP-Protocol-Version'] = protocol;
  Object.assign(headers, extra);

  if (response.body) {
    const chunks = [];
    for await (const chunk of Readable.fromWeb(response.body)) {
      chunks.push(chunk);
    }
    let bodyStr = Buffer.concat(chunks).toString('utf8');
    // Normalize protocolVersion in JSON-RPC response bodies so the header and
    // body always agree (M-1).
    if (contentType.includes('application/json')) {
      bodyStr = normalizeProtocolVersion(bodyStr, protocol);
    }
    res.writeHead(response.status, headers);
    res.end(bodyStr);
  } else {
    res.end();
  }
}

// ---------------------------------------------------------------------------
// Authorization (D5, SEC-04)
//
// Every write-tool element is authorised against a tool x role deny-by-default
// matrix; the first failure denies the whole request before it reaches the
// handler. Reads stay open. Denials are typed (missing_principal,
// unknown_principal, no_permission) and all answer HTTP 401 / -32001 so the
// five legacy write tools keep their existing behaviour.
// ---------------------------------------------------------------------------

// tool -> set of roles allowed to call it. Empty set = deny all (default).
const TOOL_ROLES = new Map([
  ['list_agents', new Set(['observer', 'operator', 'approver', 'admin'])],
  ['get_system_health', new Set(['observer', 'operator', 'approver', 'admin'])],
  ['get_alerts', new Set(['observer', 'operator', 'approver', 'admin'])],
  ['get_action_log', new Set(['observer', 'operator', 'approver', 'admin'])],
  ['run_scenario', new Set(['admin'])],
  ['quarantine_agent', new Set(['admin', 'operator'])],
  ['release_agent', new Set(['admin', 'operator'])],
  ['rollback_agent', new Set(['operator', 'admin'])],
  ['reset_demo_data', new Set(['admin'])],
  ['propose_plan', new Set(['operator', 'admin', 'approver'])],
  ['revise_plan', new Set(['operator', 'admin', 'approver'])],
  ['approve_plan', new Set(['approver', 'admin'])],
  ['reject_plan', new Set(['approver', 'admin'])],
  ['execute_plan', new Set(['operator', 'admin'])],
  ['mark_effect_resolved', new Set(['operator', 'admin'])],
  ['escalate_incident', new Set(['operator', 'admin'])],
  ['block_action_class', new Set(['operator', 'admin'])],
  ['simulate_plan', new Set(['operator', 'approver', 'admin'])],
  ['reconcile_world', new Set(['operator', 'approver', 'admin'])],
  ['agent_action', new Set(['operator', 'admin'])],
]);

// Built-in demo principals for MCP_AUTH_MODE=open (SEED Hackathon Rules 1-6).
// Unauthenticated write calls map to these distinct principals.
const DEMO_OPERATOR_PRINCIPAL = Object.freeze({
  id: 'demo-operator',
  name: 'Demo Operator',
  role: 'operator',
  active: true,
  created_at: '2026-11-28T00:00:00.000Z',
  last_used_at: null,
});
const DEMO_APPROVER_PRINCIPAL = Object.freeze({
  id: 'demo-approver',
  name: 'Demo Approver',
  role: 'approver',
  active: true,
  created_at: '2026-11-28T00:00:00.000Z',
  last_used_at: null,
});

// Tools that map to demo-operator in open mode.
const DEMO_OPERATOR_TOOLS = new Set([
  'propose_plan',
  'revise_plan',
  'execute_plan',
  'mark_effect_resolved',
  'escalate_incident',
  'block_action_class',
  'quarantine_agent',
  'release_agent',
  'rollback_agent',
  'run_scenario',
  'reset_demo_data',
  'simulate_plan',
  'reconcile_world',
  'agent_action',
]);

// Tools that map to demo-approver in open mode.
const DEMO_APPROVER_TOOLS = new Set([
  'approve_plan',
  'reject_plan',
]);

function allowedRoles(tool) {
  const roles = TOOL_ROLES.get(tool);
  return roles ? roles : new Set();
}

function demoPrincipalForTool(toolName) {
  if (DEMO_OPERATOR_TOOLS.has(toolName)) return DEMO_OPERATOR_PRINCIPAL;
  if (DEMO_APPROVER_TOOLS.has(toolName)) return DEMO_APPROVER_PRINCIPAL;
  return undefined;
}

// `messages` is every JSON-RPC element in the request: one object, or every
// element of a batch array. A batch cannot smuggle a write past the check, so
// each write-tool element is authorised in turn and the first failure denies
// the whole request before it reaches the handler.
function authorize(req, pathSecret, config, db, messages) {
  // MCP_AUTH_MODE=open: zero auth on ALL tools (demo). Map unauthenticated
  // write calls to built-in demo-operator / demo-approver principals.
  if (config.authMode === 'open') {
    for (const message of messages) {
      if (!message || typeof message !== 'object' || Array.isArray(message)) {
        continue;
      }
      if (message.method !== 'tools/call') continue;

      const toolName = message.params?.name;
      if (!WRITE_TOOLS.has(toolName) && toolName !== 'simulate_plan') continue;

      const principal = demoPrincipalForTool(toolName);
      if (principal) {
        // Attach open_hackathon_mode warning for downstream recording.
        return { ok: true, principal, openHackathonMode: true };
      }
    }
    return { ok: true };
  }

  // bearer mode (prod/lab): full RBAC with 401/403.
  if (config.writes !== 'bearer') return { ok: true };

  const header = req.headers.authorization;
  const hasHeader = typeof header === 'string' && header.length > 0;
  const bearer =
    hasHeader && header.startsWith('Bearer ')
      ? header.slice('Bearer '.length)
      : undefined;
  const hasPath = typeof pathSecret === 'string' && pathSecret.length > 0 && pathTokenAllowed();

  const token = bearer !== undefined ? bearer : hasPath ? pathSecret : undefined;
  const tokenPresented = token !== undefined;
  const principal = token ? authenticatePrincipal(db, token, config) : undefined;

  for (const message of messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      continue;
    }
    if (message.method !== 'tools/call') continue;

    const toolName = message.params?.name;
    if (!WRITE_TOOLS.has(toolName)) continue;

    if (!tokenPresented) {
      return { ok: false, tool: toolName, reason: 'missing_principal' };
    }
    if (!principal) {
      return { ok: false, tool: toolName, reason: 'unknown_principal' };
    }
    if (!allowedRoles(toolName).has(principal.role)) {
      return { ok: false, tool: toolName, reason: 'no_permission', principal };
    }
  }

  return { ok: true, principal };
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

async function handle(req, res, { config, handler, db, onShutdown }) {
  const protocol = protocolFor(req);

  let url;
  try {
    url = new URL(req.url ?? '/', 'http://127.0.0.1');
  } catch {
    sendJson(res, 400, { error: 'not_found' }, protocol);
    return;
  }

  const pathname = url.pathname.replace(/\/{2,}/g, '/');

  // DNS-rebinding guard (W1.1): reject a disallowed Host or Origin before any
  // routing. A missing Host is 403, not a pass; a missing Origin is allowed
  // because non-browser clients do not send one.
  //
  // The platform health probe is exempt (W1.1b): Fly sends the machine's
  // private IP as Host, which is not in the allowlist. `GET /health` is public,
  // read-only and token-free, so it alone skips both validations; every other
  // path still runs them.
  const isPlatformHealth =
    (req.method === 'GET' || req.method === 'HEAD') && pathname === '/health';
  if (!isPlatformHealth) {
    const headers = new Headers(req.headers);
    const originCheck = ALLOWED_ORIGINS.includes('*')
      ? null
      : originValidationResponse({ headers }, ALLOWED_ORIGINS);
    const rejected =
      hostHeaderValidationResponse({ headers }, ALLOWED_HOSTS) ||
      originCheck;
    if (rejected) {
      req.resume();
      await pipeResponse(res, rejected, protocol);
      return;
    }
  }

  // Dev-only graceful shutdown (D-013): Windows cannot deliver a catchable
  // SIGTERM, so the test and the operator use this route instead. It is
  // impossible in production, where SIGTERM remains the only path.
  if (req.method === 'POST' && pathname === '/__shutdown') {
    if (config.env === 'production' || typeof onShutdown !== 'function') {
      sendJson(res, 404, { error: 'not_found' }, protocol);
      return;
    }
    const header = req.headers.authorization;
    const bearer =
      typeof header === 'string' && header.startsWith('Bearer ')
        ? header.slice('Bearer '.length)
        : '';
    if (!eq(bearer, config.adminToken)) {
      sendJson(
        res,
        401,
        { error: 'unauthorized' },
        protocol,
        { 'WWW-Authenticate': 'Bearer' }
      );
      return;
    }
    // Let the 202 finish flushing before the server starts closing.
    res.once('finish', () => onShutdown());
    sendJson(res, 202, { status: 'shutting_down' }, protocol);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/favicon.ico') {
    sendEmpty(res, 204, protocol);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/health') {
    const healthHeaders = {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    };
    try {
      const deep = url.searchParams.get('deep') === '1';
      const body = systemHealth(db, config, { deep });
      const deepUnhealthy =
        deep &&
        (!body.ok ||
          !body.ledger?.intact ||
          !body.control?.intact ||
          (body.rules?.failing ?? 0) > 0 ||
          (body.alerts?.open ?? 0) > 0);
      const status = deepUnhealthy ? 503 : 200;
      if (req.method === 'HEAD') {
        sendEmpty(res, status, protocol, {
          'content-type': 'application/json',
          ...healthHeaders,
        });
      } else {
        sendJson(res, status, body, protocol, healthHeaders);
      }
    } catch (err) {
      log('error', 'health.error', { message: err.message });
      if (req.method === 'HEAD') {
        sendEmpty(res, 503, protocol, {
          'content-type': 'application/json',
          ...healthHeaders,
        });
      } else {
        sendJson(res, 503, { status: 'error', error: 'db_unreachable' }, protocol, healthHeaders);
      }
    }
    return;
  }

  // Landing page (W1.3): exact path only, so it never shadows /mcp.
  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/') {
    try {
      const html = renderLanding(db, config);
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        ...CONSOLE_HEADERS,
        'MCP-Protocol-Version': protocol,
      });
      res.end(req.method === 'HEAD' ? undefined : html);
    } catch (err) {
      log('error', 'landing.error', { message: err.message });
      if (req.method === 'HEAD') {
        sendEmpty(res, 503, protocol, { 'content-type': 'application/json' });
      } else {
        sendJson(res, 503, { status: 'error', error: 'db_unreachable' }, protocol);
      }
    }
    return;
  }

  // Proof exhibit (W1.4): exact path only, so it never shadows /mcp.
  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/proof') {
    try {
      const html = renderProof(db, config);
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        ...CONSOLE_HEADERS,
        'MCP-Protocol-Version': protocol,
      });
      res.end(req.method === 'HEAD' ? undefined : html);
    } catch (err) {
      log('error', 'proof.error', { message: err.message });
      if (req.method === 'HEAD') {
        sendEmpty(res, 503, protocol, { 'content-type': 'application/json' });
      } else {
        sendJson(res, 503, { status: 'error', error: 'db_unreachable' }, protocol);
      }
    }
    return;
  }

  // P5-11: Integrity checkpoints (HMAC-signed ledger/control heads).
  if (req.method === 'GET' && pathname === '/proof/checkpoints') {
    try {
      const key = process.env.CHECKPOINT_KEY || config.checkpointKey;
      if (!key) {
        res.writeHead(200, {
          'content-type': 'application/json',
          ...CONSOLE_HEADERS,
          'MCP-Protocol-Version': protocol,
        });
        res.end(
          JSON.stringify({
            status: 'ok',
            configured: false,
            reason: 'CHECKPOINT_KEY not set',
            checkpoints: [],
          })
        );
        return;
      }
      const { generateCheckpoints } = await import('../scripts/integrity-checkpoints.mjs');
      const result = await generateCheckpoints(config.dbPath, key);
      res.writeHead(200, {
        'content-type': 'application/json',
        ...CONSOLE_HEADERS,
        'MCP-Protocol-Version': protocol,
      });
      res.end(JSON.stringify(result));
    } catch (err) {
      log('error', 'proof.checkpoints.error', { message: err.message });
      res.writeHead(503, { 'content-type': 'application/json', ...CONSOLE_HEADERS });
      res.end(JSON.stringify({ status: 'error', error: err.message }));
    }
    return;
  }

  // Read-only JSON API (DSH-01): same read model as the console pages, same
  // auth as MCP (open in the demo profile, bearer tokens in prod/lab).
  if (req.method === 'GET' && (pathname === '/api' || pathname.startsWith('/api/'))) {
    try {
      const query = Object.fromEntries(url.searchParams);
      const page = renderApi(pathname, db, config, query, req.headers.authorization);
      res.writeHead(page.status, {
        'content-type': page.contentType,
        ...CONSOLE_HEADERS,
        'MCP-Protocol-Version': protocol,
      });
      res.end(page.body);
    } catch (err) {
      log('error', 'api.error', { message: err.message });
      sendJson(res, 500, { status: 'error', error: 'internal_error' }, protocol);
    }
    return;
  }

  // Interactive zero-JS console actions (MCP_AUTH_MODE=open only).
  if (
    req.method === 'POST' &&
    (pathname === '/console' || pathname.startsWith('/console/'))
  ) {
    await handleConsolePost(req, res, pathname, db, config, protocol);
    return;
  }

  // Live E-Commerce Demo Storefront & Incident Ticket (/demo).
  if (pathname === '/demo' || pathname.startsWith('/demo/')) {
    await handleDemoRequest(req, res, pathname, db, config, protocol);
    return;
  }

  // Operator console (DSH-01..05): read-only, no-build HTML. Exact prefix only,
  // so it never shadows /mcp. JSON exports are served from the same renderer.
  if (
    (req.method === 'GET' || req.method === 'HEAD') &&
    (pathname === '/console' || pathname.startsWith('/console/'))
  ) {
    try {
      const query = Object.fromEntries(url.searchParams);
      const cookies = parseCookies(req.headers.cookie);
      const existingCsrf = cookies.rewind_csrf;
      const csrfToken =
        typeof existingCsrf === 'string' && /^[0-9a-f]{32,128}$/i.test(existingCsrf)
          ? existingCsrf
          : randomBytes(32).toString('hex');
      const page = renderConsole(pathname, db, config, query, { csrfToken });
      res.writeHead(page.status, {
        'content-type': page.contentType,
        ...CONSOLE_HEADERS,
        'Set-Cookie': `rewind_csrf=${csrfToken}; Path=/console; HttpOnly; SameSite=Lax`,
        'MCP-Protocol-Version': protocol,
      });
      res.end(req.method === 'HEAD' ? undefined : page.body);
    } catch (err) {
      log('error', 'console.error', { message: err.message });
      if (req.method === 'HEAD') {
        sendEmpty(res, 503, protocol, { 'content-type': 'application/json' });
      } else {
        sendJson(res, 503, { status: 'error', error: 'console_unavailable' }, protocol);
      }
    }
    return;
  }

  const isMcp =
    pathname === MCP_PREFIX || pathname.startsWith(`${MCP_PREFIX}/`);
  if (!isMcp) {
    sendJson(res, 404, { error: 'not_found' }, protocol);
    return;
  }

  const secret = pathname.startsWith(`${MCP_PREFIX}/`)
    ? pathname.slice(`${MCP_PREFIX}/`.length)
    : '';

  const corsHeaders = corsHeadersFor(req);

  if (req.method === 'OPTIONS') {
    sendEmpty(res, 204, protocol, {
      Allow: 'POST, OPTIONS',
      ...corsHeaders,
    });
    return;
  }

  if (req.method !== 'POST') {
    sendJson(
      res,
      405,
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Method Not Allowed' } },
      protocol,
      { Allow: 'POST, OPTIONS', ...corsHeaders }
    );
    return;
  }

  const acceptHeader = req.headers.accept;
  if (typeof acceptHeader === 'string' && acceptHeader.trim().length > 0) {
    const lowerAccept = acceptHeader.toLowerCase();
    if (
      !lowerAccept.includes('application/json') &&
      !lowerAccept.includes('text/event-stream') &&
      !lowerAccept.includes('*/*')
    ) {
      sendJson(
        res,
        406,
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'not acceptable' },
        },
        protocol,
        corsHeaders
      );
      return;
    }
  }

  if (!isJsonContentType(req.headers['content-type'])) {
    sendJson(
      res,
      415,
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'unsupported media type' },
      },
      protocol,
      corsHeaders
    );
    return;
  }

  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BODY) {
    req.resume();
    sendJson(
      res,
      413,
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'request too large' },
      },
      protocol,
      corsHeaders
    );
    return;
  }

  const body = await readBody(req, MAX_BODY);
  if (body.tooLarge) {
    sendJson(
      res,
      413,
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'request too large' },
      },
      protocol,
      corsHeaders
    );
    return;
  }

  const raw = body.raw;

  let message;
  try {
    message = JSON.parse(raw.toString('utf8'));
  } catch {
    sendJson(
      res,
      400,
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } },
      protocol,
      corsHeaders
    );
    return;
  }

  if (!message || typeof message !== 'object') {
    sendJson(
      res,
      400,
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request' } },
      protocol,
      corsHeaders
    );
    return;
  }

  const batch = Array.isArray(message);
  if (batch && (message.length === 0 || message.some((item) => !item || typeof item !== 'object' || Array.isArray(item)))) {
    sendJson(
      res,
      400,
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid batch request' } },
      protocol,
      corsHeaders
    );
    return;
  }

  const itemsToValidate = batch ? message : [message];
  for (const item of itemsToValidate) {
    const hasId = Object.prototype.hasOwnProperty.call(item, 'id');
    const rawId = hasId ? item.id : null;
    if (
      hasId &&
      rawId !== null &&
      typeof rawId !== 'string' &&
      (typeof rawId !== 'number' || !Number.isFinite(rawId))
    ) {
      sendJson(
        res,
        400,
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request id' } },
        protocol,
        corsHeaders
      );
      return;
    }
  }

  const single = batch ? message[0] : message;
  const id =
    single && typeof single === 'object' &&
    Object.prototype.hasOwnProperty.call(single, 'id')
      ? single.id
      : null;
  const method =
    single && typeof single === 'object' ? single.method : undefined;
  const toolName = method === 'tools/call' ? single?.params?.name : undefined;

  // Request correlation (P2-07): a validated X-Request-Id or a generated one.
  const xRequestId = req.headers['x-request-id'];
  const requestId =
    typeof xRequestId === 'string' && REQUEST_ID_RE.test(xRequestId)
      ? xRequestId
      : randomBytes(16).toString('hex');

  // Rate limit (SEC-09): per principal (bearer token) with client-IP fallback.
  // Rejected before authorisation so a flooded caller never reaches auth or a
  // handler. `id` is null for a batch request; the error is still well formed.
  const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
  const header = req.headers.authorization;
  const bearer =
    typeof header === 'string' && header.startsWith('Bearer ')
      ? header.slice('Bearer '.length)
      : undefined;
  const rateKey = bearer ? `t:${bearer}` : `ip:${ip}`;
  if (!rateBucketFor(rateKey, config).consume()) {
    log('warn', 'mcp.rate_limited', {
      key: bearer ? 't:[redacted]' : rateKey,
    });
    sendJson(
      res,
      429,
      { jsonrpc: '2.0', id, error: { code: -32002, message: 'rate_limited' } },
      protocol,
      corsHeaders
    );
    return;
  }

  // A batch must authorise every write-tool element, not just a top-level
  // method that an array does not have.
  const auth = authorize(req, secret, config, db, batch ? message : [message]);
  if (!auth.ok) {
    log('warn', 'mcp.denied', { tool: auth.tool, reason: auth.reason });
    sendJson(
      res,
      401,
      { jsonrpc: '2.0', id, error: { code: -32001, message: 'unauthorized' } },
      protocol,
      { 'WWW-Authenticate': 'Bearer', ...corsHeaders }
    );
    return;
  }
  const principal = auth.principal;

  const started = Date.now();
  const logPath = secret ? '/mcp/[redacted]' : pathname;
  const items = batch ? message : [message];
  const toolCalls = items.filter(
    (m) => m && typeof m === 'object' && !Array.isArray(m) && m.method === 'tools/call' && m.params?.name !== undefined
  );
  const writeToolCalls = toolCalls.filter(
    (m) => WRITE_TOOLS.has(m.params.name) || m.params.name === 'simulate_plan'
  );
  const isToolsCall = toolCalls.length > 0;
  const isToolCall = writeToolCalls.length > 0;
  const firstSeq = isToolCall ? headSeq(db) : null;

  const hasPath = typeof secret === 'string' && secret.length > 0 && pathTokenAllowed();
  const simToken =
    bearer !== undefined
      ? bearer
      : hasPath
      ? secret
      : config.authMode === 'open'
      ? FIXTURE_TOKENS['AG-SEED']
      : undefined;

  try {
    // Bind the resolved principal and actor token (bearer, capability URL
    // pathSecret, or open-mode demo token) into the request-scoped contexts so
    // handlers can derive identity from the verified principal and simulate_plan
    // runs the preview as the caller.
    const response = await principalContext.run(principal, () =>
      simulationContext.run(simToken, () =>
        handler.fetch(
          new Request(`http://127.0.0.1${pathname}`, {
            method: 'POST',
            headers: forwardHeaders(req, method),
            body: raw,
          })
        )
      )
    );

    log('info', 'mcp.call', {
      method: batch ? 'batch' : method,
      tool: batch ? toolCalls.map((m) => m.params.name).join(',') || undefined : toolName,
      ms: Date.now() - started,
      ok: response.ok,
      path: logPath,
      request_id: requestId,
    });

    if (isToolCall) {
      const lastSeq = headSeq(db);
      const ts = new Date().toISOString();
      const insertReqLog = db.prepare(
        `INSERT OR IGNORE INTO request_log (request_id, principal_id, tool, first_seq, last_seq, ts)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (let i = 0; i < writeToolCalls.length; i += 1) {
        const entryId = i === 0 ? requestId : `${requestId}:${i}`;
        insertReqLog.run(
          entryId,
          principal ? principal.id : null,
          writeToolCalls[i].params.name,
          firstSeq,
          lastSeq,
          ts
        );
      }
    }
    const contentType = response.headers.get('content-type') || '';
    const jsonResult = (body) => {
      try {
        return JSON.parse(body);
      } catch {
        return null;
      }
    };
    const attachMeta = (item) => {
      if (item && item.result && !item.error) {
        item.result._meta = { request_id: requestId };
        // Open hackathon mode warning (SEED Rules 1-6): record that this
        // response was generated without caller authentication.
        if (auth.openHackathonMode) {
          item.result.warnings = ['open_hackathon_mode'];
        }
      }
    };
    const emit = (parsed) => {
      if (Array.isArray(parsed)) {
        for (const item of parsed) attachMeta(item);
      } else {
        attachMeta(parsed);
      }
      res.writeHead(response.status, {
        'content-type': 'application/json',
        'connection': 'close',
        'MCP-Protocol-Version': protocol,
        'X-Request-Id': requestId,
        ...corsHeaders,
      });
      res.end(JSON.stringify(parsed));
    };
    if (isToolsCall && contentType.includes('application/json')) {
      // Additive _meta.request_id on tools/call results; echo the request id
      // as a response header for correlation (P2-07).
      const text = await response.text();
      emit(jsonResult(text));
      return;
    }
    if (isToolsCall && contentType.includes('event-stream')) {
      // The SDK legacy leg answers SSE; unwrap the data frame(s), inject _meta,
      // and respond as plain JSON.
      const text = await response.text();
      if (batch) {
        const frames = allDataFrames(text).map(jsonResult).filter(Boolean);
        emit(frames.length === 1 && !Array.isArray(frames[0]) ? frames : frames);
      } else {
        const frame = lastDataFrame(text);
        emit(jsonResult(frame));
      }
      return;
    }

    await pipeResponse(res, response, protocol, { 'X-Request-Id': requestId, ...corsHeaders }, { batch });
  } catch (err) {
    log('error', 'mcp.error', { message: err.message, stack: err.stack });
    if (!res.headersSent) {
      // Zod/schema validation errors are invalid params (-32602), not internal
      // server errors (-32603).
      const code = err.message?.includes?.('Invalid input') || err.code === 'INVALID_INPUT'
        ? -32602
        : -32603;
      sendJson(
        res,
        500,
        {
          jsonrpc: '2.0',
          id,
          error: { code, message: code === -32602 ? 'invalid params' : 'internal error' },
        },
        protocol,
        corsHeaders
      );
    } else {
      res.end();
    }
  }
}

export function createApp({ db, config, onShutdown }) {
  const handler = createMcpHandler(() => buildServer(db, config));

  const server = http.createServer((req, res) => {
    handle(req, res, { config, handler, db, onShutdown }).catch((err) => {
      log('error', 'mcp.error', { message: err.message });
      if (!res.headersSent) {
        const code = err.message?.includes?.('Invalid input') || err.code === 'INVALID_INPUT'
          ? -32602
          : -32603;
        sendJson(
          res,
          500,
          {
            jsonrpc: '2.0',
            id: null,
            error: { code, message: code === -32602 ? 'invalid params' : 'internal error' },
          },
          protocolFor(req)
        );
      } else {
        res.end();
      }
    });
  });

  server.on('error', (err) => {
    log('error', 'mcp.server_error', { message: err.message });
  });

  return {
    server,
    handler,
    async close() {
      server.closeAllConnections?.();
      if (server.listening) {
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            server.closeAllConnections?.();
            server.close(resolve);
          }, 2000);
          server.close(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Entrypoint (s11 spawns this file)
// ---------------------------------------------------------------------------

const isMain =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  // Not awaited: server.js imports this module, so letting mcp.js finish
  // evaluating first breaks the ESM cycle without a top-level-await deadlock.
  import('./server.js')
    .then(({ run }) => run())
    .catch((err) => {
      process.stderr.write(`mcp: ${err.message}\n`);
      process.exit(1);
    });
}
