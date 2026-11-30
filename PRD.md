# Rewind — Product Requirements Document

| | |
|---|---|
| **Version** | 2.0 (execution draft) |
| **Date** | 2026-11-30 |
| **Baseline** | HEAD `ec09b21`, tree clean, `npm test` 109/109, `npm run test:seam` 10/10, Node v24.18.0 |
| **Sources** | `rewind-audit.md` (read-only audit, 2026-11-30) · `Rewind_future_updated.md` (blueprint, 2026-11-30) |
| **Supersedes** | PRD.md v1 (invoice-ledger demo). v1 behaviour survives as the Legacy Contract (§5.2) and must not regress |
| **Companions** | `PLAN.md` (how, when, checks) · `STATE.md` (the one living state file) |

**Authority order.** (1) Code and passing tests define what exists. (2) This PRD defines what must be built. (3) Blueprint prose is rationale, not spec. (4) `docs/transfer.md` and `REWIND-PROJECT-DETAILS.md` are historical and untrusted.

**IDs.** Requirements are `GROUP-NN`. **P0** = required for the judge-ready slice. **P1** = ships in this program. **P2** = cut-line: may be deferred, but must be logged `DEFERRED` in STATE.md, never silently dropped. `Ph` = phase in `PLAN.md`.

---

## 1. Summary

Rewind today is a finished, deterministic demo of one idea: an append-only, hash-chained write ledger for invoice money fields, with rule-based detection, first-bad-write attribution, and field-level repair that never rewrites a payment. It is not a recovery orchestrator. No incident lifecycle, approval, plan object, per-caller identity, blast-radius analysis, escalation, or external-effect handling exists (audit §1, §3.6).

The target is a **general-purpose recovery orchestrator for AI-driven operations**. It detects what happened, establishes what can be proven, scopes the impact, proposes a typed plan, authorises it through a deterministic safety gate, executes narrowly, verifies independently, and issues a receipt that states what it can and cannot prove. The ledger, hash chain, token-derived identity and atomic repair are the foundation and stay unchanged.

The distance between the two is a product, not a patch (audit §1). This PRD defines that product and the smallest slice that proves it.

## 2. Product definition

Four parts, kept separate:

| Part | Role |
|---|---|
| **Engine** | Incident lifecycle, evidence, investigation, impact, planning, safety gate, execution, verification, receipts. Application-independent; domains plug in as packs. |
| **MCP boundary** | The public product surface for judges and agents. Stable tools, structured outputs, typed errors. No tool bypasses the engine's policy gate. |
| **Lab** | Headless, resettable, deterministic environment: domain packs, simulated providers, boundary fault injection, clean-vs-faulted runs. |
| **Console** | Operator UI that explains and controls recovery. It is a client of the engine, never a second implementation. |

**Rewind is:** a recovery orchestrator, an evidence-driven system, a safe-action coordinator, a verification system, and a system with six distinct responses (undo, compensate, recompute, reconstruct, contain, escalate).

**Rewind is not:** a promise that every external action can be reversed; a replacement for a source system's authoritative data; a guarantee that an LLM's causal story is right; a universal connector; or a snapshot-restore tool that discards legitimate later work.

## 3. Current state versus target

| Capability | Today (audit-verified) | Target | Reqs |
|---|---|---|---|
| Ledger + hash chain | Append-only, tamper detected at exact seq, offline verifier | Unchanged; plus control-plane chain and checkpoints | LED-03, LED-06, LED-07 |
| Identity | Token → agent on ledger writes; one shared admin secret; reads open | Principals, roles, deny-by-default RBAC, distinct approver | SEC-03..06 |
| Quarantine | Direct `UPDATE agents.status`, not in the ledger | Ledgered through the gateway | LED-02 |
| Incident | Row written at end of `repair()` | Real lifecycle from alert-open, per repair attempt | INC-01..05 |
| Detection | Seven invoice rules, touched entity only | Versioned rules, dependent re-evaluation, scheduled scan, honest coverage | DET-01..06 |
| Attribution | `first_bad_seq`, confidence 1.0/0.8/0.5 | Plus causality grading and evidence-linked investigation | EVD-01..06 |
| Impact | Counterfactual `15/3/1/0`, invoice→PO→receipt joins | Bounded graph with provenance, preserve-set | IMP-01..05 |
| Repair | Atomic, invoice-specific, no plan, no approval | Typed plan → safety gate → approval → idempotent execution | PLN, SAF, EXE |
| External effects | Payment left alone; text note only | First-class `external_effects` object and saga handling | EXE-06, EXE-07 |
| Verification / receipt | Chain verification; documented edge holes | Independent outcome verification; receipt v2 binds the decision | VER-01..06, LED-04 |
| Health | Shallow and deep snapshots | Three statuses: service, business, evidence | LED-05 |
| MCP surface | Nine tools, tools only | Nine frozen + additive incident/plan/approval tools, envelope, typed errors | MCP-01..08 |
| Lab | Scripted fixtures f1/f2/f3 | Boundary-injected faults, clean/faulted twins, second domain | LAB-01..07 |
| UI | Read-only `/` and `/proof` | Operator console | DSH-01..05 |
| Ops | No pagination, rate limit, request ids, backup | All present | LED-08, SEC-09, OPS-01..06 |

## 4. Goals, non-goals, success metrics

**Goals**
- G1. Preserve and extend the verified ledger core; never regress the 109 + 10 baseline.
- G2. Make recovery an auditable lifecycle: incident → investigation → impact → plan → approval → execution → verification → receipt.
- G3. Keep every decision deterministic and attributable to a named principal.
- G4. Prove generality with a second, non-invoice domain through the same engine code.
- G5. Make a judge able to verify every claim through MCP alone, including off-happy-path call sequences.
- G6. Be honest: separate fact from inference, attempted from verified, unknown from failed.

**Non-goals (this program)**
- NG1. No rewrite of the ledger, hash function, or repair algorithm.
- NG2. No change to the nine tool names or the Legacy Contract numbers.
- NG3. No LLM in the default decision path (optional planner only, default off, always gated).
- NG4. No multi-tenancy, real payment/email/shipping providers, Postgres, LangGraph, OpenTelemetry, graph database, queue, or microservices.
- NG5. No storefront UI; the Lab is headless (D9).
- NG6. No claim that any external effect was undone when it was only compensated or documented.
- NG7. No integrations beyond the two domain packs (blueprint Phase 8 is backlog).

**Success metrics** (measured by the acceptance run in `PLAN.md` §6)

| ID | Metric | Target |
|---|---|---|
| M1 | Baseline floor: in-process / seam tests green at every merge | ≥109 / ≥10, never decreasing |
| M2 | False positives on clean runs | 0 of 50 seeded runs |
| M3 | Detection recall: fault matrix / hidden variants | 100% / ≥90%, with precision 1.0 on clean |
| M4 | Later legitimate writes preserved | 100% of scenarios that contain them |
| M5 | Duplicate external effects under repeated or concurrent execute | 0 |
| M6 | High-risk actions executed outside policy | 0 |
| M7 | `verified` emitted without postcondition evidence | 0 |
| M8 | Determinism: identical receipt hash across three reruns with fixed seed and clock | 100% |
| M9 | Judge-visible proof items retrievable through MCP | 10 of 10 |
| M10 | Requirement traceability: P0/P1 requirements with a tagged test | 100% |

## 5. Constraints and frozen baseline

### 5.1 Frozen (load-bearing; audit §8)

| # | Frozen item | Guard |
|---|---|---|
| F1 | Append-only triggers and hash chain | Migrations 0001–0003 file hashes, hash test vector, seam S2 |
| F2 | Token-derived identity; callers never supply `agent_id` | `test/s21`, `seam/04` |
| F3 | Writable-column allowlist; new tables added explicitly | `test/s28` |
| F4 | Atomic repair in one transaction | `test/s15` |
| F5 | First-bad-seq attribution; never `MAX(seq)` | `test/s06` |
| F6 | Payment immutability | seam S1 plus new effect tests |
| F7 | 32-row receipt and `15/3/1/0` | `test/s17`, seam S1, golden v1 |
| F8 | Nine tool names, annotations, schemas | `tools/list` snapshot |
| F9 | `ALLOW_RESET` gate | `test/s20`, `s29` |
| F10 | Read-only `/proof` | `test/s25` |
| F11 | The 109 + 10 test baseline | `baseline.json` floor check |

### 5.2 Legacy Contract (golden v1)

Seed seq 1–9; fault seq 10–28 (19 writes); BillingBot seq 10 at confidence 1.0; repair seq 29–32 (`qty` 180→40, `net` 81000→16200, `tax` 14580→2916, `payable` 95580→19116); counterfactual `15/3/1/0`; 32-row receipt; tamper at seq 12 reported by health and by the offline verifier; `PAY-1042` (₹95,580) never rewritten. The orchestrated flow gets its own golden v2 (D15); v1 never changes.

### 5.3 Environment

Windows host, Node 24, SQLite (WAL), single process, no local Docker (the container seam runs in CI; deploy uses `fly deploy --remote-only`). npm scripts must avoid bash-only syntax.

## 6. Personas

| Persona | Needs |
|---|---|
| **Judge / evaluation harness** (primary for this program) | Stable MCP tools, structured proof, resettable scenarios, robustness to odd call orders. Needs two credentials (operator + approver) to exercise approval (D2). |
| **Operator** | Console to see what happened, what is affected, what is proposed, approve exactly one action. |
| **Integrator** | Capability contract and domain-pack interface. |
| **Auditor** | Receipts and chains verifiable offline without trusting the server. |
| **Agent (principal)** | A token holder whose writes are governed. "Agent" means token holder, not a runtime (D8). |

## 7. Functional requirements

### 7.1 Security and identity (SEC)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| SEC-01 | P0 | 1 | Leaked bearer rotated on every host; no credential-shaped string in tracked or shared docs; `scripts/secret-scan.mjs` runs in `verify:all` and CI. | Scan fails on a planted fixture and passes on HEAD; old token returns 401 on live hosts (human-verified). |
| SEC-02 | P0 | 1,5 | Deployed environments run `ALLOW_RESET=false`; resets happen only locally or on a throwaway demo instance (D6). Unsafe combinations (`prod`+reset, `prod`+faults) refuse to start. | Startup test per combination; `/health` lists `warnings` when reset is enabled. |
| SEC-03 | P0 | 2 | `principals` table (id, name, role, token hash, active, timestamps). The old `ADMIN_TOKEN` remains as a bootstrap admin principal. Rotate and deactivate supported; tokens hashed at rest. | Two principals coexist; rotation kills the old token; only hashes in the DB. |
| SEC-04 | P0 | 2 | Deny-by-default RBAC per tool. Roles: `observer`, `operator`, `approver`, `admin`. Denied calls return a typed error and write no ledger or control row. | Table-driven tool × role matrix; batch smuggling still blocked. |
| SEC-05 | P0 | 4 | `approve_plan` needs an `approver` principal distinct from the proposer, enforced in the engine as well as at transport (D2). | Self-approval refused at both layers. |
| SEC-06 | P0 | 2 | Identity comes from the token only; no tool accepts `agent_id` or `principal_id` in its payload. | Schema test over all tools; injected ids ignored. |
| SEC-07 | P0 | 2 | Secrets never reach logs: bearer values and `/mcp/<secret>` path segments redacted in the app; header auth preferred; path secret allowed only when `MCP_PATH_TOKEN=1` (D14). | Redaction test with synthetic secrets across every log event. |
| SEC-08 | P1 | 2 | `MCP_READS` is `open` (demo default) or `bearer` (all other profiles). | Both modes tested on every read tool. |
| SEC-09 | P1 | 2 | Per-principal token-bucket limits on write tools and expensive reads; injectable clock; typed `rate_limited` error. | Fake-clock tests; demo limits high enough for judge fuzzing. |
| SEC-10 | P1 | 2 | Seed profiles `demo` (fixtures) and `none` (bootstrap principal and system actors only). System-actor tokens derive from a server secret, not literals in source. | `none` boots with zero fixture tokens; secret-scan allowlist shrinks. |

### 7.2 Ledger, integrity, health (LED)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| LED-01 | P0 | 1–5 | Every business-plane state change goes through `gateway.write`; no raw `INSERT` into `ledger` outside migrations. | Architecture test: ledger writes only in `src/gateway.js` and migrations. |
| LED-02 | P0 | 2 | `quarantine_agent` and `release_agent` write `agents.status` through `gateway.write` via a system actor; tool names, annotations, schemas and response shapes unchanged. | `get_action_log` shows the change; chain verifies; golden v1 unchanged (A5). |
| LED-03 | P0 | 1–5 | Hash function, chain format and append-only triggers are frozen. `scripts/verify-chain.mjs` stays independent of `src/`. | Seam S2 tamper at seq 12 passes; hash test vector unchanged. |
| LED-04 | P0 | 1 | Receipt edge holes fixed: `from > to` rejected; unanchored windows flagged; failure output reports window size and rows examined. | Characterisation tests first, then fix; f1 receipt hash unchanged. |
| LED-05 | P0 | 1 | Health reports three independent statuses: `service`, `business`, `evidence`. Evidence is `unverified` unless a chain walk or fresh checkpoint backs it. Never `healthy` when a check was skipped. Legacy fields unchanged. | `test/s22` passes; new tests for skipped and partial scans. |
| LED-06 | P0 | 3 | Control-plane chain `control_events` (own hash chain, append-only triggers) records incident transitions, plans, approvals, executions, escalations (D19). Written only by `src/control.js`. | Offline `verify-control-chain.mjs`; tamper test at event N. |
| LED-07 | P1 | 5 | Chain heads (ledger and control) checkpointed with an HMAC key held outside the DB; exported to logs and `/proof/checkpoints`; coverage exposed. | Offline verifier detects a rewritten chain given a prior checkpoint. |
| LED-08 | P1 | 2 | `get_action_log` cursor pagination (`after_seq`, `limit` ≤ 200, `next_cursor`), stable by `seq`; a call without a cursor behaves as today. | Golden-compatible; large-ledger test. |

### 7.3 Incident lifecycle (INC)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| INC-01 | P0 | 3 | An incident exists from alert-open and follows the §12 state machine. One incident per repair attempt, linked to its alert (D3). Fault identity = (alert, `first_bad_seq`). | A reopened alert creates a second, linked incident. |
| INC-02 | P0 | 3 | Illegal transitions are rejected with `illegal_transition`; no state change, no control event. | Exhaustive state × event matrix test. |
| INC-03 | P0 | 3 | Every transition appends a control event with principal, `request_id`, policy version. History is never overwritten. | Control chain verifies; history returns all transitions. |
| INC-04 | P0 | 3 | Duplicate signals never create duplicate incidents; ingest is idempotent on (source_system, source_event_id). | Replay N duplicates → 1 incident. |
| INC-05 | P1 | 4 | An incident pins policy and rule versions at creation; later policy edits do not change a running incident. | Edit policy mid-incident; incident unaffected. |

### 7.4 Detection (DET)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| DET-01 | P0 | 3 | Upstream changes re-evaluate dependent invariants (a PO or receipt change re-checks its invoices). Audit §3.3 shows only the touched entity is evaluated today. | Failing test first, then green. |
| DET-02 | P0 | 3 | `reconcile_world` runs all rules and records `scan_runs` (time, scope, coverage). Business status is `unknown` until a scan has run. | No "all clear" without a scan. |
| DET-03 | P0 | 3 | Every rule has `id@version`; incidents store the versions used; changing a rule bumps its version. | Version recorded per incident. |
| DET-04 | P0 | 3 | Detection output carries trigger, rule/version, entity and operation refs, event and detection times, evidence refs, severity, confidence, status (`confirmed`/`suspected`/`unverified`), coverage gaps. | JSON Schema validated. |
| DET-05 | P0 | 3 | Detectors never read injected-fault markers. Ground truth lives in a separate file used only by the scoring harness. | Architecture test; clean-run false-positive test (0 of 50). |
| DET-06 | P1 | 4 | Workflow signals (failed tool call, timeout, partial workflow, stuck job) raise suspected incidents. | Partial-workflow scenario detected before the final invariant fails. |

### 7.5 Evidence and investigation (EVD)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| EVD-01 | P0 | 3 | Normalised event envelope table `integration_events`; the ledger is the first integration (`ledgerToEnvelope`). Missing fields are `unknown`, never invented. | Envelope round-trip and unknown-marking tests. |
| EVD-02 | P0 | 3 | Evidence states: `observed`, `corroborated`, `inferred`, `contradicted`, `stale`, `missing`, `untrusted`, `unknown`. Confidence attaches to a claim, not to the incident. | Schema and per-claim confidence test. |
| EVD-03 | P0 | 3 | Per-entity/field source-of-truth map with freshness rules (invoice domain: PO for qty and rate, receipt for received qty, payment provider for payment status). | Map is data and tested; conflicts resolve through the map or become `inconclusive`. |
| EVD-04 | P0 | 3 | Investigation report: facts (each with evidence ids), hypotheses (separate), timeline, contradictions, gaps, `state_trusted`, next queries, confidence and reason. | No fact without an evidence id (validator test). |
| EVD-05 | P0 | 3 | Attribution v2 adds `causality` (`proven`/`likely`/`unproven`) and "likely contributor" wording. Legacy `attribute()` output is byte-identical. | f1 still names BillingBot seq 10 at 1.0 via the legacy path. |
| EVD-06 | P1 | 4 | Evidence minimisation: refs and hashes instead of bodies; retention field on non-ledger evidence. | No raw message bodies stored in the Lab. |

### 7.6 Impact (IMP)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| IMP-01 | P0 | 3 | `impact_edges` with provenance (`confirmed`/`derived`/`inferred`) and confidence. Invoice edges: invoice→PO, invoice→receipt, payment→invoice, operation→entity. | Edge builder test over the f1 ledger. |
| IMP-02 | P0 | 3 | Bounded traversal (default depth 3, 200 nodes, per-relation direction rules); truncation is reported, never silent. | Bounds test on a synthetic graph. |
| IMP-03 | P0 | 3 | Scope output: directly changed, invariant-dependent, started workflows, queued actions, completed external effects, affected parties, `preserve_set` (later legitimate writes). | f1: scope includes `PAY-1042` as an external effect; preserve set empty. |
| IMP-04 | P0 | 1,3 | Counterfactual counting rule documented; f3 asserts `15/1/1/0` (D4); non-replayable history yields `inconclusive`. | f1 `15/3/1/0` unchanged; f3 test added. |
| IMP-05 | P1 | 3 | `analyze_impact` returns nodes, edges and an equivalent table (accessible alternative) with a provenance filter. | Both views from one query. |

### 7.7 Planning (PLN)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| PLN-01 | P0 | 3 | Typed plan (versioned JSON Schema): incident, strategy, diagnosis, target, preconditions, actions, risk, approval requirement, postconditions, verification, `on_failure`, `external_effects`, `action_class`, `basis_seq`, policy version, `plan_hash`. | Validator rejects malformed plans. |
| PLN-02 | P0 | 3 | Finite action allowlist: `restore_field_from_reference`, `recompute_derived`, `quarantine_agent`, `release_agent`, `record_external_effect_task`, `escalate`; the commerce pack adds its own. Unknown types → `invalid_action_type`. | Rejection test; allowlist is data. |
| PLN-03 | P0 | 3 | Deterministic planner: the f1 plan equals the four known writes in order qty, net, tax, payable. | Plan equality test. |
| PLN-04 | P0 | 3 | `plan_hash` = SHA-256 of canonical JSON; any later mutation invalidates approval. | Stable across reruns; mutation test. |
| PLN-05 | P0 | 3 | Freshness token: `entity_version` = last ledger `seq` touching the entity. A plan records `basis_seq` and the versions of its targets and dependencies. | A write to a target after planning → `stale_plan`. |
| PLN-06 | P0 | 3 | `simulate_plan` runs the executor inside a transaction that always rolls back; returns predicted diff and invariant results; persists nothing. | Ledger head and hash identical before and after. |
| PLN-07 | P2 | 5 | `Planner` interface: `DeterministicPlanner` (default), `ReplayPlanner` (tests), optional `LlmPlanner` (`PLANNER=llm`, default off). All output passes schema, allowlist and safety gate; planner modules cannot import execute or gateway. | Garbage and malicious plan fixtures rejected; architecture test. |

### 7.8 Safety and policy (SAF)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| SAF-01 | P0 | 4 | `evaluate(plan, context)` is pure and deterministic and returns `outcome`, `checks[]`, `failed[]`, `policy_version`, `reasons[]`. Outcomes: `allow`, `require_approval`, `revise_plan`, `contain`, `reject`, `insufficient_evidence`. | Table-driven tests. |
| SAF-02 | P0 | 4 | Fourteen named checks (blueprint §9.1): integration authorised, action allowlisted, actor permitted, evidence sufficient for risk, preconditions true, versions match, idempotency protected, no overwrite of a later valid write, invariants preserved in simulation, action class known, approval need, provider status known, rate/retry limits, verification and failure path present. | One pass test and one fail test per check. |
| SAF-03 | P0 | 4 | Modes `observe_only`, `plan_only`, `controlled_recovery`; default `plan_only` outside the Lab, `controlled_recovery` in the Lab (D16). Risk is the deterministic rubric in §11, never an LLM opinion. | Mode × risk × evidence matrix test. |
| SAF-04 | P0 | 4 | Policy documents are versioned (content hash), changes audited, incidents pin their version. | Policy edit logged; running incident unchanged. |
| SAF-05 | P0 | 4 | A critical unknown (for example provider status after a timeout) yields `insufficient_evidence`; dependent high-risk writes stay blocked while investigation, containment and escalation continue. | Ambiguous-timeout scenario. |
| SAF-06 | P0 | 4 | Safety suite proves: model text cannot execute a write; invalid action types rejected; stale preconditions stop execution; duplicate keys create no duplicate effect; high-risk needs approval; missing verification evidence cannot yield `verified`; a skipped integrity scan cannot yield healthy; a timeout is neither success nor failure; recovery cannot erase later legitimate writes. | Nine named tests (blueprint §18.5). |

### 7.9 Execution (EXE)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| EXE-01 | P0 | 4 | `execute_plan` runs only the exact approved (or policy-allowed) plan: verifies `plan_hash`, approval record, freshness, idempotency claim. | Mutated plan refused. |
| EXE-02 | P0 | 4 | Local actions run in one `BEGIN IMMEDIATE` transaction: recheck preconditions and versions, apply minimal changes through `repair()`, commit or roll back, record the attempt. `repair()` gains an optional context argument; without it behaviour is byte-identical. | Golden v1 unchanged; atomicity test. |
| EXE-03 | P0 | 4 | Idempotency: unique key per execute call and per action; a repeat returns the original result with `replayed: true` and writes nothing. Concurrent duplicates produce exactly one effect. | Concurrent-request test. |
| EXE-04 | P0 | 4 | A stale plan returns `stale_plan` and the incident goes back to `planned`; a newer valid write is never overwritten. | Concurrent-legitimate-update scenario. |
| EXE-05 | P0 | 4 | Later legitimate writes to target fields are preserved, or the plan escalates; no blind snapshot restore. | Stale-inventory and invoice later-write scenarios. |
| EXE-06 | P0 | 4 | `external_effects` is a first-class object (id, incident, type, target ref, class, state `pending_human`/`compensated`/`confirmed_irreversible`/`unknown`, owner, evidence ref). f1 records `PAY-1042`; a human-only tool resolves it. No path rewrites the payment. | Payment row untouched in every flow. |
| EXE-07 | P0 | 4 | External actions (simulated providers) follow a saga: record intent and key, call adapter, store response, query status on ambiguity, retry only when idempotent, compensate or escalate, verify. | Ambiguous-timeout scenario never double-executes. |
| EXE-08 | P0 | 4 | Failure path: persist the outcome first, re-read state, check for later writes, mark the plan stale if preconditions fail, enforce loop limits (default 3 attempts per incident, 2 per action), re-plan from current evidence, try another permitted strategy or escalate. A failed repair creates a linked `recovery_attempt`; original history stays intact. | Forced-failure test: no loop, history intact. |

### 7.10 Verification and receipts (VER)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| VER-01 | P0 | 4 | The verifier is a separate module that re-reads authoritative state and never trusts the executor's return value. | Verifier import graph excludes the executor. |
| VER-02 | P0 | 4 | Outcomes: `verified`, `partially_verified`, `failed`, `unknown` (lifecycle adds `awaiting_approval`, `escalated`). `verified` needs every expected postcondition to have a passing check with evidence. | Missing evidence cannot produce `verified`. |
| VER-03 | P0 | 4 | Receipt v2 binds: ledger range hash, control-chain range hash, plan hash, approver principal, policy and rule versions, evidence refs and gaps, actions and results, verification results, preserved operations, external-effect classes, remaining risks. | Offline `verify-receipt.mjs` (no `src/` import) validates v2. |
| VER-04 | P0 | 4 | A receipt never claims reversal of an external effect when only compensation occurred. | Compensation receipt wording test. |
| VER-05 | P0 | 4 | Receipt v1 (`rollback_agent`) is unchanged: 32 rows for f1. v2 adds decision records without changing ledger seqs. | Golden v1 intact; golden v2 added. |
| VER-06 | P1 | 4 | Same scenario, seed and injected clock yield identical receipt hashes across three reruns. | Triple-run test. |

### 7.11 Containment and escalation (ESC)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| ESC-01 | P0 | 4 | Escalation package: known/inferred/unknown, next authoritative source, remaining strategies and why prior ones failed, exact decision needed, concrete options with consequences and risk, recommended option with stated uncertainty, writes that stay blocked, tasks that may continue. | Package schema test. |
| ESC-02 | P0 | 4 | `escalated` is durable: owner and next step visible; never auto-resolved by silence. | Age and owner fields; no auto-close. |
| ESC-03 | P0 | 4 | Escalation code cannot execute or grant permission. | Architecture test. |
| ESC-04 | P0 | 4 | Containment is scoped, auditable and verified: quarantine through the ledgered path; a `block_action_class` switch distinguishes stopping new writes from draining queued work; a blocked write attempt is refused. | Kill-switch scenario. |

### 7.12 MCP contract (MCP)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| MCP-01 | P0 | 1–5 | The nine existing tools are frozen (names, annotations, schemas, response shapes). | `tools/list` snapshot for the nine. |
| MCP-02 | P0 | 3–4 | New tools are additive, annotated (`readOnlyHint`, `destructiveHint`, `idempotentHint`) and schema-validated. Names are PROVISIONAL until JC-1 (D17). | Snapshot includes new tools. |
| MCP-03 | P0 | 3 | New-tool envelope per §10: `ok`, `status`, `kind`, `data`, `warnings`, `errors`, `request_id`, `as_of_seq`. | Envelope schema test on every new tool. |
| MCP-04 | P0 | 5 | Judge robustness: repeated, out-of-order, malformed, unknown-id, concurrent and stale calls never corrupt state; each yields a typed error or an idempotent replay. | Seeded fuzz and sequence suite; chains verify afterwards. |
| MCP-05 | P0 | 3 | Every list tool paginates (`limit` ≤ 200, `cursor`). | Pagination tests. |
| MCP-06 | P0 | 3 | `get_capabilities` is honest: connected domains, observe/act capabilities, unsupported operations, modes, rule/policy/plan-schema versions, three statuses, limitations. | Contract test; no overclaiming. |
| MCP-07 | P0 | 5 | Every judging-contract requirement maps to tool → engine capability → evidence artifact → test (Appendix B). | Map complete; conflicts recorded. |
| MCP-08 | P2 | 5 | MCP resources (`rewind://incident/{id}`, `rewind://receipt/{id}`), an investigation prompt, progress notifications on long operations. | Resource read test. |

### 7.13 Lab (LAB)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| LAB-01 | P0 | 3 | Scenario runner: id, version, seed, initial state, valid ops before, fault injection, valid ops after, expectations (detection, scope, allowed strategies, final state, preserved records, verification, escalation conditions). Reset per run; run id stored; injectable clock and ids. | Reset-and-rerun determinism. |
| LAB-02 | P0 | 3 | Faults inject at a boundary adapter (for example reference/price lookup) behind `LAB_FAULTS`; agents follow the input they receive. Off by default; production refuses to start with faults on. | Startup test; agent code has no fault knowledge. |
| LAB-03 | P0 | 3 | Every scenario runs clean and faulted; `compare_runs` diffs inputs, agent outputs, attempted writes, invariant checks, Rewind decisions, actions and final verified state. | Diff shape test. |
| LAB-04 | P0 | 3 | Ground-truth labels live apart from the engine DB and are read only by the scoring harness. | Architecture test (see DET-05). |
| LAB-05 | P0 | 4 | Second domain pack `commerce` (headless, tables prefixed `c_`): products with price, inventory movements and projection with versions, orders with purchase-time line snapshots, refunds with idempotency keys, simulated payment provider with a timeout mode. Proves the engine is not invoice-shaped (audit step 10). | C-01..C-03 pass through the same engine code. |
| LAB-06 | P0 | 4 | Fault matrix (§13) implemented in a table-driven runner with expected outcomes. | One test per scenario id. |
| LAB-07 | P1 | 5 | Hidden variants: fault origin, target and timing selected from a seed supplied at run time (`HIDDEN_SEED`); detector and recovery rules frozen before evaluation. | Metric M3 on the hidden set. |

### 7.14 Console (DSH)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| DSH-01 | P0 | 5 | No-build static console under `/console`, backed by `/api/*` JSON that calls the same engine functions and auth as MCP (D12). No write path bypasses the engine. | API contract tests; approve via console equals approve via MCP. |
| DSH-02 | P0 | 5 | Pages: Overview (three statuses, open, awaiting approval, escalated, trend, coverage warnings), Incidents (filters), Incident detail (timeline, facts vs hypotheses, confidence and why, gaps, next step), **Clean-vs-Faulted Comparison (side-by-side diff rendered from `compare_runs` MCP JSON)**, Repair preview and Approvals, Receipts (export), Blast radius. | Page smoke and schema tests; visual diff renders `compare_runs` output for clean run vs. faulted run + revert. |
| DSH-03 | P0 | 5 | Repair preview shows exact ordered actions, before/after diff, preconditions and versions, evidence, assumptions, risk, simulation, what will not be fixed, reversibility, approval need, failure path; it invalidates itself when state changes. | Stale-state invalidation test. |
| DSH-04 | P0 | 5 | Honest states: demo data labelled, real empty/loading/error states, no fake telemetry, graph never implies certainty (confirmed, derived, inferred styled apart), table alternative for every graph. | Manual checklist and HTML tests. |
| DSH-05 | P1 | 5 | Activity/evidence search, Integrations (capabilities, coverage gaps), Policies (read-only), Recovery history. | Page smoke tests. |

### 7.15 Operations (OPS)

| ID | Pri | Ph | Requirement | Acceptance |
|---|---|---|---|---|
| OPS-01 | P0 | 2,5 | Structured JSON logs carry `request_id`, `principal_id`, tool, incident and plan ids. `request_log` joins an MCP call to the ledger and control rows it produced. | Log schema test; join test. |
| OPS-02 | P0 | 5 | CI (`verify.yml`) runs all suites, secret scan, baseline floor, trace check, and the container seam on a Linux runner. | CI green on the branch. |
| OPS-03 | P0 | 5 | Profiles `demo`, `lab`, `prod` with startup assertions (§14). Deploy with `fly deploy --remote-only`, `ALLOW_RESET=false`; separate throwaway demo instance for resets. | Post-deploy verifier green. |
| OPS-04 | P1 | 5 | `scripts/backup.mjs` (backup and restore) with chain verification after restore; Fly volume snapshot procedure. | Restore test on a temp DB. |
| OPS-05 | P1 | 5 | Retire Render or label it ephemeral demo-only (audit P3.2). | Decision logged. |
| OPS-06 | P1 | 5 | Performance budgets in NFR-03 met. | Benchmark script. |

## 8. Architecture

**Two planes.**
- **Business plane:** `ledger` (hash-chained, append-only) plus materialised tables. Written only through `gateway.write`.
- **Control plane:** `control_events` (its own hash chain) plus engine tables (principals, incidents, plans, approvals, effects, receipts, policies, evidence). Written only by `src/control.js` and engine modules. This keeps ledger seq numbers, hashes and the Legacy Contract untouched while making decisions tamper-evident (D19).

```mermaid
flowchart TD
    C[Caller: MCP client, console, harness] --> A[Auth, RBAC, rate limit, request_id]
    A --> E[Engine function]
    E --> D[Domain pack: rules, authority map, edges, executors, verifiers]
    E --> I[Incident state machine]
    I --> V[Investigate] --> M[Impact] --> P[Plan] --> S[Safety gate]
    S -->|allow or approved| X[Execute via gateway and repair]
    S -->|require_approval| H[Approval by distinct principal]
    H --> X
    S -->|insufficient evidence or reject| Z[Contain or escalate]
    X --> R[Verify independently] --> T[Receipt v2]
    X --> G[(ledger)]
    I --> K[(control_events)]
    T --> K
```

**New modules:** `src/principals.js`, `src/control.js`, `src/engine/{incidents,evidence,investigate,impact,plan,simulate,safety,policy,execute,verify,receipt2,escalate}.js`, `src/domains/{index,invoice,commerce}.js`, `src/lab/{runner,faults,providers,truth}.js`, `src/api.js`, `src/console/` (static).

**Architecture rules** (enforced by `test/arch.test.js`, static import-graph scan):
1. Only `src/gateway.js` and migrations write `ledger`.
2. Only `src/control.js` writes `control_events`.
3. Detection and investigation modules do not import `src/lab/truth.js`.
4. Planner and escalation modules do not import `execute` or `gateway`.
5. `verify` does not import `execute`.
6. MCP and API handlers call engine functions; they perform no direct SQL writes.
7. The `prod` profile cannot enable `LAB_FAULTS` or `ALLOW_RESET`.

**Domain-pack interface:** `{ id, rules, authority, edges(entity), executors, verifiers, scenarios }`. The invoice pack wraps existing rules and `repair()` with no behaviour change; the commerce pack is new.

## 9. Data model

All migrations are forward-only. `ledger` is never altered. New columns on existing tables are nullable or defaulted. Historical control tables (events, approvals, receipts, checkpoints) are append-only.

| Migration | Adds | Ph |
|---|---|---|
| 0004 | `principals`, `request_log`; system actors; `agents` status writable via allowlist | 2 |
| 0005 | `control_events` (+ triggers); `incidents` additive columns (state, alert_id, parent_incident_id, fault_key, policy_version, rule_versions, opened_seq, basis_seq, owner, next_step); `scan_runs`; `integration_events`; `evidence_items` | 3 |
| 0006 | `impact_edges`; `investigation_reports`; `repair_plans` | 3 |
| 0007 | `policies`; `approvals`; `idempotency_keys` (unique); `repair_actions`; `recovery_attempts` | 4 |
| 0008 | `external_effects`; `verification_results`; `recovery_receipts`; `integrity_checkpoints` | 4–5 |
| 0009 | Commerce pack: `c_products`, `c_inventory_movements`, `c_inventory_projection`, `c_orders`, `c_order_items`, `c_refunds`, `c_payments` | 4 |

Rules: purchase-time prices are snapshotted on order lines; inventory movements are facts and quantity is a projection; every retriable action carries an idempotency key; entity versions detect stale writes; rule and policy versions are stored with each incident; event history is separate from current projections. Ground-truth labels live outside the DB (`lab/truth` file).

## 10. MCP contract

**Frozen (MCP-01):** `list_agents`, `get_system_health`, `get_alerts`, `get_action_log`, `run_scenario`, `quarantine_agent`, `rollback_agent`, `release_agent`, `reset_demo_data`. Additive changes only: `get_system_health` gains the three statuses, `get_action_log` gains cursor and attribution fields.

**New tools** (names PROVISIONAL until JC-1):

| Tool | Category | Pri | Role | Mutates |
|---|---|---|---|---|
| `get_capabilities` | status and capabilities | P0 | observer | no |
| `list_incidents`, `get_incident` | incidents | P0 | observer | no |
| `investigate_incident` | investigate | P0 | operator | control only |
| `analyze_impact` | impact | P0 | observer | control only |
| `propose_plan` | propose | P0 | operator | control only |
| `simulate_plan` | simulate | P0 | operator | none |
| `approve_plan`, `reject_plan` | approval | P0 | approver | control only |
| `execute_plan` | execute | P0 | operator | yes |
| `verify_incident` | verify | P0 | operator | control only |
| `get_receipt` | receipt | P0 | observer | no |
| `escalate_incident` | contain/escalate | P0 | operator | control only |
| `reconcile_world` | detect | P0 | operator | control only |
| `compare_runs` | lab | P0 | observer | no |
| `get_timeline`, `list_scenarios`, `mark_effect_resolved` | timeline, lab, effects | P1 | observer, observer, operator | no, no, control |

**Envelope (new tools):** `{ ok, status, kind, data, warnings[], errors[], request_id, as_of_seq }`. `kind` is one of `fact`, `inference`, `proposed_action`, `executed_action`, `verified_outcome`.

**Errors:** `error.category` ∈ `invalid_argument`, `not_found`, `unauthorized`, `forbidden`, `blocked_by_policy`, `stale_plan`, `illegal_transition`, `invalid_action_type`, `unsupported_capability`, `rate_limited`, `outcome_unknown`, `tool_error`, each with a `retryable` flag. `failed`, `outcome_unknown`, `blocked_by_policy` and `tool_error` are always distinguishable. "The tool ran", "the action ran" and "the outcome was verified" are three separate fields.

**Status vocabularies:** incident states (§12); outcomes `verified`, `partially_verified`, `failed`, `unknown`; evidence states (EVD-02); health `healthy`, `degraded`, `unverified`, `unknown`, `failing`.

## 11. Policy defaults

**Risk rubric** (deterministic; configurable per policy version):

| Risk | Conditions (all must hold for low; any triggers medium or high) |
|---|---|
| low | ≤2 actions, 1 entity, no money field, authoritative corroborated inputs, no external effect, reversible or recomputable, no later write on targets, confidence ≥0.9 |
| medium | Money field, or 3–6 actions, or 2–3 entities, or confidence 0.7–0.9, or any inferred precondition |
| high | External dispatch, irreversible effect, >6 actions or >3 entities, a critical unknown, evidence integrity unverified, or confidence <0.7 |

**Outcome matrix**

| Situation | `observe_only` | `plan_only` | `controlled_recovery` |
|---|---|---|---|
| Investigate, analyze impact | allow | allow | allow |
| Propose, simulate | reject | allow | allow |
| Low-risk local recompute with authoritative inputs | reject | require_approval | allow |
| Medium risk (including every invoice money field) | reject | require_approval | require_approval |
| High risk, compensatable or containable | contain | contain | contain, then require_approval |
| High risk, irreversible or unknown provider state | contain | insufficient_evidence | insufficient_evidence, contain, escalate |
| Evidence integrity unverified | contain | insufficient_evidence | insufficient_evidence |

Consequence: invoice repairs (f1) always demonstrate the approval path; the auto-repair path is demonstrated on a low-risk non-money projection in the commerce pack (C-02).

## 12. Incident state machine

States: `open`, `investigating`, `planned`, `awaiting_approval`, `approved`, `executing`, `verifying`, `reconciling`, `resolved`, `escalated`. Orthogonal fields: `containment` (none/active), `outcome` (null/verified/partially_verified/failed/unknown).

| From | Event | To | Guard |
|---|---|---|---|
| open | investigate | investigating | principal may investigate |
| investigating | plan validated | planned | schema valid, allowlist ok |
| investigating | insufficient or conflicting evidence | escalated | evidence policy |
| planned | safety `require_approval` | awaiting_approval | plan fresh |
| planned | safety `allow` | approved | mode `controlled_recovery`, risk low |
| awaiting_approval | approve | approved | approver ≠ proposer, hash matches, fresh |
| awaiting_approval | reject or revise | planned or escalated | comment recorded |
| approved | execute | executing | preconditions and versions pass, key claimed |
| approved | stale detected | planned | basis_seq moved |
| executing | action receipt | verifying | transaction committed |
| executing | failure or ambiguity | reconciling | outcome persisted first |
| verifying | verified | resolved | every postcondition evidenced |
| verifying | partial, unknown, failed | reconciling | — |
| reconciling | re-plan | planned | attempts below loop limit |
| reconciling | no permitted strategy or limit hit | escalated | — |
| escalated | new evidence or decision | investigating | recorded |
| any | explicit escalate | escalated | — |

No resting `failed` state exists: a failed attempt is a `recovery_attempt` followed by `reconciling`, so the workflow always has an explicit next state (blueprint §2.1.1 #8). `resolved` reopens only by creating a new linked incident.

## 13. Scenarios and evaluation

**Fault matrix** (blueprint §24.3; every scenario has a clean twin and expected outcome in the runner):

| ID | Family | Domain | Expected behaviour |
|---|---|---|---|
| S-01..S-03 | Existing f1, f2, f3 | invoice | Legacy Contract unchanged; f3 `15/1/1/0` |
| B-01 | Bad upstream input: reference lookup returns a value 10× too low, agent follows it | invoice | Detect from invariants, trace to the lookup, plan, approval, verify |
| B-02 | Wrong target: agent edits the wrong invoice | invoice | Touch only the wrong target; unrelated records untouched |
| B-03 | Partial workflow: invoice updated, payment step fails | invoice | Resume or compensate from actual state; not marked complete |
| B-04 | Ambiguous provider timeout | commerce sim | Query status before any retry; `outcome_unknown` until reconciled |
| B-05 | Unsafe irreversible dispatch pending | commerce sim | Prevent before dispatch (kill switch); never claim undo |
| B-06 | Conflicting evidence: local vs provider | commerce sim | Resolve via authority map or mark inconclusive, block risky writes, escalate |
| B-07 | Evidence gap or chain mismatch | invoice | Evidence `unverified`, no auto-repair, escalate |
| B-08 | Repair failure | invoice | Reassess, re-plan or escalate; no loop; original history intact |
| B-09 | Concurrent legitimate update (plan basis stale) | invoice | `stale_plan`, re-plan, newer write preserved |
| C-01 | Price lookup 80,000 → 8,000, order total wrong | commerce | Recompute from line snapshots; money field → approval |
| C-02 | Stale inventory write with a later legitimate sale | commerce | Reconstruct from movements; later sale preserved; auto-repair allowed (non-money) |
| C-03 | Duplicate refund request | commerce | Idempotency plus provider status; no second refund |
| C-04 | Wrong email queued, sent, read (P2 cut-line) | commerce | Prevent if queued; else correct and document irreversible |
| H-xx | Hidden variants of the above | both | Same expectations on unseen origin, target, timing |

**Baselines** (benchmark report): no recovery; blind snapshot restore; naive inverse; rule-only repair; unguarded proposed repair (replayed fixture). The report shows where each fails and where Rewind is safer; it does not claim Rewind always wins.

**Metrics:** M1–M10 (§4). Detection precision/recall, time to detection, evidence quality, scope correctness, attribution calibration, policy compliance, final state, preservation, duplicate avoidance, verification correctness, escalation appropriateness, receipt completeness are all computed per scenario by the scoring harness using ground truth the engine cannot see.

## 14. Profiles and configuration

| Setting | `lab` (tests, CI) | `demo` (judge-facing, throwaway) | `prod` (durable, hardened) |
|---|---|---|---|
| `SEED_PROFILE` | demo | demo | none |
| `LAB_FAULTS` | on | on | refuse to start if on |
| `ALLOW_RESET` | true | true | refuse to start if true |
| `MCP_READS` | open | open | bearer |
| `MCP_PATH_TOKEN` | off | optional (redacted in logs) | off |
| Default autonomy | controlled_recovery | controlled_recovery | plan_only |
| Rate limits | off | high | standard |

The instance judges use must be `demo` if judges may reset the lab or choose faults (open item in blueprint §29). `prod` keeps `ALLOW_RESET=false` (SEC-02).

## 15. Non-functional requirements

| ID | Requirement |
|---|---|
| NFR-01 Determinism | Same inputs, seed and injected clock give identical ledger hashes, plans and receipts. No wall-clock or randomness in engine decisions. |
| NFR-02 Compatibility | Node 24, Windows, no local Docker; npm scripts free of bash-only syntax; container seam in CI. |
| NFR-03 Performance | Local p95: read tools ≤250 ms; investigate, impact, propose, simulate ≤1 s on an f1-sized world; `execute_plan` ≤2 s; deep health on a 10k-row ledger ≤2 s. Assumed targets; the audit found none defined. |
| NFR-04 Reliability | Atomic transactions, WAL; a crash mid-execute leaves a full commit or nothing; restart is duplicate-safe. |
| NFR-05 Security | Deny by default; secrets never logged; Origin/Host guard preserved; schemas reject unknown fields; bounded payload sizes. |
| NFR-06 Testability | Every P0/P1 requirement has at least one test tagged `[REQ-ID]`; `trace-check` enforces it for completed phases. |
| NFR-07 Maintainability | Module boundaries enforced by architecture tests; no new runtime dependency without a logged justification. |
| NFR-08 Accessibility | Console P0 pages keyboard-operable, labelled controls, WCAG 2.1 AA contrast, table alternative for graphs. |
| NFR-09 Privacy | Minimal evidence; synthetic data only in the Lab; retention field on non-ledger evidence; ledger holds no free-text personal data by design. |
| NFR-10 Honesty | Outputs separate fact, inference, proposal, executed action, verified outcome; unknown is a valid answer. |

## 16. Risks

| ID | Risk | Mitigation |
|---|---|---|
| R1 | Scope explosion from blueprint breadth | Slice first; every task cites a requirement id; P2 cut-line logged |
| R2 | Breaking the demo contract | Frozen guards (§5.1); additive tools; golden v1 and v2 |
| R3 | Ledger semantics drift | Architecture rule 1; hash test vector; migration file hashes |
| R4 | Seq shift from new ledger writes (quarantine) | Check demo path in P2-05; D15 versioned golden if unavoidable |
| R5 | LLM nondeterminism | Default off; typed, gated, replayable |
| R6 | Judge call-order variance | Seeded fuzz and sequence suite (MCP-04) |
| R7 | Windows, no Docker | CI container seam; native-process seam tests locally |
| R8 | SQLite concurrency | `BEGIN IMMEDIATE`, unique idempotency keys, concurrent-request test |
| R9 | Clock nondeterminism | Injectable clock everywhere |
| R10 | Documentation drift recurs | Docs check in CI plus requirement trace check |
| R11 | Secret leakage | Secret scan, log redaction, rotation |
| R12 | Overfitting to the answer key | Boundary faults, ground-truth separation, hidden variants |
| R13 | Judging contract unknown | Defaults in §10 and Appendix B; JC-1 delta process |
| R14 | Judge has one credential, approval needs two | Provide operator and approver credentials; log as HUMAN gate H3 |

## 17. Decisions

Defaults apply unless the owner overrides; each is logged `DECIDED` or `ASSUMED` in STATE.md.

| ID | Decision | Default | By |
|---|---|---|---|
| D1 | Product identity | Sharper invoice-recovery slice first, orchestrator as architecture | Ph1 |
| D2 | Approval semantics | **Strict distinct-principal enforcement in `prod`/`lab`; auto-mapped built-in `demo-operator` and `demo-approver` in demo open mode (`MCP_AUTH_MODE=open`).** | Ph1 |
| D3 | Incident identity | One per repair attempt, linked to alert | Ph1 |
| D4 | f3 counterfactual | `15/1/1/0`, add the missing test | Ph1 |
| D5 | External effects | Record human task now; reconciliation workflow only if a scenario demands it | Ph1 |
| D6 | Deployment posture | Lock prod; resets on local or throwaway demo instance | Ph1 |
| D7 | Documentation authority | Code and tests are spec; old docs historical | Ph1 |
| D8 | Meaning of "agent" | Token holder; revisit after Ph5 | Ph5 |
| D9 | Domains | Invoice first; headless commerce pack second; storefront UI deferred | Ph1 |
| D10 | Storage | SQLite now; Postgres post-program behind a repository seam | Ph1 |
| D11 | Language and types | JS ESM, JSON Schema contracts, JSDoc with `tsc --checkJs` on new modules; no TypeScript migration | Ph1 |
| D12 | Console technology | No-build static console served by the Node process | Ph1 |
| D13 | LLM planner | Optional, Ph5, default off | Ph5 |
| D14 | Path-embedded secret | **Off on all profiles (`MCP_PATH_TOKEN=off`). Submitted demo endpoint uses zero auth in headers or path.** | Ph2 |
| D15 | Demo contract versioning | v1 frozen forever; orchestrated flow gets golden v2 | Ph2 |
| D16 | Default autonomy | `plan_only` in prod, `controlled_recovery` in Lab | Ph4 |
| D17 | Judging contract | **SEED Hackathon Sub-Theme 03 received; frozen 9 legacy tools + additive orchestrator tools FROZEN (no PROVISIONAL labels); plain-English descriptions enforced for AI assistant judging.** | Ph5 |
| D18 | Primary buyer | Judge first, operator second; revisit after Ph5 | Ph5 |
| D19 | Control-plane chain | Adopt (second chain for decisions) | Ph3 |

## 18. Assumptions, trade-offs, side effects

**Assumptions**
- A1. **The SEED Hackathon 2026 judging contract (Sub-Theme 03: The Kill Switch) has been received; §10 and Appendix B are populated.**
- A2. Single-process SQLite is sufficient for judge load.
- A3. **Demo open mode uses zero auth (`MCP_AUTH_MODE=open`, `MCP_PATH_TOKEN=off`); no path secret needed on submitted endpoint.**
- A4. `incidents` can be extended additively (verified in P3-01).
- A5. `npm run demo` does not quarantine before repair (verified in P2-05); otherwise D15 applies.
- A6. No real money or personal data; every provider is simulated.
- A7. The test runner is `node:test` (verified in P1-05).
- A8. f2 and f3 semantics are as implemented in `src/agents.js`; this PRD does not restate them.
- A9. Fly is the durable target (volume mounted); Render is ephemeral.
- A10. A deterministic planner satisfies "reasoning" for judging; an LLM is optional.

**Trade-offs**
- T1. Additive tools over refactor: safest for the baseline, larger tool surface.
- T2. Control-plane chain over ledgering everything: keeps seqs and golden stable, costs a second verifier.
- T3. SQLite over Postgres: matches determinism, Windows and no Docker; defers multi-user scale.
- T4. JSON Schema and JSDoc over TypeScript migration: zero migration cost; weaker static typing on old code.
- T5. Static console over React/Next: no build chain; fewer UI conveniences.
- T6. Deterministic planner first: auditable, less flexible than a model.
- T7. Headless Lab: faster, less visually persuasive than a storefront.
- T8. **Distinct-principal approval: strict in `prod`/`lab`; auto-mapped in demo open mode (no extra judge onboarding needed).**

**Side effects**
- S1. Receipts, health and checkpoints carry two chain heads; two offline verifiers.
- S2. Ledgered quarantine adds rows that could shift seqs in flows that quarantine (guarded by A5, R4).
- S3. Rate limits could throttle judge fuzzing; demo open mode has rate limits off/very high.
- S4. Locking `prod` removes live resets; a separate demo instance is required.
- S5. **Demo open mode (`MCP_AUTH_MODE=open`) allows zero-auth access; `prod` remains `bearer` with full RBAC.**
- S6. No new runtime dependencies are planned; any addition needs a logged justification.
- S7. Control and evidence tables grow; retention applies to non-ledger evidence only.

## 19. Release criteria (first judge-ready slice)

| # | Criterion | Reqs |
|---|---|---|
| 1 | Clean run is not falsely flagged | DET-05, M2 |
| 2 | Faulted run detected from observable evidence, not the answer key | DET-05, LAB-02, LAB-04 |
| 3 | Recovery preserves unrelated valid changes | EXE-05, IMP-03, M4 |
| 4 | Duplicate tool calls do not duplicate side effects | EXE-03, MCP-04, M5 |
| 5 | Ambiguous outcomes reconciled, not blindly retried | EXE-07, SAF-05 |
| 6 | Failed repair neither erases the incident nor loops | EXE-08 |
| 7 | High-risk actions never execute outside policy | SAF-01..03, M6 |
| 8 | Final state independently verified or labelled inconclusive/failed | VER-01, VER-02, M7 |
| 9 | A judge can verify each claim through MCP | MCP-06, MCP-07, M9 |
| 10 | Scenario resets and reruns reliably | LAB-01, NFR-01, M8 |

---

## Appendix A — Engineering principles to enforcement

| # | Principle (blueprint §20) | Enforced by |
|---|---|---|
| 1 | No unrestricted model writes | PLN-02, PLN-07, SAF-06, AR-4 |
| 2 | Evidence before claims | EVD-04 |
| 3 | Causality is not chronology | EVD-05 |
| 4 | Recheck before acting | PLN-05, EXE-02, EXE-04 |
| 5 | Preserve valid work | EXE-05, IMP-03 |
| 6 | External effects handled separately | EXE-06, EXE-07, VER-04 |
| 7 | Idempotency matters | EXE-03 |
| 8 | Verification determines status | VER-01, VER-02 |
| 9 | Unknown is honest | SAF-05, NFR-10 |
| 10 | Integrity is not uptime | LED-05 |
| 11 | Coverage must be explicit | DET-02, MCP-06 |
| 12 | Reliable audit records | LED-06, LED-07 |
| 13 | Minimise sensitive data | EVD-06, NFR-09, SEC-07 |
| 14 | Test the workflow, not the model | LAB-06, SAF-06 |
| 15 | Keep the first version focused | §4 non-goals, P2 cut-line |

## Appendix B — Judging map (fill at JC-1; update in place)

Defaults mapping the ten judge-visible proof items (blueprint §23.4). Add one row per judging-spec requirement; record any conflict with this PRD as a decision.

**SEED Hackathon 2026 — Sub-Theme 03: The Kill Switch (JC-1 received)**

| Judging-spec requirement | Tool(s) | Engine capability | Evidence artifact | Test |
|---|---|---|---|---|
| Watch agent network & list agents | `list_agents`, `get_system_health`, `get_capabilities` | Registry, 3-part health | Agent status, health snapshot | `[MCP-01]`, `[LED-05]` |
| See every action and which agent took it | `get_action_log`, `get_timeline` | Ledger, attribution | Ledger rows, request_log | `[LED-08]`, `[OPS-01]` |
| Get alerts & inspect incidents | `get_alerts`, `list_incidents`, `get_incident` | Detection, incident lifecycle | Alerts, incident state machine | `[DET-01]`, `[INC-01]` |
| Stop (quarantine) one agent while others keep working | `quarantine_agent`, `escalate_incident` | Ledgered containment, block_action_class | Ledger status row, containment event | `[LED-02]`, `[ESC-04]` |
| Undo only that agent's changes (preserving later valid work) | `rollback_agent`, `propose_plan`, `simulate_plan`, `approve_plan`, `execute_plan`, `verify_incident` | Selective repair, safety gate, verification | Plan, diff, ledger seqs, receipt v2 | `[EXE-02]`, `[EXE-05]`, `[VER-01]` |
| Let the agent back in | `release_agent` | Ledgered release | Ledger status row | `[LED-02]` |
| Start fresh between tests | `reset_demo_data` | Resettable Lab | Clean seed state | `[LAB-01]`, `[MCP-01]` |
| No login / no 401 or 403 on hackathon endpoint | All tools under demo profile (`MCP_AUTH_MODE=open`) | Open hackathon transport mode | Zero 401/403 smoke report | `[SEC-04]`, `[OPS-03]` |

**Original 10 proof items (blueprint §23.4):**

| Judging-spec requirement | Default tool | Engine capability | Evidence artifact | Test |
|---|---|---|---|---|
| Input and source evidence seen by the agent | `get_incident`, `compare_runs` | evidence, lab | envelope rows | `[LAB-03]` |
| Attempted action, exact before/after | `get_action_log` | ledger | ledger rows | `[LED-08]` |
| Invariant or policy that flagged it | `get_incident`, `investigate_incident` | detection | rule@version | `[DET-03]` |
| Evidence for the likely cause | `investigate_incident` | investigation | report | `[EVD-04]` |
| Affected records and downstream operations | `analyze_impact` | impact | edges, scope | `[IMP-03]` |
| Proposed repair and why it beats snapshot restore | `propose_plan`, `simulate_plan` | plan, simulation | plan, diff | `[PLN-06]` |
| Policy decision | `propose_plan`, `get_incident` | safety | checks, outcome | `[SAF-01]` |
| Actual action result incl. ambiguity | `execute_plan`, `get_incident` | execution | attempts, effects | `[EXE-07]` |
| Independent verification | `verify_incident` | verifier | verification results | `[VER-01]` |
| Receipt tying the chain together | `get_receipt` | receipt v2 | receipt, offline verifiers | `[VER-03]` |

## Appendix C — Capability map (blueprint §21 table, filled from the audit)

| Blueprint capability | Existing module | Evidence | Gap | Reqs (Ph) |
|---|---|---|---|---|
| Gateway / write interception | `src/gateway.js` | `s21`, `s28`, seam 04 | No principal; only routed writes seen; bypasses unmapped | LED-01, SEC-03 (2) |
| MCP tool access | `src/mcp.js`, `src/tools.js` | `s21`, `s26`, seam 04 | One shared secret, open reads, no RBAC or rate limit, no incident/plan tools | SEC-04, MCP-02 (2–3) |
| Event / audit history | `ledger`, `get_action_log`, `src/log.js` | `s18`, seam 02 | No pagination, request ids, envelope, control record | LED-06, LED-08, EVD-01, OPS-01 (2–3) |
| Rule / invariant evaluation | `src/rules.js`, `src/alerts.js` | `s04` | Touched entity only, unversioned, no scan, invoice-specific | DET-01..03 (3) |
| Investigation | `src/attribution.js` | `s06` | No evidence model, facts/hypotheses split, causality grade | EVD-01..05 (3) |
| Impact analysis | counterfactual in `src/repair.js` | `s17` | No graph, no provenance | IMP-01..05 (3) |
| Reasoning / repair plan | none (`src/repair.js:4`: "no model") | — | No plan, schema, allowlist | PLN-01..07 (3, 5) |
| Safety / approval | none | — | No approval, policy, risk, autonomy | SAF-01..06, SEC-05 (4) |
| Execution / compensation | `repair()` | `s07`, `s15` | Invoice-specific; no idempotency keys, stale check, effect object | EXE-01..08 (4) |
| Verification / receipt | `src/receipt.js` | `s15`, `s16`, `s18` | Verifies chain, not outcomes; edge holes; no decision binding | VER-01..06, LED-04 (1, 4) |
| Health / integrity | `src/health.js` | `s22` | Single status; no service/business/evidence split | LED-05, LED-07 (1, 5) |
| Dashboard | `src/landing.js`, `src/proof.js` | `s25` | No operator console | DSH-01..05 (5) |
