# Rewind — 3-Minute Pitch & Live Demo Guide

**Event**: SEED Hackathon 2026 — Sub-Theme 03: *The Kill Switch*  
**Live MCP Endpoint**: `https://rewind-py50.onrender.com/mcp`  
**Read-Only Proof Exhibit**: `https://rewind-py50.onrender.com/proof`  
**Deep Health Probe**: `https://rewind-py50.onrender.com/health?deep=1`  
**Surface**: 25 MCP tools (14 write, 11 read/simulation) · 7 deterministic invoice invariants · Zero LLM in detection, attribution, policy, planning, or repair.

---

## 1. Three-Minute Pitch Script (180 Seconds)

### 0:00–0:25 — The Hook & The Problem
> "Autonomous agents are moving real money and mutating production state. When an agent makes a bad write—say, BillingBot overrides an invoice quantity from 40 to 180—nineteen other writes happen right after it. An audit log only tells you *what* changed, not *which* write was wrong. And a database snapshot rollback wipes out 15 valid concurrent writes."
>
> "Rewind is a deterministic kill switch, attribution engine, and surgical recovery layer exposed as 25 MCP tools."

### 0:25–0:55 — Deterministic Attribution (`f1`: BillingBot vs PayBot)
> "In scenario `f1`, the invoice `INV-1042` should be ₹19,116, but ₹95,580 left the account. Rewind evaluates seven domain invariants on every write inside a single immediate SQLite transaction. Two alerts fire, and attribution pins `BillingBot` at `seq 10` with confidence `1.0`—not `PayBot`, who touched the same invoice later at `seq 14` and `seq 28`. Attribution names the *first* bad write, never the last writer."

### 0:55–1:30 — The Kill Switch & Policy Blocks (`quarantine_agent` + `c1`)
> "Before any write reaches the ledger, Rewind's gateway enforces pre-dispatch kill-switch checks: `unknown_token`, `agent_quarantined`, `no_permission`, `bad_input`, and `blocked_by_policy`. We can quarantine `AG-BILL` in one call—any follow-up write from that agent is rejected immediately—or run scenario `c1`, where legitimate writes to `PO-1017` and `INV-1017` succeed while the `PAY-1042.amount` write is blocked by policy (`blocked_by_policy`) and `C-BLOCK`/`S-BLOCK` carry `kill_switch='on'`."

### 1:30–2:10 — Surgical Repair & Human-Only Boundary (`PAY-1042`)
> "Instead of rolling back the world, `rollback_agent` (or the governed `propose_plan` → `approve_plan` → `execute_plan` flow) performs field-level surgical repair: 4 repair writes (`seq 29–32`), **preserved 15 / recomputed 3 / repaired 1 / lost 0**."
>
> "Crucially, `PAY-1042` is never rewritten. ₹95,580 already left the bank account—silently restating a payment is worse than the original bug. Rewind records `PAY-1042` as a `pending_human` irreversible external effect, names it as downstream, and leaves it for a human to re-issue."

### 2:10–2:45 — Tamper-Evident Ledger & Governed Separation of Duties
> "Every ledger row is append-only (SQLite triggers block `UPDATE` and `DELETE`) and linked in a SHA-256 hash chain. If someone edits `seq 12` directly in the SQLite file, `/health?deep=1` immediately flips from `"intact":true` to `"intact":false` and flags the broken sequence. And in governed recovery, `propose_plan` and `approve_plan` enforce Separation of Duties: the approver must be distinct from the proposer."

### 2:45–3:00 — Close
> "Deterministic rules, zero LLM decisions, 25 MCP tools, one URL: `https://rewind-py50.onrender.com/mcp`."

---

## 2. Live MCP Prompts (`f1`, `f4`, `c1`)

Use these exact MCP JSON-RPC / natural-language prompts against `https://rewind-py50.onrender.com/mcp`:

### Scenario `f1` — Single-Fault Attribution & Surgical Repair
1. **Run `f1`**:
   ```json
   { "name": "run_scenario", "arguments": { "id": "f1" } }
   ```
2. **Inspect the broken invoice**:
   ```json
   { "name": "get_action_log", "arguments": { "entity": "INV-1042", "field": "payable" } }
   ```
3. **Check invariants & alerts**:
   ```json
   { "name": "get_system_health", "arguments": {} }
   ```
   ```json
   { "name": "get_alerts", "arguments": {} }
   ```
   *(Expected: 2 alerts open, `BillingBot` at `seq 10`, `confidence: 1.0`, `INV-TAX-BASE` passes by construction.)*
4. **Surgical repair**:
   ```json
   { "name": "rollback_agent", "arguments": { "alert_id": "A-1" } }
   ```
   *(Expected: 4 repair writes `seq 29..32`; preserved 15 / recomputed 3 / repaired 1 / lost 0; `PAY-1042` untouched.)*

### Scenario `f4` — Multi-Fault Cascading + Cross-Source + Duplicate Payment
1. **Run `f4`**:
   ```json
   { "name": "run_scenario", "arguments": { "id": "f4" } }
   ```
   *(Triggers: cross-source `INV-1042.discount` citing `PO-1017` -> `INV-ENTITY-SOURCE`; cascading `qty=180` -> `INV-QTY-MATCH` + `INV-NET-BASE`; duplicate payment `PAY-1042` + `PAY-1042-B` -> `INV-ONE-PAYMENT`.)*
2. **Investigate the incident**:
   ```json
   { "name": "list_incidents", "arguments": {} }
   ```
   ```json
   { "name": "investigate_incident", "arguments": { "incident_id": "INC-A-1" } }
   ```

### Scenario `c1` — Mixed Legitimate Writes + Policy Kill Switch
1. **Run `c1`**:
   ```json
   { "name": "run_scenario", "arguments": { "id": "c1" } }
   ```
   *(Expected: 7 legitimate writes to `RCPT-1017`, `PO-1017`, `INV-1017` succeed; the `PAY-1042.amount` write with `action_class: "payment"` is blocked by `blockActionClass` -> `blocked: 1`. Commerce queues `C-BLOCK` and `S-BLOCK` are seeded with `kill_switch: "on"` while `C-ALLOW` and `S-ALLOW` remain `"off"`.)*

---

## 3. Live Kill Switch Rejection Beat

To demonstrate the Kill Switch live during Q&A:

1. **Quarantine an agent**:
   ```json
   { "name": "quarantine_agent", "arguments": { "agent_id": "AG-BILL" } }
   ```
2. **Verify status**:
   ```json
   { "name": "list_agents", "arguments": {} }
   ```
   *(`AG-BILL` now shows `status: "quarantined"`.)*
3. **Show blocked write / policy block**:
   - Any write attempted with `AG-BILL`'s token is rejected pre-dispatch with `agent_quarantined` before touching SQLite tables or appending to the ledger.
   - Or run `block_action_class` (as demonstrated in `c1`) to block `action_class: "payment"` on `PAY-1042.amount` (`mode: "stop-new"`), which rejects matching writes with `blocked_by_policy`.
4. **Release when ready**:
   ```json
   { "name": "release_agent", "arguments": { "agent_id": "AG-BILL" } }
   ```

---

## 4. Judge Q&A Talking Points

### `open` vs `bearer` Separation of Duties (SoD)
- **`MCP_AUTH_MODE=open` (Demo Profile)**: Zero auth friction for live MCP clients and hackathon judges. Unauthenticated write calls automatically map to distinct built-in demo principals: `propose_plan`, `revise_plan`, `execute_plan`, `quarantine_agent`, `rollback_agent`, etc. map to `demo-operator` (`role: "operator"`), while `approve_plan` and `reject_plan` map to `demo-approver` (`role: "approver"`). Because `demo-operator !== demo-approver`, Separation of Duties (`approver !== proposer`) is still enforced even in `open` mode.
- **`MCP_AUTH_MODE=bearer` (Production / Lab Profile)**: Every write tool requires `Authorization: Bearer <token>` (or capability URL `/mcp/<secret>`), resolved server-side to a principal in the `principals` table—never from a payload field (`agent_id` or `principal_id` is never accepted as identity).

### Why `PAY-1042` Is Never Rewritten (Human-Only Boundary)
- In `f1`, ₹95,580 already left the account via `PAY-1042` (`seq 14`).
- Rewind **never** mutates or rewrites `PAY-1042`. Instead, it flags `PAY-1042` as an irreversible external effect (`pending_human` on `INC-A-1`), names it as a downstream consequence of `seq 10`, and leaves a human to re-issue or reconcile the payment—recording resolution via `mark_effect_resolved` only after the human acts.

### Hash-Chain Tamper Detection & Verification
- **SQLite triggers** block `UPDATE` and `DELETE` on `ledger` through SQL.
- **SHA-256 hash chain** links every ledger row (`prev_hash` → `hash`) so direct edits to the SQLite file break the chain at the tampered `seq`.
- **Live verification**:
  - `GET https://rewind-py50.onrender.com/health?deep=1` — verifies every row in the hash chain and returns `"intact":true`, row count, and `head_hash`.
  - `GET https://rewind-py50.onrender.com/proof` — read-only exhibit page with zero inputs and zero write path, showing live verification commands and contract invariants.
