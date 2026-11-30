# Rewind — Execution Plan (5 phases)

| | |
|---|---|
| **Date** | 2026-11-30 |
| **Baseline** | HEAD `ec09b21`, `npm test` 109/109, `npm run test:seam` 10/10, Node v24.18.0 |
| **Spec** | `PRD.md` v2.0 (requirement ids below like `SEC-03` resolve there) |
| **Sources** | `rewind-audit.md`, `Rewind_future_updated.md` |
| **Mode** | Written for an executor in orchestrator mode, unattended. One living state file: `STATE.md`, edited in place. |

---

## 0. Plan basis (read first)

**Status at start.** Done and verified: append-only ledger, hash chain, tamper detection at exact seq, token-derived identity, writable allowlist, seven invoice rules, first-bad-seq attribution, field-level atomic repair, `15/3/1/0` counterfactual, 32-row receipt, archived gated reset, deep health, read-only `/proof`, migrations, CI config. **Not done:** approval, incident lifecycle, plan object, per-caller identity, ledgered quarantine, impact graph, external-effect object, escalation, policy engine, pagination, rate limiting, request ids, backup, operator UI, any non-invoice domain. The audit also did **not** run `npm run demo`, `npm run golden-check`, `npm run mcp-smoke`, the live deployment, or CI; Phase 1 closes that gap.

**Assumptions (full list: PRD §18).** (1) The judging contract is unknown; defaults apply and tool names stay provisional. (2) Single-process SQLite suffices. (3) `npm run demo` does not quarantine before repair; P2-05 checks this. (4) `incidents` can be extended additively; P3-01 checks this. (5) Test runner is `node:test`; P1-05 checks this.

**Trade-offs.** Additive tools over refactor. A second hash chain for decisions so ledger seqs and golden stay stable. SQLite over Postgres. JSON Schema plus JSDoc over a TypeScript migration. Static console over React. Deterministic planner before any LLM.

**Side effects.** Receipts, health and checkpoints carry two chain heads and need two offline verifiers. Approval needs two principals, so judges need two credentials. Locking `prod` removes live resets, so a throwaway demo instance is needed.

---

## 1. Executor protocol

1. **Loop.** Read `STATE.md` and only the current phase section. Pick the next unchecked task whose dependencies are done. Write the failing test first, make the smallest change, run the task gate, commit (`P2-05: ledgered quarantine [LED-02]`), edit `STATE.md` in place.
2. **Token economy.** `grep` for requirement ids in `PRD.md`; never re-read it whole. Read only files a task names. No per-phase journals or reports; the only state file is `STATE.md`.
3. **Failed attempts.** Log each failure in `STATE.md` under Failed-log (what, why, root cause). Never retry a logged solution. Diagnose the root cause first, then try a different approach. Two failed approaches on one task → mark `BLOCKED`, continue with an independent task.
4. **Stop-the-line.** If the baseline floor, a golden file, the hash test vector, a migration 0001–0003 checksum, or the nine-tool snapshot changes unexpectedly, revert the task, log it, diagnose. Never edit a golden to make a test pass; goldens change only through a logged decision (D15).
5. **Code standards.** Complete code only: no placeholders, no truncation, no empty `catch`, no arbitrary sleeps (use the injectable clock or await the event). ESM, Node 24, zero new runtime dependencies without a one-line justification in `STATE.md`. All writes to `ledger` go through `gateway.write`.
6. **Windows.** npm scripts must be cross-platform (no bash-only syntax). No local Docker: the container seam runs in CI; deploy with `fly deploy --remote-only`.
7. **Secrets.** Never print, log, commit or store a token. Run `node scripts/secret-scan.mjs` before every commit once P1-03 lands.
8. **Human gates.** Mark `HUMAN-PENDING` in `STATE.md`, continue independent work, never fake completion.
9. **Scope guard.** A change must cite a PRD requirement id. P2 items are first to cut; log `DEFERRED`, never skip silently.
10. **Test tags.** Put `[REQ-ID]` in test titles. `trace-check` fails a completed phase if a P0/P1 id has no test.

**Frozen (PRD §5.1).** Ledger triggers and hash function; token-derived identity; writable allowlist; atomic repair; first-bad-seq attribution; payment immutability; 32-row receipt and `15/3/1/0`; nine tool names, annotations and schemas; `ALLOW_RESET` gate; read-only `/proof`; the 109 + 10 baseline.

**Human gates.**

| ID | Gate | Needed by |
|---|---|---|
| H1 | Rotate the leaked bearer and the current `ADMIN_TOKEN` on every host; confirm the old one is rejected | P1-01 |
| H2 | Confirm or override decisions D1–D19 (defaults apply if silent) | Start of Phase 3 |
| H3 | **DONE** — SEED Hackathon 2026 Team Pack received (Sub-Theme 03: The Kill Switch). Judges use zero-auth open MCP mode; no dual credentials needed. | P1-12, P5-01 |
| H4 | `flyctl auth` and deploy approval | P5-09 |
| H5 | Store `CHECKPOINT_KEY` as a host secret | P5-11 |
| H6 | (Optional) LLM API key for `PLANNER=llm` | P5-05 |
| H7 | Decide whether `REWIND-PROJECT-DETAILS.md` is ever committed (default: stays untracked, sanitised) | P1-02 |
| H8 | **Hackathon admin gate (mandatory to avoid disqualification):** Book and attend the mandatory mentor call, share all GitHub repos (with commit history, not .zip) with tech@seedglobaleducation.com, and submit slides + 3-minute demo video via the Google Form. | Before submission deadline |

---

## 2. Phase map

| Phase | Name | Outcome | Main source items | Size |
|---|---|---|---|---|
| 1 | Secure, freeze, align | P0 exposures closed, complete baseline locked, docs truthful, decisions and judging contract ingested | Audit P0.2, P0.3, P1.5, P2.3, P2.4, steps 1–2; blueprint Phase 1 | S–M |
| 2 | Identity, accountability, ledgered control | Principals, RBAC, ledgered quarantine, request correlation, pagination, rate limits | Audit P1.1, P1.2, P2.1, P3.1, P3.3, steps 3–4; blueprint §13 | M |
| 3 | Incident spine (no business writes) | Control chain, incident lifecycle, evidence, investigation, impact, typed plan, simulation, Lab harness | Audit steps 5–6; blueprint Phases 2–4, §23–24 | L |
| 4 | Safe recovery | Safety gate, approval, execution, verification, receipt v2, external effects, failure path, containment, second domain | Audit steps 7–10, P1.3, P1.4; blueprint Phase 5, §25–27 | L |
| 5 | Prove, expose, ship | Contract freeze, fuzz and adversarial proof, benchmark, console, checkpoints, deploy, proof pack | Blueprint Phases 6–7, §18, §23, §28–29 | L |

**Critical path:** P1 → P2-03/04/05 → P3-03/04 → P3-10 → P4-02/03/04 → P4-07 → P5-01 → P5-09 → P5-13. **Parallel lanes** are listed per phase.

---

## 3. Phase 1 — Secure, freeze, align

**Goal.** Remove P0 exposures, lock a complete baseline (including what the audit could not run), make the docs truthful, close documented holes, ratify decisions, ingest the judging contract. No new features.
**Depends on.** Nothing. **Size.** S–M.

**Entry checks**
- [ ] `git status` clean except untracked `REWIND-PROJECT-DETAILS.md`; HEAD recorded in `STATE.md`.
- [ ] `node --version` is v24.x and `npm ci` succeeds.
- [ ] `STATE.md` exists (create from the Appendix template if missing).

**Tasks**
- [ ] **P1-01 [HUMAN H1] (S)** Rotate the bearer at `REWIND-PROJECT-DETAILS.md:317` and the current `ADMIN_TOKEN` on Render and Fly; redeploy. `SEC-01`. *Gate:* a write-tool call with the old value returns HTTP 401 / `-32001`. Read the old value into a variable, never echo it:
  ```powershell
  $old = (Select-String -Path .\REWIND-PROJECT-DETAILS.md -Pattern 'Bearer\s+([0-9a-f]{32,})').Matches[0].Groups[1].Value
  curl.exe -s -o NUL -w "%{http_code}" -X POST https://<host>/mcp -H "Authorization: Bearer $old" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"release_agent","arguments":{}}}'
  ```
  Expected `401`. Any other status means the token is still accepted.
- [ ] **P1-02 (S)** Remove the literal from the document; add a HISTORICAL banner; keep it untracked (H7). `SEC-01`. *Gate:* secret-scan clean on the file.
- [ ] **P1-03 (M)** `scripts/secret-scan.mjs` over tracked files and listed docs: `Bearer` + 32+ hex, `/mcp/<16+ chars>`, `ADMIN_TOKEN=` + 16+ chars, bare 40+ hex; allowlist `src/seed.js` and `test/**` for `tok_*` fixtures. Wire into `verify:all` and `.github/workflows/verify.yml`. `SEC-01`. *Gate:* a planted fixture is caught; HEAD passes.
- [ ] **P1-04 (S)** Set `ALLOW_RESET=false` at `fly.toml:13`; mark `render.yaml` ephemeral demo-only; `/health` adds `warnings:["reset_enabled"]` when reset is on; document the local reset path. `SEC-02`, `OPS-05`. *Gate:* `test/s20`, `s29` plus a new config test.
- [ ] **P1-05 (M)** Complete the baseline the audit skipped. Against a throwaway DB path (confirm the env var in `src/config.js:38–50`) run `npm test`, `npm run test:seam`, `npm run golden-check`, `npm run demo`, `npm run mcp-smoke`; confirm CI is green on HEAD; probe the live `/health?deep=1`; confirm the runner is `node:test` (A7). Commit `baseline.json` (`inproc`, `seam`, `golden_sha256`, `hash_vector`, `migration_sha256` for 0001–0003, `nine_tools_snapshot_sha256`, `phases_done`) and `scripts/baseline-floor.mjs`. `LED-03`, `MCP-01`. *Gate:* floor script green; any shortfall fails.
- [ ] **P1-06 (S)** `test/s31-legacy-contract.test.js` names every Legacy Contract assertion (PRD §5.2) reusing existing fixtures; add only what is missing. *Gate:* green.
- [ ] **P1-07 (S)** f3 counterfactual: characterisation test asserting `15/1/1/0` over window 17 (D4). If the code disagrees, stop, log, diagnose; do not bend the code to the document. `IMP-04`.
- [ ] **P1-08 (M)** Receipt edge holes (`docs/transfer.md:670–676`): characterisation tests first, then minimal fixes: `from > to` raises typed `invalid_range`; `window_anchored:false` when the predecessor is absent; failure output reports `window_rows` and `rows_examined`. `LED-04`. *Gate:* f1 receipt hash and 32 rows unchanged; `test/s16` green.
- [ ] **P1-09 (S)** Docs truth: HISTORICAL banner on `docs/transfer.md` (atomicity now holds) and `REWIND-PROJECT-DETAILS.md` (`unit_price` is writable; net is `approved_total − discount`); README states the authority order; archive old PRD/PLAN under `docs/archive/`; install this PRD and PLAN. `D7`. *Gate:* docs check green.
- [ ] **P1-10 (S)** Truthful health: inspect shallow versus deep `get_system_health` and `GET /health`; add an additive `status` block `{service, business, evidence}`; `evidence` is `unverified` unless a deep walk ran (include `checked_through_seq`); `business` is `unknown` until a scan exists. Legacy fields untouched. `LED-05`. *Gate:* `test/s22` green; new tests prove a skipped walk is never `healthy`.
- [ ] **P1-11 (S)** Write D1–D19 into `STATE.md` as `DECIDED` or `ASSUMED`. *Gate:* every id has a line.
- [ ] **P1-12 (S)** JC-1 ready: populate `PRD.md` Appendix B with SEED Sub-Theme 03 (The Kill Switch) judging rows (8 rows) + original 10 proof items; record MCP_AUTH_MODE=open conflict resolution in `STATE.md`. Freeze all tool names (no PROVISIONAL labels); enforce plain-English descriptions for AI-assistant discoverability (MCP-02). `D17`, `MCP-07`.
- [ ] **P1-13 (S)** `scripts/trace-check.mjs`: every P0/P1 id in completed phases appears as `[ID]` in a test title; driven by `baseline.json.phases_done`. `NFR-06`. *Gate:* self-test passes.

**Verification checks**
- [ ] V1.1 `git grep -nE "Bearer [0-9a-f]{32,}"` finds nothing in tracked files; scan script agrees.
- [ ] V1.2 Old token rejected live (human-confirmed, noted in `STATE.md`).
- [ ] V1.3 `golden-check`, `demo`, `mcp-smoke` match `GOLDEN/`; results recorded.
- [ ] V1.4 Test counts ≥ 109 / 10 plus new tests; floor recorded.
- [ ] V1.5 `fly.toml` has `ALLOW_RESET=false`; health warns when reset is on.
- [ ] V1.6 Hash test vector and migrations 0001–0003 checksums unchanged.
- [ ] V1.7 Both historical docs carry the banner; README shows the authority order.
- [ ] V1.8 Demo open mode (`MCP_AUTH_MODE=open`) smoke test: zero 401/403 on all tools; built-in `demo-operator`/`demo-approver` principals recorded in control_events with `warnings: ["open_hackathon_mode"]`.

**Exit gate (all true)**
- [ ] `npm test` ≥109 pass, 0 fail · `npm run test:seam` ≥10 pass · `npm run golden-check` · `npm run mcp-smoke` · `npm run verify:all`
- [ ] `node scripts/secret-scan.mjs` · `node scripts/baseline-floor.mjs` · `node scripts/trace-check.mjs`
- [ ] `STATE.md`: Phase 1 lines done, decisions logged, `HUMAN-PENDING` items listed. Set `phases_done:[1]`.

**Rollback.** One commit per task; revert the task commit. Token rotation is safe and irreversible by design.
**Phase complete when** no credential-shaped string remains, the full baseline (including the audit-skipped suites) is locked, docs are truthful, the three documented holes are closed or characterised, decisions are logged, and JC-1 is received or logged `ASSUMED`.

---

## 4. Phase 2 — Identity, accountability, ledgered control

**Goal.** Answer "who did, approved or read what" and put quarantine into the ledger without altering ledger semantics.
**Depends on.** Phase 1 exit. **Size.** M.
**Lanes.** A: P2-01 → 02 → 03 → 04 (sequential). B: P2-06, 07, 08 (after 03). C: P2-05 (after 04). D: P2-09, 10, 11 (after 03). P2-12 throughout.

**Entry checks**
- [ ] Phase 1 exit gate green and recorded.

**Tasks**
- [ ] **P2-01 (S)** Migration 0004: `principals` (id, name, role, token_hash, active, created_at, last_used_at), `request_log` (request_id, principal_id, tool, first_seq, last_seq, ts). `SEC-03`, `OPS-01`.
- [ ] **P2-02 (M)** `src/principals.js` and `scripts/principals.mjs` (create, list, rotate, deactivate); hash with `tokens.js`; bootstrap admin principal from `ADMIN_TOKEN`; role validation. `SEC-03`.
- [ ] **P2-03 (M)** Refactor `authorize` in `src/mcp.js`: token → principal (header or path), tool × role matrix, **`MCP_AUTH_MODE`** (`open` for demo: zero auth on all tools, maps unauthenticated calls to built-in `demo-operator`/`demo-approver` principals; `bearer` for prod/lab: full RBAC with 401/403), typed denials, element-wise batch check preserved; the five legacy write tools keep their 401 / `-32001` behaviour in prod/lab. `SEC-04`, `SEC-06`, `SEC-08`. *Gate:* matrix test (prod/lab), zero 401/403 smoke test (demo open mode), `seam/04` green.
- [ ] **P2-04 (M)** Populate `request_log`: capture ledger head before and after each `tools/call` (the handler is synchronous, so the range is exact); add `principal_id` and `request_id` to `get_action_log` rows (additive). `OPS-01`, `LED-08`. *Gate:* two principals act → distinct attribution.
- [ ] **P2-05 (M)** System actors and ledgered quarantine. First run `npm run demo` and `golden-check` and inspect the demo script for quarantine before repair (A5). Derive system-actor tokens (`AG-REPAIR`, new `AG-CONTROL`) from a server secret at boot; add `agents.status` to `TABLE_COLUMNS`; route `quarantine_agent` and `release_agent` through `gateway.write`. If seqs in a golden flow would shift, stop, apply D15 (golden v2 for that flow, v1 retained), log. `LED-02`, `SEC-10`. *Gate:* `get_action_log` shows the status change; `verify-chain` OK; golden v1 unchanged; `test/s28` updated deliberately.
- [ ] **P2-06 (S)** `get_action_log` cursor pagination (`after_seq`, `limit` ≤ 200, `next_cursor`). `LED-08`. *Gate:* a legacy call is byte-identical.
- [ ] **P2-07 (S)** Accept a validated `X-Request-Id` (`[A-Za-z0-9_-]{8,64}`) or generate one; echo as a response header and in logs; add `_meta.request_id` to `tools/call` results (additive). `OPS-01`.
- [ ] **P2-08 (S)** Redact bearer values and `/mcp/<secret>` in `src/log.js`; `MCP_PATH_TOKEN` flag (off outside demo). `SEC-07`, `D14`. *Gate:* redaction test over every log event type.
- [ ] **P2-09 (M)** Token-bucket rate limiter per principal (IP fallback), injectable clock, typed `rate_limited` (HTTP 429, JSON-RPC `-32002`), per-profile limits. `SEC-09`.
- [ ] **P2-10 (S)** Seed profiles `demo` and `none`; startup refuses `prod` with reset or faults; shrink the secret-scan allowlist. `SEC-10`, `SEC-02`.
- [ ] **P2-11 (S)** `test/arch.test.js` v1: rule 1 (only gateway and migrations write `ledger`), rule 6 (handlers do no direct writes), rule 7 stub. `LED-01`.
- [ ] **P2-12 (M)** Tests `s32…` and `seam/06-principals.seam.mjs`, each tagged: principal CRUD and rotation, RBAC matrix, batch smuggling, inactive principal, distinct attribution, pagination, rate limit, redaction, seed profiles.

**Verification checks**
- [ ] V2.1 The old admin token still works as the bootstrap principal; a rotated token does not.
- [ ] V2.2 No tool schema accepts `agent_id` or `principal_id`.
- [ ] V2.3 Reads work open (demo) and bearer (prod) on every read tool.
- [ ] V2.4 A legacy `get_action_log` call matches golden byte for byte.
- [ ] V2.5 The chain verifies after quarantine and release; seam S2 still reports tamper at seq 12.
- [ ] V2.6 Captured logs from a full test run contain no synthetic secret.
- [ ] V2.7 `trace-check` passes with `phases_done:[1,2]`.

**Exit gate (all true)**
- [ ] Baseline floor · `golden-check` (v1) · `mcp-smoke` · `seam/04` and `seam/06` · `trace-check` · `verify:all` · secret-scan. Set `phases_done:[1,2]`.

**Rollback.** Migration 0004 is additive; `MCP_READS` and limiter flags revert behaviour; revert task commits; restore the pre-change golden only if D15 was invoked and logged.
**Phase complete when** two principals produce distinct, queryable attribution; quarantine is in the hash-chained record; every request correlates to its ledger rows; no secret reaches a log; all Phase 2 ids are tagged in tests.

---

## 5. Phase 3 — Incident spine (no business writes)

**Goal.** A complete incident moves from detection to a validated, simulated plan with zero business writes, proven by an unchanged ledger head. The Lab proves detection comes from observable evidence, not an answer key.
**Depends on.** Phase 2 exit. **Size.** L.
**Lanes.** A: P3-01 → 02 → 03 → 04. Then B: P3-05 → 08. C: P3-06, 07, 09. D: P3-12. Then E: P3-10 → 11. Then F: P3-13, 14.

**Entry checks**
- [ ] Phase 2 exit gate green; `STATE.md` lists decision D19 and D15 status.

**Tasks**
- [ ] **P3-01 (S)** Characterise write paths: are `incidents` and `alerts` written inside `gateway.write`, and how does `repair()` insert its incident row? Record the finding in `STATE.md` (A4); characterisation tests first. `INC-01`.
- [ ] **P3-02 (M)** Migration 0005: `control_events` plus append-only triggers (copy the 0003 pattern), additive `incidents` columns (`state`, `alert_id`, `parent_incident_id`, `fault_key`, `policy_version`, `rule_versions`, `opened_seq`, `basis_seq`, `owner`, `next_step`), `scan_runs`, `integration_events`, `evidence_items`. Migrations 0001–0003 untouched. `LED-06`.
- [ ] **P3-03 (M)** `src/control.js`: sole writer; canonical JSON; `hash = sha256(canonical(event) + prev_hash)`; `scripts/verify-control-chain.mjs` with no `src/` import; `seam/07-control-tamper.seam.mjs` mirroring seam S2. `LED-06`. *Gate:* tamper at event N reported at N.
- [ ] **P3-04 (M)** `src/engine/incidents.js`: PRD §12 state machine, guards, `illegal_transition`; create the incident at alert-open inside the gateway transaction as derived state (like alerts, not a ledger row); `fault_key` = (alert, `first_bad_seq`); pin policy and rule versions; one control event per transition. `INC-01..04`. *Gate:* exhaustive state × event matrix; a reopened alert creates a second linked incident; f1 ledger rows unchanged (seq 10–28).
- [ ] **P3-05 (M)** `src/engine/evidence.js`: `ledgerToEnvelope`, idempotent ingest on (source_system, source_event_id), stale and duplicate rejection, `unknown` marking, evidence states; authority map in `src/domains/invoice.js`. `EVD-01..03`, `INC-04`.
- [ ] **P3-06 (M)** `src/domains/index.js` interface and invoice pack wrapping existing rules, repair and attribution with no behaviour change; rules versioned `id@v`. `DET-03`. *Gate:* `test/s04`, `s06`, `s07` unchanged.
- [ ] **P3-07 (M)** Detection: failing test for upstream-change re-evaluation, then fix; `reconcile_world` with `scan_runs`; business status `unknown` until a scan exists (feeds the P1-10 block); detection output schema. `DET-01`, `DET-02`, `DET-04`.
- [ ] **P3-08 (M)** `src/engine/investigate.js`: report schema and validator (no fact without evidence ids), timeline including later writes by other agents, contradictions, gaps, `state_trusted`, next queries; attribution v2 with `causality`; legacy `attribute()` untouched. `EVD-04`, `EVD-05`.
- [ ] **P3-09 (M)** `src/engine/impact.js`: edge builder (confirmed, derived, inferred), bounded traversal with a truncation flag, scope and `preserve_set`, table and graph output. `IMP-01..03`, `IMP-05`. *Gate:* f1 scope includes `PAY-1042` as an external effect.
- [ ] **P3-10 (M)** `src/engine/plan.js`: JSON Schema, canonical `plan_hash`, action allowlist, deterministic planner for S-01..S-03 (f1 equals four steps in order), `basis_seq` and entity versions (last seq touching the entity), strategy enum. `PLN-01..05`.
- [ ] **P3-11 (S)** `src/engine/simulate.js`: run the executor inside a transaction that always rolls back; return diff and invariants; assert head seq and hash unchanged. `PLN-06`.
- [ ] **P3-12 (L)** Lab harness `src/lab/{runner,faults,providers,truth}.js`: injectable clock and ids; boundary adapter `refLookup` for PO rate and quantity behind `LAB_FAULTS`; scenario B-01; ground truth in a separate file; clean and faulted twin runs; `compare_runs`; 50 seeded clean runs produce 0 alerts; startup refuses `prod` with faults. `LAB-01..04`, `DET-05`.
- [ ] **P3-13 (M)** MCP surface (provisional names): `get_capabilities`, `list_incidents`, `get_incident`, `investigate_incident`, `analyze_impact`, `propose_plan`, `simulate_plan`, `reconcile_world`, `compare_runs`; envelope, typed errors, annotations, pagination; `tools/list` snapshot (nine frozen plus new). `MCP-02`, `MCP-03`, `MCP-05`, `MCP-06`.
- [ ] **P3-14 (M)** Tests `s39…` and seams, tagged: state matrix, control-chain tamper, investigation validator, impact bounds, plan-hash determinism, simulation no-persist, dependent re-evaluation, envelope shape, clean-run false positives; architecture rules 2 and 3.

**Verification checks**
- [ ] V3.1 For f1, after `investigate → analyze_impact → propose_plan → simulate_plan` the ledger head seq and hash equal their pre-call values; only control tables changed.
- [ ] V3.2 The f1 plan is exactly `qty 180→40`, `net 81000→16200`, `tax 14580→2916`, `payable 95580→19116`, in that order.
- [ ] V3.3 Legacy `attribute()` and `rollback_agent` outputs match golden v1.
- [ ] V3.4 Same scenario, seed and fixed clock → identical `plan_hash` and control-chain head across three runs.
- [ ] V3.5 Detector and investigator modules do not import `src/lab/truth.js`.
- [ ] V3.6 Repeating or reordering the new read tools leaves state unchanged and creates no duplicate incident.
- [ ] V3.7 `get_capabilities` lists limitations and unsupported operations (no overclaim).
- [ ] V3.8 The clean twin raises zero alerts in 50 seeded runs.

**Exit gate (all true)**
- [ ] Baseline floor · golden v1 · `mcp-smoke` · `verify-control-chain` · seam 07 · `trace-check` · `verify:all` · secret-scan. Set `phases_done:[1,2,3]`.

**Rollback.** Migrations additive; new tools sit behind the registration list; revert task commits.
**Phase complete when** an incident goes from detection to a validated plan with no unsafe writes, every fact cites evidence, blast radius is computed with provenance, and clean and faulted twins run reproducibly.

---

## 6. Phase 4 — Safe recovery

**Goal.** One scenario repaired end to end with independent verification and a durable receipt; failure, ambiguity, duplicates and concurrency handled; generality proven on a second domain.
**Depends on.** Phase 3 exit. **Size.** L.
**Lanes.** A: P4-01 → 02. Then B: P4-03 → 04. C: P4-05. Then D: P4-06 → 07. E: P4-08, 09, 10. F: P4-11 (parallel from P4-02). Then G: P4-12, 13, 14.

**Entry checks**
- [ ] Phase 3 exit gate green; plan schema and control chain stable.

**Tasks**
- [ ] **P4-01 (M)** `policies` table, default policy document with content hash, risk rubric (PRD §11), modes, policy pinned per incident, audited changes. `SAF-03`, `SAF-04`, `INC-05`.
- [ ] **P4-02 (M)** `src/engine/safety.js`: pure `evaluate`, fourteen named checks, six outcomes, evidence sufficiency; table-driven pass and fail test per check. `SAF-01`, `SAF-02`, `SAF-05`.
- [ ] **P4-03 (M)** `approve_plan`, `reject_plan`, revision: role `approver`, principal distinct from the proposer, hash match, freshness, TTL (default 24 h); approval recorded as a control event bound to `plan_hash`. `SEC-05`. *Gate:* self-approval refused at engine and MCP; a mutated plan voids the approval.
- [ ] **P4-04 (L)** `src/engine/execute.js` and `execute_plan`: verify hash, approval, freshness; claim a unique idempotency key; `BEGIN IMMEDIATE`; call `repair()` with an optional `{incident_id, plan_hash, approval_id}` (identical behaviour when absent); recheck preconditions and versions inside the transaction; stale → `stale_plan`; allowlisted executors only. `EXE-01..05`. *Gate:* f1 through the new flow writes ledger rows seq 29–32 with the Legacy Contract values and `15/3/1/0`.
- [ ] **P4-05 (M)** `external_effects`, `mark_effect_resolved`, record `PAY-1042`; simulated provider saga (intent, call, store, query on ambiguity, retry only if idempotent). `EXE-06`, `EXE-07`. *Gate:* the payment row is untouched in every flow.
- [ ] **P4-06 (M)** `src/engine/verify.js`: independent re-read; outcomes; checks for postconditions, invariants, no duplicates, later writes preserved, harmful queued actions stopped, chain integrity; `verify_incident`. `VER-01`, `VER-02`.
- [ ] **P4-07 (M)** Receipt v2 (`recovery_receipts`), `get_receipt`, offline `scripts/verify-receipt.mjs`, golden v2 for the new f1 flow, v1 untouched, compensation-wording guard. `VER-03..06`.
- [ ] **P4-08 (M)** Failure path: test-only forced-failure hook; persist outcome first; re-read; stale marking; loop limits (3 per incident, 2 per action); strategy ladder; `recovery_attempts`; original history intact. `EXE-08`.
- [ ] **P4-09 (M)** Escalation: package schema, durable `escalated` with owner and next step, `escalate_incident`; import rules enforced. `ESC-01..03`.
- [ ] **P4-10 (M)** Containment: quarantine as a plan strategy through the ledgered path; `block_action_class` switch distinguishing stop-new from drain-queued; verify that a blocked write is refused. `ESC-04`.
- [ ] **P4-11 (L)** Commerce pack (migration 0009, `src/domains/commerce.js`, simulated provider with a timeout mode): rules for order total versus line snapshots, projection versus movements, refund ≤ refundable, one refund per key; edges, authority map, executors, verifiers; scenarios C-01..C-03 (C-04 is the P2 cut-line). `LAB-05`.
- [ ] **P4-12 (L)** Fault-matrix runner for S-01..S-03, B-01..B-09, C-01..C-03: expected detection, scope, strategy, final state, preserved records, verification, escalation; one test per id. `LAB-06`, `DET-06`.
- [ ] **P4-13 (M)** Concurrency and duplicates: two concurrent `execute_plan` → one effect; repeated approve; execute before approve → `illegal_transition`; stale plan; version change mid-flight. `EXE-03`, `EXE-04`.
- [ ] **P4-14 (S)** Safety suite: the nine named tests (SAF-06) and architecture rules 4 and 5. `SAF-06`.

**Verification checks**
- [ ] V4.1 Legacy `rollback_agent` path unchanged (golden v1); new f1 path ledger rows equal; receipt v1 has 32 rows; receipt v2 verifies offline; payment untouched.
- [ ] V4.2 `verified` is impossible when any postcondition lacks evidence.
- [ ] V4.3 In every mode, medium and high risk never execute without approval.
- [ ] V4.4 Ambiguous timeout: no second dispatch; `outcome_unknown` until reconciled.
- [ ] V4.5 Stale inventory: the later legitimate sale remains in the final state (C-02).
- [ ] V4.6 Forced failure: attempt recorded, never more than 3 attempts, escalation durable, original incident intact.
- [ ] V4.7 Three reruns with fixed seed and clock produce identical receipt hashes.
- [ ] V4.8 Auto-repair runs only for low risk in `controlled_recovery` (C-02); money paths always require approval.
- [ ] V4.9 Escalation and planner modules do not import `execute` or `gateway`; verifier does not import `execute`.

**Exit gate (all true)**
- [ ] Baseline floor · golden v1 and v2 · `mcp-smoke` · seam suites · `verify-receipt` and both chain verifiers · `trace-check` · `verify:all` · secret-scan.
- [ ] Release criteria 1–8 (PRD §19) pass in tests. Set `phases_done:[1,2,3,4]`.

**Rollback.** `ENGINE_EXECUTE` flag (on in lab and demo, off in `prod` until Phase 5 deploy); migrations additive; revert task commits.
**Phase complete when** one scenario is repaired end to end with an independent verdict and receipt, duplicates and stale plans cannot cause a second effect, a failed repair escalates without looping, and the commerce pack passes through the same engine code.

---

## 7. Phase 5 — Prove, expose, ship

**Goal.** Freeze the judge contract, prove robustness and adversarial performance against baselines, ship the console, deploy hardened, produce the proof pack.
**Depends on.** Phase 4 exit. **Size.** L.
**Lanes.** A: P5-01 → B: P5-02. C: P5-03, 04. D: P5-06, 07. E: P5-08, 11. Then F: P5-09. Then G: P5-10, 12, 13. P5-05 is optional and last.

**Entry checks**
- [ ] Phase 4 exit gate green. JC-1 received, or an `ASSUMED` line exists and the freeze task is explicitly marked blocked.

**Tasks**
- [ ] **P5-01 (M)** JC-1 done: audit every tool's plain-English name, description, and schema for AI-assistant discoverability (MCP-02); run end-to-end live test using a real AI assistant (Claude/ChatGPT) and MCP Inspector against the open `/mcp` endpoint. Tool names already frozen (no PROVISIONAL labels). `MCP-07`, `MCP-02`.
- [ ] **P5-02 (M)** Judge-robustness suite: seeded fuzz over every tool (order, repeats, malformed input, unknown ids, concurrency, oversize payloads); assert no crash, chains verify, only typed errors, idempotent replays. `MCP-04`.
- [ ] **P5-03 (L)** Adversarial validation: hidden variants from `HIDDEN_SEED`; scoring harness computes M2–M8 using ground truth the engine cannot see; thresholds enforced. `LAB-07`.
- [ ] **P5-04 (M)** Baseline benchmark over the matrix: no recovery, blind snapshot restore, naive inverse, rule-only repair, unguarded proposal (replayed fixture). Generate `reports/benchmark.md` (an output artifact, not state).
- [ ] **P5-05 (M, P2 cut-line)** `Planner` interface, `ReplayPlanner`, optional `LlmPlanner` behind `PLANNER=llm` (default off); schema-constrained output, evidence ids only, no secrets in prompts; tests use recorded fixtures (no network in CI); garbage and malicious fixtures rejected by schema, allowlist and safety gate. `PLN-07`. If skipped, log `DEFERRED`.
- [ ] **P5-06 (L)** Console and `/api/*`: static, no build step; pages per `DSH-02`; preview invalidates on state change; honest empty/loading/error states; table alternative for the graph; keyboard operability; CSP with no external requests; approve via console equals approve via MCP. `DSH-01..05`.
- [ ] **P5-07 (S)** Finish observability: correlation ids across tool, engine, control events and receipt; log schema test; three statuses shown in the console. `OPS-01`.
- [ ] **P5-08 (M)** `scripts/backup.mjs` (backup, restore) with chain verification after restore; Fly volume snapshot procedure. `OPS-04`.
- [ ] **P5-09 [H4] (M)** Profiles, CI, deploy: extend `verify.yml` (all suites, secret-scan, floor, trace-check, container seam on Linux); `fly deploy --remote-only` for `prod` (`ALLOW_RESET=false`, `SEED_PROFILE=none`, `MCP_AUTH_MODE=bearer`); **separate throwaway demo app for resets with `MCP_AUTH_MODE=open`, `ALLOW_RESET=true`, `LAB_FAULTS=on`, public HTTPS `/mcp` (Streamable HTTP)**; post-deploy verifier checks `/health?deep=1` shows three statuses, `tools/list` matches snapshot, `get_capabilities` answers, **zero 401/403 on demo endpoint when called with no Authorization header**. `OPS-02`, `OPS-03`, `SEC-02`.
- [ ] **P5-10 (M)** Proof pack: extend read-only `/proof` with receipts and checkpoints; update `DEMO.md` with ten-item judge walkthrough highlighting **clean-vs-faulted `compare_runs` diff (B-01/C-01)** and **pre-dispatch Kill Switch (B-05)** using zero-auth MCP calls — demo does not revolve only around f1 (PAY-1042 already paid). `MCP-07`, M9.
- [ ] **P5-11 [H5] (M)** Integrity checkpoints: HMAC-signed ledger and control heads at each receipt and on a schedule; `/proof/checkpoints`; offline verifier with `CHECKPOINT_KEY`. `LED-07`.
- [ ] **P5-12 (S)** Finalise docs: README, PRD Appendix B and trace, known limitations, decision register closed in `STATE.md`.
- [ ] **P5-13 (S)** `npm run accept` runs every gate and prints the §8 checklist; tag `v2.0.0-slice`.

**Verification checks**
- [ ] V5.1 Fuzz run (fixed seed) ends with both chains verifying and every error typed.
- [ ] V5.2 Hidden-variant recall ≥ 0.9; clean precision 1.0; later writes preserved 100%; duplicate effects 0.
- [ ] V5.3 Benchmark report shows each baseline's failure cases and where Rewind is safer, without claiming it always wins.
- [ ] V5.4 Console approve and MCP approve produce identical control events (apart from channel).
- [ ] V5.5 Console HTML makes no external request; keyboard-only run completes an approval.
- [ ] V5.6 Restore on a temp DB passes both chain verifiers.
- [ ] V5.7 Live: `prod` rejects the old token, refuses reset and faults; the demo instance permits them.
- [ ] V5.8 Offline checkpoint verifier detects a rewritten chain given an earlier checkpoint.

**Exit gate (all true)**
- [ ] `npm run accept` green · CI green on the branch · post-deploy verifier green on `prod` (`https://rewind-ledger.fly.dev` unless H4 changes the app) and on the demo instance.
- [ ] Metrics M1–M10 recorded in `STATE.md`. Set `phases_done:[1,2,3,4,5]`.

**Rollback.** Redeploy the previous Fly release; feature flags `ENGINE_EXECUTE`, `PLANNER`, console route; revert task commits.
**Phase complete when** every judging-spec requirement maps to a tool and a test, robustness and adversarial thresholds hold, `prod` is hardened and verified live, a judge can retrieve all ten proof items through MCP, and the acceptance run is green.

---

## 8. Final acceptance (program complete)

**First-slice release criteria (PRD §19).**
- [ ] 1 Clean run not falsely flagged — `[DET-05]` 0/50
- [ ] 2 Faulted run detected from observable evidence — `[LAB-02]`, `[LAB-04]`
- [ ] 3 Unrelated valid changes preserved — `[EXE-05]`, `[IMP-03]`
- [ ] 4 Duplicate tool calls create no duplicate effect — `[EXE-03]`, `[MCP-04]`
- [ ] 5 Ambiguous outcomes reconciled, not retried blindly — `[EXE-07]`, `[SAF-05]`
- [ ] 6 Failed repair neither erases the incident nor loops — `[EXE-08]`
- [ ] 7 High-risk actions never execute outside policy — `[SAF-01]`, `[SAF-03]`
- [ ] 8 Final state independently verified or labelled inconclusive or failed — `[VER-01]`, `[VER-02]`
- [ ] 9 A judge can verify each claim through MCP — `[MCP-06]`, `[MCP-07]`
- [ ] 10 Scenario resets and reruns reliably — `[LAB-01]`, `[NFR-01]`

**Judge-visible proof retrievable through MCP.**
- [ ] Agent input and source evidence · [ ] attempted action with before/after · [ ] invariant that flagged it · [ ] evidence for the likely cause · [ ] affected records · [ ] proposed repair and why it beats snapshot restore · [ ] policy decision · [ ] actual action result including ambiguity · [ ] independent verification · [ ] receipt tying it together

**Baseline and honesty.**
- [ ] `npm test` ≥109 and `npm run test:seam` ≥10 green, floor never lowered
- [ ] golden v1 byte-identical; golden v2 present
- [ ] No frozen item changed (PRD §5.1)
- [ ] No `verified` without evidence; no "undone" claim for any external effect
- [ ] Every P0/P1 requirement has a tagged test (`trace-check`)

---

## 9. Source coverage map (nothing dropped)

**Audit findings and sequence**

| Source item | Where |
|---|---|
| P0.1 product is not the described product | Phases 3–5; D1 in P1-11 |
| P0.2 leaked token | P1-01, P1-02, P1-03 |
| P0.3 `ALLOW_RESET=true` in `fly.toml` | P1-04, P2-10, P5-09 |
| P1.1 shared admin secret, open reads | P2-01..04, P2-08 |
| P1.2 quarantine not ledgered | P2-05 |
| P1.3 repair is invoice-specific | P3-06, P3-10, P4-04, P4-11 |
| P1.4 no external-effect handling | P4-05 |
| P1.5 documentation drift | P1-09 |
| P2.1 no pagination | P2-06 |
| P2.2 alert collapses faults | P3-04 (`fault_key`) |
| P2.3 receipt edge holes | P1-08 |
| P2.4 f3 not gated | P1-07 |
| P3.1 fixture tokens in source | P2-05, P2-10 |
| P3.2 ephemeral Render | P1-04, P5-09 |
| P3.3 no request or correlation ids | P2-04, P2-07, P5-07 |
| P3.4 suite does not cover orchestrator | P3-14, P4-12..14, P5-02, P5-03 |
| Steps 1–2 freeze, rotate | P1-05, P1-01..04 |
| Steps 3–4 identity, ledgered quarantine | P2-01..05 |
| Steps 5–6 incident machine, plan | P3-04, P3-10 |
| Steps 7–8 approval, execute through `repair()` | P4-03, P4-04, P4-07 |
| Step 9 external-effect record | P4-05 |
| Step 10 second vertical slice | P4-11, P4-12 |
| Decisions 1–8 | P1-11 (D1–D8) |
| Preserve list 1–11 | PRD §5.1, protocol §1 item 4, P1-05, P2-11 |
| Open questions (buyer, prevention, latency) | D18, ESC-04 and `block_action_class`, NFR-03 |

**Blueprint sections**

| Blueprint | Where |
|---|---|
| §1–2 vision, decisions | PRD §1–§6, §17 |
| §3 Lab, Engine, Dashboard | Lab P3-12, P4-11; Engine P3–P4; Console P5-06; storefront UI deferred (D9) |
| §4 architecture, envelope, orchestrator | P3-04, P3-05, P3-06 |
| §5 detection | P3-07, P3-05 |
| §6 investigation | P3-08 |
| §7 impact, counterfactual | P3-09, P1-07 |
| §8 plan, simulation, freshness | P3-10, P3-11 |
| §9 safety, autonomy | P4-01, P4-02 |
| §10 strategies | P3-10 (enum), P4-04, P4-05, P4-08, P4-10 |
| §11 safe execution | P4-04, P4-05, P4-08 |
| §12 verification, receipts | P4-06, P4-07 |
| §13 integrity, observability, secrets | P1-10, P2-07, P2-08, P3-03, P5-07, P5-11 |
| §14 stack | D10, D11, D12 |
| §15 data model | PRD §9, migrations 0004–0009 |
| §16 dashboard pages | P5-06 |
| §17 scenarios 17.1–17.8 | 17.1 → B-01/C-01; 17.2 → C-03; 17.3 → C-02; 17.4 and 17.5 → B-05 and C-04 (cut-line); 17.6 → B-03; 17.7 → B-09; 17.8 → B-07 |
| §18 testing, baselines, safety tests | P3-12, P4-12, P4-14, P5-03, P5-04 |
| §19 roadmap Phases 1–8 | 1 → P1 (audit already done); 2 → P3-12, P4-11; 3 → P3-02..05; 4 → P3, P4; 5 → P4; 6 → P5-06; 7 → P5-02..04; 8 → backlog |
| §20 principles | PRD Appendix A |
| §21 capability map, 11-step slice | PRD Appendix C; P3–P5 |
| §22 glossary | Blueprint §22 stays the glossary |
| §23 MCP contract | P3-13, P5-01, P5-02 |
| §24 fault injection | P3-12, P4-12, P5-03 |
| §25 decision graph | PRD §12; P4-08, P4-09 |
| §26 action classes | PLN-01 `action_class`; P4-05, P4-10; VER-04 |
| §27 evidence authority | P3-05, P4-02, B-06 |
| §28 slice, exit criteria | §8 above |
| §29 open decisions | H3, P1-12, P5-01 |

---

## 10. Deferred backlog (post-program, not silently dropped)

Integrations beyond the two packs (blueprint Phase 8) · multi-tenancy · Postgres behind the repository seam · real payment, email and shipping providers · storefront UI · LangGraph · OpenTelemetry · graph database · queue and workers · advanced counterfactual replay · model routing and cost controls · tenant-level privacy and retention policy · disaster-recovery automation beyond backup and restore.

---

## Appendix — `STATE.md` template (one file, edit in place)

```
# STATE
## Now
phase: 1 | task: P1-01 | branch: <name> | head: <sha> | updated: <date>
## Baseline floor
inproc: 109 | seam: 10 | golden_sha256: <hash> | phases_done: []
## Done
P1-02 <sha> <date>
## Failed-log
<task> | tried: <approach> | why failed: <root cause>
## Human
H1 HUMAN-PENDING | H3 HUMAN-PENDING
## Decisions
D1 DECIDED|ASSUMED <text>
## Deferred
<id> <reason>
## Metrics
M1..M10: <values after Phase 5>
```
