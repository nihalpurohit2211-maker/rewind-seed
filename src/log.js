import { bump } from './counters.js';

const ORDER = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /token|secret|authorization|bearer/i;
const std = (line) => process.stdout.write(line + '\n');
let sink = std;
export const setSink = (fn) => { sink = fn ?? std; };
export function log(level, event, fields = {}) {
  // Counters are process-wide and must not depend on whether the line is
  // emitted, so bump before the level filter.
  bump(event);
  const def = process.env.NODE_TEST_CONTEXT ? 'error' : 'info';
  if (ORDER[level] < (ORDER[process.env.LOG_LEVEL ?? def] ?? 20)) return;
  const clean = {};
  for (const [k, v] of Object.entries(fields)) clean[k] = SECRET_KEY.test(k) ? '[redacted]' : v;
  sink(JSON.stringify({ ts: new Date().toISOString(), level, event, ...clean }));
}
