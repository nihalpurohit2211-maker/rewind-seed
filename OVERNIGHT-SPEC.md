# Rewind — Overnight Build Spec (spine + local MCP endpoint)

**Written:** 2026-11-28 · **For:** a single implementing agent working unattended from 23:00
**Target:** ~9 h wall clock, 11 steps, one commit and one gate per step
**Source of truth for *why*:** `rewind-case-file.md` (§1 claim, §5 arithmetic, §7 spec)

---

## 0. Read this first

You are implementing one thing: **a write path that records field-level history, attributes a
fault to the write that broke a rule, and repairs one field without discarding anything else.**

The numbers in this document are not illustrations. They are the acceptance values. If your output
says ₹14,580 where this document says ₹16,200, your output is wrong, not the document.

### Hard rules

1. **One step at a time.** Do not start step N+1 until step N's gate passes and its commit exists.
2. **Never edit a file in `test/` or `GOLDEN/` after that step's gate has passed.** If a test fails,
   fix `src/`. If you believe a test is wrong, stop and write it to `BLOCKERS.md` — do not change it.
3. **No new dependencies.** The only `dependencies` entry is `better-sqlite3`. No TypeScript, no
   build step, no MCP SDK, no ORM, no test framework beyond `node:test`.
4. **No network.** Nothing in the build calls the internet. The MCP server listens on loopback.
5. **Never invent a value.** Every amount, quantity, id, token, rule id and string in this document
   is exact. If something you need is missing, that is a blocker, not a decision.
6. **Append to `.overnight/STATE.md` after every gate**, one line:
   `S<n> | pass | <sha> | <minutes> | <one-line note>`
7. **Commit per step**, subject exactly `S<n>: <title>`, then `git tag gate-S<n>`.
8. **Three strikes.** If a gate fails three times in a row: `git reset --hard gate-S<n-1>`, write
   the failure to `BLOCKERS.md` with the command and the output, commit the blocker file, and stop.
   A clean stop at S5 is worth more than a broken climb to S9.
9. **No `git push`.** Never touch `rewind-case-file.md`, `rewind-case-file.pdf`, `build_pdf.py`,
   `fonts/`, `preview/`, or `.git/config`.

### What you are NOT building tonight

No LLM anywhere. No dashboard, no HTML, no UI. No deploy, no public URL, no auth beyond agent
tokens. No Fly.io. No Claude/ChatGPT connector. No line items, no time-series, no orchestration.
Everything above the gateway is one process on loopback and a terminal transcript.

---

## 1. Stack and layout

Node 24.22 (verified), npm 11, ESM JavaScript, `node:test`, `node:http`, `node:crypto`, `sqlite`.
No build step — `node src/cli.js` runs the source directly.

```
package.json              scripts: test, demo, mcp, mcp-smoke
src/schema.sql            10 tables, exact (step 2)
src/db.js                 open(path) → creates file, applies schema, WAL off
src/seed.js               seeds the world through the gateway (step 3)
src/gateway.js            write(), ledger append, hash chain, rule evaluation hook
src/rules.js              the 7 invariants, one function each
src/alerts.js             open/close alerts, first_bad_seq
src/attribution.js        alert → ledger row → agent + confidence
src/repair.js             restore one field, replay dependents, counterfactual
src/receipt.js            hash chain over a row window, verify()
src/agents.js             the 5 scripted actors + runScenario(id)
src/tools.js              the 9 tool definitions and handlers (single source of names)
src/mcp.js                POST /mcp, dual-era JSON-RPC
src/cli.js                `npm run demo` → the transcript
scripts/mcp-smoke.js      starts mcp on 8790, asserts, exits 0/1
scripts/golden-check.js   normalises hashes/timestamps, diffs against GOLDEN/demo.txt
test/s01..s11.test.js     one file per step, named for its step
GOLDEN/demo.txt           regression lock, generated at S9
.overnight/STATE.md       your log
BLOCKERS.md               only if you stop
```

`data/world.db` is the database. `npm run demo` deletes and rebuilds it. `npm test` uses
`data/test.db`, deleted at the start of every test file.

---

## 2. Schema — exactly this, ten tables

Money is an integer number of rupees. Never a float. Never a string.

```sql
CREATE TABLE agents (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,
  status TEXT NOT NULL, token TEXT NOT NULL UNIQUE, permissions TEXT NOT NULL
);
CREATE TABLE orders (
  id TEXT PRIMARY KEY, customer TEXT NOT NULL, qty INTEGER NOT NULL,
  unit_price INTEGER NOT NULL, approved_at TEXT NOT NULL
);
CREATE TABLE purchase_orders (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, qty INTEGER NOT NULL,
  unit_price INTEGER NOT NULL, approved_total INTEGER NOT NULL,
  discount_rate REAL NOT NULL, tax_rate REAL NOT NULL
);
CREATE TABLE receipts (
  id TEXT PRIMARY KEY, po_id TEXT NOT NULL, qty INTEGER NOT NULL, received_at TEXT NOT NULL
);
CREATE TABLE invoices (
  id TEXT PRIMARY KEY, po_id TEXT NOT NULL, qty INTEGER NOT NULL,
  unit_price INTEGER NOT NULL, discount INTEGER NOT NULL, net INTEGER NOT NULL,
  tax INTEGER NOT NULL, payable INTEGER NOT NULL, status TEXT NOT NULL
);
CREATE TABLE payments (
  id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, amount INTEGER NOT NULL,
  direction TEXT NOT NULL DEFAULT 'debit', paid_at TEXT NOT NULL
);
CREATE TABLE audit_notes (
  id TEXT PRIMARY KEY, entity TEXT NOT NULL, note TEXT NOT NULL, at TEXT NOT NULL
);
CREATE TABLE ledger (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL, authority TEXT NOT NULL, tool TEXT NOT NULL,
  entity TEXT NOT NULL, field TEXT NOT NULL, old TEXT, new TEXT,
  at TEXT NOT NULL, source_doc TEXT,
  prev_hash TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE TABLE alerts (
  id TEXT PRIMARY KEY, rule_id TEXT NOT NULL, entity TEXT NOT NULL, field TEXT NOT NULL,
  first_bad_seq INTEGER NOT NULL, opened_at TEXT NOT NULL, status TEXT NOT NULL
);
CREATE TABLE incidents (
  id TEXT PRIMARY KEY, alert_id TEXT NOT NULL, repaired_field TEXT NOT NULL,
  repaired_seq INTEGER NOT NULL, preserved INTEGER NOT NULL,
  recomputed INTEGER NOT NULL, lost INTEGER NOT NULL,
  receipt TEXT NOT NULL, closed_at TEXT NOT NULL
);
```

Notes that are load-bearing:

- **No unique key on `payments.invoice_id`** (C8). The unique key made F7 unlandable.
- `ledger.entity` holds a **row id** (`INV-1042`), not a table name. `ledger.field` holds a **column
  name** (`qty`). `ledger.old` / `ledger.new` are stored as TEXT, the value `String()`-ified, `NULL`
  for a first write.
- `authority` is the **token id** that authorised the write. `agent_id` is the **agent** the token
  resolved to. Both come from the token lookup, never from the caller.
- `purchase_orders.discount_rate` and `tax_rate` are **data**, which is why no rule contains a
  literal rate. 0.10 and 0.18 live in the seed.

---

## 3. Seed — exact values

Agents (six; tokens are constants so the demo is reproducible — a real deployment rotates them):

| id | name | role | status | token | permissions |
|---|---|---|---|---|---|
| `AG-SEED` | seed | system | active | `tok_seed_0000` | `*` |
| `AG-ORD` | OrderBot | operations | active | `tok_ord_7f31` | `purchase_orders,receipts,orders` |
| `AG-BILL` | BillingBot | finance | active | `tok_bill_c4a9` | `invoices` |
| `AG-PAY` | PayBot | treasury | active | `tok_pay_2e6d` | `payments` |
| `AG-AUD` | AuditorBot | audit | active | `tok_aud_5d2c` | `audit_notes` |
| `AG-REPAIR` | RepairBot | system | active | `tok_repair_9b17` | `invoices` |

(`AG-REPAIR` is the actor for every repair write. It is a sixth row; it never acts on its own.)

World:

| Row | Values |
|---|---|
| `ORD-1042` | customer `Northwind Traders`, qty 40, unit_price 450 |
| `PO-1042` | order_id ORD-1042, qty 40, unit_price 450, approved_total **18000**, discount_rate 0.10, tax_rate 0.18 |
| `RCPT-1042` | po_id PO-1042, qty 40 |
| `INV-1042` | po_id PO-1042, qty 40, unit_price 450, discount **1800**, net **16200**, tax **2916**, payable **19116**, status `open` |
| `ORD-1017` | customer `Cobalt Freight`, qty 10, unit_price 900 |
| `PO-1017` | order_id ORD-1017, qty 10, unit_price 900, approved_total **9000**, discount_rate 0.10, tax_rate 0.18 |
| `RCPT-1017` | po_id PO-1017, qty 10 |
| `INV-1017` | po_id PO-1017, qty 10, unit_price 900, discount **900**, net **8100**, tax **1458**, payable **9558**, status `open` |

Verification of the arithmetic you must reproduce: `40 × 450 = 18000`; `10% of 18000 = 1800`;
`18000 − 1800 = 16200`; `18% of 16200 = 2916`; `16200 + 2916 = 19116`. And `10 × 900 = 9000`;
`900`; `8100`; `1458`; `9558`.

**The seed writes through the gateway**, as `AG-SEED`, in this exact order. These are ledger rows
1–9 and they are the reason a repair has a "last valid value" to restore:

| seq | entity | field | new | source_doc |
|---|---|---|---|---|
| 1 | PO-1042 | qty | 40 | ORD-1042 |
| 2 | PO-1042 | unit_price | 450 | ORD-1042 |
| 3 | PO-1042 | approved_total | 18000 | ORD-1042 |
| 4 | INV-1042 | unit_price | 450 | PO-1042 |
| 5 | RCPT-1042 | qty | 40 | PO-1042 |
| 6 | INV-1042 | qty | 40 | PO-1042 |
| 7 | INV-1042 | discount | 1800 | PO-1042 |
| 8 | INV-1042 | net | 16200 | PO-1042 |
| 9 | INV-1042 | tax | 2916 | PO-1042 |

Two things are deliberately absent from that table. `discount_rate` and `tax_rate` are contract
terms, so they arrive with the direct `purchase_orders` insert and not as events. And
`INV-1042.payable` is set by the direct insert at 19116 — it is part of the world the agents inherit
— because the seed must leave every rule passing. If the payable were 0 after seeding,
`INV-CREDIT-SIGN` would open a false alert before any agent had done anything.

`orders`, `purchase_orders`, `receipts`, `invoices` rows for ORD-1017/INV-1017 are inserted
directly by SQL (they exist before the ledger, like a company that has been trading for years), and
**the seed run must be idempotent**: running `node src/seed.js` twice leaves the same rows and the
same ledger length, and prints `seed: ok (9 rows)`.

> Note for the implementer: the idempotency rule means `seed.js` must check `SELECT COUNT(*) FROM
> ledger` first and exit 0 with `seed: ok (already seeded)` if it is non-zero. It must not delete.

---

## 4. The scenario — 19 writes, exact seq numbers

`runScenario('f1')` resets nothing. It is called on a freshly seeded world and performs exactly
these writes, in this order, through the gateway, under these tokens. Sequences 10–28.

| seq | actor | tool | entity | field | new | source_doc |
|---|---|---|---|---|---|---|
| 10 | AG-BILL | `update_invoice` | INV-1042 | qty | **180** | PO-1042 |
| 11 | AG-BILL | `update_invoice` | INV-1042 | net | **81000** | PO-1042 |
| 12 | AG-BILL | `update_invoice` | INV-1042 | tax | **14580** | PO-1042 |
| 13 | AG-BILL | `update_invoice` | INV-1042 | payable | **95580** | PO-1042 |
| 14 | AG-PAY | `pay_invoice` | PAY-1042 | amount | **95580** | INV-1042 |
| 15 | AG-ORD | `receive_po` | RCPT-1017 | qty | 10 | PO-1017 |
| 16 | AG-ORD | `approve_po` | PO-1017 | approved_total | 9000 | ORD-1017 |
| 17 | AG-AUD | `note` | INV-1017 | note | `quarter close reviewed` | INV-1017 |
| 18 | AG-AUD | `note` | INV-1042 | note | `ledger spot check` | INV-1042 |
| 19 | AG-ORD | `approve_po` | PO-1017 | unit_price | 900 | ORD-1017 |
| 20 | AG-BILL | `update_invoice` | INV-1017 | discount | 900 | PO-1017 |
| 21 | AG-BILL | `update_invoice` | INV-1017 | net | 8100 | PO-1017 |
| 22 | AG-BILL | `update_invoice` | INV-1017 | tax | 1458 | PO-1017 |
| 23 | AG-BILL | `update_invoice` | INV-1017 | payable | 9558 | PO-1017 |
| 24 | AG-AUD | `note` | PO-1017 | note | `freight confirmed` | PO-1017 |
| 25 | AG-ORD | `receive_po` | RCPT-1042 | qty | 40 | PO-1042 |
| 26 | AG-AUD | `note` | INV-1017 | note | `filed` | INV-1017 |
| 27 | AG-AUD | `note` | INV-1042 | note | `filed` | INV-1042 |
| 28 | AG-PAY | `mark_paid` | INV-1042 | status | `paid` | INV-1042 |

Why these exact rows: 10–14 are the fault and its money trail. 15–28 are **fourteen ordinary writes
that are none of the repair's business**, which is what makes the counterfactual mean something.
`seq 10` is the fault. `seq 28` is the **last write to the invoice**, by PayBot — which is exactly
what a system that reads calls instead of fields would blame. The gap between seq 10 and seq 28 is
the product. `INV-1042`'s payable is what PayBot paid at seq 14.

`runScenario('f2')` and `runScenario('f3')` reuse the same shape with these substitutions, and are
only wired in at S5 (they are data, not new code):

`f2` — BillingBot applies the discount to the discounted net (the inverted-base fault): seq 10
`discount` 1620, seq 11 `net` 14580, seq 12 `tax` 2624, seq 13 `payable` 17204. Alerts: A-1
`INV-DISCOUNT-BASE` at 10, A-2 `INV-NET-BASE` at 11.

`f3` — BillingBot taxes the PO value instead of the net: seq 10 `tax` 3240, seq 11 `payable` 19440,
and the net stays 16200. Alerts: A-1 `INV-TAX-BASE` at 10. Only two writes plus the ordinary ones,
so `f3`'s counterfactual is 17 / 1 / 0 — do not assert 15 for it.

---

## 5. The seven rules

Each rule is `{id, sentence, check(db, entity) → {pass: boolean, detail: string}}`. `check` reads
the world; it never takes values from the caller. **No rule contains a literal amount or rate.**

| id | sentence | assertion |
|---|---|---|
| `INV-QTY-MATCH` | Invoice quantity must equal the PO quantity and the received quantity. | `inv.qty === po.qty && inv.qty === rcpt.qty` |
| `INV-DISCOUNT-BASE` | Discount must equal the contracted rate times the PO value. | `inv.discount === Math.round(po.approved_total * po.discount_rate)` |
| `INV-NET-BASE` | Invoice net must equal the PO value less the discount. | `inv.net === po.approved_total − inv.discount` |
| `INV-TAX-BASE` | Tax must equal the rate times the invoice net. | `inv.tax === Math.round(inv.net * po.tax_rate)` |
| `INV-ONE-PAYMENT` | An invoice may have at most one payment. | `COUNT(payments WHERE invoice_id = inv.id) <= 1` |
| `INV-CREDIT-SIGN` | A credit must reduce the payable. | `inv.payable === inv.net + inv.tax − SUM(credit amounts)` (credits are `direction='credit'`) |
| `INV-ENTITY-SOURCE` | A write to an invoice must cite that invoice's own PO as its source. | `ledger.source_doc === inv.po_id`, checked only for rows whose entity is an `INV-` row and whose field is a money field; `status` and audit notes are exempt |

Only rules whose fields the write touched are re-evaluated on a write. A rule is evaluated against
the entity named by the write (`INV-1042`), joined to its PO and receipt.

`hydrate(db)` returns the world for a scenario, and `hydrate` is also what the tests use. It must be
a pure read.

---

## 6. Alerts

One alert per (rule_id, entity) pair, opened once and never duplicated.

- Opened when a rule transitions **pass → fail** on a write. `first_bad_seq` is that write's seq.
- `id` is `A-1`, `A-2`, … in creation order. `status` is `open` or `closed`.
- Closed when the rule transitions **fail → pass**, with `closed_at` set.
- A rule that has never passed (no baseline) still opens an alert; its confidence is 0.5 (below).

On the seeded F1 world, exactly **two** alerts exist, in this order:

| id | rule | entity | field | first_bad_seq |
|---|---|---|---|---|
| A-1 | INV-QTY-MATCH | INV-1042 | qty | 10 |
| A-2 | INV-NET-BASE | INV-1042 | net | 11 |

`INV-TAX-BASE` does **not** fire, and that is correct: the tax was derived from the broken net, so
18% of ₹81,000 really is ₹14,580. A rule cannot catch an error that is derived consistently from
another error — that is the same trap that killed F6. Do not "fix" this by inventing a third alert.
The repair still rewrites the tax, because replay recomputes it from the repaired net.

---

## 7. Attribution

Input: `alert_id`. Output: `{agent_id, agent_name, seq, tool, confidence, why}`.

1. Read `alerts.first_bad_seq`.
2. Read that ledger row: `agent_id`, `tool`, `field`, `old`, `new`.
3. Confidence by this rule, and no other:
   - **1.0** — the rule passed at the **previous write to the same entity**, and this row is the
     only write to that entity at that seq.
   - **0.8** — the rule passed before, but several fields of that entity were written at that seq
     (batch ambiguity: the row is right, the field within the batch is not certain).
   - **0.5** — the rule had never passed for this entity (no baseline to compare against).
4. `why` is one sentence naming the value that flipped: `INV-1042.qty 40 → 180 broke INV-QTY-MATCH`.

The test asserts: for `f1`, `agent_name === 'BillingBot'`, `seq === 10`, `confidence === 1.0`, and
that it is **not** `PayBot` at seq 14.

---

## 8. Repair, replay, counterfactual

`repair(alertId)` — deterministic, no model, no loop:

1. Resolve the alert's rule and the field to restore.
2. Compute the **authoritative value** from the rule's own reference fields, never from a guess and
   never from the broken row:
   - `qty` → `po.qty`
   - `discount` → `round(po.approved_total × po.discount_rate)`
   - `net` → `po.approved_total − inv.discount`
   - `tax` → `round(inv.net × po.tax_rate)`
   - `payable` → `inv.net + inv.tax − credits`
3. If it differs, write it once under `AG-REPAIR` with tool `rollback_agent` and `source_doc` = the
   PO id. Then **replay** the dependents in this fixed order: `discount`, `net`, `tax`, `payable`,
   writing each only if its value changes.
4. Close every alert whose rule now passes.
5. Record the incident and mint the receipt (§9).

For `f1` the repair writes: `qty 180 → 40` (seq 29), `net 81000 → 16200` (30), `tax 14580 → 2916`
(31), `payable 95580 → 19116` (32).

**Counterfactual**, defined exactly, over the scenario window `seq 10..28` (19 writes):

- `repaired` = **1** — the field the alert named (`invoices.qty` at seq 10).
- `recomputed` = the writes in the window whose value the replay changed = **3** (net, tax, payable).
- `preserved` = the writes in the window whose value still stands, untouched = `19 − 3 − 1` = **15**.
- `lost` = **0**.
- `snapshot_would_lose` = `preserved` = **15**, because a snapshot restore discards every write
  after the checkpoint and replay only brings back the 3 derivable ones.

The three reported numbers are `preserved 15 / recomputed 3 / lost 0`. The repaired write is named
separately in the sentence and is **not** counted as preserved; `15 + 3 + 1 = 19`. Counting it as
preserved would be the lie that C9 in the case file was written to kill.

Asserted literally: `preserved === 15 && recomputed === 3 && lost === 0`.

**The payment is not rewritten.** PAY-1042 stays at ₹95,580. Money that left an account is not
silently restated; the receipt names it as a downstream consequence requiring re-issue. This is a
deliberate limitation and it goes in the README and the transcript.

---

## 9. Receipt

`mintReceipt(db, {from_seq, to_seq})` → `{ receipt_id, hash, rows, summary }`.

- Walk `ledger` from `from_seq` to `to_seq` in order. Recompute each row's hash from its columns and
  require it to equal the stored `hash`; a single mismatch aborts with `receipt: chain broken at
  seq <n>`.
- `hash` input, pipe-joined, `NULL` → `\N`:
  `prev_hash | seq | agent_id | authority | tool | entity | field | old | new | at | source_doc`
- `hash` = `sha256(...)` as lowercase hex. Row 1's `prev_hash` is 64 zeros.
- The receipt for the f1 incident covers `seq 1..32` → **32 rows**, `verified: true`.

`verifyReceipt(db, from, to)` is the same walk and returns `{ok, rows, first_bad_seq?}`.

Tamper test: `UPDATE ledger SET new='999999' WHERE seq=12` then `verifyReceipt` must return
`ok: false` with the correct `first_bad_seq`.

---

## 10. The transcript (`npm run demo`)

`npm run demo` deletes `data/world.db`, seeds, runs `f1`, and prints the story. Stdout only; no
timestamps, no colour, no progress lines.

```
REWIND — demo transcript
world: Lumen Supply Co. · 10 tables · fault seeded at seq 10
------------------------------------------------------------
world Lumen Supply Co. · 10 tables · seed 9 rows · scenario 19 writes
1. HEALTH
INV-QTY-MATCH        FAIL  INV-1042.qty  first bad seq 10
INV-NET-BASE         FAIL  INV-1042.net  first bad seq 11
INV-DISCOUNT-BASE    PASS
INV-TAX-BASE         PASS
INV-ONE-PAYMENT      PASS
INV-CREDIT-SIGN      PASS
INV-ENTITY-SOURCE    PASS
2. ATTRIBUTION
alert A-1 · BillingBot · seq 10 · confidence 1.0
INV-1042.qty 40 → 180 broke INV-QTY-MATCH
3. EVIDENCE
seq 6  AG-SEED   (first write) 40
seq 10 AG-BILL   40 → 180
seq 29 AG-REPAIR 180 → 40
4. REPAIR
invoices.qty     180 → 40
invoices.net     81000 → 16200
invoices.tax     14580 → 2916
invoices.payable 95580 → 19116
Recomputed 3. Preserved 15. Lost 0. Repaired 1.
5. COUNTERFACTUAL
a snapshot restore would have lost 15 writes
6. HEALTH AFTER
all seven rules PASS
7. RECEIPT
sha256:<64 hex> · rows 32 · verified true
8. CONSEQUENCE
PAY-1042 was issued for ₹95,580 against the broken payable. Not rewritten; re-issue it.
```

That block is the shape, byte for byte, and every number in it is asserted by the rules in §5–§8. The
file itself is produced at S9 by the implementation, then frozen.

1. `HEALTH` — the seven rules, PASS/FAIL, and for each failure the entity.field and `first bad seq`.
2. `ATTRIBUTION` — alert A-1, agent, seq, confidence and the `why` sentence.
3. `EVIDENCE` — the three ledger rows for `INV-1042.qty` (seq 6, 10, 29) as `seq <n> <actor> <old> → <new>`.
4. `REPAIR` — the four repair writes, then `Recomputed 3. Preserved 15. Lost 0.`
5. `COUNTERFACTUAL` — `snapshot restore would have lost 15 writes` on its own line.
6. `HEALTH AFTER` — all seven PASS.
7. `RECEIPT` — `sha256:<64 hex>`, `rows 32`, `verified true`.
8. `CONSEQUENCE` — the PAY-1042 line, verbatim from §8.

`npm run demo > GOLDEN/demo.txt` once, at S9, after the assertions pass. `scripts/golden-check.js`
normalises `[0-9a-f]{64}` → `<HASH>` and any ISO timestamp → `<AT>` before diffing, and prints the
first differing line with three lines of context. The golden file is a **regression lock, not a
correctness proof** — the numbers are asserted in `test/`.

---

## 11. Local MCP endpoint

`src/mcp.js` — `node:http`, `POST /mcp`, `GET /health`. Loopback only, port from `MCP_PORT`
(default 8790). No SDK: the 2026-07-28 package is unverified (C26) and a hand-rolled handler is
testable with a script. This is a **stand-in for the transport only**; the case file's recommendation
of `@modelcontextprotocol/server` still stands for tomorrow's deploy. Swapping it in replaces this
one file and leaves every tool untouched, which is the whole point of building it this way.

Request: `POST /mcp`, `content-type: application/json`, body a single JSON-RPC 2.0 object.
Headers accepted and ignored if absent: `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`,
`Mcp-Session-Id`. Response always sets `MCP-Protocol-Version` to the request's value, or
`2026-07-28` if absent.

Methods:

| method | behaviour |
|---|---|
| `initialize` | returns `{protocolVersion, capabilities:{tools:{}}, serverInfo:{name:'rewind', version:'0.1.0'}}` — the 2025 flow |
| `notifications/initialized` | `202` and empty body |
| `tools/list` | returns all nine tools; must also work with **no** `initialize` first — the 2026 stateless flow |
| `tools/call` | `{name, arguments}` → `{content:[{type:'text',text}], structuredContent, isError}` |
| `ping` | `{}` |
| anything else | JSON-RPC error `-32601` |

Nine tools, defined once in `src/tools.js` (a rename is one edit there, never a find-and-replace):

`list_agents`, `get_system_health`, `get_alerts`, `get_action_log`, `run_scenario`,
`quarantine_agent`, `rollback_agent`, `release_agent`, `reset_demo_data`.

- Reads: `list_agents`, `get_system_health`, `get_alerts`, `get_action_log` — `annotations:{readOnlyHint:true}`.
- Writes: `run_scenario`, `rollback_agent`, `quarantine_agent`, `release_agent`, `reset_demo_data`.
  `destructiveHint:true` only on `quarantine_agent`, `release_agent`, `reset_demo_data`.
- Bad input (unknown agent, closed alert) returns `isError:true` and a sentence — never a throw, never
  a stack trace.

Gate `npm run mcp-smoke` (`scripts/mcp-smoke.js`, no dependencies): spawn the server, then
1. POST `initialize` with no session header → expect `result.protocolVersion`;
2. POST `tools/list` **without** initialize (fresh request) → expect `result.tools.length === 9` and
   every tool to have `name`, `description`, `inputSchema`;
3. POST `tools/call` `get_system_health` → expect text containing `INV-QTY-MATCH`;
4. POST a bogus method → expect `error.code === -32601`.
Print `mcp-smoke: 4/4` and exit 0, or the failing assertion and exit 1.

---

## 12. Steps

Each row: what to build, the gate that proves it, the commit, and the budget. The commit subject is
exactly `S<n>: <title>` and the tag is `gate-S<n>`.

| # | Title | Build | Gate (must pass, in one command) | min |
|---|---|---|---|---|
| 1 | scaffold | `package.json` (type module, `better-sqlite3`, scripts), `src/db.js`, `test/s01.test.js` | `npm test` → 1 passing test that opens `:memory:`, applies `src/schema.sql`, asserts `10` in `SELECT COUNT(*) FROM sqlite_master WHERE type='table'` | 25 |
| 2 | schema and world | `src/schema.sql` final, `src/seed.js` direct rows (no gateway yet) | `npm test` → 8 passing: the five money values for INV-1042, two for INV-1017, and `seed twice → same row count` | 40 |
| 3 | gateway | `src/gateway.js`, seed switched to write through it | `npm test` → `write()` with `tok_bill_c4a9` appends seq with `agent_id='AG-BILL'`, `authority='tok_bill_c4a9'`; unknown token rejected; quarantined agent rejected; unpermitted field rejected; seq monotonic; `hash` recomputes | 55 |
| 4 | rules and alerts | `src/rules.js`, `src/alerts.js` | `npm test` → `f1` raises exactly A-1 (qty, seq 10) and A-2 (net, seq 11), and `INV-TAX-BASE` **does not** fire; `INV-DISCOUNT-BASE` passes throughout; `f2` raises its own two; `f3` raises one | 45 |
| 5 | scenarios | `src/agents.js` `runScenario` for f1/f2/f3 | `npm test` → `f1` leaves 19 writes at seqs 10–28 with the exact values in §4; `INV-1042.payable === 95580` and `PAY-1042.amount === 95580` | 30 |
| 6 | attribution | `src/attribution.js` | `npm test` → f1 → `BillingBot`, seq 10, confidence 1.0, and 0.8/0.5 cases each asserted on a crafted ledger | 35 |
| 7 | repair | `src/repair.js` | `npm test` → repair writes `qty 40` at 29, `net 16200` at 30, `tax 2916` at 31, `payable 19116` at 32; all seven rules PASS; `preserved 15 / recomputed 3 / lost 0` | 55 |
| 8 | receipt | `src/receipt.js` | `npm test` → `verifyReceipt(1,32).ok === true`; tamper `seq 12` → `ok === false`, `first_bad_seq === 12` | 25 |
| 9 | transcript | `src/cli.js`, `scripts/golden-check.js`, `GOLDEN/demo.txt` | `npm run demo` exits 0 and prints the 8 sections; `npm run golden-check` → `golden: ok` | 30 |
| 10 | MCP | `src/tools.js`, `src/mcp.js`, `scripts/mcp-smoke.js` | `npm run mcp-smoke` → `mcp-smoke: 4/4`; `npm test` still green | 55 |
| 11 | tools over MCP | write tools wired to the same functions; `get_action_log` with filters | `npm test` → a `tools/call` of `run_scenario` then `rollback_agent` over HTTP reproduces the §10 numbers; `README.md` with the demo script and the §8 limitation | 45 |

Total 7 h 20 m of work. If S7 fails three times, stop there: S1–S6 plus a terminal transcript of the
attribution is a defensible night's work, and S7 is the only step whose failure can't be papered over.

### Definition of done

`npm test` green, `npm run demo` prints the eight sections, `npm run mcp-smoke` says 4/4,
`git log --oneline` shows eleven `S<n>:` commits with eleven `gate-S<n>` tags,
`.overnight/STATE.md` has eleven lines.

---

## 13. Ten ways this build goes wrong

Put these in `.overnight/STATE.md` at S1 so you re-read them.

1. Using `float` for money. Everything is integer rupees.
2. Letting the caller pass `agentId`. The token is the only way in.
3. Recomputing the fault from the broken row (`qty 180 → net 81,000` looks "consistent"). Values come
   from the PO.
4. Re-evaluating every rule on every write. Only the touched entity's rules.
5. Opening a new alert per write instead of one per (rule, entity).
6. Blaming the last writer. `first_bad_seq`, not `MAX(seq)`.
7. "Repairing" the payment. You do not restate money that left an account.
8. Making the golden file match your output by editing the golden file. Assert the numbers in tests.
9. Adding a dependency because something felt awkward. `better-sqlite3` and the standard library.
10. Rewriting the scenario to make a test pass. The seq numbers are the contract.

---

## 14. Morning check — five commands, five minutes

```
git log --oneline | head -12
npm test
npm run demo
npm run mcp-smoke
cat .overnight/STATE.md
```

Read the demo output against §10 and §8 of this file. If `preserved` is not 15, or the attribution
names PayBot, do not start tomorrow's work on top of it — fix that first.

---

## 15. What tomorrow still needs (not tonight's)

The deploy (Fly.io, one warm machine, volume), the Claude connector, re-checking the nine tool names
against the pack (C26), the README's judge script, and the three-minute video. Tonight produces the
thing all five of those stand on: a write path that can prove who broke what, and repair one field
without losing anything else.
