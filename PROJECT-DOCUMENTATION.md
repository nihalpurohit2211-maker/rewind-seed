# Rewind — Complete Project Documentation

**For mentorship round: Understand what the project is, how it works, and why every phase matters.**

This document covers everything: the big picture, the technical internals, each phase's purpose, and the simple intuition behind it. It is written for someone who can see the code running but doesn't yet have the inner idea of how it all fits together.

---

## TABLE OF CONTENTS

1. [The One-Sentence Summary](#the-one-sentence-summary)
2. [The Problem Rewind Solves](#the-problem-rewind-solves)
3. [The Big Picture (Simple)](#the-big-picture-simple)
4. [The Big Picture (Technical)](#the-big-picture-technical)
5. [Architecture Overview](#architecture-overview)
6. [Core Concepts (Simple)](#core-concepts-simple)
7. [Core Concepts (Technical)](#core-concepts-technical)
8. [Phase-by-Phase Breakdown](#phase-by-phase-breakdown)
9. [The Data Model](#the-data-model)
10. [The Write Path (Step by Step)](#the-write-path-step-by-step)
11. [The Repair Path (Step by Step)](#the-repair-path-step-by-step)
12. [The MCP Surface](#the-mcp-surface)
13. [UI/UX Design](#uiux-design-new-in-v2)
14. [Security Model](#security-model)
15. [Live Endpoints](#live-endpoints)
16. [How to Test It Yourself (Judge Simulation)](#how-to-test-it-yourself)
17. [Glossary](#glossary)

---

## 1. THE ONE-SENTENCE SUMMARY

**Rewind is a financial ledger system that detects when an invoice number breaks, identifies exactly which write broke it (not who wrote last), repairs only that one field while preserving all other writes, and never rewrites a payment — all through a public MCP (Model Context Protocol) interface that anyone can connect to without a password.**

---

## 2. THE PROBLEM REWIND SOLVES

Imagine you run an invoice system. You have:

- **INV-1042**: qty=40, unit_price=450 → net=18,000, tax=2,916, payable=19,116
- Someone writes `qty=180` (10x too high) at sequence 10
- Now net=81,000 (wrong), tax=14,580 (wrong), payable=95,580 (wrong)
- A payment of 95,580 was already sent to the supplier

**Traditional approach:** You'd undo everything back to before seq 10, losing all the legitimate writes that happened between seq 10 and now. The payment (already sent) can't be recalled.

**Rewind's approach:** Detect that qty broke at seq 10, repair ONLY the qty field back to 40, recompute net/tax/payable from the corrected qty, and **leave the payment at 95,580 untouched** (it's a downstream effect, preserved, never rewritten).

This is surgical, append-only, and auditable.

---

## 3. THE BIG PICTURE (SIMPLE)

Think of Rewind like an airplane's black box + a surgeon:

1. **Black box**: Every write to the database is recorded with a hash chain (like blockchain but simpler). You can't secretly change history.
2. **Surgeon**: When a number looks wrong, Rewind finds the exact write that caused it, cuts out only that bad piece, and stitches the healthy tissue back together — without removing the rest of the body.
3. **Dashboard**: A web console shows you what's broken, who caused it (at the first bad write), and what's been fixed.
4. **MCP API**: An AI assistant can connect over HTTP, ask "what's wrong?", propose a fix, get it approved, and execute it — all through JSON messages.

---

## 4. THE BIG PICTURE (TECHNICAL)

Rewind is a Node.js (ESM) application with:

| Component | Responsibility |
|-----------|---------------|
| **SQLite (WAL mode)** | The ledger database — append-only, hash-chained |
| **gateway.js** | The write path: validates, applies, opens alerts, all in one transaction |
| **rules/** | Invariant definitions (INV-QTY-MATCH, INV-NET-BASE, etc.) — each checks a business rule |
| **repair.js** | Applies surgical fixes: restores one field, recomputes derived fields |
| **engine/incidents.js** | State machine: open → planned → reconciling → resolved |
| **engine/plan.js** | Deterministic planner: proposes exactly what needs to change |
| **engine/approve.js / execute.js** | Approval + execution with idempotency, freshness TTL, plan-hash verification |
| **engine/effects.js** | External effects (payments): recorded as human tasks, never reversed |
| **engine/policy.js** | Content-hashed policy documents, risk rubric, autonomy modes |
| **engine/safety.js** | Fourteen deterministic safety checks before any execution |
| **control.js** | Second hash chain for decisions (proposals, approvals, executions) |
| **src/console.js** | Read-only operator dashboard at /console, 11 pages |
| **src/mcp.js** | MCP JSON-RPC 2.0 server over HTTP |
| **Migrations 0001–0013** | Forward-only schema evolution |

**Two hash chains:**
1. **Ledger chain** — every write row hash-chained (tamper-evident)
2. **Control chain** — every decision hash-chained (proposal → approval → execution)

---

## 5. ARCHITECTURE OVERVIEW

```
┌─────────────────────────────────────────────────────────────────┐
│                    CLIENT (AI Assistant / Browser)              │
└─────────────────────────────────────────────────────────────────┘
                              │ HTTP / JSON-RPC 2.0
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                      src/mcp.js (MCP Server)                    │
│  • authenticatePrincipal (Bearer token or /mcp/<secret>)        │
│  • tokenBucket (rate limiting per principal)                    │
│  • createMcpHandler (SDK)                                       │
└─────────────────────────────────────────────────────────────────┘
                              │
          ┌───────────────────┼───────────────────┐
          ▼                   ▼                   ▼
┌───────────────┐   ┌───────────────┐   ┌───────────────┐
│  Read Tools   │   │  Write Tools  │   │   Console     │
│  (no auth)    │   │  (RBAC)       │   │  /console     │
│  • health     │   │  • propose    │   │  /api/*       │
│  • alerts     │   │  • approve    │   │  (read-only)  │
│  • incidents  │   │  • execute    │   │               │
│  • impact     │   └───────────────┘   └───────────────┘
└───────────────┘             │
                              ▼
                    ┌───────────────────┐
                    │   gateway.js      │
                    │  (write path)     │
                    │  • validate       │
                    │  • evaluate rules │
                    │  • open alerts    │
                    │  • append ledger  │
                    └───────────────────┘
                              │
                              ▼
                    ┌───────────────────┐
                    │   SQLite (WAL)    │
                    │  ledger table     │
                    │  hash chain       │
                    └───────────────────┘
                              │
                              ▼
                    ┌───────────────────┐
                    │   control.js      │
                    │  (decision chain) │
                    └───────────────────┘
```

---

## 6. CORE CONCEPTS (SIMPLE)

### 6.1 The Ledger
A table where every row is a write. Each row has: `seq` (sequence number), `entity` (what was written), `field` (which column), `old` (previous value), `new` (new value), `tool` (which tool wrote it), `agent_id` (who wrote it), `at` (timestamp), `row_hash` (hash of this row), `prev_hash` (hash of previous row).

The `prev_hash` creates a chain: if you change row 5, row 6's `prev_hash` no longer matches, and you can detect tampering.

### 6.2 Rules (Invariants)
Business rules that should always be true. Examples:
- `INV-QTY-MATCH`: invoice qty should match PO qty + receipt qty
- `INV-NET-BASE`: net should equal qty × unit_price
- `INV-TAX-BASE`: tax should equal net × tax_rate
- `INV-ONE-PAYMENT`: only one payment per invoice

### 6.3 Alerts
When a rule fails, an alert is opened. It says: "Rule X failed on entity Y at sequence Z."

### 6.4 Incidents
An alert becomes an incident. Incidents have a lifecycle:
- **open**: detected, not yet planned
- **planned**: a fix has been proposed
- **reconciling**: being fixed
- **resolved**: fixed and verified

### 6.5 First Bad Sequence (Not Last Writer)
This is critical: Rewind never blames the last person who touched a record. It finds the **first write that made the number wrong** and attributes fault to that write. If someone else wrote a legitimate change later, they're not at fault.

### 6.6 Preserve, Never Rewrite
Payments already sent are downstream effects. They are **preserved**, never rewritten. If you repair an invoice, you recompute what the payment *should* have been, but you don't reverse the actual payment that left the building.

---

## 7. CORE CONCEPTS (TECHNICAL)

### 7.1 Hash Chain Integrity
Each ledger row stores `row_hash = SHA256(canonical(row_without_hash + prev_hash))`. Verification walks from seq 1 to head, recomputing each hash and checking it matches. Any tampering breaks the chain at the exact sequence where it happened.

### 7.2 Append-Only
The ledger table has triggers that reject `UPDATE` and `DELETE`. Repairs are new rows, not modifications. This means you can always see what happened and when.

### 7.3 Deterministic Planning
Given the same incident and world state, `propose_plan` always produces the same plan. The plan hash is `SHA256(canonical(plan_without_hash))`. This means two people proposing the same fix get the same plan hash — they're agreeing on the same solution.

### 7.4 Approval with Distinct Principal
The person who proposes a plan cannot approve it. This prevents self-dealing. The approver must be a different principal (role: `approver`).

### 7.5 Plan Freshness (24h TTL)
A plan expires 24 hours after creation. You can't approve a stale plan — the world may have changed.

### 7.6 Idempotency
Executing the same plan twice with the same idempotency key returns `replayed: true` and writes nothing the second time. Concurrent duplicates produce exactly one effect.

### 7.7 Safety Checks (14 checks)
Before any execution, 14 deterministic checks run:
1. Action allowlisted
2. Actor permitted
3. Evidence sufficient
4. Preconditions true
5. Versions match
6. Idempotency protected
7. No overwrite of later valid write
8. Invariants preserved in simulation
9. Action class known
10. Approval need met
11. Provider status known
12. Rate/retry limits OK
13. Verification + failure path present
14. (and more)

Each check has a pass and fail test.

---

## 8. PHASE-BY-PHASE BREAKDOWN

The project was built in 5 phases. Here's what each phase delivered:

### Phase 1: Foundation (P1-01 → P1-13)

**Goal:** Build the core ledger, rules, repair, and basic MCP surface.

**What was built:**
- SQLite database with 13 migrations (0001–0013)
- Ledger table: append-only, hash-chained
- 7 invoice rules (INV-QTY-MATCH, INV-NET-BASE, etc.)
- `gateway.js`: write path that evaluates rules and opens alerts
- `repair.js`: surgical field restoration
- 9 legacy MCP tools (list_agents, get_system_health, get_alerts, get_action_log, run_scenario, quarantine_agent, rollback_agent, release_agent, reset_demo_data)
- Basic MCP server over HTTP

**Why it matters:** Without this, there's no ledger to protect, no rules to detect breaks, and no way to write or read data.

**Simple:** Phase 1 builds the airplane's black box and the surgeon's scalpel.

---

### Phase 2: Security & Attribution (P2-01 → P2-12)

**Goal:** Add identity, authorization, rate limiting, and request attribution.

**What was built:**
- `principals.js`: create/list/rotate/deactivate principals with roles (observer, operator, approver, admin)
- Token hashing (tokens are never stored in plaintext)
- RBAC matrix: observer can read, operator can write subset, approver can approve, admin can do everything
- `request_log`: every write call is logged with principal_id and request_id
- Rate limiting: token bucket per principal, 429 / -32002 when exceeded
- X-Request-Id: every call gets a request ID echoed in response headers and `_meta.request_id`
- Log redaction: bearer tokens and path secrets are redacted in logs

**Why it matters:** You need to know who did what, when, and be able to stop them if they abuse the system.

**Simple:** Phase 2 adds ID badges, security guards, and a security camera to the airplane.

---

### Phase 3: Incidents & Evidence (P3-01 → P3-14)

**Goal:** Turn alerts into tracked incidents with full investigation capability.

**What was built:**
- `engine/incidents.js`: state machine (open → planned → reconciling → resolved)
- `engine/evidence.js`: evidence ingestion, idempotent on (source_system, source_event_id)
- `engine/investigate.js`: timeline, contradictions, gaps, attribution v2 with causality
- `engine/impact.js`: edge builder (confirmed/derived/inferred), bounded traversal, blast radius
- `engine/plan.js`: deterministic planner, canonical plan_hash, action allowlist
- `engine/simulate.js`: rollback executor, returns diff and invariants
- `lab/`: clean vs faulted twin runs, compare_runs
- 6 new MCP tools: list_incidents, get_incident, investigate_incident, analyze_impact, propose_plan, simulate_plan, reconcile_world, compare_runs

**Why it matters:** You can't fix what you can't understand. This phase gives you the full picture of what broke, why, and what's affected.

**Simple:** Phase 3 adds the flight data recorder analysis and the surgeon's diagnostic imaging.

---

### Phase 4: Approvals & Execution (P4-01 → P4-14)

**Goal:** Make repairs safe, audited, and executable.

**What was built:**
- `engine/policy.js`: content-hashed policies, risk rubric (low/medium/high), autonomy modes
- `engine/safety.js`: 14 deterministic safety checks
- `engine/approve.js`: store/get/approve/reject/revise plans, distinct approver, 24h TTL
- `engine/execute.js`: execute approved plans, idempotency, stale_plan detection, BEGIN IMMEDIATE
- `engine/effects.js`: external effects (payments), 4 states (pending_human, compensated, confirmed_irreversible, unknown)
- `engine/saga.js`: provider saga engine for external dispatches
- `engine/failure.js`: forced-failure hook, loop limits (3/incident, 2/action)
- `engine/escalate.js`: durable escalation, never auto-resolved by silence
- `engine/block.js`: block action classes (stop-new / drain-queued)
- Migration 0008 (approvals), 0010 (external_effects), 0011 (recovery_attempts), 0012 (block_action_classes)
- 6 new MCP tools: approve_plan, reject_plan, revise_plan, execute_plan, mark_effect_resolved, escalate_incident, block_action_class

**Why it matters:** A repair plan must be approved by someone else, verified safe, and executed atomically. Payments are recorded as human tasks, never reversed automatically.

**Simple:** Phase 4 adds the surgical review board, the anesthesia check, and the actual surgery — plus a way to record that the payment was sent and can't be undone.

---

### Phase 5: Observability, UI & Polish (P5-01 → P5-13)

**Goal:** Make it observable, usable, and production-ready.

**What was built:**
- `src/console.js`: read-only operator dashboard at /console, 11 pages
  - Overview, Incidents, Incident Detail, Repairs & approvals, Clean vs faulted, Receipts, Blast radius, Activity, Integrations, Policies, Recovery history
- `/api/*`: read-only JSON endpoints with MCP auth parity
- GOLDEN/tools-list.json: 25 tools frozen snapshot
- Fuzz testing, adversarial testing, benchmarking
- Planner interface (DeterministicPlanner, ReplayPlanner, LlmPlanner)
- Observability: correlation IDs, log schema
- Backup/restore/verify scripts
- CI pipeline: mcp-smoke, verify-control-chain, trace-check, verify-receipt
- Deploy: fly deploy --remote-only, Render blueprint

**Why it matters:** A system no one can see or use is useless. This phase makes it human-operable.

**Simple:** Phase 5 adds the cockpit instruments, the passenger cabin, and the maintenance manual.

---

## 9. THE DATA MODEL

| Table | Purpose | Append-Only? |
|-------|---------|-------------|
| `ledger` | Every write, hash-chained | ✅ Yes (triggers) |
| `alerts` | Opened when a rule fails | No (updated on close) |
| `incidents` | Tracked fault lifecycle | No (state transitions) |
| `control_events` | Second hash chain for decisions | ✅ Yes (triggers) |
| `repair_plans` | Proposed repair plans | No (superseded by revision) |
| `approvals` | Approval/rejection records | ✅ Yes |
| `idempotency_keys` | Prevent duplicate execution | ✅ Yes |
| `external_effects` | Payments and other side effects | No (state transitions) |
| `recovery_attempts` | Execution attempts with loop limits | ✅ Yes |
| `block_action_classes` | Write blocks | No |
| `principals` | Identity and roles | No |
| `request_log` | Every write call attribution | ✅ Yes |
| `policies` | Versioned policy documents | ✅ Yes |
| `scan_runs` | Reconciliation scan results | ✅ Yes |
| `evidence_items` | External evidence | ✅ Yes |
| `integration_events` | External system events | ✅ Yes |
| `c_communications` | Pending-dispatch queue | No |
| `c_shipments` | Pending-dispatch queue | No |

**26 tables total.**

---

## 10. THE WRITE PATH (STEP BY STEP)

When a write tool (e.g., `rollback_agent`) is called:

1. **Authenticate**: Bearer token → principal, or /mcp/<secret> → principal
2. **Authorize**: Check principal's role against the tool's required permissions
3. **Rate limit**: Token bucket check, reject with 429 / -32002 if exceeded
4. **Block check**: Is this action_class/entity/field blocked? If yes, refuse
5. **Begin transaction**: `BEGIN IMMEDIATE`
6. **Apply write**: Insert ledger row with hash chain
7. **Evaluate rules**: Check all 7 invariants against the new state
8. **Open alerts**: For any rule that just failed, create an alert (same transaction)
9. **Commit**: `COMMIT` — everything or nothing
10. **Log**: Write to request_log with principal_id and request_id
11. **Return**: Success or typed error (never a stack trace)

**If any step fails:** The entire transaction rolls back. No partial writes.

---

## 11. THE REPAIR PATH (STEP BY STEP)

When a judge proposes + approves + executes a repair:

1. **Propose**: `propose_plan(incident_id)` → deterministic plan with plan_hash
2. **Simulate** (optional): `simulate_plan(...)` → dry run in rollback transaction, head seq/hash unchanged
3. **Approve**: `approve_plan(plan_id, approver)` → distinct approver, plan-hash match, 24h freshness, recorded as control event
4. **Execute**: `execute_plan(plan_id, executor, idempotency_key)` → verify hash, approval, freshness, idempotency, then `BEGIN IMMEDIATE` → recheck versions → apply via `repair()` → commit
5. **Verify**: `verify_incident(incident_id)` → chain integrity, rule invariants, no duplicates, later writes preserved
6. **Record effect**: `mark_effect_resolved(effect_id, resolver, state)` → payment marked as human task, never reversed

**The repair writes new ledger rows** (seq 29, 30, 31 in our test) with `old` → `new` values. The original bad write (seq 10) is never deleted or modified.

---

## 12. THE MCP SURFACE

All 25 tools:

| Tool | Category | Auth | Description |
|------|----------|------|-------------|
| list_agents | Read | Open | List all agents |
| get_system_health | Read | Open | Evaluate all 7 invariants |
| get_alerts | Read | Open | List all alerts |
| get_action_log | Read | Open | Ledger with pagination |
| run_scenario | Write | RBAC | Run f1/f2/f3 scenario |
| quarantine_agent | Write | RBAC | Quarantine an agent |
| rollback_agent | Write | RBAC | Rollback an alert |
| release_agent | Write | RBAC | Release a quarantined agent |
| reset_demo_data | Write | RBAC | Reset the demo world |
| get_capabilities | Read | Open | List tool capabilities |
| list_incidents | Read | Open | List incidents |
| get_incident | Read | Open | Get incident by ID |
| investigate_incident | Read | Open | Investigation report |
| analyze_impact | Read | Open | Blast radius |
| propose_plan | Write | RBAC | Propose repair plan |
| simulate_plan | Read | Open | Simulate in rollback |
| reconcile_world | Write | RBAC | Full re-evaluation |
| compare_runs | Read | Open | Clean vs faulted diff |
| approve_plan | Write | RBAC | Approve a plan |
| reject_plan | Write | RBAC | Reject a plan |
| revise_plan | Write | RBAC | Revise a plan |
| execute_plan | Write | RBAC | Execute approved plan |
| mark_effect_resolved | Write | RBAC | Mark external effect resolved |
| escalate_incident | Write | RBAC | Escalate an incident |
| block_action_class | Write | RBAC | Block an action class |

**Annotations:** Read-only tools have `readOnlyHint: true`. Destructive tools (quarantine, release, reset, approve, reject, revise, execute, mark_effect_resolved, escalate, block) have `destructiveHint: true`.

---

## 13. THE OPERATOR CONSOLE

**URL:** https://rewind-ledger.fly.dev/console

**Design:** Light theme, white background, left navigation bar, dense 14px layout, every graph has a table alternative.

**11 Pages:**

| Page | What you see |
|------|-------------|
| Overview | Ledger health, incident states, invariant status, recent control events |
| Incidents | All incidents with filters (state, rule, search) |
| Incident Detail | Ledger timeline, attribution, gaps/contradictions, blast radius, repair preview |
| Repairs & approvals | Proposed/approved/executed plans |
| Clean vs faulted | Twin-run diff (clean vs faulted scenario) |
| Receipts | Recovery receipts with JSON export |
| Blast radius | Impact scope of an incident |
| Activity | Ledger + control-plane search |
| Integrations | Source systems, evidence coverage |
| Policies | Deterministic rules list |
| Recovery history | All recovery attempts |

**Key design principles:**
- **Read-only**: The console never writes to the ledger or control chain
- **Honest states**: Empty states are real, not fake data; demo data is labeled
- **Graph + table**: Every visualization has a table alternative
- **Edge certainty**: Confirmed / derived / inferred edges are styled differently
- **CSP**: Strict Content Security Policy, no external requests

---

## 14. SECURITY MODEL

| Layer | Protection |
|-------|-----------|
| **Transport** | HTTPS only (Fly.io forces HTTPS) |
| **Authentication** | Bearer token header or /mcp/<secret> path |
| **Authorization** | Role-based: observer / operator / approver / admin |
| **Rate limiting** | Token bucket per principal, 429 on exceed |
| **Request ID** | X-Request-Id echoed in headers and _meta |
| **Log redaction** | Bearer tokens and path secrets redacted |
| **Append-only** | Ledger rejects UPDATE/DELETE via triggers |
| **Hash chain** | Tamper-evident ledger and control chains |
| **Distinct approver** | Proposer ≠ approver |
| **Plan freshness** | 24h TTL on plans |
| **Idempotency** | Duplicate executions detected and rejected |
| **Safety checks** | 14 pre-execution checks |
| **CSP** | Strict Content Security Policy on console |

**Demo mode** (`MCP_AUTH_MODE=open`): Zero auth on all tools, built-in `demo-operator` and `demo-approver` principals auto-mapped. Used for hackathon demos only.

**Production mode** (`MCP_AUTH_MODE=bearer`): Full RBAC with 401/403, no auto-mapping.

---

## 15. LIVE ENDPOINTS

### Fly.io (Production — Live Now)
| Endpoint | URL |
|----------|-----|
| Health | https://rewind-ledger.fly.dev/health |
| Console | https://rewind-ledger.fly.dev/console |
| MCP | https://rewind-ledger.fly.dev/mcp |
| API Overview | https://rewind-ledger.fly.dev/api/overview |
| API Incidents | https://rewind-ledger.fly.dev/api/incidents |
| API Receipts | https://rewind-ledger.fly.dev/api/receipts |
| API Policies | https://rewind-ledger.fly.dev/api/policies |

### Render (Ephemeral Demo — Redeploying)
| Endpoint | URL |
|----------|-----|
| Health | https://rewind-q6zr.onrender.com/health |
| Console | https://rewind-q6zr.onrender.com/console (may 404 during redeploy) |

---

## 16. HOW TO TEST IT YOURSELF (JUDGE SIMULATION)

Copy these exact JSON-RPC calls into your MCP client against `https://rewind-ledger.fly.dev/mcp`:

### Phase 1: Connect
```
Call 1: initialize (no auth)
Call 2: tools/list (no auth) — expect 25 tools
Call 3: get_system_health (no auth) — expect some FAIL
```

### Phase 2: Diagnose
```
Call 4: list_incidents — get incident IDs
Call 5: analyze_impact with incident_id — get scope
Call 6: get_alerts — see which rules failed
```

### Phase 3: Repair
```
Call 7: propose_plan with incident_id — get plan_id
Call 8: simulate_plan — dry run, no writes
Call 9: approve_plan with plan_id + approver (needs bearer)
Call 10: execute_plan with plan_id + executor + idempotency_key (needs bearer)
Call 11: get_system_health — expect previously FAIL rules now PASS
Call 12: does/not/exist — expect error.code = -32601
```

### Phase 4: Verify on Console
Open https://rewind-ledger.fly.dev/console and check:
- Overview: rules now passing
- Incidents: your incident resolved
- Incident Detail: timeline showing fault → repair
- Receipts: receipt with ledger anchor

---

## 17. GLOSSARY

| Term | Meaning |
|------|---------|
| **Ledger** | Append-only hash-chained table of all writes |
| **Seq** | Sequence number — the order of writes |
| **Head** | The latest sequence number |
| **Row hash** | SHA256 of a ledger row, used for tamper detection |
| **Prev hash** | Hash of the previous row, creating the chain |
| **Invariant** | A business rule that should always be true |
| **Alert** | Opened when an invariant fails |
| **Incident** | A tracked alert with a lifecycle |
| **First bad seq** | The sequence of the write that first caused a break |
| **Plan** | A deterministic sequence of repair actions |
| **Plan hash** | SHA256 of the plan, used for verification |
| **Idempotency key** | Unique key to prevent duplicate execution |
| **External effect** | A side effect (like a payment) that can't be reversed |
| **Control chain** | Second hash chain for all decisions |
| **MCP** | Model Context Protocol — standard for AI assistant tool access |
| **RBAC** | Role-Based Access Control |
| **TTL** | Time-To-Live (24 hours for plans) |

---

## 13. UI/UX Design (New in v2)

### Landing Page (`/`)
The landing page is the first impression — a clean, white-themed dashboard that presents the system's purpose and current status at a glance:

- **Gradient hero section** with indigo-to-blue gradient and subtle radial glow
- **Stat cards** showing ledger rows, open alerts, rules passing/failing, and chain integrity with color-coded status (green/amber/red)
- **Navigation grid** with four cards: Operator Console, Deep Health, Proof Exhibit, MCP Endpoint — each with icon, title, and description
- **MVP feature cards** explaining the four core values: first bad sequence attribution, surgical repair, never rewrite money, hash-chained ledger
- **Fully responsive** — stacks to single column on mobile devices

### Console (`/console`)
The operator console is a dense, read-only dashboard with CSS animations and micro-interactions:

- **CSS keyframe animations**: `fadeIn` (entrance), `slideUp` (KPI entrance), `pulse` (alert indicators), `progressFill` (animated progress bars), `bounceIn` (highlighted elements)
- **Hover lift effects** on cards, nav items, and buttons — subtle `translateY(-1px)` with enhanced shadow
- **Animated progress bars** — fill from 0% to target value on page load, color-coded by status (ok/warn/bad)
- **Staggered KPI entrance** — each KPI card slides up with a slight delay
- **Left navigation** with grouped sections (Monitor, Recover, Evidence) and active state highlighting
- **Chain integrity indicator** in sidebar footer — color-coded dot (green/amber/red) with pulse animation on warning states
- **All CSS-only** — no JavaScript, complies with strict Content Security Policy (`style-src 'unsafe-inline'`)

### Design Principles
- **White theme, dense layout** — 14px base font, compact cards, high information density
- **Honest states** — empty states are real, demo data is labeled, no fake metrics
- **Color semantics** — green (ok), amber (warn), red (bad), blue (info), muted (unknown)
- **No JavaScript** — all interactivity via CSS transitions and animations

You're not just looking at a CRUD app. You're looking at:

1. **Financial integrity**: Money is integer rupees, never rewritten, always flagged
2. **Tamper evidence**: Every write is hash-chained; you can prove nothing was secretly changed
3. **Surgical repair**: Fix only what's broken, preserve everything else
4. **Attribution without blame**: Name the first bad write, not the last writer
5. **Human-in-the-loop**: Plans need approval, payments need human resolution
6. **MCP-native**: Built from the ground up for AI assistants to connect to

This is what production-grade financial infrastructure looks like: append-only, auditable, deterministic, and human-supervised.

---

**End of documentation.** This covers every phase, every component, and every design decision in the Rewind project. Use this for your mentorship round — you now have the complete inner idea of how it works.