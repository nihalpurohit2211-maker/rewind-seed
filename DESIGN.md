# Rewind `/console` Interactive White-Theme Design Spec (`DESIGN.md`)

## 1. Current State & Gaps (`HEAD 79e2ef0`)
- **What already works well:**
  - `src/console.js` already uses a light/white base (`--bg: #f8fafc`, `--surface: #ffffff`, crisp `#4f46e5` indigo accent, left sidebar navigation, responsive `.grid-2` / `.kpis` / `.table` / `.timeline` components) under strict zero-JS CSP (`CONSOLE_HEADERS`).
  - `src/mcp.js:243-362` already handles `POST /console/actions/run-scenario`, `/reset`, `/agent-action`, and `/console/incidents/<id>/<investigate|propose|approve|execute>` with `303` redirects + `?notice=`.
- **What is missing or unpolished right now:**
  1. **No Kill Switch / Policy Block UI Controls:** Judges on `/console` cannot quarantine/release individual agents (`quarantine_agent` / `release_agent`) or create a `block_action_class` rule via browser forms.
  2. **Bare `agent_action` Form:** `renderOverviewControls` (`src/console.js:1328-1336`) uses raw inline-styled inputs (`width:110px`), lacks `<select>` dropdowns for operational agents (`AG-BILL`, `AG-ORDERS`, `AG-PAY`, `AG-SHIP`, `AG-COMMS`), lacks `source_doc` and `action_class` fields, and has no 1-click fault presets (e.g., `BAD-DOC-1` or tax corruption).
  3. **Missing `f2` and `f3` in Scenario Lab:** Only `f1`, `f4`, `c1`, and `Reset` are shown.
  4. **No Surgical Diff Card on `/console` Overview:** `/` and `/proof` display `renderSurgicalDiffCard(db)` (`Preserved`, `Recomputed / Repaired`, `Lost`, `PAY-1042 Human-Only`), while `/console` does not.
  5. **Visual Polish:** Inline `style="..."` clutter in `renderOverviewControls`, and `noticeBanner` uses `.banner` (yellow warning styling) even when an action succeeded cleanly.

---

## 2. Design Principles (Non-Negotiables)
1. **Strict Zero-JS CSP Preserved:** Pure HTML5 `<form method="POST">` + CSS only. Zero `<script>` tags, zero inline `onclick=` / `onchange=` handlers. Must pass `CONSOLE_HEADERS` (`default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`).
2. **Pure White Operator Theme:** Clean `#ffffff` cards with `1px solid var(--border)` (`#e2e8f0`) on `#f8fafc` background, tabular numbers, clear visual hierarchy, generous spacing, and zero horizontal overflow on desktop or mobile.
3. **100% Engine Parity:** Every `POST /console/actions/*` route calls the exact same `findTool(...).handler(...)` functions used by `/mcp` — never a second implementation.
4. **Honest Auth-Mode Scopes:** Interactive `POST` control forms render when `authMode === 'open'` (live Render hackathon mode). In `bearer` mode, `/console` remains strictly read-only.
5. **Preserve Existing Contracts:** Keep existing `/console/actions/run-scenario`, `/reset`, `/agent-action`, and `/console/incidents/<id>/<action>` routes, existing test titles/anchors (`Interactive Lab Controls`, `Incident Actions`), and all 475+ tests green.

---

## 3. Target Layout & Information Architecture (`/console`)

### A. CSS Additions (`src/console.js`)
Add clean utility classes inside `src/console.js` CSS (matching existing tokens `--surface`, `--surface-2`, `--border`, `--border-strong`, `--accent`, `--ok-soft`/`--ok`, `--bad-soft`/`--bad`, `--warn-soft`/`--warn`):
- `.notice-banner`: Base banner with variants:
  - `.notice-ok` (`background: var(--ok-soft); border-color: #a7f3d0; color: var(--ok);`)
  - `.notice-err` (`background: var(--bad-soft); border-color: #fecaca; color: var(--bad);`)
  - Helper `noticeTone(msg)`: returns `notice-err` if `msg` matches `/rejected|blocked|cannot|error|failed|not found|unknown|must be/i`, else `notice-ok`.
- `.control-grid`: `display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; margin-bottom: 16px;`
- `.control-sub`: Clean section heading inside control cards (`font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 0 0 8px;`).
- `.btn-row`: `display: flex; flex-wrap: wrap; gap: 8px; align-items: center;`
- `.btn-danger`: White/red danger button (`background: var(--bad-soft); border-color: #fecaca; color: var(--bad); font-weight: 600;`) for `Quarantine` / `Reset`.
- `.btn-ok`: White/green button (`background: var(--ok-soft); border-color: #a7f3d0; color: var(--ok); font-weight: 600;`) for `Release` / `Approve` / `Execute`.
- `.form-grid`: `display: grid; grid-template-columns: repeat(auto-fit, minmax(135px, 1fr)); gap: 10px; align-items: end;`
- `.field`: `display: flex; flex-direction: column; gap: 4px; font-size: 12px; font-weight: 600; color: var(--text-2);`
- `.field input, .field select`: Clean white input (`background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); padding: 7px 9px; font-size: 12.5px; color: var(--text); width: 100%; box-sizing: border-box;`)
- `.agent-grid`: `display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px;`
- `.agent-card`: White bordered mini-card (`padding: 10px 12px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); display: flex; align-items: center; justify-content: space-between; gap: 8px;`)

### B. Console Overview Top-to-Bottom Flow
1. **Top Action Result Notice Banner (`noticeBanner(query)`):**
   - Renders `?notice=` with `notice-ok` or `notice-err` + quick link to `/console/incidents` or `/proof` when relevant.
2. **Demo / Auth Mode Banner (`demoBanner(config)`):**
   - Clearly states `open` hackathon mode vs `bearer` mode.
3. **Band 1 — KPI Strip (existing):**
   - Health, Open Alerts / Failing Rules, Ledger Integrity (`SHA-256` intact/broken), Control Chain, Quarantined Agents / Active Policy Blocks.
4. **Band 2 — Surgical Diff & Recovery Snapshot (`renderSurgicalDiffCard(db)`):**
   - Import `renderSurgicalDiffCard` from `./landing.js`.
   - Ensure CSS variables `--card`, `--ink`, `--ink-soft`, `--muted`, `--surface`, `--border`, `--ok-soft`, `--ok`, `--bad-soft`, `--bad`, `--warn-soft`, `--warn`, `--mono` align cleanly with `src/console.js` white tokens.
5. **Band 3 — Interactive Control Plane (`renderOverviewControls(config, db)`):**
   *(Keep card title starting with `Interactive Lab Controls (Zero-JS)` so existing references stay recognizable.)*
   Organized cleanly into **3 practical white-themed panels**:
   - **Panel 3A: Scenario Lab & World State**
     - Scenario buttons (`<form method="POST" action="/console/actions/run-scenario">`):
       - `Run f1 (Invoice Fault)` (`id=f1`, `btn-primary`)
       - `Run f2` (`id=f2`, `btn`)
       - `Run f3 (Comms/Hold)` (`id=f3`, `btn`)
       - `Run f4 (Multi-Fault Escalate)` (`id=f4`, `btn`)
       - `Run c1 (Policy/Commerce)` (`id=c1`, `btn`)
     - Action links / Reset:
       - `Reset Demo World` (`POST /console/actions/reset`, `btn-danger`)
       - Quick `<a class="btn" href="/console/incidents">Open Incidents</a>` and `<a class="btn" href="/proof">View /proof</a>`
   - **Panel 3B: Live Kill Switch & Policy Blocks**
     - Queries operational agents from `agents` table (`WHERE id IN ('AG-BILL','AG-ORDERS','AG-PAY','AG-SHIP','AG-COMMS') ORDER BY id`).
     - Renders `.agent-grid` showing each agent's `name` (`id`), status pill (`active` green or `quarantined` red), and a contextual toggle button:
       - If `active`: `<form method="POST" action="/console/actions/quarantine"><input type="hidden" name="agent_id" value="..."><input type="hidden" name="reason" value="Quarantined via console"><button class="btn btn-sm btn-danger" type="submit">Quarantine</button></form>`
       - If `quarantined`: `<form method="POST" action="/console/actions/release"><input type="hidden" name="agent_id" value="..."><input type="hidden" name="reason" value="Released via console"><button class="btn btn-sm btn-ok" type="submit">Release</button></form>`
     - Below the agent grid, a compact **Block Action Class** form (`POST /console/actions/block-class`) with `.form-grid`:
       - `action_class` (default `billing.update_invoice`)
       - `entity` (optional, e.g. `INV-1042`)
       - `field` (optional, e.g. `tax`)
       - `mode` (`<select name="mode">`: `stop-new`, `quarantine`, `escalate`)
       - `reason` (default `Blocked via console`)
       - Submit button: `Block Class` (`btn-danger`)
   - **Panel 3C: Custom `agent_action` Injector (+ 1-Click Fault Presets)**
     - **1-Click Presets** (`.btn-row` above the custom form):
       - Preset 1: *Inject Tax Corruption (`INV-1042.tax = 999`)* (`POST /console/actions/agent-action`)
       - Preset 2: *Inject Bad PO Source (`INV-1042.tax = 5000`, `source_doc = BAD-DOC-1`)* (`POST /console/actions/agent-action`)
     - **Custom Write Form** (`POST /console/actions/agent-action`) in `.form-grid`:
       - `agent_id` (`<select name="agent_id">`: `AG-BILL` (`BillingBot`), `AG-ORDERS` (`OrdersBot`), `AG-PAY` (`PayBot`), `AG-SHIP` (`ShipBot`), `AG-COMMS` (`CommsBot`))
       - `tool` (`<input name="tool" value="update_invoice">`)
       - `entity_id` (`<input name="entity_id" value="INV-1042">`)
       - `field` (`<input name="field" value="tax">`)
       - `value` (`<input name="value" value="999">`)
       - `source_doc` (`<input name="source_doc" placeholder="PO-1042 or BAD-DOC-1">`)
       - `action_class` (`<input name="action_class" placeholder="optional">`)
       - Submit button: `Execute agent_action` (`btn-primary`)
6. **Band 4+ — Existing Overview Cards (Open Incidents, Rule Health, Safety & Active Policy Blocks, Recent Ledger & Control Events).**

---

## 4. Backend `POST /console/actions/*` Routes (`src/mcp.js`)
Update `handleConsolePost(req, res, db, config, protocol)` in `src/mcp.js`:
1. **`POST /console/actions/agent-action`:**
   - Also forward `source_doc` (`params.get('source_doc') ? params.get('source_doc').trim() : undefined`) and `action_class` (`params.get('action_class') ? params.get('action_class').trim() : undefined`) into `findTool('agent_action').handler(db, ...)`.
2. **`POST /console/actions/quarantine`:**
   - Calls `findTool('quarantine_agent').handler(db, { agent_id: params.get('agent_id') || '', reason: params.get('reason') || 'Quarantined via console' }, config, DEMO_OPERATOR_PRINCIPAL)`.
   - Redirects `303` to `/console?notice=...`.
3. **`POST /console/actions/release`:**
   - Calls `findTool('release_agent').handler(db, { agent_id: params.get('agent_id') || '', reason: params.get('reason') || 'Released via console' }, config, DEMO_OPERATOR_PRINCIPAL)`.
   - Redirects `303` to `/console?notice=...`.
4. **`POST /console/actions/block-class`:**
   - Calls `findTool('block_action_class').handler(db, { action_class: params.get('action_class') || '', entity: params.get('entity') || undefined, field: params.get('field') || undefined, mode: params.get('mode') || 'stop-new', reason: params.get('reason') || 'Blocked via console', owner: 'demo-operator' }, config, DEMO_OPERATOR_PRINCIPAL)`.
   - Redirects `303` to `/console?notice=...`.
5. Note: All `/console/actions/*` POST routes remain gated by `authMode === 'open'` (403/disabled otherwise, preserving `bearer` mode safety).

---

## 5. Testing & Deployment Checklist
1. Add `test/s96-console-upgrade.test.js`:
   - `GET /console` renders white-theme panels, `Before vs. After · Surgical Ledger Diff`, all scenario buttons (`f1`..`f4`, `c1`), per-agent Quarantine/Release buttons, `block-class` form, and `agent_action` form with `source_doc` & `action_class`, with zero `<script>` tags and strict CSP headers.
   - `POST /console/actions/quarantine` quarantines `AG-BILL` and toggles button to `Release` on next `GET /console`; `POST /console/actions/release` restores `active`.
   - `POST /console/actions/block-class` creates a block (`billing.update_invoice`) and subsequent `POST /console/actions/agent-action` is blocked cleanly with `303` redirect notice.
   - `POST /console/actions/agent-action` with `source_doc=BAD-DOC-1` forwards `source_doc` and opens `INV-ENTITY-SOURCE`.
2. Update `EXPECTED_TESTS` in `scripts/preflight.mjs`.
3. Run `npm run verify:all` and `node scripts/preflight.mjs` (`PASS 8/8`).
4. Commit & push to `origin/main`, verify live on `https://rewind-py50.onrender.com/console`, then call `reset_demo_data` and verify `GET /health?deep=1` returns `200` (`intact: true`, `failing: 0`, `open: 0`).

---

## 6. Security Hardening Notes (Audit Remediation)

- **Console `approve` / `execute` (`C-1`):** `POST /console/incidents/<id>/approve` and `/execute` in `src/mcp.js` forward the stored `plan_hash` alongside `DEMO_APPROVER_PRINCIPAL` / `DEMO_OPERATOR_PRINCIPAL`, matching the strict `plan_hash` and principal-binding requirements on `approve_plan` and `execute_plan`.
- **Revised-plan allowlist (`C-2`):** `revise_plan` enforces restorative actions (`restore`, `recompute`), restorative fields (`qty`, `unit_price`, `discount`, `net`, `tax`), and finite numeric values; `status` and `payable` mutations are rejected.
- **Entity-existence & `agent_action` guards (`C-3`, `C-4`, `H-2`, `H-5`):** External writes and `POST /console/actions/agent-action` reject non-existent entities, non-writable `invoices.status`/`payable`, unknown/invented tools (`custom_write`), and `source_doc` > 2000 chars. Console `Location` notice headers are stripped of control/CRLF characters and truncated (`<= 500` chars).
- **Deep health `503` & alert closure (`C-5`, `H-1`, `H-3`, `H-4`):** `GET /health?deep=1` returns `503` (`ok: false`) on `control.intact === false` or `ledger.intact === false`; alerts close only when `verification.outcome === 'verified'`; `reconcile_world` and corrective `execute_plan` resolve open/reconciling incidents once rules pass.
