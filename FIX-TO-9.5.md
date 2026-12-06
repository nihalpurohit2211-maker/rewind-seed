# Rewind — Complete Step-by-Step Fix & Upgrade Plan (Target: 9.5+ / 10)

> **Audience**: Written for parallel AI agents (any model tier) to execute **without guessing**. Follow every step in order, keep file ownership strictly disjoint per worker, and never break the frozen invariants in Section 0.

---

## 0. Frozen Invariants (DO NOT BREAK)
1. **Exactly 25 tools in `src/tools.js`**: `test/s10.test.js` and `test/s60-mcp-surface.test.js` assert `tools.length === 25` and the exact 25 tool names. **Do NOT add a 26th tool or rename any tool.**
2. **Legacy `f1` / `f3` / `GOLDEN/demo.txt`**: Never modify `SEED_EVENTS`, `F1_FAULT`, `F2_FAULT`, `F3_FAULT`, `ORDINARY_TAIL`, `src/cli.js`, `GOLDEN/demo.txt`, or `migrations/0001..0003`.
3. **Architecture Rules (`test/arch.test.js`)**:
   - `src/tools.js` MUST NEVER contain raw SQL `INSERT`/`UPDATE`/`DELETE` on ledger or control-plane tables (`arch rule 3` and `arch rule 6`). All DB mutations live in `src/` engine modules (`gateway.js`, `control.js`, `engine/*`, `agents.js`, `alerts.js`).
   - `src/engine/plan.js` and `src/engine/escalate.js` MUST NEVER import `execute.js` or `gateway.js` (`arch rule 4`).
   - `src/engine/safety.js` MUST NEVER import `execute.js` or `gateway.js` (`arch rule 5`).
4. **No hardcoded secrets**: Run `node scripts/secret-scan.mjs` before every commit.
5. **Clean env for tests**: On Windows PowerShell, always run `Remove-Item Env:ALLOW_RESET -ErrorAction SilentlyContinue` before `npm test` and `npm run test:seam`.

---

## 1. Phase 1 — Parallel Workers (Strict Disjoint File Ownership)

Launch **4 workers in parallel**, each editing ONLY its assigned files:

---

### Worker A — MCP Schema Bridge, Transport, Control Chain & Reset
**Allowed files ONLY**: `src/schema-bridge.js`, `src/mcp.js`, `src/control.js`, `src/reset.js`

#### Task A1: Fix Zod stripping nested objects (`src/schema-bridge.js`)
- **Problem**: Lines 51–52 build `base = z.object(shape)`. For tools whose schema has `{ type: 'object' }` without `properties` (`compare_runs.clean_run`, `compare_runs.faulted_run`, `revise_plan.revised_plan`, `escalate_incident.package`), Zod strips all keys to `{}`—making all 3 tools 100% uncallable via MCP.
- **Exact Fix** in `src/schema-bridge.js` around line 52:
  ```js
  base = z.object(shape);
  if (schema.additionalProperties === false) {
    base = base.strict();
  } else {
    base = base.passthrough();
  }
  ```

#### Task A2: Fix `GET /proof/checkpoints` when `CHECKPOINT_KEY` is unset (`src/mcp.js`)
- **Problem**: `GET /proof/checkpoints` returns HTTP `500 {"status":"error","error":"CHECKPOINT_KEY not set"}` when the host secret is absent.
- **Exact Fix** in `src/mcp.js` (around lines 504–525):
  - Check `const key = process.env.CHECKPOINT_KEY || config.checkpointKey;`.
  - If `!key`, return HTTP `200` JSON:
    `{ status: 'ok', configured: false, reason: 'CHECKPOINT_KEY not set', checkpoints: [] }`
    (Check `test/s83-boundary-fixes.test.js` first to make sure any existing `/proof/checkpoints` test still passes when `CHECKPOINT_KEY` *is* set.)

#### Task A3: Expand `request_log` tracking to ALL MCP write/simulate tools (`src/mcp.js`)
- **Problem**: `writeToolCalls` only matches `WRITE_TOOLS.has(m.params.name)`. `simulate_plan` is missing from `WRITE_TOOLS`, and check `src/mcp.js:762-779` to ensure `request_log` rows are inserted cleanly whenever `writeToolCalls.length > 0` (including `simulate_plan`).
- **Exact Fix**:
  - In `src/mcp.js:724`, match `WRITE_TOOLS.has(m.params.name) || m.params.name === 'simulate_plan'`.
  - Wrap `insertReqLog.run(...)` in `INSERT OR IGNORE INTO request_log ...` just in case a client sends a duplicate `X-Request-Id` header.

#### Task A4: Return `count` from `verifyControlChain` (`src/control.js`) & recreate control triggers on reset (`src/reset.js`)
- **Exact Fix in `src/control.js:106`**:
  - Return `{ ok: true, count: rows.length }` (and on failure `{ ok: false, count: rows.length, first_bad_seq: i + 1, first_bad_id: row.id }`).
- **Exact Fix in `src/reset.js:66-68`**:
  - Ensure `createTriggers(db)` recreates BOTH `ledger_no_update`/`ledger_no_delete` AND `control_events_no_update`/`control_events_no_delete` (read `migrations/` for the exact `control_events` trigger SQL before editing `src/reset.js`!).

---

### Worker B — Core Engine, Safety Gate, Simulation, Block & Attribution
**Allowed files ONLY**: `src/engine/block.js`, `src/engine/simulate.js`, `src/engine/plan.js`, `src/engine/execute.js`, `src/attribution.js`

#### Task B1: Validate `expires_at` in `block_action_class` (`src/engine/block.js`)
- **Problem**: `expires_at: "not-a-date"` or `"2020-01-01T00:00:00Z"` is accepted silently. String comparison `now <= expires_at` treats `"not-a-date"` as an immortal block.
- **Exact Fix** in `blockActionClass(db, input)`:
  - When `expires_at !== undefined && expires_at !== null && expires_at !== ''`:
    - Parse `const parsed = Date.parse(expires_at);`.
    - If `Number.isNaN(parsed)` or `!/^\d{4}-\d{2}-\d{2}T/.test(String(expires_at))`, throw an Error with code `INVALID_EXPIRES_AT`: `block: invalid expires_at "${expires_at}" (expected ISO-8601 timestamp)`.
    - Compare against `const nowMs = Date.parse(now);`: if `parsed <= nowMs`, throw an Error with code `EXPIRED_TIMESTAMP`: `block: expires_at "${expires_at}" must be in the future`.

#### Task B2: Harden `simulateWrite()` (`src/engine/simulate.js`)
- **Problem**: `simulate_plan` accepts `value: -50` or `value: 0` on positive invoice fields, and ignores active `block_action_class` rules.
- **Exact Fix** in `src/engine/simulate.js`:
  - Read `src/engine/simulate.js` completely first.
  - Before executing the simulated write, check `isBlocked(db, { action_class: actionClassFor(tool), entity, field })` (map `update_invoice` -> `'invoice_write'` or `'recovery'`, `issue_payment` -> `'payment'`, etc. — check `src/gateway.js` for the exact `action_class` mapping!). If blocked, return `{ ok: false, error: 'blocked_by_policy: ...', diff: null, invariants: null }`.
  - For numeric positive fields (`qty`, `unit_price`, `amount`, `approved_total`, `net`, `tax`, `payable`), if `typeof value !== 'number' || !Number.isFinite(value) || value <= 0` (except `discount` which can be `>= 0`), return `{ ok: false, error: 'invalid_value: field "' + field + '" requires a positive number' }`.

#### Task B3: Domain-Safe `planIncident()` (`src/engine/plan.js`)
- **Problem**: Lines 139–140 crash with `TypeError: Cannot read properties of undefined (reading 'po_id')` when `alert.entity` is `PAY-1042` (`INV-ONE-PAYMENT`), `PO-1042`, or a Commerce queue entity (`C-*`/`S-*`), or when `alert.field` is `source_doc` (`INV-ENTITY-SOURCE`).
- **Exact Fix** in `src/engine/plan.js`:
  - Check `const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(entity);`
  - If `!invoice || !['qty', 'discount', 'net', 'tax', 'payable'].includes(field)`:
    - Do **NOT** access `invoice.po_id`!
    - Look up any `external_effects` for `incidentId` (or `PAY-*` rows matching `entity`).
    - Emit a valid, schema-compliant plan (`PLAN_SCHEMA`) with:
      - `strategy: entity.startsWith('C-') || entity.startsWith('S-') ? 'contain' : 'escalate'`
      - `diagnosis`: clear explanation (e.g., `"Non-invoice or non-recomputable fault on ${entity}.${field} (${alert.rule_id}); requires containment or human escalation."`)
      - `actions: []` (valid under `PLAN_SCHEMA`)
      - `risk: 'high'`, `approval_requirement: true`, `action_class: 'recovery'`
      - `on_failure: 'escalate'`, `verification: 'confirm_containment_or_escalation'`
      - Compute `plan_hash` via `planHash(...)` as usual.

#### Task B4: Harden `executePlan()` (`src/engine/execute.js`)
Fix ALL 5 issues in `src/engine/execute.js` carefully (read all of `src/engine/execute.js`, `test/s52`, `test/s64`, `test/s68`, `test/s73` first so no existing test breaks!):
1. **Check `plan.status === 'executed'` BEFORE `stale_plan`**:
   - If `plan.status === 'executed'`, return a clean typed error `PLAN_ALREADY_EXECUTED` (`execute_plan: plan "${planId}" is already executed`) instead of reaching `targetVersion > basis_seq` and throwing `illegal_transition`.
2. **Cross-plan `idempotency_key` collision check**:
   - Store a request fingerprint alongside the idempotency row (or compare `cached.plan_id === planId && cached.plan_hash === plan.plan_hash && cached.executor === executor`).
   - Check `migrations/` for `idempotency_keys` columns! If `idempotency_keys` only has `(key, state, result, created_at)`, store `plan_id`, `plan_hash`, `executor` inside the JSON `result` (or `request_fingerprint` inside JSON before `done`), AND on replay verify `cachedResult.planId === planId && (!planHash || cachedResult.planHash === plan.plan_hash)`. If they differ, throw typed error `IDEMPOTENCY_KEY_CONFLICT` (`execute_plan: idempotency_key "${idempotencyKey}" already used for a different plan "${cachedResult.planId}"`)!
   - Also include `executor` in the returned result object (`{ ..., executor }`) so `tools.js` never prints `by undefined`.
3. **Enforce `block_action_class` (`action_class: "recovery"` and action-level `(entity, field)`)**:
   - Inside `executePlan()`, before mutating anything, check `isBlocked(db, { action_class: plan.plan.action_class || 'recovery', entity: plan.plan.target })` AND for each action in `plan.plan.actions`, check `isBlocked(db, { action_class: plan.plan.action_class || 'recovery', entity: a.entity, field: a.field })`.
   - If blocked, throw typed error `BLOCKED_BY_POLICY` (`execute_plan: blocked by policy on ${plan.plan.action_class}:${plan.plan.target}`).
4. **Separation of Duties (`approver !== executor`)**:
   - Check `test/s64-execute.test.js`, `test/s52-plan-lifecycle.test.js`, and `test/s73-fault-matrix.test.js` first!
   - When an approval row exists in `approvals` for `planId` (`decision = 'approved'`), if `approval.approver === executor`, throw typed error `SEPARATION_OF_DUTIES` (`execute_plan: executor "${executor}" cannot be the same principal as approver "${approval.approver}"`). *(If an existing test passes the same name like `'admin'`/`'AG-REPAIR'` as both approver and executor, update that test's approver to `'approver-1'` ONLY if appropriate—or inspect why it did so first!)*
5. **Execute `plan.actions` inside ONE transaction (fixing Fault #1 & #4)**:
   - Keep `src/repair.js` untouched for the frozen v1 `rollback_agent` tool (`F8` / `S1`).
   - In `executePlan()`: when `plan.plan.actions.length > 0` and actions are `restore` / `recompute` / `reconstruct`, execute them via `gateway.write()` (`AG-REPAIR` token) inside **one** `BEGIN IMMEDIATE` transaction (or keep `repair()` parity if `actions` match `f1` so `receipt_id`, `preserved`, `recomputed`, `lost`, `snapshot_would_lose`, and `control_events` match `s52`/`s64`/`s68` 100%!). Verify against `s52`, `s64`, `s67`, `s68`, `s73`, `s82`!

#### Task B5: `request_log` batch detection + `upstream_cause` (`src/attribution.js`)
- In `attribute(db, alertId)`:
  1. Check `request_log` for a batch (`SELECT 1 FROM request_log WHERE first_seq <= ? AND last_seq >= ? AND first_seq < last_seq LIMIT 1`) before falling back to `at` equality for `confidence = 0.8`.
  2. If `row.source_doc` is set, query the latest write on `row.source_doc` with `seq < row.seq`. If found, attach additive `upstream_cause: { entity: row.source_doc, seq: up.seq, agent_id: up.agent_id, tool: up.tool }`.

---

### Worker C — Scenarios (`f4`, `c1`), Kill Switch Telemetry & `src/tools.js`
**Allowed files ONLY**: `src/agents.js`, `src/engine/dispatch.js`, `src/alerts.js` (and **then** `src/tools.js` after Workers A & B finish!)

#### Task C1: Expose `f4` & `c1` via `run_scenario` (`src/agents.js`, `src/tools.js`)
- Update `src/tools.js` `run_scenario` schema:
  - `id: { type: 'string', enum: ['f1', 'f2', 'f3', 'f4', 'c1'], description: 'Scenario id (f1-f3 invoice faults, f4 multi-fault cascade, c1 policy block + commerce kill-switch).' }`
  - Update `description` to mention `f1, f2, f3, f4 or c1`.
- In `src/tools.js` `runScenarioTool`: return `c1`'s summary (`blocked`, `commerce` dispatched vs blocked counts, `writes`) clearly in the MCP tool payload so a judge running `run_scenario("c1")` sees the full Kill-Switch proof immediately!

#### Task C2: Fix `execute_plan` replay message & schema docs (`src/tools.js`)
- Line ~605 (`executePlanTool`): fix replay message so it uses `result.executor || args.executor` (never `undefined`!).
- Add `demo-operator` to the `execute_plan` `executor` parameter description (`Allowed: AG-EXECUTE, AG-REPAIR, AG-SEED, demo-operator`).

#### Task C3: Check `reconcile_world` + dynamic incident creation (`src/alerts.js` / `src/tools.js`)
- Check `test/s05`, `test/s06`, `test/s51` to see if tests expect `incidents` NOT to be created by `reconcileWorld()` alone or if `propose_plan` already auto-creates/accepts `alert_id`. Report findings and ensure dynamic faults can be planned cleanly via `propose_plan`.

#### Task C4: Check `rollback_agent` safety gate (`src/tools.js`)
- Remember `seam/01-f1.seam.mjs` and `test/s18` call `rollback_agent` directly as part of the frozen `S1` Legacy Contract (`F8`).
- Do **NOT** break `S1` or `test/s18`. Instead, check `test/arch.test.js` & `seam/01`, and if safe, update `rollback_agent`'s description to clearly label it as the legacy v1 direct-repair tool (and in `production` / `bearer` mode require `admin` role—already enforced in `mcp.js` `TOOL_ROLES`).

---

### Worker D — Website & Technical Console Overhaul (`src/landing.js`, `src/console.js`)
**Allowed files ONLY**: `src/landing.js`, `src/console.js`

#### Task D1: Fix Landing Page `/` (`src/landing.js`, visible defects from Screenshot 1)
1. **Fix the 4th `Chain` stat card overflow**:
   - Currently `<dd><span class="hash">intact · head 32 · 280cf98ccad5...</span></dd>` wraps onto 3 giant bold lines.
   - Change `<dd>` to show ONLY the short status (`intact` / `broken` / `not checked`), styled with a subtle color (`--ok` / `--bad` / `--warn`), and add `<span class="stat-sub">head #' + esc(health.ledger.head_seq) + ' · ' + esc(shortHash(health.ledger.head_hash)) + '</span>` underneath it in small `12px` monospace muted text!
2. **Fix the dead `GET /mcp` nav card**:
   - Replace `<a class="nav-card" href="/mcp">` (which returns HTTP 405 on browser click!) with `<a class="nav-card" href="/console/integrations">` (or `/proof`) showing `<h3>MCP Surface · 25 Tools</h3><p>POST /mcp (Streamable HTTP) · View capabilities</p>`.
3. **Update copy to match Sub-Theme 03 (The Kill Switch)**:
   - Update `.brand-sub` from `Financial Ledger Recovery · MCP Native` to `AI Recovery Orchestrator & Kill Switch · MCP Native`.
   - Add a 5th pill or update hero badge showing `Dual Hash Chain · Pre-Dispatch Kill Switch · 25 MCP Tools`.

#### Task D2: Fix Console Dashboard Bugs & UI Polish (`src/console.js`, visible defects from Screenshots 2 & 3)
1. **Fix KPI Sparkline Overlap (Screenshot 2)**:
   - Currently `.kpi-spark` is `position: absolute; right: 12px; bottom: 10px;` and draws **directly on top of `.kpi-sub`**!
   - Update `kpi()` HTML + CSS:
     ```html
     <article class="kpi ...">
       <p class="kpi-label">...</p>
       <div class="kpi-row">
         <p class="kpi-value">...</p>
         <div class="kpi-spark">...</div>
       </div>
       <p class="kpi-sub">...</p>
     </article>
     ```
     With `.kpi-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 10px; margin: 4px 0; }` and `.kpi-spark { position: static; flex-shrink: 0; opacity: 0.95; }`. Now the sparkline NEVER collides with `.kpi-sub` at `1440px`, `390px`, or `320px`!
2. **Fix `chain unchecked` on Subpages (Screenshot 3)**:
   - In `renderConsole()`, or in `pageIncidents`, `pageIncidentDetail`, `pageWorld`, `pageRepairs`, `pageCompare`, `pageReceipts`, `pageBlast`, `pageActivity`, `pageIntegrations`, `pagePolicies`, `pageHistory`, pass `{ deep: true }` to `systemHealth(db, config, { deep: true })` (SQLite chain verification over 30–200 rows takes < 1 ms).
   - That makes the sidebar status consistently show green **`chain intact`** across all 12 pages instead of flipping to orange `chain unchecked` when navigating! (Keep `unchecked` fallback if `intact === null`, and update `test/s85-console-dashboard.test.js` if needed so it tests `intact === null` directly or tests `deep` behavior).
3. **Fix `request_log` empty `[]` bug**:
   - In `pageActivity` (`lines 3228, 3231`) and `renderApi` `/api/activity` (`lines 3854, 3855`), replace `ORDER BY id DESC` with `ORDER BY ts DESC, rowid DESC` (`request_log` has `request_id`, no `id` column!).
4. **Fix `control_chain.count: 0` bug**:
   - In `safetyTelemetry(db)` (around line 1223), query `const totalControl = scalar(db, 'SELECT COUNT(*) AS n FROM control_events');` and set `count: vc.count ?? totalControl`.
5. **Fix Topbar `Refresh` button**:
   - Pass `refreshHref` (built from `pathname` + non-empty `query` string) from `renderConsole()` into all `page*` calls or inject it in `layout()` so clicking `Refresh` reloads the current page instead of jumping to `/console`.
6. **Fix Incident Detail scoping**:
   - Scope `control_events` query in `pageIncidentDetail` (`lines 1754-1755`) so `INC-1` does not match `INC-10` (check exact `ref_id = ?` or JSON boundary), and scope `evidence_items` to the incident (or label `Recent evidence` clearly if global).
7. **Overall Dashboard Polish**:
   - On `pageBlast` (Screenshot 3): add a clean `<form method="get" action="/console/blast">` incident picker at the top if not already prominent, render `State` with `statusPill()`, and render `Entity` / `Rule` / `First bad seq` in crisp monospace pills.
   - On `pageOverview`: ensure the **Dual chain & engine telemetry** and **Kill-switches, blocks & external effects** cards render cleanly above the charts or right below the KPIs so judges immediately see technical telemetry without scrolling far.
   - Preserve strict CSP (`default-src 'none'`), zero JS, HTML escaping, and verify `test/s79`, `test/s85`, and `test/s90` all pass!

---

## 2. Phase 2 — Verification, Git Push & Live Render Stress Test

1. Write comprehensive regression tests in `test/s86-deep-fixes-and-ui.test.js` covering:
   - `compare_runs`, `revise_plan`, `escalate_incident` over real HTTP `/mcp` (no Zod stripping!)
   - `run_scenario("f4")` and `run_scenario("c1")` over `/mcp`
   - Cross-plan `idempotency_key` collision → `IDEMPOTENCY_KEY_CONFLICT`
   - `block_action_class` (`action_class: "recovery"`) blocking `execute_plan`
   - `block_action_class` rejecting invalid / past `expires_at`
   - Separation of duties (`approver === executor` rejected)
   - Already-executed plan returning `PLAN_ALREADY_EXECUTED` (never `illegal_transition`)
   - `planIncident()` on `PAY-*` and `C-*`/`S-*` without crashing
   - `simulate_plan` rejecting `value <= 0` and blocked writes
   - `/api/safety` `control_chain.count > 0` and `/api/activity` `request_log.length > 0`
   - Landing page `/` has no dead `GET /mcp` link and clean `stat-sub`, and `/console` uses `.kpi-row` without overlap.
2. Run ALL gates with clean env (`Remove-Item Env:ALLOW_RESET -ErrorAction SilentlyContinue`):
   - `npm test`
   - `npm run test:seam`
   - `npm run golden-check`
   - `npm run mcp-smoke`
   - `node scripts/secret-scan.mjs`
   - `node scripts/baseline-floor.mjs`
   - `node scripts/trace-check.mjs`
3. Update `STATE.md`, commit on `main`, and push to `origin/main` (`https://github.com/nihalpurohit2211-maker/rewind-seed.git`).
4. Poll `https://rewind-q6zr.onrender.com/health?deep=1` until the new commit is live, then re-run the full 8-category adversarial MCP + Console stress test and confirm **9.5+ / 10** across all categories.
