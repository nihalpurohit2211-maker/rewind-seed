// ---------------------------------------------------------------------------
// Process-wide counters (R3)
//
// The health surface reports three counts that are cheap to keep and expensive
// to reconstruct from the ledger:
//
//   writes_ok        write.ok log events
//   writes_rejected  write.rejected log events
//   mcp_denied       mcp.denied log events
//
// They live in memory and reset with the process. src/log.js bumps them before
// the level filter, so a suppressed log line still counts.
// ---------------------------------------------------------------------------

const state = {
  writes_ok: 0,
  writes_rejected: 0,
  mcp_denied: 0,
};

const EVENT_TO_COUNTER = Object.freeze({
  'write.ok': 'writes_ok',
  'write.rejected': 'writes_rejected',
  'mcp.denied': 'mcp_denied',
});

export function bump(event) {
  const key = EVENT_TO_COUNTER[event];
  if (key) state[key] += 1;
}

export function snapshot() {
  return { ...state };
}

export default state;
