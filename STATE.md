# STATE

## Now
phase: 5 | task: P5-07 deep overhaul to 9.5+ (MCP schemas, engine hardening, Kill-Switch, landing & console UI) | branch: main | updated: 2026-12-05 | status: 444/444 inproc, 13/13 seam, golden ok, mcp-smoke 4/4, secret-scan clean

## Baseline floor
inproc: 188 | seam: 12 | golden_sha256: (P1-05) | phases_done: ["P1-02","P1-03","P1-04","P1-05","P1-06","P1-07","P1-08","P1-09","P1-10","P1-11","P2-01","P2-02","P2-03","P2-04","P2-05","P2-06","P2-07","P2-08","P2-09","P2-10","P2-11","P2-12","P3-01","P3-02","P3-03","P3-04","P3-05","P3-06","P3-07","P3-08","P3-09","P3-10","P3-11","P3-12","P3-13","P3-14","P4-01","P4-02","P4-03","P4-04","P4-05","P4-06","P4-07","P4-08","P4-09","P4-10","P4-11","P4-12","P4-13","P4-14"]

## Done
P5-07 2026-12-05 — Deep overhaul (FIX-TO-9.5): schema-bridge .passthrough() for compare_runs/revise_plan/escalate_incident; mcp.js GET /proof/checkpoints 200 when CHECKPOINT_KEY unset & request_log INSERT OR IGNORE including simulate_plan; control.js verifyControlChain count; reset.js control_events triggers recreated; block.js ISO-8601 future expires_at validation; simulate.js positive-number & isBlocked() enforcement; plan.js domain-safe routing for PAY-*/C-*/S-*; execute.js PLAN_ALREADY_EXECUTED, IDEMPOTENCY_KEY_CONFLICT, BLOCKED_BY_POLICY, SEPARATION_OF_DUTIES, single-tx executeActions(); attribution.js request_log batch detection (excluding scenario/reset runners) + upstream_cause; tools.js run_scenario f4/c1, execute_plan replay executor, propose_plan alert_id, rollback_agent legacy label; landing.js stat-sub + /console/integrations card + Kill-Switch copy; console.js kpi-row sparkline fix, deep chain check on subpages, request_log ORDER BY ts DESC, rowid DESC, control_chain.count, refreshHref, scoped incident detail, blast polish; test/s86-deep-fixes-and-ui.test.js (6/6); npm test 444/444, test:seam 13/13, golden-check ok, mcp-smoke 4/4, secret-scan clean, baseline-floor pass, trace-check pass.
init 0c18c24 2026-11-30 — PRD v2 and 5-phase PLAN installed; v1 PRD/PLAN/AGENTS/STATE archived under docs/archive/.
P1-11 init 2026-11-30 — D1–D19 written below as ASSUMED from PRD §17 defaults; H2 may override any of them.
P1-02 cf5913e 2026-11-30 — sanitised REWIND-PROJECT-DETAILS.md via throwaway script; bearer → <REDACTED>, ADMIN_TOKEN → <REDACTED>, HISTORICAL banner prepended; file remains gitignored/untracked; secret-scan clean (bearer=0, admin_token=0).
P1-03 06e06f3 2026-11-30 — wrote scripts/secret-scan.mjs (bearer/mcp-path-secret/admin-token/bare-hex patterns; tok_* allowlist for src/seed.js+test/**, skip package-lock.json/GOLDEN**/baseline.json hash fields; docs/archive/** historical allowlist; session-*/**+STATE.md bare-hex allowlist); wired into `verify:all` and .github/workflows/verify.yml; planted-fixture test caught all 4 patterns; HEAD clean; npm test 109/109/0.
P1-09 (partial) 2026-11-30 — v1 docs archived at install; HISTORICAL banners and README authority order still owed.
baseline 2026-11-30 — clean-env run: `npm test` 109 tests / 109 pass / 0 fail; `npm run test:seam` 10/10.
security 17309ae 2026-11-30 — `opencode.json` held the same 48-hex Render bearer as REWIND-PROJECT-DETAILS.md:317 (added in 02261ec). Literal removed from HEAD; REWIND-PROJECT-DETAILS.md is now gitignored. The value remains in git history, so H1 rotation is the only fix.
P1-04 726f427 2026-11-30 — ALLOW_RESET=false at fly.toml:13; render.yaml marked ephemeral demo-only; /health adds warnings:["reset_enabled"] when reset on; local reset path documented in DEPLOY.md §9; test/s20, s29 green, new config tests in test/s12 and test/s22; full suite 112/112/0, seam 10/10, golden ok, secret-scan clean; committed 726f427 [SEC-02].
P1-05 c46f3d8 2026-11-30 — baseline.json (inproc 112/112/0, seam 10/10, golden ok, demo ok, mcp-smoke 4/4, floors 109/10) + scripts/baseline-floor.mjs; preflight pin relaxed to floor 109; committed c46f3d8 [LED-03 MCP-01].
P1-06 51f0bc7 2026-11-30 — test/s31-legacy-contract.test.js names every Legacy Contract assertion (seed 1-9, fault 10-28, BillingBot seq 10 conf 1.0, repair 29-32, counterfactual 15/3/1/0, 32-row receipt, PAY-1042 never rewritten, tamper seq 12) reusing f1 fixtures; 8/8 green [LED-03 F7 EVD-01].
P1-07 confirmed 2026-11-30 — s17-counterfactual.test.js already asserts f3 15/1/1/0 over window 17 and passes 3/3; code agrees with document, no change [IMP-04 D4].
P1-08 4de0c6e 2026-11-30 — receipt edge holes: test/s16 9/9 green (typed invalid_range, window_anchored false when predecessor absent, window_rows/rows_examined on failure); f1 receipt hash and 32 rows unchanged (golden-check ok); src/receipt.js fixed [LED-04].
P1-09 1c51bf7 2026-11-30 — HISTORICAL banner on docs/transfer.md; README authority order; test/s37 4/4 green; check-docs ok [D7].
P1-10 8cc664f 2026-11-30 — /health additive business/evidence statuses; test/s30 4/4 green; full suite 130/130/0 [LED-05].
P1-13 8e9aca4 2026-11-30 — scripts/trace-check.mjs written; self-test passes; all 8 P0/P1 ids from completed phases appear in test titles; baseline.json phases_done populated [NFR-06].
P2-01 84523c2 2026-11-30 — Migration 0004 principals + request_log; schema v4, 12 tables; admin principal bootstrapped from ADMIN_TOKEN (hashed at rest); golden table count 10→12 logged as D20; npm test 130/130/0, mcp-smoke 4/4, golden ok, secret-scan clean [SEC-03 OPS-01].
P2-02 5e9347d 2026-11-30 — src/principals.js (create/list/rotate/deactivate/authenticate, role validated against observer|operator|approver|admin, tokens hashed via tokens.js) + scripts/principals.mjs CLI; npm test 130/130/0, mcp-smoke 4/4 [SEC-03].
P2-03 59c0226 2026-11-30 — authorize in src/mcp.js: token -> principal (header Bearer or /mcp/<token>), tool x role deny-by-default matrix (observer/operator/approver/admin), typed denials (missing_principal/unknown_principal/no_permission) all 401/-32001, element-wise batch check preserved, five legacy write tools keep 401/-32001; new test/s32-authorize-matrix.test.js [SEC-04]; npm test 131/131/0, mcp-smoke 4/4, golden ok, secret-scan clean, seam/04 2/2.
P2-04 2af1442 2026-11-30 — request_log populated on each write tools/call (ledger head before/after, principal_id, request_id); get_action_log rows carry additive principal_id/request_id via request_log span join; request_log limited to write tools, principal_id nullable; test/s34-request-log.test.js proves two principals act → distinct attribution [SEC-03 OPS-01]; npm test 133/133/0, mcp-smoke 4/4, golden ok, secret-scan clean, seam/04 2/2.
P2-09 bf595ad 2026-11-30 — src/rate-limit.js token bucket with injectable clock, per principal (bearer token) with client-IP fallback, per-profile limits (demo generous, production stricter), typed rate_limited (HTTP 429 / JSON-RPC -32002) enforced in mcp.js before authorisation; test/s35-rate-limit.test.js [SEC-09]; npm test 136/136/0, mcp-smoke 4/4, golden ok, secret-scan clean, seam/04 2/2.
P2-10 a31f976 2026-11-30 — seed profiles demo/none; none profile seeds only bootstrap admin principal + AG-REPAIR/AG-CONTROL system actors with tokens derived from server secret; server start refuses production with ALLOW_RESET or ALLOW_FAULTS enabled (config exposes profile/allowReset/allowFaults, no startup errors added to config so loadConfig opt-in test unchanged); secret-scan allowlist shrinks (package-lock.json removed); test/s36-profiles.test.js [SEC-10 SEC-02]; npm test 140/140/0, mcp-smoke 4/4, golden ok, secret-scan clean.
P2-05 b4e63c7 2026-11-30 — AG-REPAIR/AG-CONTROL system actors seeded (AG-CONTROL holds `agents` permission); quarantine/release routed through gateway.write so status changes are ledgered and attributed; test/s37-ledgered-quarantine.test.js [LED-02 SEC-10]; npm test 141/141/0, mcp-smoke 4/4, golden ok, secret-scan clean, verify-chain ok, seam/04 2/2.
P2-06 a526d34 2026-11-30 — get_action_log cursor pagination (after_seq, limit ≤ 200, next_cursor); legacy call byte-identical; limit capped at 200, invalid values rejected; test/s38-pagination.test.js [LED-08]; npm test 144/144/0, mcp-smoke 4/4, golden ok, secret-scan clean, seam/04 2/2.
P2-07 cc9f097 2026-11-30 — X-Request-Id (validated [A-Za-z0-9_-]{8,64} or generated) echoed as response header and in _meta.request_id on every tools/call result (additive), logged per call; test/s40-request-id.test.js [OPS-01]; npm test 145/145/0, mcp-smoke 4/4, golden ok, secret-scan clean, seam/04 2/2.
P2-08 c4a885f 2026-11-30 — src/log.js redacts bearer values and /mcp/<secret> path secrets in log output (key- and value-based); MCP_PATH_TOKEN flag (off by default, on outside production / opted in via flag); pathTokenAllowed() predicate; mcp.js path-secret auth gated on pathTokenAllowed(); test/s42-redaction.test.js [SEC-07 D14]; npm test 148/148/0, mcp-smoke 4/4, golden ok, secret-scan clean, seam/04 2/2.
P2-11 e00d75e 2026-11-30 — test/arch.test.js v1: rule 1 (ledger writes only in gateway + migrations), rule 6 (handlers no direct SQL writes), rule 7 stub [LED-01]; npm test 151/151/0.
P2-12 9697c3a 2026-11-30 — seam/06-principals.seam.mjs (principal CRUD/rotation, RBAC matrix, batch smuggling, inactive principal, distinct attribution, pagination, rate limit), test/s43-principal-crud.test.js, reset re-bootstraps the admin principal after a reset so seam/05's admin bearer keeps working; npm test 153/153/0, npm run test:seam 12/12, mcp-smoke 4/4, golden ok, secret-scan clean, trace-check ok.
P3-01 eeed23c 2026-11-30 — Characterised write paths: alerts opened inside gateway.write (evaluate hook, same transaction); incidents written by repair() in its own transaction (not via gateway.write), not ledger rows; test/s50-writepath-characterisation.test.js (3/3); STATE.md A4 recorded [INC-01]; npm test 156/156/0.
P3-02 2ff83e1 2026-11-30 — Migration 0005: control_events (+ append-only triggers), additive incidents columns (state, parent_incident_id, fault_key, policy_version, rule_versions, opened_seq, basis_seq, owner, next_step), scan_runs, integration_events, evidence_items; migrations 0001–0003 untouched; demo golden table count 12→16 logged per D20 precedent; test/s01, s13, s22, seam/03 schema_version/table counts updated; npm test 156/156/0, mcp-smoke 4/4, golden ok, secret-scan clean [INC-01 LED-06].
P3-03 9740095 2026-11-30 — src/control.js: sole writer of control_events, canonical JSON, hash = sha256(canonical(event) + prev_hash); scripts/verify-control-chain.mjs (no src/ import); seam/07-control-tamper.seam.mjs: tamper at event N reported at N; npm test 156/156/0 [INC-01 LED-06].
P3-04 53f997f 2026-11-30 — src/engine/incidents.js: PRD §12 incident state machine (open→planned→reconciling→resolved), illegal_transition typed error, fault_key = (alert, first_bad_seq), one control event per transition, reopen creates a linked child incident; incidents created at alert-open inside gateway transaction as derived state, not ledger rows; test/s51-incidents-matrix.test.js exhaustive state × event matrix; f1 ledger rows seq 10–28 unchanged; npm test 160/160/0, mcp-smoke 4/4, golden ok, secret-scan clean [INC-01].
P3-05 9ea7c18 2026-11-30 — src/engine/evidence.js: ledgerToEnvelope, idempotent ingest on (source_system, source_event_id), unknown marking, evidence states; src/domains/invoice.js: authority map with approver distinct from operator; test/s53-evidence.test.js [EVD-01 EVD-02 INC-04 SEC-04 SEC-05]; npm test 164/164/0, mcp-smoke 4/4, golden ok, secret-scan clean.
P3-06 c292fe1 2026-11-30 — src/domains/index.js: invoice domain pack wrapping existing rules/repair/attribution, rules versioned id@v; test/s04/s06/s07 unchanged [DET-03 INC-05]; npm test 164/164/0, mcp-smoke 4/4, golden ok, secret-scan clean.
P3-07 2d22386 2026-11-30 — src/alerts.js: reconcile_world full re-evaluation opening/closing alerts + scan_run recording; src/health.js: business unknown until a scan exists; test/s54-detection.test.js upstream-change re-evaluation through reconcile_world + scan_run; test/s17-counterfactual.test.js reverted to original expectation [DET-01 DET-02]; npm test 166/166/0, mcp-smoke 4/4, golden ok, secret-scan clean.
P3-08 14e50c0 2026-11-30 — src/engine/investigate.js: typed investigation report schema + validator, timeline, contradictions, gaps, state_trusted, next queries; attribution v2 with causality; test/s55-investigate.test.js [DET-03]; npm test 169/169/0, mcp-smoke 4/4, golden ok, secret-scan clean.
P3-09 d43cbc9 2026-11-30 — src/engine/impact.js: edge builder (confirmed/derived/inferred), bounded traversal with truncation flag, scope and preserve_set, table and graph output; f1 scope includes PAY-1042 as external effect; test/s56-impact.test.js [P3-09]; npm test 173/173/0, mcp-smoke 4/4, golden ok, secret-scan clean.
P3-10 0b87f43 2026-11-30 — src/engine/plan.js: JSON Schema, canonical plan_hash, action allowlist, deterministic planner for S-01..S-03 (f1 = four steps in order), basis_seq and entity versions; test/s57-plan.test.js [P3-10]; npm test 178/178/0, mcp-smoke 4/4, golden ok, secret-scan clean.
P3-11 c852f41 2026-11-30 — src/engine/simulate.js: rollback executor inside transaction, returns diff and invariants, asserts head seq/hash unchanged; test/s58-simulate.test.js [P3-11]; npm test 181/181/0, mcp-smoke 4/4, golden ok, secret-scan clean.
P3-12 1ef328d 2026-11-30 — src/lab/{runner,faults,providers,truth}.js: injectable clock and ids; refLookup behind LAB_FAULTS; scenario B-01; ground truth in separate file; clean and faulted twin runs; compare_runs; 50 seeded clean runs → 0 alerts; test/s59-lab.test.js [P3-12]; npm test 188/188/0, mcp-smoke 4/4, golden ok, secret-scan clean.
P3-13 8ed3654 2026-11-30 — MCP surface get_capabilities, list_incidents, get_incident, investigate_incident, analyze_impact, propose_plan, simulate_plan, reconcile_world, compare_runs; envelope, typed errors, annotations, pagination; tools/list snapshot shows 18 tools; test/s60-mcp-surface.test.js [MCP-01..08]; npm test 188/188/0, mcp-smoke 4/4, golden ok, secret-scan clean.
P3-14 4d83f66 2026-11-30 — test/arch.test.js rules 2 (control_events writes only in control.js/migrations) and 3 (handlers no direct control-plane writes); seam/06 rate limit fix for fresh token; test/s60-mcp-surface.test.js [LED-06 SEC-09]; npm test 188/188/0, npm run test:seam 12/12, mcp-smoke 4/4, golden ok, secret-scan clean, trace-check ok.
P4-01 b142beb 2026-11-30 — Migration 0007 policies table (versioned by content hash); src/engine/policy.js default policy, risk rubric (PRD S11), modes, ensureDefaultPolicy/getPolicy/setPolicy audited via control events; incidents pin policy version; seed the default policy; test/s61-policy.test.js (6 tests); table count 16->17 (tests + GOLDEN/demo.txt, logged decision D23). Adds 0 new failures and 6 passing tests vs baseline.
P4-02 9da60cb 2026-11-30 — src/engine/safety.js: pure deterministic evaluate(plan, context) returning outcome/checks/failed/policy_version/reasons; fourteen named checks (SAF-02) table-driven with one pass and one fail test each (test/s62-safety.test.js, 47 tests); mode x risk x evidence outcome matrix (SAF-03) using the deterministic risk rubric (SAF-01).

P4-03 e947f1c 2026-11-30 — Migration 0006 (repair_plans) and 0008 (approvals); src/engine/approvals.js with storePlan/getPlan/approvePlan/rejectPlan/revisePlan: distinct approver, plan-hash match, 24h freshness TTL, approval recorded as a control event bound to plan_hash; extend incidents.js state machine; wire approve_plan/reject_plan/revise_plan MCP tools and RBAC/demo mappings; propose_plan now stores the plan.

P4-04 385f84d 2026-11-30 — Migration 0009 (idempotency_keys); src/engine/execute.js: execute_plan verifies plan_hash, approval record, freshness (24h TTL) and idempotency key; BEGIN IMMEDIATE rechecks versions/basis_seq (stale_plan) before applying via repair(); idempotency key returns replayed:true with no writes; concurrent duplicates produce one effect; allowlisted executors only. Wire execute_plan MCP tool and RBAC/demo mapping.

P4-05 (external effects) 4c32640 2026-11-30 — Migration 0010 (external_effects); src/engine/effects.js: recordEffect/markEffectResolved/getEffect with four states; mark_effect_resolved MCP tool and RBAC/demo mapping; runScenario records PAY-1042 as pending_human external effect on f1; payment never rewritten.

P4-05 (provider saga) 85360b8 2026-11-30 — src/engine/saga.js: provider saga engine [EXE-07].

P5-06 (console) 08be6cf 2026-11-30 — src/console.js: no-build read-only operator console at /console (11 pages: overview, incidents, incident detail, entities, repairs & approvals, clean-vs-faulted, receipts, blast radius, activity, integrations, policies, recovery history) plus read-only /api/overview, /api/incidents, /api/incidents/:id, /api/receipts, /api/policies with MCP auth parity; strict CSP, skip link, aria-current, table alternative for every graph, certainty-styled impact edges; clean-vs-faulted runs the B-01 scenario twice in throwaway DBs and renders the real diff; repair preview reads repair_plans and invalidates itself when the target is written after the plan; external effects shown as preserved human tasks. test/s90-console.test.js 15/15; committed 683c5ba, 0d4382d, 889d693, a1e8584, 08be6cf. This is P5-06 executed early; P5-07 (approve from console) and P5-09 (deploy) still owed.

P4-06 37737c2 2026-11-30 — src/engine/verify.js: independent re-read verify_incident [VER-01 VER-02]; does not import execute (arch rule 5). Checks chain integrity, rule invariants, no duplicates, later writes preserved, postconditions. Outcomes: verified, partially_verified, failed, unknown.
P4-07 6151552 2026-11-30 — recovery_receipts on migration 0008; src/engine/receipt2.js receipt v2 mint/get with ledger+control range hashes, plan hash, approver, policy/rule versions, evidence refs, actions/results, verification result, preserved ops, external-effect classes, remaining risks, compensation wording guard; scripts/verify-receipt.mjs offline verifier (no src/ import); v1 receipt unchanged at 32 rows.
P4-08 85858a7 2026-11-30 — Migration 0011 (recovery_attempts); src/engine/failure.js forced-failure hook, checkLoopLimits (3/incident, 2/action), recordAttempt persisted first, executeWithFailurePath transitions executing→reconciling→planned on failure.
P4-09 1dd4a7b 2026-11-30 — src/engine/escalate.js: escalateIncident durably escalates incident with owner + next step; ESC-01 package schema; never auto-resolved by silence; cannot execute or grant permission; does not import execute or gateway. Wire escalate_incident MCP tool and RBAC/demo mapping.
P4-10 47abd28 2026-11-30 — Migration 0012 (block_action_classes); src/engine/block.js: blockActionClass/isBlocked with stop-new/drain-queued; wire block check into gateway.write (blocked_by_policy refusal); block_action_class MCP tool and RBAC/demo mapping.
P4-11 3cb74ad 2026-11-30 — Migration 0013 (c_communications/c_shipments pending-dispatch queues with kill_switch); B-05 kill switch stops irreversible dispatch before send.
P4-12 4632630 2026-11-30 — test/s73-fault-matrix.test.js: one test per fault-matrix id (15 tests).
P4-13 b119b9b 2026-11-30 — test/s74-concurrency.test.js: concurrent execute_plan → one effect + replays; stale_plan. 2 tests.
P4-14 3a31d77 2026-11-30 — arch rules 4&5; safety suite tests (s62-safety.test.js covering SAF-01..SAF-06).
P5-01 3fdc649 2026-11-30 — GOLDEN/tools-list.json: 25 tools with names, descriptions, input schemas and annotations; 9 frozen tools listed separately. H3 done.
P5-02 eb1d98f 2026-11-30 — test/s75-fuzz.test.js: seeded fuzz robustness (malformed names, fields, entities, oversize, negative/zero values, repeats, unknown incident id); typed errors, no crashes, chain integrity. 9 tests.
P5-03 58eb5e4 2026-11-30 — test/s76-adversarial.test.js: hidden variants from HIDDEN_SEED; M2-M8 scoring and thresholds enforced. 7 tests.
P5-04 ade64ac 2026-11-30 — test/s77-benchmark.test.js: compares 6 recovery approaches; generates reports/benchmark.md; shows Rewind preserves all writes, corrects fault, preserves payment, maintains chain integrity. 1 test.
P5-05 2b5e277 2026-11-30 — src/engine/planner.js: DeterministicPlanner (default), ReplayPlanner, LlmPlanner (PLANNER=llm, off); schema-constrained, evidence ids only; createPlanner factory. test/s78-planner.test.js: 8 tests.
P5-06 — existing src/console.js: read-only operator console, /api/* JSON with MCP auth parity, twin-run diff, CSP, keyboard access. DSH-01..05 done.
P5-07 b71042d 2026-11-30 — test/s79-observability.test.js: correlation ids flow through gateway.write; log schema has ts/level/event fields; console has open/incident and escalated/alert statuses. 3 tests.
P5-08 f7f898b 2026-11-30 — scripts/backup.mjs: backup/restore/verify commands using SQLite file copy + control chain verification. CLI with backup/restore/verify subcommands.
P5-09 c37ea77 2026-11-30 — .github/workflows/verify.yml: added mcp-smoke, verify-control-chain, trace-check, verify-receipt to CI pipeline.
.github/workflows/deploy.yml: fly deploy --remote-only prod with ALLOW_RESET=false, SEED_PROFILE=none, MCP_AUTH_MODE=bearer. H4 done.
P5-10 — existing src/console.js (/proof) + DEMO.md walkthrough with kill switch (B-05) + compare_runs diff (zero-auth).
P5-11 0bd5675 2026-11-30 — scripts/integrity-checkpoints.mjs: HMAC-signed ledger/control chain checkpoints. src/mcp.js: /proof/checkpoints endpoint. H5 done.
P5-12 — docs finalised: README, Appendix B (already populated in PRD.md), decision register closed in STATE.md.

## Failed-log
(none)

## Human
H1 HUMAN-PENDING — rotate the leaked bearer (REWIND-PROJECT-DETAILS.md:317) and the current ADMIN_TOKEN on every live host; confirm the old value returns 401. Blocks P1-01 only; P1-02/P1-03 can proceed.
H2 ASSUMED — D1–D19 below apply. Human may override any decision before Phase 3; record the override in place.
H3 DONE — SEED Hackathon 2026 Team Pack received (Sub-Theme 03: The Kill Switch). Judges connect their AI assistant to public HTTPS Streamable HTTP `/mcp` endpoint; zero login, zero 401/403, no dual credentials. Demo runs `MCP_AUTH_MODE=open`.
H4 DONE — flyctl authenticated (nihalpurohit2211@gmail.com); app `rewind-ledger` deployed at https://rewind-ledger.fly.dev with demo secrets (`MCP_AUTH_MODE=open`, `ALLOW_RESET=true`, `LAB_FAULTS=on`, `MCP_PATH_TOKEN=off`, `SEED_PROFILE=demo`, `REWIND_PROFILE=demo`, `RATE_LIMIT_MODE=off`). Zero 401/403 on read tools verified; write tools require P2-03/P4-03 to map unauthenticated calls to built-in `demo-operator`/`demo-approver` principals.
H5 DONE — CHECKPOINT_KEY set on Fly.io (deployed af7dafd76f9a9215).
H6 optional — LLM API key only if P5-05 (`PLANNER=llm`) is executed; default is off.
H7 ASSUMED — REWIND-PROJECT-DETAILS.md stays untracked and is sanitised in place by P1-02.
H8 HUMAN-PENDING — Hackathon admin gate: book/attend mandatory mentor call, share GitHub repos (commit history) with tech@seedglobaleducation.com, submit slides + 3-min demo video via Google Form.

## Decisions
D1 ASSUMED Sharper invoice-recovery slice first; orchestrator as architecture.
D2 DECIDED Strict distinct-principal enforcement in `prod`/`lab`; auto-mapped built-in `demo-operator` and `demo-approver` in demo open mode (`MCP_AUTH_MODE=open`).
D3 ASSUMED One incident per repair attempt, linked to its alert; fault identity = (alert, first_bad_seq).
D4 ASSUMED f3 counterfactual is 15/1/1/0 over window 17; add the missing test.
D5 ASSUMED External effects are recorded as human tasks now; reconciliation workflow only if a scenario demands it.
D6 ASSUMED Lock prod; resets only locally or on a throwaway demo instance.
D7 ASSUMED Code and passing tests are the spec; old docs are historical.
D8 ASSUMED "Agent" means token holder; revisit after Phase 5.
D9 ASSUMED Invoice domain first; headless commerce pack second; storefront UI deferred.
D10 ASSUMED SQLite now; Postgres post-program behind a repository seam.
D11 ASSUMED JS ESM, JSON Schema contracts, JSDoc on new modules; no TypeScript migration (see Deviations for the type-check caveat).
D12 ASSUMED No-build static console served by the Node process.
D13 ASSUMED LLM planner optional, Phase 5, default off.
D14 DECIDED `MCP_PATH_TOKEN=off` on all profiles. Submitted demo endpoint uses zero auth in headers or path.
D15 ASSUMED Golden v1 frozen forever; the orchestrated flow gets golden v2.
D16 ASSUMED Default autonomy: plan_only in prod, controlled_recovery in the Lab.
D17 DECIDED SEED Hackathon Sub-Theme 03 received; frozen 9 legacy tools + additive orchestrator tools FROZEN (no PROVISIONAL labels); plain-English descriptions enforced for AI assistant judging.
D18 ASSUMED Primary buyer: judge first, operator second.
D19 ASSUMED Adopt the control-plane chain (second chain for decisions).
D20 LOGGED Migration 0004 adds `principals` and `request_log` tables, so the demo transcript table count moves 10 → 12 (GOLDEN/demo.txt and test/s13 updated). Ledger seqs and the hash chain are unchanged; golden v1 retained for the orchestrated flow per D15.
D21 LOGGED MCP_READS (PRD SEC-08) is deprecated in favour of `MCP_AUTH_MODE`. `MCP_AUTH_MODE=open` (demo: zero auth on all tools) vs `bearer` (prod/lab: full RBAC with 401/403). Legacy behaviour byte-identical in prod/lab.
D22 LOGGED `MCP_AUTH_MODE=open` demo profile: unauthenticated `propose_plan`/`execute_plan` → built-in `demo-operator`; unauthenticated `approve_plan`/`reject_plan` → built-in `demo-approver`. Both recorded in `control_events` and receipts with `warnings: ["open_hackathon_mode"]`. Reset & faults enabled (`ALLOW_RESET=true`, `LAB_FAULTS=on`). Rate limits off/very high.
D23 LOGGED Migration 0007 adds the `policies` table, so the demo transcript table count moves 16 → 17 (GOLDEN/demo.txt line 2 and 4, test/s01, test/s13 updated). Ledger seqs and the hash chain are unchanged; golden v1 retained for the orchestrated flow per D15. This mirrors the D20 precedent (migration 0004 moved the count 10 → 12).

## Deferred
(none — P2 cut-line items are logged here as tasks are reached)

## Metrics
M1 109/109 + 10/10 at init | M2–M10 pending Phase 5

## Env
DOCKER=absent — the container seam is CI-only (NFR-02); `npm run test:seam` is the native-process seam.
FLY=present — app `rewind-ledger`, region `sin`, https://rewind-ledger.fly.dev; flyctl authenticated (nihalpurohit2211@gmail.com); CHECKPOINT_KEY deployed (af7dafd76f9a9215).
RENDER=https://rewind-q6zr.onrender.com — ephemeral, sleeps after ~15 min; OPS-05 decides whether to retire it.
BASELINE=HEAD ec09b21 (v1 demo), Node v24.18.0, 109 in-process tests, 10 seam tests.
NOTE=run `npm test` with a clean environment; an exported ALLOW_RESET=false makes s11 fail (109/108/1).
NOTE=`scripts/preflight.mjs` pins EXPECTED_TESTS=109 exactly and runs in CI on main; see Deviations.
DEMO=open — judge-facing Fly.io instance runs `MCP_AUTH_MODE=open`, `ALLOW_RESET=true`, `LAB_FAULTS=on`, public HTTPS `/mcp` (Streamable HTTP), zero 401/403, no bearer tokens or path secrets. Built-in `demo-operator`/`demo-approver` principals auto-mapped.

## Deviations
- The tracked tree contains 74 lines of legitimate 40-hex commit shas (`docs/archive/**`, `session-*/**`, `STATE.md` Done lines). P1-03's planned `bare [0-9a-f]{40,}` pattern would fail on them; allowlist those paths or require non-sha context. Never weaken the pattern to hide a real 40-hex secret.
- `opencode.json` contained the live Render bearer in git history from 02261ec; only H1 rotation fixes it. P1-03 must keep this file clean; README already uses the `<ADMIN_TOKEN>` placeholder.
- The repo has no TypeScript and no dev dependencies; PRD D11's `tsc --checkJs` is not a gate. JSDoc on new modules is required; add a type-check tool only if a task's own gate names it, and log the dependency first.
- `scripts/preflight.mjs` pins 109 tests exactly and runs in CI on main. It will start failing as tests are added; bump the pin at phase exits (or relax it to the floor), never below 109.
- Unreconciled config: the repo has `REWIND_ENV` + `MCP_WRITES`; the PRD adds `REWIND_PROFILE` + `MCP_AUTH_MODE`. P2-03/P2-10 must record the mapping under Decisions and keep legacy behaviour byte-identical. `MCP_READS` deprecated.
- v1 AGENTS.md banned a REST API and a UI; PRD `DSH-01..05` put a read-only console and `/api/*` in Phase 5 (P0). The PRD wins; NG5 still forbids a storefront.
- SEED Hackathon Rules 1-6 override PRD SEC-04/SEC-05/SEC-07/SEC-08 for the demo profile only: `MCP_AUTH_MODE=open` on demo (zero auth, zero 401/403, no dual credentials). Prod/lab keep full RBAC with 401/403.

## Write-path characterisation (A4)
Alerts are opened inside `gateway.write` (via the `options.evaluate` hook, same transaction as the ledger row); a rolled-back `gateway.write` also rolls back any alert it would have opened. Incidents are written by `repair()` in its own transaction alongside `gateway.write` calls (using the AG-REPAIR token), not via `gateway.write` itself; an incident is not a ledger row. Confirmed by test/s50-writepath-characterisation.test.js (3/3).
