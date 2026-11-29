# Session 2 — log
Append only. One entry per task, six lines maximum. Never rewrite an entry.

<!-- template
- T-P0.1 — PASS — <sha>
  - gate: `npm run verify` → pass 49, golden: ok
  - did: <one line, past tense>
  - decided: none | D-001
  - next: P0.2
-->

- T-P0.1 — PASS — 2b054b8
  - gate: `node scripts/gate.mjs "npm run verify" ...` → pass 49, fail 0, mcp-smoke: 4/4, golden: ok
  - did: moved session-1 docs, added gate.mjs/gate.sh, engines, STATE.md, gitignore
  - decided: D-011, D-012, D-013, D-014
  - next: P0.2

- T-P0.2 — SKIPPED — eb82a7a
  - gate: skipped (docker absent)
  - did: recorded DOCKER=absent and P0.2 SKIPPED in STATE.md
  - decided: D-012
  - next: P1.1
