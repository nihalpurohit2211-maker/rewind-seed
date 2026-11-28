# Rewind — handoff state

## Current position
- **ALL 11 STEPS DONE.** S1..S11 merged on `main`, each tagged gate-S1..gate-S11.
- Final commit: `41f473c S11: tools over MCP`. `npm test` = 49 pass.
- Nothing left to build tonight. See "Morning check" below.

## Branch / worktree state
- `main` @ `41f473c`. No open worktrees or `task/*` branches. Tags gate-S1..S11.
- `.overnight/STATE.md` has 11 step lines (S1..S11).

## Decisions / hard-won facts
- Orchestrator per step: worktree → worker exact `S<n>: <title>` → reviewer PASS →
  ff-merge → tag gate-S<n> → STATE line → remove worktree.
- `node_modules` was reused across worktrees via directory junction; `npm install` in
  main hit node-gyp, so the working install was copied from the S1 worktree.
- Gateway: token-only identity; `ledger.old` NULL on first write per (entity,field);
  `computeRowHash` is the single hash implementation (§9) reused by receipt.
- Alerts: only touched-field rules evaluated; one row per (rule,entity), reopened not duplicated.
- Repair: authoritative values from PO; writes 29-32; preserved15/recomputed3/lost0;
  payment PAY-1042 never rewritten. Receipt minted 1..32, incident.receipt R-1-32.
- Demo matches spec §10 byte-for-byte; `GOLDEN/demo.txt` frozen.
- MCP: loopback 127.0.0.1, MCP_PORT (default 8790), 9 tools, hand-rolled JSON-RPC.
- **Known spec tensions (non-gated, documented in STATE):**
  1. S1 table count excludes `sqlite_%` because ledger AUTOINCREMENT adds sqlite_sequence.
  2. `alerts` has no `closed_at` (gap #2) — close = status only.
  3. S6 0.8 "batch" is defined as same-entity same-`at` because `ledger.seq` is a unique PK.
  4. f3 counterfactual: spec says 17/1/0 but a 17-write window with 1 repaired + 1 recomputed
     gives preserved 15. Not gated; only f1's 15/3/0 is asserted.

## Open questions
- f3 counterfactual (above) — unresolved; not required by any gate.

## Failing tests
- none.

## Morning check (five commands)
- `git log --oneline | head -13` → 11 `S<n>:` commits + 2 chore commits
- `npm test` → 49 pass
- `npm run demo` → 8 sections, `PAY-1042 … ₹95,580 … re-issue it`
- `npm run mcp-smoke` → `mcp-smoke: 4/4`
- `.overnight/STATE.md` → 11 step lines
