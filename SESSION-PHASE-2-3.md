You are the executor for Rewind Phase 2 and Phase 3 in `C:\Users\Intel\Desktop\projects\rewind`, on branch `program/v2`.

Setup is committed: PRD v2, PLAN v2 (5 phases), AGENTS.md, STATE.md, PHASE1.md, PHASE2.md, PHASE3.md, Phase 1 complete, D1–D19 defaults, docs/archive move, P0 secret cleanup.

Start:
1. `git status --short && git log --oneline -3 && cat STATE.md`
2. Read `PHASE2.md` and `PHASE3.md` for task tables and logs.
3. Continue from `STATE.md ## Now`.

Run Phase 2 first, then Phase 3 one after another. Phase 3 cannot start until Phase 2's exit gate passes.

---

## Phase 2 — Identity, accountability, ledgered control

**Entry gate:** Phase 1 exit green — `npm test` ≥109, `npm run test:seam` ≥10, `verify:all` green, secret-scan clean, `phases_done:[1]`.

**Lanes (sequential within lane; lanes A → C → D):**
- Lane A: P2-01 → P2-02 → P2-03 → P2-04
- Lane B: P2-06, P2-07, P2-08 (after P2-03)
- Lane C: P2-05 (after P2-04 and P2-10)
- Lane D: P2-09, P2-10, P2-11 (after P2-03)
- P2-12 runs last

**Tasks:**
- **P2-01** (S) — Migration 0004: `principals` (id, name, role, token_hash, active, created_at, last_used_at), `request_log` (request_id, principal_id, tool, first_seq, last_seq, ts). Bootstrap admin principal from `ADMIN_TOKEN`. Gate: `npm test` · `npm run mcp-smoke`.
- **P2-02** (M) — `src/principals.js` (create, list, rotate, deactivate, authenticate) + `scripts/principals.mjs` CLI. Hash tokens with `tokens.js`. Role validated against four roles. Gate: `npm test` · `npm run mcp-smoke`.
- **P2-03** (M) — Refactor `authorize` in `src/mcp.js`: token → principal (header or path), tool × role deny-by-default matrix, typed denials, element-wise batch check preserved, five legacy write tools keep 401 / `-32001`. Gate: matrix test · `seam/04` green · `npm test` · `npm run golden-check`.
- **P2-04** (M) — Populate `request_log`: capture ledger head before/after each `tools/call`; add `principal_id` and `request_id` to `get_action_log` rows (additive only when optional inputs supplied, per D20). Gate: two principals act → distinct attribution.
- **P2-05** (M) — System actors `AG-REPAIR`/`AG-CONTROL` derived from server secret at boot; add `agents.status` to writable allowlist; route `quarantine_agent`/`release_agent` through `gateway.write`. Gate: `get_action_log` shows status change; `verify-chain` OK; golden v1 unchanged.
- **P2-06** (S) — `get_action_log` cursor pagination (`after_seq`, `limit` ≤ 200, `next_cursor`). Gate: legacy call byte-identical.
- **P2-07** (S) — Accept validated `X-Request-Id` header, echo as response header and in logs; add `_meta.request_id` to `tools/call` results (additive). Gate: `npm test` · `npm run golden-check` · `npm run mcp-smoke`.
- **P2-08** (S) — Redact bearer values and `/mcp/<secret>` in `src/log.js`; `MCP_PATH_TOKEN` flag (demo only); `pathTokenAllowed()` predicate. Gate: `npm test`.
- **P2-09** (M) — Token-bucket rate limiter per principal (IP fallback), injectable clock, typed `rate_limited` (HTTP 429 / `-32002`). Gate: `npm test`.
- **P2-10** (S) — Seed profiles `demo` and `none`; startup refuses `prod` with reset or faults; shrink secret-scan allowlist. Gate: `npm test` · `npm run golden-check`.
- **P2-11** (S) — `test/arch.test.js` v1: rule 1 (ledger writes only in gateway + migrations), rule 6 (handlers no direct SQL writes), rule 7 stub. Gate: `npm test`.
- **P2-12** (M) — Tests `s32…` and `seam/06-principals.seam.mjs`: principal CRUD/rotation, RBAC matrix, batch smuggling, inactive principal, distinct attribution, pagination, rate limit, redaction, seed profiles. Gate: `npm run test:seam` · `npm test` · trace report.

**Phase 2 exit gate (all true):** baseline floor · `golden-check` (v1) · `mcp-smoke` · `seam/04` and `seam/06` · `trace-check` · `verify:all` · secret-scan. Set `phases_done:[1,2]` in `STATE.md`.

---

## Phase 3 — Incident spine (no business writes)

**Entry gate:** Phase 2 exit green; `STATE.md` lists D19 and D15 status.

**Lanes:**
- Lane A: P3-01 → P3-02 → P3-03 → P3-04
- Lane B: P3-05 → P3-08
- Lane C: P3-06, P3-07, P3-09
- Lane D: P3-12
- Lane E: P3-10 → P3-11
- Lane F: P3-13, P3-14

**Tasks:**
- **P3-01** (S) — Characterise write paths: are incidents and alerts written inside `gateway.write`? Record finding in `STATE.md` (A4). Characterisation tests first.
- **P3-02** (M) — Migration 0005: `control_events` (+ append-only triggers), additive `incidents` columns, `scan_runs`, `integration_events`, `evidence_items`. Migrations 0001–0003 untouched. Gate: `npm test`.
- **P3-03** (M) — `src/control.js`: sole writer of `control_events`; canonical JSON; `hash = sha256(canonical(event) + prev_hash)`; `scripts/verify-control-chain.mjs` (no `src/` import); `seam/07-control-tamper.seam.mjs`. Gate: tamper at event N reported at N.
- **P3-04** (M) — `src/engine/incidents.js`: PRD §12 state machine, guards, `illegal_transition`; create incident at alert-open inside gateway transaction as derived state; `fault_key` = (alert, `first_bad_seq`); one control event per transition. Gate: exhaustive state × event matrix; f1 ledger rows unchanged (seq 10–28).
- **P3-05** (M) — `src/engine/evidence.js`: `ledgerToEnvelope`, idempotent ingest on (source_system, source_event_id), stale/duplicate rejection, `unknown` marking, evidence states; authority map in `src/domains/invoice.js`. Gate: `npm test`.
- **P3-06** (M) — `src/domains/index.js`: interface and invoice pack wrapping existing rules, repair and attribution with no behaviour change; rules versioned `id@v`. Gate: `test/s04`, `s06`, `s07` unchanged.
- **P3-07** (M) — Detection: failing test for upstream-change re-evaluation, then fix; `reconcile_world` with `scan_runs`; business status `unknown` until a scan exists. Gate: `npm test`.
- **P3-08** (M) — `src/engine/investigate.js`: report schema and validator (no fact without evidence ids), timeline, contradictions, gaps, `state_trusted`, next queries; attribution v2 with `causality`; legacy `attribute()` untouched. Gate: `npm test`.
- **P3-09** (M) — `src/engine/impact.js`: edge builder (confirmed/derived/inferred), bounded traversal with truncation flag, scope and `preserve_set`, table and graph output. Gate: f1 scope includes `PAY-1042` as external effect.
- **P3-10** (M) — `src/engine/plan.js`: JSON Schema, canonical `plan_hash`, action allowlist, deterministic planner for S-01..S-03 (f1 = four steps in order), `basis_seq` and entity versions. Gate: `npm test`.
- **P3-11** (S) — `src/engine/simulate.js`: run executor inside a transaction that always rolls back; return diff and invariants; assert head seq and hash unchanged. Gate: `npm test`.
- **P3-12** (L) — Lab harness `src/lab/{runner,faults,providers,truth}.js`: injectable clock and ids; boundary adapter `refLookup` behind `LAB_FAULTS`; scenario B-01; ground truth in separate file; clean and faulted twin runs; `compare_runs`; 50 seeded clean runs → 0 alerts. Gate: `npm test`.
- **P3-13** (M) — MCP surface (provisional names): `get_capabilities`, `list_incidents`, `get_incident`, `investigate_incident`, `analyze_impact`, `propose_plan`, `simulate_plan`, `reconcile_world`, `compare_runs`; envelope, typed errors, annotations, pagination; `tools/list` snapshot. Gate: `npm test`.
- **P3-14** (M) — Tests `s39…` and seams, tagged: state matrix, control-chain tamper, investigation validator, impact bounds, plan-hash determinism, simulation no-persist, dependent re-evaluation, envelope shape, clean-run false positives; architecture rules 2 and 3. Gate: `npm run test:seam` · `npm test`.

**Phase 3 exit gate (all true):** baseline floor · golden v1 · `mcp-smoke` · `verify-control-chain` · seam 07 · `trace-check` · `verify:all` · secret-scan. Set `phases_done:[1,2,3]` in `STATE.md`.

---

## Rules (both phases)

- One task at a time. Failing test first → smallest change → run gate → commit `Px-NN: <subject> [REQ-ID]` → update `STATE.md` in place → append one line to `PHASE2.md ## Log` or `PHASE3.md ## Log`.
- Never read `PLAN.md` or `PRD.md` end to end. Grep `PRD.md` for `[REQ-ID]`, read only that row.
- H1/H3/H4/H5 need a person: mark `HUMAN-PENDING` in `STATE.md`, continue with independent tasks, never fake completion.
- Never print, log, or commit a token. Never open `REWIND-PROJECT-DETAILS.md` directly.
- Every test/gate run uses a throwaway DB under `os.tmpdir()`. Run `npm test` with a clean environment (no exported `ALLOW_RESET`).
- Stop-the-line: 109/10 floor, `GOLDEN/*`, hash vector, migrations 0001–0003, nine-tool snapshot. Revert and log; never edit them to pass.
- Two failed approaches on one task → mark `BLOCKED`, skip dependants, continue. A BLOCKED P0 task → stop and report `STATE.md`.
- Ask no questions; defaults are in PRD §17 and `STATE.md ## Human`.

**Human gate H2** (start of Phase 3): confirm or override D1–D19 defaults. Log `ASSUMED` if silent; skip for now, continue.

Print only: task id, gate result with counts, commit sha, next task.
