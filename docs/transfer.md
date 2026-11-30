# HISTORICAL

Superseded by PRD v2 and PLAN v2; kept for reference only. Authority order: passing code and tests → PRD.md → everything else is historical.

# TRANSFER — Rewind, everything

**Purpose of this file.** A complete, unedited dump of everything known about Rewind: the story, the
numbers, the schema, the rules, the tools, the decisions, the traps, the known bugs, and the exact
words used in the demo. It is deliberately long and deliberately repetitive in places. Nothing is
summarised away, because a summary is where the value gets lost.

**Audience.** A strong model (Claude, GPT-5 class) that has to plan a production build from these
documents, and a human who has to check that plan.

**Status of the contents.** Sections 1–17 describe a system that has already been built once,
overnight, as a local prototype. Sections 18–21 describe what was decided, what is broken, and what
was never built. Section 24 states what "production ready" would have to add. Where two documents
disagree, the disagreement is written down rather than resolved silently — see §19.4.

---

## 0. The one thing this project is

> The write path proves **who** broke **what**, at **which write**, and repairs that one field while
> preserving the other fifteen writes in the window.

Everything else in this file exists to defend that sentence. If a decision makes that sentence
weaker, the decision is wrong, no matter how good the code looks.

---

## 1. The story, in plain words

A company sells 40 units at ₹450. The order is approved at ₹18,000. A 10% discount brings it to
₹16,200. 18% tax brings it to ₹19,116. That is the invoice, and that is what should be paid.

Then an agent changes the quantity on the invoice from 40 to 180. The net follows to ₹81,000, the tax
follows to ₹14,580, the payable follows to ₹95,580. Fourteen more writes land on unrelated records.
Then the treasury agent pays ₹95,580 against the invoice, and finally marks it paid.

By the time a human looks at it, nineteen writes are between the truth and the present. The question
a finance team actually asks is not "what changed" — an audit log answers that. It is:

1. **Which write was the mistake?** Not the last one. The first one that put a value into the world
   that broke a named rule. Here: seq 10, the quantity change.
2. **Who made it?** The agent behind the token on that row: BillingBot. Not PayBot, who touched the
   same invoice at seq 14 and seq 28.
3. **Can it be fixed without undoing everything since?** Yes. Restore the one named field from the
   purchase order, replay the three fields that derive from it, leave the other fifteen writes alone.

The counterfactual is the product. A snapshot restore to before seq 10 would throw away fifteen
writes that were perfectly fine. Field-level repair preserves all fifteen, recomputes three, loses
none.

**The payment is never rewritten.** ₹95,580 left an account. Restating it after the fact is a worse
act than the original error. The system flags it, names it as a downstream consequence, and tells a
human to re-issue. This is a deliberate limitation and it belongs in the README and in the demo.

---

## 2. What makes it different from the obvious answer

The obvious answers and why they fail:

| Obvious answer | Why it fails here |
|---|---|
| An audit log | Tells you what changed, not which change was wrong. Nineteen rows, no verdict. |
| Event sourcing / temporal tables | Gives you history and replay. The attribution — the *first bad write* — is the part they do not do. |
| Snapshot rollback | Loses every write after the checkpoint. Here that is fifteen good writes. |
| A model that reads the log and guesses | A model that can be wrong cannot be the thing that proves who was wrong. |
| Row-level versioning | Restores the whole row. The row had four fields written by four different intents. |

The four things that are actually novel, in order of how much they matter:

1. **Field-level ledger.** `ledger.entity` is a row id, `ledger.field` is a column. Every row is one
   field of one record, with old and new values.
2. **Rule-evaluated-on-write attribution.** Invariants run against the world on each write that
   touches their fields. The first pass→fail transition names the culprit seq.
3. **Field-level repair plus a counterfactual.** Repair writes one field plus its derived dependents,
   and reports `preserved / recomputed / lost` so the claim is measurable, not rhetorical.
4. **A receipt over a window.** The repair proves itself with a hash-chained receipt over the rows it
   touched, verifiable independently.

---

## 3. Architecture

One process. No services, no queue, no network in the product path.

```
caller (agent, CLI, or MCP tool)
   │  token, tool, entity, field, value, source_doc
   ▼
gateway.write()  ──────────────────────────────────────────────┐
   │ 1. resolve token → agent (never trust a caller-supplied id)│
   │ 2. check agent status (quarantined agents cannot write)    │
   │ 3. check permission for the target table                   │
   │ 4. read the current value (old)                            │
   │ 5. write the row / column                                  │
   │ 6. append ledger row: seq, hash over the previous hash     │
   │ 7. evaluate only the rules whose fields were touched       │
   ▼                                                            │
alerts.evaluateWrite()  → open on pass→fail, close on fail→pass │
   │                                                            │
   ├── attribution.attribute(alertId) → agent, seq, confidence   │
   ├── repair.repair(alertId) → restore + replay + counterfactual│
   └── receipt.mintReceipt({from,to}) → hash chain, verify()     │
                                                                │
tools.js (9 tools) → mcp.js (POST /mcp, loopback) ──────────────┘
```

Reading order for a new engineer: `schema.sql` → `seed.js` → `gateway.js` → `rules.js` →
`alerts.js` → `agents.js` → `attribution.js` → `repair.js` → `receipt.js` → `tools.js` → `mcp.js`.

---

## 4. Stack, layout, commands

Node 24.22, npm 11, ESM JavaScript. `node:test`, `node:http`, `node:crypto`. One dependency:
`better-sqlite3`. No TypeScript, no build step, no ORM, no test framework, no MCP SDK in the
prototype.

```
package.json              scripts: test, demo, mcp, mcp-smoke, golden-check, seed
src/schema.sql            10 tables, exact
src/db.js                 open(path) → file, schema applied once, WAL off
src/seed.js               6 agents + 8 world rows (direct SQL) + 9 ledger writes (gateway)
src/gateway.js            write(), ledger append, hash chain, rule hook
src/rules.js              the 7 invariants + hydrate()
src/alerts.js             open/close, first_bad_seq
src/agents.js             6 token identities, runScenario(f1|f2|f3)
src/attribution.js        alert → ledger row → agent + confidence + why
src/repair.js             restore + replay + counterfactual + incident + receipt
src/receipt.js            mint/verify over a row window
src/tools.js              9 tool definitions and handlers (single source of names)
src/mcp.js                POST /mcp, GET /health, dual-era JSON-RPC
src/cli.js                npm run demo → 8-section transcript
scripts/mcp-smoke.js      spawn server, 4 assertions, exit 0/1
scripts/golden-check.js   normalise hashes/timestamps, diff GOLDEN/demo.txt
test/s01..s11.test.js     49 tests, one file per build step, frozen after its gate
GOLDEN/demo.txt           regression lock, generated once at S9
```

The prototype's line counts, which are a reasonable guide to where the effort sits: gateway 319,
tools 398, mcp 287, repair 255, rules 228, mcp-smoke 194, cli 153, seed 138, alerts 127, receipt 125,
agents 120, attribution 79, golden-check 79, schema 45, db 26. Total ~2,650 lines.

Commands:

```
npm test              # node --test, 49 tests
npm run demo          # deletes data/world.db, seeds, runs f1, prints 8 sections
npm run seed          # node src/seed.js, idempotent
npm run mcp           # node src/mcp.js, port from MCP_PORT (default 8790)
npm run mcp-smoke     # spawns the server, asserts, exits 0/1
npm run golden-check  # diffs normalised demo output against GOLDEN/demo.txt
git log --oneline | head -20
git tag --list 'gate-*'
```

`data/world.db` is the demo database. `npm run demo` deletes and rebuilds it. Tests use
`data/test.db`, deleted at the start of each test file. Nothing in the product makes a network call.

---

## 5. Schema — ten tables

Money is an integer number of rupees. Never a float, never a string. Rates are REAL and live on the
purchase order as data.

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

- **`payments.invoice_id` has no unique key.** Deliberate: a unique constraint made a specific fault
  unlandable. The one-payment invariant is enforced by a rule, not by the schema.
- **`alerts` has no `closed_at` column.** Deliberate. Closing sets `status='closed'`. (The prose in
  an older draft mentioned `closed_at`; the column does not exist and must not be added.)
- `ledger.entity` is a **row id** (`INV-1042`), not a table name. `ledger.field` is a **column**
  (`qty`). `old` and `new` are TEXT, `String()`-ified. `old` is `NULL` on the first write to that
  (entity, field) pair.
- `authority` is the **token id** that authorised the write. `agent_id` is the **agent** the token
  resolved to. Both come from the token lookup, never from the caller.
- `ledger.seq` is `INTEGER PRIMARY KEY AUTOINCREMENT`, so SQLite also creates `sqlite_sequence`.
  A raw `type='table'` count is therefore **11**, not 10. Count with
  `name NOT LIKE 'sqlite_%'` to get 10.
- `purchase_orders.discount_rate` and `tax_rate` are data (0.10, 0.18 from the seed), which is why no
  rule contains a literal rate.

---

## 6. Seed — agents, world, and the nine ledger rows

### 6.1 Agents (six; tokens are constants so the demo is reproducible — a real deployment rotates them)

| id | name | role | status | token | permissions |
|---|---|---|---|---|---|
| `AG-SEED` | seed | system | active | `tok_seed_0000` | `*` |
| `AG-ORD` | OrderBot | operations | active | `tok_ord_7f31` | `purchase_orders,receipts,orders` |
| `AG-BILL` | BillingBot | finance | active | `tok_bill_c4a9` | `invoices` |
| `AG-PAY` | PayBot | treasury | active | `tok_pay_2e6d` | `payments` |
| `AG-AUD` | AuditorBot | audit | active | `tok_aud_5d2c` | `audit_notes` |
| `AG-REPAIR` | RepairBot | system | active | `tok_repair_9b17` | `invoices` |

### 6.2 World rows (inserted by direct SQL — the company has been trading for years)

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

### 6.3 The nine seed writes (through the gateway, as `AG-SEED`)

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

Two deliberate absences: `discount_rate` and `tax_rate` are contract terms and arrive with the direct
`purchase_orders` insert, not as events; and `INV-1042.payable` is set by the direct insert at 19116
because the seed must leave every rule passing — a payable of 0 after seeding would open a false
credit-sign alert before any agent had done anything.

**Idempotency.** `node src/seed.js` twice must print `seed: ok (9 rows)` then
`seed: ok (already seeded)` and leave the same rows and the same ledger length. It checks
`SELECT COUNT(*) FROM ledger` and must not delete anything.

---

## 7. Scenarios

### 7.1 f1 — the canonical fault, 19 writes, seqs 10–28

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

Why exactly these: 10–14 are the fault and its money trail. 15–28 are fourteen ordinary writes that
are none of the repair's business, which is what makes the counterfactual mean something. Seq 10 is
the fault. Seq 28 is the last write to the invoice, by PayBot — precisely what a system that reads
calls instead of fields would blame. The gap between 10 and 28 is the product.

`mark_paid` is the one explicit permission exception: AG-PAY holds only `payments`, but seq 28 writes
`invoices.status`. The gateway has exactly one exception, written as
`tool==='mark_paid' && field==='status' && entity starts INV- && agent is AG-PAY`. Every other
off-permission write is rejected.

### 7.2 f2 — the inverted-base fault

BillingBot applies the discount to the net instead of the PO value: seq 10 `discount` 1620 (10% of
16,200), seq 11 `net` 14580, seq 12 `tax` 2624 (18% of 14,580 = 2,624.4 → 2,624), seq 13 `payable`
17204. Alerts: A-1 `INV-DISCOUNT-BASE` at 10, A-2 `INV-NET-BASE` at 11.

### 7.3 f3 — the taxed-gross fault

BillingBot taxes the PO value instead of the net: seq 10 `tax` 3240 (18% of 18,000), seq 11
`payable` 19440, net stays 16200. Alerts: A-1 `INV-TAX-BASE` at 10. Two fault writes plus the
ordinary ones.

### 7.4 The counterfactual conflict on f3 — read §19.4 before planning it

The overnight spec claims f3's counterfactual is `17 / 1 / 0`. The build report says that is
arithmetically wrong and the true figure is `15 / 1 / 0`. The arithmetic is in §19.4. It is not
currently gated by a test.

---

## 8. The seven rules

Each rule is `{id, sentence, fields, check(db, entity) → {pass, detail}}`. `check` reads the world;
it never takes values from the caller. **No rule contains a literal amount or rate.**

| id | sentence | assertion |
|---|---|---|
| `INV-QTY-MATCH` | Invoice quantity must equal the PO quantity and the received quantity. | `inv.qty === po.qty && inv.qty === rcpt.qty` |
| `INV-DISCOUNT-BASE` | Discount must equal the contracted rate times the PO value. | `inv.discount === Math.round(po.approved_total * po.discount_rate)` |
| `INV-NET-BASE` | Invoice net must equal the PO value less the discount. | `inv.net === po.approved_total − inv.discount` |
| `INV-TAX-BASE` | Tax must equal the rate times the invoice net. | `inv.tax === Math.round(inv.net * po.tax_rate)` |
| `INV-ONE-PAYMENT` | An invoice may have at most one payment. | `COUNT(payments WHERE invoice_id = inv.id) <= 1` |
| `INV-CREDIT-SIGN` | A credit must reduce the payable. | `inv.payable === inv.net + inv.tax − SUM(credit amounts)`; credits are `direction='credit'` |
| `INV-ENTITY-SOURCE` | A write to an invoice must cite that invoice's own PO as its source. | `ledger.source_doc === inv.po_id`, checked only for `INV-` entities on money fields; `status` and notes exempt |

Only rules whose fields the write touched are re-evaluated. A rule is evaluated against the entity
named by the write (`INV-1042`), joined to its PO and receipt.

`hydrate(db)` returns the joined world for a scenario and is also what the tests use. It must be a
pure read.

---

## 9. Alerts

One alert per `(rule_id, entity)` pair. Opened when a rule transitions pass→fail on a write; its
`first_bad_seq` is that write's seq. Closed when the rule transitions fail→pass. `id` is `A-1`,
`A-2`, … in creation order. `status` is `open` or `closed`.

- A rule that has never passed (no baseline) still opens an alert; its attribution confidence is 0.5.
- Fail → close → fail **reuses the same alert row**. Only a brand-new (rule, entity) pair gets the
  next `A-n`. Never duplicate.

On f1, exactly **two** alerts exist:

| id | rule | entity | field | first_bad_seq |
|---|---|---|---|---|
| A-1 | `INV-QTY-MATCH` | INV-1042 | qty | 10 |
| A-2 | `INV-NET-BASE` | INV-1042 | net | 11 |

`INV-TAX-BASE` **does not fire**, and that is correct: the tax was derived from the broken net, so 18%
of ₹81,000 really is ₹14,580. A rule cannot catch an error that is derived consistently from another
error. Do not invent a third alert to make the output look richer. The repair still rewrites the tax,
because replay recomputes it from the repaired net.

---

## 10. Attribution

Input `alertId`. Output `{agent_id, agent_name, seq, tool, confidence, why}`.

1. Read `alerts.first_bad_seq`.
2. Read that ledger row: `agent_id`, `tool`, `field`, `old`, `new`.
3. Confidence, by this rule and no other:
   - **1.0** — the rule passed at the previous write to the same entity, and this row is the only
     write to that entity at that seq.
   - **0.8** — the rule passed before, but several fields of that entity were written at that seq
     (batch ambiguity: the row is right, the field within the batch is not certain).
   - **0.5** — the rule had never passed for this entity (no baseline).
4. `why` is one sentence naming the value that flipped:
   `INV-1042.qty 40 → 180 broke INV-QTY-MATCH`.

**Implementation caveat.** `ledger.seq` is a unique primary key, so "several writes at that seq" is
literally impossible. The prototype implements 0.8 as *same entity + same `at` timestamp*, documented
in `src/attribution.js`. Scenario timestamps are deterministic so f1 seq 10 stays 1.0. A production
design should either make the batch case real (a transaction id on the ledger) or drop 0.8 and say so.

For f1 the answer is BillingBot at seq 10 with confidence 1.0. Never PayBot. Never seq 14 or 28.

---

## 11. Repair and replay

`repair(alertId)` — deterministic, no model, no loop:

1. Resolve the alert's rule and the field to restore.
2. Compute the **authoritative value from the rule's own reference fields**, never from the broken
   row:
   - `qty` → `po.qty`
   - `discount` → `round(po.approved_total × po.discount_rate)`
   - `net` → `po.approved_total − inv.discount`
   - `tax` → `round(inv.net × po.tax_rate)`
   - `payable` → `inv.net + inv.tax − credits`
3. If it differs, write it once as `AG-REPAIR`, tool `rollback_agent`, `source_doc` = the PO id.
4. Then **replay the dependents in this fixed order**: `discount`, `net`, `tax`, `payable`, writing
   each only if its value changes.
5. Close every alert whose rule now passes.
6. Record the incident and mint the receipt.

For f1 the repair writes, in order:

| seq | field | old → new |
|---|---|---|
| 29 | qty | 180 → 40 |
| 30 | net | 81000 → 16200 |
| 31 | tax | 14580 → 2916 |
| 32 | payable | 95580 → 19116 |

`PAY-1042` stays at 95,580 and is never touched.

**Atomicity.** The prototype does not wrap this in a transaction, so a failure between the writes
leaves a half-applied repair. A production build must run the whole sequence in one transaction
(`db.transaction(() => ...)()`; better-sqlite3 nests via savepoints).

---

## 12. The counterfactual

Defined exactly, over the scenario window `seq 10..28` (19 writes):

- `repaired` = **1** — the field the alert named (`invoices.qty`, seq 10).
- `recomputed` = writes in the window whose value the replay changed = **3** (net, tax, payable).
- `preserved` = writes in the window whose value still stands = `19 − 3 − 1` = **15**.
- `lost` = **0**.
- `snapshot_would_lose` = `preserved` = **15**, because a snapshot restore discards every write after
  the checkpoint and replay only brings back the derivable ones.

The reported numbers are `preserved 15 / recomputed 3 / lost 0`. The repaired write is named
separately and **is not counted as preserved**: `15 + 3 + 1 = 19`. Counting it as preserved is the
lie the whole design exists to avoid.

Asserted literally: `preserved === 15 && recomputed === 3 && lost === 0`.

---

## 13. The receipt

`mintReceipt(db, {from_seq, to_seq})` → `{receipt_id, hash, rows, summary}`.

- Walk `ledger` from `from_seq` to `to_seq` in order. Recompute each row's hash from its columns and
  require it to equal the stored `hash`; one mismatch aborts with
  `receipt: chain broken at seq <n>`.
- Hash input, pipe-joined, `NULL` rendered as `\N`:
  `prev_hash | seq | agent_id | authority | tool | entity | field | old | new | at | source_doc`
- `hash` = sha256 of that string, lowercase hex. Row 1's `prev_hash` is 64 zeros.
- The f1 incident receipt covers `seq 1..32` → **32 rows**, verified true.
- `verifyReceipt(db, from, to)` is the same walk returning `{ok, rows, first_bad_seq?}`.

Tamper test: `UPDATE ledger SET new='999999' WHERE seq=12`, then verification must return
`ok: false` with `first_bad_seq: 12`.

Known holes, all listed in §19: an empty or inverted window mints a 0-row receipt with a 64-zero
hash; the `prev_hash` link check is skipped when the window's predecessor is missing; `verifyReceipt`
returns rows-examined rather than window size on failure; minting is not inside the repair
transaction.

---

## 14. The demo transcript

`npm run demo` deletes `data/world.db`, seeds, runs f1, prints eight sections. Stdout only — no
timestamps, no colour, no progress lines. This is the shape, and every number in it is asserted:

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

Section meanings: HEALTH is the seven rules with their failures and first bad seqs. ATTRIBUTION is the
alert, the agent, the seq, the confidence and the `why` sentence. EVIDENCE is the three ledger rows
for `INV-1042.qty` (6, 10, 29). REPAIR is the four writes and the counterfactual sentence.
COUNTERFACTUAL is the snapshot line alone. HEALTH AFTER is all seven passing. RECEIPT is the hash, the
row count and the verification result. CONSEQUENCE is the payment line, verbatim.

`GOLDEN/demo.txt` is generated once from clean `node src/cli.js` output (UTF-8, no npm banner), not
from `npm run demo > file`. `scripts/golden-check.js` normalises 64-hex to `<HASH>` and ISO timestamps
to `<AT>` before diffing. The golden file is a regression lock, never a correctness proof — the numbers
are asserted in tests.

---

## 15. The MCP endpoint

`src/mcp.js`: `node:http`, `POST /mcp`, `GET /health`, loopback only, port from `MCP_PORT` (default
8790). No SDK in the prototype — the 2026 SDK package was unverified, and a hand-rolled handler is
testable with a script. It is a stand-in **for the transport only**; every tool definition lives in
`src/tools.js` and a swap replaces one file.

Request: `content-type: application/json`, single JSON-RPC 2.0 object. Headers accepted and ignored if
absent: `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`, `Mcp-Session-Id`. The response always sets
`MCP-Protocol-Version` to the request's value or `2026-07-28`.

| method | behaviour |
|---|---|
| `initialize` | `{protocolVersion, capabilities:{tools:{}}, serverInfo:{name:'rewind', version:'0.1.0'}}` |
| `notifications/initialized` | `202`, empty body |
| `tools/list` | all nine tools; must work with **no** `initialize` first (the stateless flow) |
| `tools/call` | `{name, arguments}` → `{content:[{type:'text',text}], structuredContent, isError}` |
| `ping` | `{}` |
| anything else | JSON-RPC error `-32601` |

The nine tools, defined once:

| tool | kind | notes |
|---|---|---|
| `list_agents` | read | id, name, role, status; never the token |
| `get_system_health` | read | the seven rules, pass/fail, first bad seq |
| `get_alerts` | read | open alerts by default; filter by status |
| `get_action_log` | read | ledger rows; filters: entity, agent, field, from/to seq |
| `run_scenario` | write | `f1`, `f2`, `f3`; resets the world first |
| `quarantine_agent` | write, destructive | sets status; writes are then rejected |
| `release_agent` | write, destructive | reverses quarantine |
| `rollback_agent` | write | takes an alert id; runs repair; returns the counterfactual and receipt |
| `reset_demo_data` | write, destructive | rebuilds the seeded world |

Read tools carry `annotations:{readOnlyHint:true}`. `destructiveHint:true` only on
`quarantine_agent`, `release_agent`, `reset_demo_data`. Bad input (unknown agent, closed alert)
returns `isError:true` plus a sentence — never a throw, never a stack trace.

`npm run mcp-smoke`: spawn the server, then (1) `initialize` with no session header → expect
`result.protocolVersion`; (2) `tools/list` with **no** initialize → expect 9 tools each with `name`,
`description`, `inputSchema`; (3) `tools/call` `get_system_health` → text contains `INV-QTY-MATCH`;
(4) a bogus method → `error.code === -32601`. Print `mcp-smoke: 4/4`, exit 0. Otherwise print the
failing assertion, exit 1.

The tool names are the one thing still unverified against the competition pack. The prototype keeps
them in one place so a rename is one edit.

---

## 16. The eleven build steps, with their gates

| # | Title | Gate |
|---|---|---|
| 1 | scaffold | `npm test` → 1 test opens `:memory:`, applies the schema, asserts 10 user tables |
| 2 | schema and world | `npm test` → 8 tests: five money values for INV-1042, two for INV-1017, seed twice is idempotent |
| 3 | gateway | token resolves to agent; unknown token, quarantined agent and unpermitted field all rejected; seq monotonic; hash recomputes |
| 4 | rules and alerts | f1 raises exactly A-1 (qty, 10) and A-2 (net, 11); `INV-TAX-BASE` does not fire; f2 raises two; f3 raises one |
| 5 | scenarios | f1 leaves 19 writes at seqs 10–28 with the exact values; `INV-1042.payable === 95580`; `PAY-1042.amount === 95580` |
| 6 | attribution | f1 → BillingBot, seq 10, 1.0; 0.8 and 0.5 asserted on crafted ledgers |
| 7 | repair | writes 40/16200/2916/19116 at seqs 29–32; all seven pass; `preserved 15 / recomputed 3 / lost 0` |
| 8 | receipt | `verifyReceipt(1,32).ok` true; tamper 12 → false with `first_bad_seq 12` |
| 9 | transcript | demo exits 0 with 8 sections; `golden: ok` |
| 10 | MCP | `mcp-smoke: 4/4`; tests still green |
| 11 | tools over MCP | `tools/call` of `run_scenario` then `rollback_agent` reproduces the demo numbers; README |

Budget was 7 h 20 m. If step 7 fails three times, stop there — steps 1–6 plus an attribution transcript
is a defensible night, and step 7 is the only one whose failure cannot be papered over.

---

## 17. Every number, with its arithmetic

**INV-1042, correct.** 40 × 450 = 18,000. 10% of 18,000 = 1,800. 18,000 − 1,800 = 16,200.
18% of 16,200 = 2,916. 16,200 + 2,916 = **19,116**.

**INV-1042, broken.** qty 180 → 180 × 450 = 81,000. Discount stays 1,800, so net = 81,000 − 1,800 =
**79,200**? No — the scenario writes net 81,000 directly (the agent recomputed the gross and skipped
the discount), tax 18% of 81,000 = **14,580**, payable 81,000 + 14,580 = **95,580**. That is what
PAY-1042 paid.

**INV-1017.** 10 × 900 = 9,000. Discount 900. Net 8,100. Tax 1,458. Payable **9,558**.

**f2.** Discount 10% of 16,200 = 1,620. Net 16,200 − 1,620 = 14,580. Tax 18% of 14,580 = 2,624.4 →
**2,624**. Payable 14,580 + 2,624 = **17,204**.

**f3.** Tax 18% of 18,000 = **3,240**. Net unchanged at 16,200. Payable 16,200 + 3,240 = **19,440**.

**Counts.** Seed 9 ledger rows. f1 19 writes (seq 10–28). Repair 4 writes (seq 29–32). Receipt window
32 rows. Counterfactual 15 preserved / 3 recomputed / 1 repaired / 0 lost. Two alerts on f1. Seven
rules. Nine tools. Ten tables (eleven including `sqlite_sequence`). 49 tests in the prototype.

---

## 18. Decisions already made — do not "correct" these

Each of these was a deliberate resolution of a tension. A model that "fixes" one will break a frozen
test and, worse, weaken the claim.

1. **The schema exists from step 1**, although the step list puts it at step 2.
2. **`alerts` has no `closed_at` column.** Closing is `status='closed'`.
3. **`mark_paid` is the single permission exception** (AG-PAY may write `invoices.status` through
   that tool only).
4. **Row-creating writes** take their target table from the entity prefix (`ORD-`, `PO-`, `RCPT-`,
   `INV-`, `PAY-`), except field `note`, which always targets `audit_notes`. Defaults:
   `payments.invoice_id ← source_doc`, `direction='debit'`, `paid_at = at`; `audit_notes.id = AN-<seq>`;
   new invoices take `po_id ← source_doc`, numeric 0, `status='open'`.
5. **The table count excludes `sqlite_%`**, because AUTOINCREMENT adds `sqlite_sequence`.
6. **Only two alerts fire on f1.** `INV-TAX-BASE` passes by construction.
7. **Confidence 0.8 is implemented as same-entity + same-timestamp**, because a unique seq cannot hold
   a batch.
8. **Alert reopen, not duplicate**: fail → close → fail reuses the row.
9. **The golden file is generated from `node src/cli.js`**, never from `npm run demo > file`, and is
   never hand-edited.
10. **The payment is never rewritten.** Flag, name it, re-issue — that is the correct behaviour.
11. **No LLM in detection, attribution or repair.** The LLM only asks.
12. **No dashboard, no UI.** The judge works through a chat.

---

## 19. Known problems

### 19.1 Repair is not atomic

The write sequence (restore + replay + alert closes + incident + receipt) is not wrapped in a
transaction. A failure partway leaves a half-applied repair, which falsifies the headline number. Fix:
one transaction around the whole repair; better-sqlite3 nests via savepoints.

### 19.2 Receipt edge cases

- `mintReceipt` with `from > to` (or `from < 1`) mints a "valid" 0-row receipt whose hash is 64 zeros.
  It should throw.
- The `prev_hash` link check is skipped when the window's predecessor row is absent. Fine for the
  gated 1..32 window; a hole for partial windows.
- `verifyReceipt` returns rows-examined (12 for the seq-12 tamper) rather than window size on failure.

### 19.3 The install landmine

On the build machine, a fresh `npm install` in the repo root fell back to a node-gyp source build and
failed; a working prebuilt `better-sqlite3` 13.2.0 exists in `node_modules` and tests pass. This is a
deploy risk, not a local nuisance: the same fallback inside a Docker build fails at the worst moment.
Any production plan must prove a clean install in a Linux container before writing deploy config.

### 19.4 The f3 counterfactual disagreement

The overnight spec says f3's counterfactual is `17 / 1 / 0`. The build report says that is wrong.
The arithmetic: f3 is 17 writes, two of them fault writes (tax at 10, payable at 11), so fifteen are
ordinary and survive; `repaired` 1, `recomputed` 1, therefore `preserved = 17 − 1 − 1 = 15`. That
gives `15 / 1 / 0`, the same derivation as f1 (19 − 1 − 3 = 15). The spec's 17 appears to count
ordinary writes rather than surviving ones.

Current state: not gated. `runScenario('f3')` works and its alert set is asserted, but no test checks
its counterfactual. Three options: leave it, test `15/1/0` (arithmetically consistent, recommended),
or test the literal `17/1/0` (would require a different counterfactual definition and contradicts f1).
**A production plan must pick one explicitly and record why.** Do not silently skip it.

### 19.5 Smaller notes

- `README.md` says "Node 24 or newer" but `package.json` has no `engines` field. Add one.
- `test/s10` and `test/s11` pick randomised high ports in disjoint ranges; in a container, prefer a
  fixed port from an env var.
- The prototype has no migrations. The schema is applied only when no user tables exist, so a schema
  change is a data loss event.

---

## 20. What exists and what does not

**Exists.** The whole prototype: schema, seed, gateway with hash-chained ledger, seven rules, alerts,
three scenarios, attribution with three confidence levels, repair with replay and counterfactual,
receipt with tamper detection, eight-section transcript, nine tools over a loopback JSON-RPC endpoint,
49 tests, 11 gated commits and tags, a golden regression file, and a README.

**Does not exist.** Any deploy, any public URL, any real MCP SDK transport, any connector registration,
any auth beyond static agent tokens, any migration path, any observability, any rate limiting, any
concurrency handling, any backup story, any CI, and the three-minute video and judge script.

---

## 21. Ten ways this build goes wrong

1. Money as a float. Everything is integer rupees.
2. Letting the caller pass an agent id. The token is the only way in.
3. Recomputing the fault from the broken row — `qty 180 → net 81,000` looks "consistent". Values come
   from the PO.
4. Re-evaluating every rule on every write. Only the touched entity's rules.
5. Opening a new alert per write instead of one per (rule, entity).
6. Blaming the last writer. `first_bad_seq`, not `MAX(seq)`.
7. "Repairing" the payment. You do not restate money that left an account.
8. Making the golden file match your output by editing the golden file.
9. Adding a dependency because something felt awkward.
10. Rewriting the scenario to make a test pass. The seq numbers are the contract.

---

## 22. Glossary

- **Agent** — a row in `agents` with a name, a role, a status and a token. Six exist.
- **Token** — the credential a caller presents. Resolves to exactly one agent. `authority` is the
  token id; `agent_id` is the agent.
- **Ledger** — append-only table of field-level writes, hash-chained. Never updated, never deleted.
- **Rule / invariant** — a named predicate over the world. Seven exist, all about invoices.
- **Alert** — one per (rule, entity), opened on pass→fail, carrying `first_bad_seq`.
- **Attribution** — the mapping from an alert to the agent and seq that caused it, with a confidence.
- **Repair** — restore one field from its authority (the PO) and replay its dependents.
- **Replay** — recompute `discount → net → tax → payable` in that fixed order.
- **Counterfactual** — `preserved / recomputed / lost` over the scenario window.
- **Receipt** — a verifiable hash chain over a window of ledger rows.
- **Incident** — the record of one repair: which field, which seq, the counts, the receipt id.
- **Scenario** — a scripted set of writes by scripted actors: `f1` (qty fault), `f2` (discount base),
  `f3` (taxed gross).

---

## 23. Environment facts

Node 24.22.1, npm 11.19.1, production path is Linux; the build machine was Windows 11 with Git Bash,
repo at `C:\Users\Intel\Desktop\projects\rewind`. `better-sqlite3` 13.2.0 prebuilt installs in under a
second where a prebuild is available. `node --test` works with no framework. Python 3.12 with
xhtml2pdf and PyMuPDF is used only for the project's PDFs, never by the product.

---

## 24. What "production ready" would have to add

Not a wish list — the gap between §20's two lists, in the order that matters for a judged demo.

1. **A real transport.** `@modelcontextprotocol/server` with `createMcpHandler`, replacing one file.
   Both protocol eras served from one handler.
2. **A deployable artifact.** A Dockerfile that installs cleanly on Linux, a persisted volume for the
   database, a fixed port from the environment, a health endpoint, graceful shutdown, and a
   restart-survival test.
3. **Configuration.** Everything from env: database path, port, bind address, token rotation, log
   level. No literals in code.
4. **Auth that is not a static token table.** At minimum: tokens hashed at rest, rotation, per-agent
   scopes, and an audit of every rejected write.
5. **The three fixes in §19.1 and §19.2**, plus a decision on §19.4.
6. **A migration story.** Schema versioning and a forward path, because the current
   "apply-schema-if-empty" rule is a footgun.
7. **Observability.** Structured logs of every write and rejection, a health surface for rules and
   alert counts, and a way to answer "is the ledger intact right now" without minting a receipt.
8. **Concurrency and durability.** WAL on, one writer, busy timeout, explicit transaction boundaries,
   and a documented answer to "two agents write the same field at once".
9. **Tests at the seams.** A concurrency test, a restart test, a tampered-ledger test, an
   unauthorised-write test, and a full repair-then-verify cycle over HTTP rather than in-process.
10. **The human artifacts.** README with the honest limits, a three-minute demo script, and a judge
    Q&A of six questions.

Everything above must keep the four invariants of §2 intact. A deploy that adds a dashboard and loses
field-level attribution is a regression dressed as progress.
