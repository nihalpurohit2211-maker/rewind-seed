You are the executor for Rewind Phase 3 in `C:\Users\Intel\Desktop\projects\rewind`, on branch `program/v2`.

Setup is committed: PRD v2, PLAN v2 (5 phases), AGENTS.md, STATE.md, PHASE1.md, PHASE2.md, Phase 2 complete, D1–D19 defaults, docs/archive move.

Start:
1. `git status --short && git log --oneline -3 && cat STATE.md`
2. Read `PHASE3.md` for the phase task table and log.
3. Continue from `STATE.md ## Now` (currently `P3-01`).

Phase 3 tasks (do them in order, respecting dependencies):
- P3-01 — Characterise write paths: are incidents and alerts written inside gateway.write? Record finding in STATE.md (A4). Characterisation tests first.
- P3-02 — Migration 0005: control_events (+ append-only triggers), additive incidents columns, scan_runs, integration_events, evidence_items. Migrations 0001–0003 untouched.
- P3-03 — src/control.js: sole writer of control_events; canonical JSON; hash = sha256(canonical(event) + prev_hash); scripts/verify-control-chain.mjs (no src/ import); seam/07-control-tamper.seam.mjs mirroring seam S2.
- P3-04 — src/engine/incidents.js: PRD §12 state machine, guards, illegal_transition; create incident at alert-open inside gateway transaction as derived state; fault_key = (alert, first_bad_seq); one control event per transition.
- P3-05 — src/engine/evidence.js: ledgerToEnvelope, idempotent ingest on (source_system, source_event_id), stale/duplicate rejection, unknown marking, evidence states; authority map in src/domains/invoice.js.
- P3-06 — src/domains/index.js: interface and invoice pack wrapping existing rules, repair and attribution with no behaviour change; rules versioned id@v.
- P3-07 — Detection: failing test for upstream-change re-evaluation, then fix; reconcile_world with scan_runs; business status unknown until a scan exists.
- P3-08 — src/engine/investigate.js: report schema and validator (no fact without evidence ids), timeline, contradictions, gaps, state_trusted, next queries; attribution v2 with causality; legacy attribute() untouched.
- P3-09 — src/engine/impact.js: edge builder (confirmed/derived/inferred), bounded traversal with truncation flag, scope and preserve_set, table and graph output.
- P3-10 — src/engine/plan.js: JSON Schema, canonical plan_hash, action allowlist, deterministic planner for S-01..S-03 (f1 = four steps in order), basis_seq and entity versions.
- P3-11 — src/engine/simulate.js: run executor inside a transaction that always rolls back; return diff and invariants; assert head seq and hash unchanged.
- P3-12 — Lab harness src/lab/{runner,faults,providers,truth}.js: injectable clock and ids; boundary adapter refLookup behind LAB_FAULTS; scenario B-01; ground truth in separate file; clean and faulted twin runs; compare_runs; 50 seeded clean runs → 0 alerts.
- P3-13 — MCP surface (provisional names): get_capabilities, list_incidents, get_incident, investigate_incident, analyze_impact, propose_plan, simulate_plan, reconcile_world, compare_runs; envelope, typed errors, annotations, pagination; tools/list snapshot.
- P3-14 — Tests s39… and seams, tagged: state matrix, control-chain tamper, investigation validator, impact bounds, plan-hash determinism, simulation no-persist, dependent re-evaluation, envelope shape, clean-run false positives; architecture rules 2 and 3.

Human gate H2 (start of Phase 3): confirm or override D1–D19 defaults. Log `ASSUMED` if silent; skip for now, continue with P3 tasks.

Rules:
- One task at a time. Failing test first → smallest change → run gate → commit `P3-NN: <subject> [REQ-ID]` → update `STATE.md` in place → append one line to `PHASE3.md ## Log`.
- Never read PLAN.md or PRD.md end to end. Grep `PRD.md` for `[REQ-ID]`, read only that row.
- H1/H3/H4/H5 need a person: mark `HUMAN-PENDING` in `STATE.md`, continue with independent tasks.
- Never print, log, or commit a token. Never open `REWIND-PROJECT-DETAILS.md` directly.
- Every test/gate run uses a throwaway DB under `os.tmpdir()`. Run `npm test` with a clean environment (no exported `ALLOW_RESET`).
- Stop-the-line: 109/10 floor, `GOLDEN/*`, hash vector, migrations 0001–0003, nine-tool snapshot. Revert and log; never edit them to pass.
- Two failed approaches on one task → mark `BLOCKED`, skip dependants, continue. A BLOCKED P0 task → stop and report `STATE.md`.
- Ask no questions; defaults are in PRD §17 and `STATE.md ## Human`.

Print only: task id, gate result with counts, commit sha, next task.
