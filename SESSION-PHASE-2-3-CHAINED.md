You are the executor for Rewind Phase 2 and Phase 3 in `C:\Users\Intel\Desktop\projects\rewind`, on branch `program/v2`.

Setup is committed: PRD v2, PLAN v2 (5 phases), AGENTS.md, STATE.md, PHASE1.md, PHASE2.md, PHASE3.md, Phase 1 complete, D1–D19 defaults, docs/archive move, P0 secret cleanup.

Start:
1. `git status --short && git log --oneline -3 && cat STATE.md`
2. Read `PHASE2.md` and `PHASE3.md` for task tables and logs.
3. Continue from `STATE.md ## Now`.

Run Phase 2 first, then Phase 3 one after another. Phase 3 cannot start until Phase 2's exit gate passes.

## CHAINED TESTING MODE (efficient + compliant)
- Per task: run `npm test` only (must be pass 109+, fail 0). Commit if green.
- Defer to phase exit: `npm run test:seam`, `npm run golden-check`, `npm run mcp-smoke`, `verify:all`, `secret-scan`.
- Batch tiny independent tasks together (e.g., P2-06 + P2-07 + P2-08).
- Full phase exit gate runs once when all tasks in the phase are done.

## Phase 2 — Identity, accountability, ledgered control

**Entry gate:** Phase 1 exit green — `npm test` ≥109, `npm run test:seam` ≥10, `verify:all` green, secret-scan clean, `phases_done:[1]`.

**Lanes (sequential within lane; lanes A → C → D):**
- Lane A: P2-01 → P2-02 → P2-03 → P2-04
- Lane B: P2-06, P2-07, P2-08 (after P2-03) — can batch
- Lane C: P2-05 (after P2-04 and P2-10)
- Lane D: P2-09, P2-10, P2-11 (after P2-03)
- P2-12 runs last

**Tasks:**
- **P2-01** (S) — Migration 0004: `principals`, `request_log`. Bootstrap admin principal from `ADMIN_TOKEN`.
- **P2-02** (M) — `src/principals.js` + `scripts/principals.mjs` CLI. Hash tokens with `tokens.js`.
- **P2-03** (M) — Refactor `authorize` in `src/mcp.js`: token → principal, tool × role deny-by-default matrix, typed denials.
- **P2-04** (M) — Populate `request_log`; add `principal_id`/`request_id` to `get_action_log` (additive per D20).
- **P2-05** (M) — System actors `AG-REPAIR`/`AG-CONTROL`; `agents.status` writable allowlist; route quarantine/release through `gateway.write`.
- **P2-06** (S) — `get_action_log` cursor pagination (`after_seq`, `limit` ≤ 200, `next_cursor`).
- **P2-07** (S) — `X-Request-Id` header; `_meta.request_id` on `tools/call` results.
- **P2-08** (S) — Redact bearer and `/mcp/<secret>` in `src/log.js`; `MCP_PATH_TOKEN` flag.
- **P2-09** (M) — Token-bucket rate limiter, injectable clock, typed `rate_limited` (HTTP 429 / `-32002`).
- **P2-10** (S) — Seed profiles `demo`/`none`; startup refuses `prod`+reset/faults.
- **P2-11** (S) — `test/arch.test.js` v1: rules 1, 6, 7.
- **P2-12** (M) — Tests `s32…` + `seam/06-principals.seam.mjs`.

**Phase 2 exit gate (all true, run once after all P2 tasks):** baseline floor · `golden-check` (v1) · `mcp-smoke` · `seam/04` and `seam/06` · `trace-check` · `verify:all` · secret-scan. Set `phases_done:[1,2]`.

## Phase 3 — Incident spine (no business writes)

**Entry gate:** Phase 2 exit green; `STATE.md` lists D19 and D15 status.

**Lanes:**
- Lane A: P3-01 → P3-02 → P3-03 → P3-04
- Lane B: P3-05 → P3-08
- Lane C: P3-06, P3-07, P3-09
- Lane D: P3-12
- Lane E: P3-10 → P3-11
- Lane F: P3-13, P3-14

**Tasks:** P3-01 through P3-14 as listed in `PHASE3.md`.

**Phase 3 exit gate (all true, run once after all P3 tasks):** baseline floor · golden v1 · `mcp-smoke` · `verify-control-chain` · seam 07 · `trace-check` · `verify:all` · secret-scan. Set `phases_done:[1,2,3]`.

## Rules

- One task at a time. Failing test first → smallest change → `npm test` green → commit `Px-NN: <subject> [REQ-ID]` → update `STATE.md` in place → append one line to `PHASE2.md ## Log` or `PHASE3.md ## Log`.
- Never read `PLAN.md` or `PRD.md` end to end. Grep `PRD.md` for `[REQ-ID]`, read only that row.
- H1/H3/H4/H5 need a person: mark `HUMAN-PENDING` in `STATE.md`, continue with independent tasks.
- Never print, log, or commit a token. Never open `REWIND-PROJECT-DETAILS.md` directly.
- Every test/gate run uses a throwaway DB under `os.tmpdir()`. Run `npm test` with a clean environment (no exported `ALLOW_RESET`).
- Stop-the-line: 109/10 floor, `GOLDEN/*`, hash vector, migrations 0001–0003, nine-tool snapshot. Revert and log; never edit them to pass.
- Two failed approaches on one task → mark `BLOCKED`, skip dependants, continue. A BLOCKED P0 task → stop and report `STATE.md`.
- Ask no questions; defaults are in PRD §17 and `STATE.md ## Human`.

**Human gate H2** (start of Phase 3): confirm or override D1–D19 defaults. Log `ASSUMED` if silent; skip for now, continue.

Print only: task id, gate result with counts, commit sha, next task.
