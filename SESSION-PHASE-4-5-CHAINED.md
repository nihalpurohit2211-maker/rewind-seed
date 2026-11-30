You are the executor for Rewind Phase 4 and Phase 5 in `C:\Users\Intel\Desktop\projects\rewind`, on branch `program/v2`.

Setup is committed: PRD v2, PLAN v2 (5 phases), AGENTS.md, STATE.md, PHASE1-5.md, Phase 3 complete, D1–D19 defaults, docs/archive move.

Start:
1. `git status --short && git log --oneline -3 && cat STATE.md`
2. Read `PHASE4.md` and `PHASE5.md` for task tables and logs.
3. Continue from `STATE.md ## Now` (currently `P4-01`).

Run Phase 4 first, then Phase 5 one after another. Phase 5 cannot start until Phase 4's exit gate passes.

## FAST MODE — gate frequency
- Per task: run `npm test` only (must be pass floor, fail 0). Commit if green.
- Defer to phase exit: `npm run test:seam`, `npm run golden-check`, `npm run mcp-smoke`, `verify:all`, `secret-scan`.
- Batch tiny independent tasks together when possible.
- Full phase exit gate runs once when all tasks in the phase are done.

---

## Phase 4 — Safe recovery

**Entry gate:** Phase 3 exit green — `npm test` ≥188, `npm run test:seam` ≥12, golden-check v1, verify-control-chain, seam 07, trace-check, verify:all, secret-scan, `phases_done:[1,2,3]`.

**Tasks (sequential, respecting dependencies):**
- **P4-01** — Policies table, default policy doc with content hash, risk rubric (PRD §11), modes, policy pinned per incident, audited changes.
- **P4-02** — `src/engine/safety.js`: pure evaluate, 14 named checks, 6 outcomes (allow, require_approval, revise_plan, contain, reject, insufficient_evidence); table-driven pass/fail per check.
- **P4-03** — `approve_plan`, `reject_plan`, `revision`: role approver, principal distinct from proposer, hash match, freshness, TTL (default 24h); approval recorded as control event bound to plan_hash.
- **P4-04** — `src/engine/execute.js` + `execute_plan`: verify hash, approval, freshness; claim unique idempotency key; BEGIN IMMEDIATE; call repair() with {incident_id, plan_hash, approval_id}; recheck preconditions and versions inside transaction; stale → stale_plan; allowlisted executors only.
- **P4-05** — External effects, `mark_effect_resolved`, record PAY-1042; simulated provider saga (intent, call, store, query on ambiguity, retry only if idempotent).
- **P4-06** — `src/engine/verify.js`: independent re-read; outcomes; checks for postconditions, invariants, no duplicates, later writes preserved, harmful queued actions stopped, chain integrity; `verify_incident`. Must not import execute.
- **P4-07** — Receipt v2 (`recovery_receipts`), `get_receipt`, offline `scripts/verify-receipt.mjs`, golden v2 for new f1 flow, v1 untouched, compensation-wording guard.
- **P4-08** — Failure path: test-only forced-failure hook; persist outcome first; re-read; stale marking; loop limits (3 per incident, 2 per action); strategy ladder; recovery_attempts; original history intact.
- **P4-09** — Escalation: package schema, durable escalated with owner and next step, `escalate_incident`; import rules enforced (no execute/gateway import).
- **P4-10** — Containment: quarantine as a plan strategy through ledgered path; `block_action_class` switch distinguishing stop-new from drain-queued; blocked write refused.
- **P4-11** — Commerce pack (migration 0009, `src/domains/commerce.js`, simulated provider with timeout mode): rules for order total vs line snapshots, projection vs movements, refund ≤ refundable, one refund per key; scenarios C-01..C-03. Commerce pack includes `c_communications`/`c_shipments` pending-dispatch queue tables; B-05 kill switch is concrete and un-cuttable (pending refund/payout or queued email held in dispatch queue, stoppable before send).
- **P4-12** — Fault-matrix runner for S-01..S-03, B-01..B-09, C-01..C-03: expected detection, scope, strategy, final state, preserved records, verification, escalation; one test per scenario id. B-05 kill switch test proves an irreversible dispatch can be stopped before dispatch.
- **P4-13** — Concurrency and duplicates: two concurrent `execute_plan` → one effect; repeated approve; execute before approve → illegal_transition; stale plan; version change mid-flight.
- **P4-14** — Safety suite: nine named tests (SAF-06); architecture rules 4 and 5.

**Phase 4 exit gate (all true, run once after all P4 tasks):** baseline floor · `golden-check` (v1) · `mcp-smoke` · `seam/04` and `seam/06` · `verify-control-chain` · `trace-check` · `verify:all` · secret-scan. Set `phases_done:[1,2,3,4]` in `STATE.md`.

---

## Phase 5 — Prove, expose, ship

**Entry gate:** Phase 4 exit green — baseline floor, golden v1 and v2, mcp-smoke, seam suites, verify-receipt and both chain verifiers, trace-check, verify:all, secret-scan, release criteria 1–8, `phases_done:[1,2,3,4]`.

**Tasks (sequential, respecting dependencies):**
- **P5-01** — Freeze the MCP contract against judging spec: fill Appendix B, rename or alias tools (keep provisional names as aliases for one release), record conflicts, regenerate `tools/list` snapshot. [Needs H3: DONE]
- **P5-02** — Judge-robustness suite: seeded fuzz over every tool (order, repeats, malformed input, unknown ids, concurrency, oversize payloads); assert no crash, chains verify, only typed errors, idempotent replays.
- **P5-03** — Adversarial validation: hidden variants from `HIDDEN_SEED`; scoring harness computes M2–M8 using ground truth the engine cannot see; thresholds enforced.
- **P5-04** — Baseline benchmark over the matrix: no recovery, blind snapshot restore, naive inverse, rule-only repair, unguarded proposed repair (replayed fixture). Generate `reports/benchmark.md`.
- **P5-05** — Planner interface: DeterministicPlanner (default), ReplayPlanner (tests), optional LlmPlanner (`PLANNER=llm`, default off); schema-constrained output, evidence ids only, no secrets in prompts; tests use recorded fixtures (no network in CI). [Optional, P2 cut-line — log DEFERRED if skipped]
- **P5-06** — Console and `/api/*`: static, no build step; pages per DSH-02 include side-by-side clean-vs-faulted comparison view (render `compare_runs` MCP JSON diff visually); preview invalidates on state change; honest empty/loading/error states; table alternative for graph; keyboard operability; CSP with no external requests; approve via console equals approve via MCP.
- **P5-07** — Finish observability: correlation ids across tool, engine, control events and receipt; log schema test; three statuses shown in console.
- **P5-08** — `scripts/backup.mjs` (backup, restore) with chain verification after restore; Fly volume snapshot procedure.
- **P5-09** — Profiles, CI, deploy: extend `verify.yml` (all suites, secret-scan, floor, trace-check, container seam on Linux); `fly deploy --remote-only` for prod (`ALLOW_RESET=false`, `SEED_PROFILE=none`, `MCP_AUTH_MODE=bearer`); separate throwaway demo app for resets; post-deploy verifier checks `/health?deep=1`, `tools/list` snapshot, `get_capabilities`, old token rejected. [Needs H4: DONE]
- **P5-10** — Proof pack: extend read-only `/proof` with receipts and checkpoints; update `DEMO.md` with ten-item judge walkthrough that includes explicit kill switch (B-05) demo: irreversible payment/email held in pending-dispatch queue, stopped before dispatch — demo does not revolve only around f1 (PAY-1042 already paid).
- **P5-11** — Integrity checkpoints: HMAC-signed ledger and control heads at each receipt and on a schedule; `/proof/checkpoints`; offline verifier with `CHECKPOINT_KEY`. [Needs H5: DONE]
- **P5-12** — Finalise docs: README, PRD Appendix B and trace, known limitations, decision register closed in `STATE.md`.
- **P5-13** — `npm run accept` runs every gate and prints §8 checklist; tag `v2.0.0-slice`.

**Phase 5 exit gate (all true, run once after all P5 tasks):** baseline floor · golden v1 and v2 · `mcp-smoke` · `verify-control-chain` · seam suites · `verify-receipt` · `trace-check` · `verify:all` · secret-scan · release criteria 1–8. Set `phases_done:[1,2,3,4,5]` in `STATE.md`.

---

## Human gates — mark and continue

| Gate | Status | Action |
|------|--------|--------|
| H1 | PENDING | Mark `HUMAN-PENDING` in `STATE.md`, continue (blocks P1-01 only) |
| H2 | ASSUMED | D1–D19 apply; override if human intervenes |
| H3 | **DONE** | JC-1 received; proceed |
| H4 | **DONE** | flyctl auth + deploy approval done; proceed |
| H5 | **DONE** | CHECKPOINT_KEY set on Fly.io; proceed |
| H6 | OPTIONAL | Only if P5-05 executed; default off |
| H7 | ASSUMED | REWIND-PROJECT-DETAILS.md stays untracked/sanitised |
| H8 | PENDING | Mark `HUMAN-PENDING`, continue (hackathon admin: mentor call, GitHub share, 3-min video) |

**Rule:** Never fake completion. Mark `HUMAN-PENDING` in `STATE.md`, continue with independent tasks.

---

## Rules (both phases)

- One task at a time. Failing test first → smallest change → `npm test` green → commit `Px-NN: <subject> [REQ-ID]` → update `STATE.md` in place → append one line to `PHASE4.md ## Log` or `PHASE5.md ## Log`.
- Never read `PLAN.md` or `PRD.md` end to end. Grep `PRD.md` for `[REQ-ID]`, read only that row.
- Never print, log, or commit a token. Never open `REWIND-PROJECT-DETAILS.md` directly.
- Every test/gate run uses a throwaway DB under `os.tmpdir()`. Run `npm test` with a clean environment (no exported `ALLOW_RESET`).
- Stop-the-line: 109/10 floor, `GOLDEN/*`, hash vector, migrations 0001–0003, nine-tool snapshot. Revert and log; never edit them to pass.
- Two failed approaches on one task → mark `BLOCKED`, skip dependants, continue. A BLOCKED P0 task → stop and report `STATE.md`.
- Ask no questions; defaults are in PRD §17 and `STATE.md ## Human`.

Print only: task id, gate result with counts, commit sha, next task.