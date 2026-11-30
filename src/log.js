import { bump } from './counters.js';

// Redaction targets (P2-08, SEC-07, D14).
const BEARER_VALUE = /^Bearer [A-Za-z0-9_.-]{8,}$/;
const MCP_PATH_SECRET = /\/mcp\/[A-Za-z0-9_-]{8,}/;

const ORDER = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /token|secret|authorization|bearer/i;
const std = (line) => process.stdout.write(line + '\n');
let sink = std;
export const setSink = (fn) => { sink = fn ?? std; };

// MCP_PATH_TOKEN is demo-only: the /mcp/<secret> capability URL is accepted
// outside production by default (header auth is preferred), and can be opted
// into on production demo instances via MCP_PATH_TOKEN=1.
export const MCP_PATH_TOKEN = process.env.MCP_PATH_TOKEN === '1';

/** Allow the /mcp/<secret> path-embedded secret outside production. */
export function pathTokenAllowed() {
  return process.env.REWIND_ENV !== 'production' || MCP_PATH_TOKEN;
}

/**
 * Redact credential-shaped string values so bearer tokens and path secrets
 * never reach the log output, whatever field name they arrive under.
 */
function redact(value) {
  if (typeof value === 'string') {
    if (BEARER_VALUE.test(value) || MCP_PATH_SECRET.test(value)) return '[redacted]';
    return value;
  }
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redact(v);
    return out;
  }
  return value;
}

export function log(level, event, fields = {}) {
  // Counters are process-wide and must not depend on whether the line is
  // emitted, so bump before the level filter.
  bump(event);
  const def = process.env.NODE_TEST_CONTEXT ? 'error' : 'info';
  if (ORDER[level] < (ORDER[process.env.LOG_LEVEL ?? def] ?? 20)) return;
  const clean = {};
  for (const [k, v] of Object.entries(fields)) {
    if (SECRET_KEY.test(k)) {
      clean[k] = '[redacted]';
    } else {
      clean[k] = redact(v);
    }
  }
  sink(JSON.stringify({ ts: new Date().toISOString(), level, event, ...clean }));
}
