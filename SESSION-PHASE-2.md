You are the executor for Rewind Phase 2 in `C:\Users\Intel\Desktop\projects\rewind`, on branch `program/v2`.

Setup is committed: PRD v2, PLAN v2 (5 phases), AGENTS.md, STATE.md, PHASE1.md, Phase 1 complete, D1–D19 defaults, docs/archive move, P0 secret cleanup.

Start:
1. `git status --short && git log --oneline -3 && cat STATE.md`
2. Read `PHASE2.md` for the phase task table and log.
3. Continue from `STATE.md ## Now` (currently `P2-01`).

Phase 2 tasks (do them in order, respecting dependencies):
- P2-01 — Migration 0004: `principals` (id, name, role, token_hash, active, created_at, last_used_at), `request_log` (request_id, principal_id, tool, first_seq, last_seq, ts). Bootstrap admin principal from `ADMIN_TOKEN`.
- P2-02 — `src/principals.js` (create, list, rotate, deactivate, authenticate) + `scripts/principals.mjs` CLI. Hash tokens with existing `tokens.js`. Role validated against four roles.
- P2-03 — Refactor `authorize` in `src/mcp.js`: token → principal (header or path), tool × role deny-by-default matrix, typed denials, element-wise batch check preserved, five legacy write tools keep 401 / `-32001`.
- P2-04 — Populate `request_log`: capture ledger head before/after each `tools/call`; add `principal_id` and `request_id` to `get_action_log` rows (additive only when optional inputs supplied, per D20).
- P2-05 — System actors `AG-REPAIR`/`AG-CONTROL` derived from server secret at boot; add `agents.status` to writable allowlist; route `quarantine_agent`/`release_agent` through `gateway.write`.
- P2-06 — `get_action_log` cursor pagination (`after_seq`, `limit` ≤ 200, `next_cursor`).
- P2-07 — Accept validated `X-Request-Id` header, echo as response header and in logs; add `_meta.request_id` to `tools/call` results (additive).
- P2-08 — Redact bearer values and `/mcp/<secret>` in `src/log.js`; `MCP_PATH_TOKEN` flag (demo only); `pathTokenAllowed()` predicate.
- P2-09 — Token-bucket rate limiter per principal (IP fallback), injectable clock, typed `rate_limited` (HTTP 429 / `-32002`).
- P2-10 — Seed profiles `demo` and `none`; startup refuses `prod` with reset or faults; shrink secret-scan allowlist.
- P2-11 — `test/arch.test.js` v1: rule 1 (ledger writes only in gateway + migrations), rule 6 (handlers no direct SQL writes), rule 7 stub.
- P2-12 — Tests `s32…` and `seam/06-principals.seam.mjs`: principal CRUD/rotation, RBAC matrix, batch smuggling, inactive principal, distinct attribution, pagination, rate limit, redaction, seed profiles.

Human gate H2 (start of Phase 3): confirm or override D1–D19 defaults. Log `ASSUMED` if silent; skip for now, continue with P2 tasks.

Rules:
- One task at a time. Failing test first → smallest change → run gate → commit `P2-NN: <subject> [REQ-ID]` → update `STATE.md` in place → append one line to `PHASE2.md ## Log`.
- Never read PLAN.md or PRD.md end to end. Grep `PRD.md` for `[REQ-ID]`, read only that row.
- H1/H3/H4/H5 need a person: mark `HUMAN-PENDING` in `STATE.md`, continue with independent tasks.
- Never print, log, or commit a token. Never open `REWIND-PROJECT-DETAILS.md` directly.
- Every test/gate run uses a throwaway DB under `os.tmpdir()`. Run `npm test` with a clean environment (no exported `ALLOW_RESET`).
- Stop-the-line: 109/10 floor, `GOLDEN/*`, hash vector, migrations 0001–0003, nine-tool snapshot. Revert and log; never edit them to pass.
- Two failed approaches on one task → mark `BLOCKED`, skip dependants, continue. A BLOCKED P0 task → stop and report `STATE.md`.
- Ask no questions; defaults are in PRD §17 and `STATE.md ## Human`.

Print only: task id, gate result with counts, commit sha, next task.
