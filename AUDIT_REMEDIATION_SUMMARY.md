# Rewind Audit Remediation Summary (`C-1`–`C-5`, `H-1`–`H-5`)

## Git & Deployment State
- **Branch pushed:** `fix/audit-critical-high` (`1da9a3a`, pushed to `origin/fix/audit-critical-high`)
- **Main branch:** `e3c99f2` (synced with `origin/main`; 1 commit ahead of `fix/audit-critical-high` for `scripts/mcp-smoke.js` tmpdir isolation)
- **Working tree:** Clean
- **Reference spec:** `REMEDIATION.md`

---

## Fixes Applied

### Critical
1. **`C-1` — Required `plan_hash` & principal-bound approver**
   - `src/engine/approvals.js`, `src/engine/execute.js`: `approvePlan` and `executePlan` require `plan_hash` (`PLAN_HASH_REQUIRED` / `PLAN_HASH_MISMATCH`) and reject empty/missing `approver`.
   - `src/tools.js`: `approve_plan` and `execute_plan` require `plan_hash`; `approve_plan` binds `approver` to `principal.id` in `bearer` mode (or `APPROVER_ALLOWLIST` in `open` mode), rejecting forged/mismatched approvers. Fixed `proposePlanTool` to return `stored.plan_hash` when minting a new `plan_id`.
   - `src/mcp.js`: Console `approve` and `execute` POST handlers forward stored `plan_hash`.
2. **`C-2` — Revised-plan restorative allowlist & execution cross-check**
   - `src/engine/approvals.js`: `validateRevisedPlan` enforces `RESTORATIVE_ACTIONS` (`restore`, `recompute`), `RESTORATIVE_FIELDS` (`qty`, `unit_price`, `discount`, `net`, `tax`), and finite numeric values (`typeof value === 'number' && Number.isFinite(value)`), rejecting `status`/`payable` mutations and non-numeric values.
   - `src/engine/execute.js`: `executeActions` cross-checks executed steps against the stored approved plan (`ACTION_MISMATCH` / `PLAN_HASH_MISMATCH`).
3. **`C-3` — No phantom entity creation**
   - `src/gateway.js`: External `write()` and `agent_action` reject writes to non-existent entities (`BAD_INPUT`, no phantom row creation). Internal scenario/repair/execute callers (`src/agents.js`, `src/repair.js`, `src/engine/execute.js`, `src/engine/simulate.js`, `src/lab/runner.js`) pass `{ internal: true }`.
4. **`C-4` — Restricted `TABLE_COLUMNS.invoices`**
   - `src/gateway.js`: Removed `status` and `payable` from `TABLE_COLUMNS.invoices` (`['qty', 'unit_price', 'discount', 'net', 'tax']`).
5. **`C-5` — Health `ok` & deep `503`**
   - `src/health.js`, `src/mcp.js`: `ok` mirrors `status`; `GET /health?deep=1` returns HTTP `503` (`ok: false`) when `control.intact === false`, `ledger.intact === false`, or rules/alerts are unhealthy.

### High
6. **`H-1` — Post-verification alert closure; reject `partially_verified`**
   - `src/engine/execute.js`: Alerts close only when `verification.outcome === 'verified'`; `partially_verified` throws `VERIFICATION_FAILED` (`isError: true`) and keeps alerts open.
7. **`H-2` — Tool whitelist & strict action-class mapping**
   - `src/tools.js`, `src/gateway.js`: `agent_action` whitelists tools via `resolveCanonicalTool` (rejecting unknown/invented tools such as `custom_write`); `set_invoice`/`adjust_invoice` alias to `update_invoice`; removed `TABLE_ACTION_CLASSES` fallback.
8. **`H-3` — `reconcile_world` resolves incidents**
   - `src/alerts.js`: `reconcileWorld` transitions open incidents to `resolved` via `transitionIncident` when all alerts close and rules pass.
9. **`H-4` — `reconciling -> resolved` recovery**
   - `src/engine/approvals.js`, `src/engine/execute.js`: Corrective `propose`/`approve`/`execute` transitions `reconciling -> resolved` when `verification.outcome === 'verified'`.
10. **`H-5` — `source_doc` length cap & console `Location` sanitization**
    - `src/gateway.js`: Caps `source_doc` at `2000` characters (`MAX_SOURCE_DOC_LENGTH`).
    - `src/mcp.js`: Strips control/CRLF characters and truncates console `Location` notice headers (`<= 500` chars).

---

## Verification & Docs
- **Syntax check:** `node -c` on `src/*.js` and `src/engine/*.js` passed (`Syntax OK`).
- **Full suite:** `npm test` passed `491/491` (`0` failed, `0` skipped), including new regression tests in `test/s98-audit-engine-gateway.test.js` and `test/s98-audit-health-alerts-mcp.test.js` and updated legacy tests (`s03`, `s04`, `s19`, `s52`, `s63`, `s64`, `s74`, `s82`, `s86`, `s92`, `s93`, `s94`).
- **Docs updated:** `README.md`, `DESIGN.md`, `AGENTS.md`.
- **Remaining out-of-scope items:** Medium/Low findings (`M-1`–`M-5`, `L-1`–`L-3`) in `REMEDIATION.md`.
