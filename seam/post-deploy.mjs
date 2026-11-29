// ---------------------------------------------------------------------------
// Post-deploy proof (P4.3, R3)
//
// Runs against the real Fly URL over HTTPS, with no local dependencies:
//   1. `run_scenario f1` then `rollback_agent A-1` (bearer ADMIN_TOKEN);
//   2. read /health?deep=1 and record uptime_s, head_seq, head_hash, alerts.open;
//   3. run RESTART_CMD (e.g. `fly apps restart <app>`) with inherited stdio;
//   4. poll /health for up to 90 s until a new process answers;
//   5. assert the new uptime_s is lower, head_seq/head_hash are unchanged, the
//      deep chain walk is intact and no alert is open.
//
// Usage:
//   BASE_URL=https://<app>.fly.dev \
//   ADMIN_TOKEN=$(cat .secrets/admin_token) \
//   RESTART_CMD="fly apps restart <app>" \
//   node seam/post-deploy.mjs
//
// The admin token is only ever sent in the Authorization header; it is never
// printed, logged, or included in an error message.
// ---------------------------------------------------------------------------

import { execSync } from 'node:child_process';

const { BASE_URL, ADMIN_TOKEN, RESTART_CMD } = process.env;

function fail(message) {
  console.error(`post-deploy: ${message}`);
  process.exit(1);
}

if (!BASE_URL) fail('BASE_URL is not set');
if (!ADMIN_TOKEN) fail('ADMIN_TOKEN is not set');
if (!RESTART_CMD) fail('RESTART_CMD is not set');

let base;
try {
  base = new URL(BASE_URL);
} catch (err) {
  fail(`BASE_URL is not a valid URL (${err.message}): ${BASE_URL}`);
}
if (base.protocol !== 'https:') {
  fail(`BASE_URL must use https, got ${base.protocol}//${base.host}`);
}
const root = base.origin;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const healthPath = (deep) => `/health${deep ? '?deep=1' : ''}`;

// One JSON-RPC call. The server answers the legacy leg as SSE and the modern
// leg as JSON, so accept either and unwrap the last `data:` frame when needed.
async function rpc(method, params = {}) {
  const url = `${root}/mcp`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${ADMIN_TOKEN}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  } catch (err) {
    fail(`POST /mcp ${method} failed: ${err.message}`);
  }

  const text = await res.text();
  const type = res.headers.get('content-type') || '';
  let body = null;
  if (text.length > 0) {
    try {
      if (type.includes('event-stream')) {
        const frame = text
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .pop();
        body =
          frame === undefined
            ? null
            : JSON.parse(frame.slice('data:'.length).replace(/^ /, ''));
      } else {
        body = JSON.parse(text);
      }
    } catch (err) {
      fail(
        `POST /mcp ${method} returned an unparseable body (HTTP ${res.status}): ${err.message}`
      );
    }
  }

  if (res.status !== 200) {
    const detail = body?.error?.message ?? 'no error message';
    fail(`POST /mcp ${method} returned HTTP ${res.status}: ${detail}`);
  }
  if (body?.error) {
    fail(
      `POST /mcp ${method} returned JSON-RPC error ${body.error.code}: ${body.error.message}`
    );
  }
  if (!body?.result) fail(`POST /mcp ${method} returned no result`);
  return body.result;
}

async function callTool(name, args) {
  const result = await rpc('tools/call', { name, arguments: args });
  if (result.isError) {
    const detail = result.content?.[0]?.text ?? 'no error text';
    fail(`tools/call ${name} failed: ${detail}`);
  }
  return result.structuredContent;
}

async function health(deep) {
  const path = healthPath(deep);
  let res;
  try {
    res = await fetch(`${root}${path}`);
  } catch (err) {
    fail(`GET ${path} failed: ${err.message}`);
  }
  if (!res.ok) fail(`GET ${path} returned HTTP ${res.status}`);
  try {
    return await res.json();
  } catch (err) {
    fail(`GET ${path} returned invalid JSON: ${err.message}`);
  }
}

// 1. Build the demo world and repair A-1 so both alerts are closed.
await callTool('run_scenario', { id: 'f1' });
const repair = await callTool('rollback_agent', { alert_id: 'A-1' });
const receiptRows = repair?.receipt?.rows;
if (receiptRows !== 32) {
  fail(
    `rollback_agent A-1 minted ${receiptRows ?? 'no'} receipt rows, expected 32`
  );
}

// 2. Record the pre-restart durable state.
const before = await health(true);
if (!before.ledger) fail('GET /health?deep=1 returned no ledger object');
const headSeq = before.ledger.head_seq;
const headHash = before.ledger.head_hash;
const uptimeBefore = before.uptime_s;
if (before.ledger.intact !== true) {
  const bad = before.ledger.first_bad_seq;
  fail(
    `ledger not intact before restart${bad === undefined ? '' : ` (first_bad_seq=${bad})`}`
  );
}
if (before.alerts?.open !== 0) {
  fail(`alerts.open is ${before.alerts?.open ?? 'missing'} before restart, expected 0`);
}

// 3. Restart the platform. stdio is inherited so the operator sees progress.
try {
  execSync(RESTART_CMD, { stdio: 'inherit' });
} catch (err) {
  fail(
    `RESTART_CMD failed (exit ${err.status ?? 'unknown'}): ${RESTART_CMD}`
  );
}

// 4. Poll /health for a process whose uptime is lower than the old one.
const deadline = Date.now() + 90000;
let restarted = null;
let lastError = null;
while (Date.now() < deadline) {
  try {
    const res = await fetch(`${root}/health`);
    if (res.ok) {
      const body = await res.json();
      if (typeof body.uptime_s === 'number' && body.uptime_s < uptimeBefore) {
        restarted = body;
        break;
      }
    }
  } catch (err) {
    // Expected while the machine is coming back; keep the reason for the report.
    lastError = err;
  }
  await sleep(500);
}
if (!restarted) {
  fail(
    `new process did not report uptime_s < ${uptimeBefore} within 90s` +
      (lastError ? ` (last error: ${lastError.message})` : '')
  );
}

// 5. Assert the world survived: same head, intact chain, no open alerts.
const after = await health(true);
if (!after.ledger) fail('GET /health?deep=1 returned no ledger object after restart');
if (after.ledger.intact !== true) {
  const bad = after.ledger.first_bad_seq;
  fail(
    `ledger not intact after restart${bad === undefined ? '' : ` (first_bad_seq=${bad})`}`
  );
}
if (after.ledger.head_seq !== headSeq) {
  fail(`head_seq changed across restart: ${headSeq} -> ${after.ledger.head_seq}`);
}
if (after.ledger.head_hash !== headHash) {
  fail(`head_hash changed across restart: ${headHash} -> ${after.ledger.head_hash}`);
}
if (after.alerts?.open !== 0) {
  fail(`alerts.open is ${after.alerts?.open ?? 'missing'} after restart, expected 0`);
}
if (!(after.uptime_s < uptimeBefore)) {
  fail(`uptime_s did not drop across restart: ${uptimeBefore} -> ${after.uptime_s}`);
}

console.log(
  `post-deploy: ok head=${after.ledger.head_seq} intact=true restarted=true`
);
