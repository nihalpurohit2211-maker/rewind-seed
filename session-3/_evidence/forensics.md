# Rewind — code forensics (read-only)

Scope: `src/`, `migrations/`, and the tests named in the task, at the working tree of
`C:\Users\Intel\Desktop\projects\rewind`. No repository file was modified. Two in-memory probes
(`:memory:`, seeded) and one read-only copy of `data/world.db` were used to confirm runtime
behaviour; probe results are marked **[probe]** and are always paired with the code line that
permits them. Citations are `path:line`.

Live database snapshot (`data/world.db`, copied to temp and opened `readonly`): `user_version 3`,
6 agents all `active`, ledger 32 rows head 32, `A-1 INV-QTY-MATCH @10 closed`,
`A-2 INV-NET-BASE @11 closed`, `INC-A-1` with `15/3/0`, receipt `R-1-32` **[probe]**.

---

## 1. DETECTION PATH

End-to-end for f1 seq 10 (BillingBot sets `INV-1042.qty = 180`):

| step | code |
|---|---|
| scenario driver | `src/agents.js:104` `runScenario` → `script.map(...)` at `src/agents.js:108-110` |
| actor/token | `src/agents.js:24-28` `act()` resolves the token from `TOKENS` (`src/agents.js:22`) |
| gateway entry | `src/gateway.js:264` `write(db, input, options)` |
| token → agent | `src/gateway.js:292` `SELECT * FROM agents WHERE token = ?` (hash lookup) |
| status gate | `src/gateway.js:299-304` (rejects anything not `active`) |
| table resolve | `src/gateway.js:306` → `targetTableFor` `src/gateway.js:98-109` (`INV-` → `invoices`, `src/gateway.js:68`) |
| column gate | `src/gateway.js:307` → `assertWritableColumn` `src/gateway.js:111-119` |
| permission gate | `src/gateway.js:308` → `assertPermission` `src/gateway.js:125-148` |
| numeric gate | `src/gateway.js:310-312` → `assertNumericValue` `src/gateway.js:162-175` |
| world write | `src/gateway.js:382` → `applyWorldWrite` `src/gateway.js:240-258` (`UPDATE invoices SET qty = ?`, `src/gateway.js:253`) |
| ledger append | `src/gateway.js:384-401` |
| rule hook | `src/gateway.js:403-406` `options.evaluate(db, {seq, entity, field, agent_id})` |
| evaluator | `src/alerts.js:80` `evaluateWrite` |
| rule selection | `src/alerts.js:37-43` `targetsFor` → `rules.filter(r => r.fields.includes(field))` (`src/alerts.js:41`) |
| the rule that fails | `src/rules.js:96-108` `INV-QTY-MATCH.check`; `pass = invoice.qty === po.qty && invoice.qty === receipt.qty` (`src/rules.js:103`) → `180 !== 40` → `false` |
| alert write | `src/alerts.js:104-111` insert (`A-1`), or `src/alerts.js:94-102` reopen |

For f1 the remaining money writes re-check only their own field plus `INV-ENTITY-SOURCE`
(`src/rules.js:195`): seq 11 `net` fails `INV-NET-BASE` (`src/rules.js:134-142`) → `A-2`; seq 12
`tax 14580` **passes** `INV-TAX-BASE` because `round(81000 × 0.18) = 14580` (`src/rules.js:154`);
seq 13 `payable 95580` **passes** `INV-CREDIT-SIGN` because `81000 + 14580 = 95580`
(`src/rules.js:183`). Hence exactly two alerts (`test/s04.test.js:123-132`, `test/s05.test.js:145-154`).

What a human sees: `get_alerts` renders `"A-1 INV-QTY-MATCH INV-1042.qty first_bad_seq=10 status=open"`
(`src/tools.js:106-110`); `get_system_health` prints `INV-QTY-MATCH FAIL` and `ledger: intact`
(`src/tools.js:79-89`); `rollback_agent` returns attribution + counterfactual text
(`src/tools.js:228-232`); the terminal transcript prints `INV-QTY-MATCH FAIL INV-1042.qty first bad
seq 10` and `alert A-1 · BillingBot · seq 10 · confidence 1.0` (`src/cli.js:102-120`).

**(a) Same SQLite transaction as the bad world write?** Yes. `applyWorldWrite` (`src/gateway.js:382`),
the ledger `INSERT` (`src/gateway.js:384-401`) and `options.evaluate` (`src/gateway.js:403-406`) are
all inside the single `db.transaction(...).immediate()` opened at `src/gateway.js:334` and committed
at `src/gateway.js:419`. `test/s14-gateway-tx.test.js:73-99` proves it: a trigger that aborts the
alert insert rolls back the world row, the ledger row and the alert together.

**(b) Is the bad value visible to a reader before the alert exists?** Not to a concurrent reader —
the commit is atomic (`src/gateway.js:334-419`), so the `UPDATE` and the `INSERT INTO alerts` become
visible together. But there is no guarantee that an alert exists at all:
- no hook → no evaluation: `src/gateway.js:403-406` is conditional, and the seed calls `write()`
  without it (`src/seed.js:121-133`);
- wrong entity/field → no evaluation: `targetsFor` returns no candidates for `PO-`, `RCPT-`, `ORD-`
  and note writes (`src/alerts.js:52-53`), so a bad `purchase_orders.approved_total` or
  `receipts.qty` is visible forever with no alert [probe: `PO-1042.approved_total = 999999` accepted,
  `alerts` count unchanged];
- unwatched column → no evaluation: `rules.filter(r => r.fields.includes(field))`
  (`src/alerts.js:41`) only matches the fields listed in `src/rules.js:94,113,132,147,162,176,195`.

**(c) Is anything refused BEFORE it lands?** Only identity/permission/shape: token (`src/gateway.js:292-298`),
status (`src/gateway.js:299-304`), table (`src/gateway.js:306`), column (`src/gateway.js:307`),
permission (`src/gateway.js:308`) and numeric-ness (`src/gateway.js:310-312`). No business rule is
evaluated before `applyWorldWrite` (`src/gateway.js:382`); a failing rule returns `pass:false`
(`src/rules.js:103`) and is recorded, not raised. Detection is **purely post-hoc**; the only
preventive control is the `status !== 'active'` check (`src/gateway.js:299-304`), and nothing sets
that status automatically (see §8 and §14).

## 2. PERMISSION MATRIX

Agents are seeded in `src/seed.js:25-32`; the fixture plaintext tokens are `src/seed.js:16-23`.
Migration `0002` hashes every non-`h1:` token at rest (`migrations/0002_hash_tokens.js:10-17`), and
the live DB confirms `agents.token` is `h1:<hmac-sha256>` **[probe]** (`src/tokens.js:3`). The ledger
stores only `authorityOf(storedHash)` = `'h1:' + 12 hex` (`src/gateway.js:366`, `src/tokens.js:5`).

| id | name | role | status | permissions | fixture token |
|---|---|---|---|---|---|
| `AG-SEED` | `seed` | `system` | `active` | `*` | `tok_seed_0000` |
| `AG-ORD` | `OrderBot` | `operations` | `active` | `purchase_orders,receipts,orders` | `tok_ord_7f31` |
| `AG-BILL` | `BillingBot` | `finance` | `active` | `invoices` | `tok_bill_c4a9` |
| `AG-PAY` | `PayBot` | `treasury` | `active` | `payments` | `tok_pay_2e6d` |
| `AG-AUD` | `AuditorBot` | `audit` | `active` | `audit_notes` | `tok_aud_5d2c` |
| `AG-REPAIR` | `RepairBot` | `system` | `active` | `invoices` | `tok_repair_9b17` |

Rows: `src/seed.js:26`, `:27`, `:28`, `:29`, `:30`, `:31`; tokens `src/seed.js:17-22`.

`assertPermission` is **table-granular**, not column-granular: it splits `permissions` and returns if
the list contains `*` or the table name (`src/gateway.js:126-131`). The only field-level exception is
`markPaidException` (`src/gateway.js:136-142`).

| agent | writable tables (per `src/gateway.js:73-80` + `:125-148`) |
|---|---|
| `AG-SEED` | all six: `orders`, `purchase_orders`, `receipts`, `invoices`, `payments`, `audit_notes` |
| `AG-ORD` | `purchase_orders`, `receipts`, `orders` |
| `AG-BILL` | `invoices` (every column in `src/gateway.js:77`, including `po_id` and `status`) |
| `AG-PAY` | `payments` + `invoices.status` when `tool === 'mark_paid'` (`src/gateway.js:136-142`) |
| `AG-AUD` | `audit_notes` (only the `note` column is reachable, `src/gateway.js:100`) |
| `AG-REPAIR` | `invoices` (every column, including `po_id` and `status`) |

Explicit answers:
- **`purchase_orders`** — yes: `AG-SEED`, `AG-ORD` (`src/seed.js:26-27`). Includes the trusted rates
  `discount_rate` / `tax_rate` and `approved_total` (`src/gateway.js:75`).
- **`receipts`** — yes: `AG-SEED`, `AG-ORD` (`src/seed.js:27`), including `receipts.qty`, which
  `INV-QTY-MATCH` trusts (`src/rules.js:32-35,103`).
- **`orders`** — yes: `AG-SEED`, `AG-ORD`.
- **`audit_notes`** — yes: `AG-SEED`, `AG-AUD`.
- **`invoices.po_id`** — yes: `AG-SEED`, `AG-BILL`, `AG-REPAIR`. `po_id` is in
  `TABLE_COLUMNS.invoices` (`src/gateway.js:77`) and `assertPermission` never looks at the column
  (`src/gateway.js:125-148`). [probe: `AG-BILL` repointed `INV-1042.po_id` to `PO-1017`, accepted,
  no alert.]
- **`AG-PAY` writing `invoices.status` only via `mark_paid`** — true for `AG-PAY` (`src/gateway.js:136-142`),
  but the `tool` string is caller-supplied and never validated (only "non-empty",
  `src/gateway.js:279-281`), so `mark_paid` is a label the caller types. The value is also unvalidated:
  [probe] `status = "totally-not-a-status"` with `tool = mark_paid` is accepted. And `AG-BILL`,
  `AG-REPAIR` and `AG-SEED` can write `invoices.status` with **any** tool name (`src/gateway.js:131`).

## 3. WRITABLE SURFACE

`TABLE_COLUMNS` declares 28 columns (`src/gateway.js:73-80`). Two are unreachable: `audit_notes.entity`
and `audit_notes.at`, because `targetTableFor` returns `audit_notes` **only** when `field === 'note'`
(`src/gateway.js:100`) and no entity prefix maps to `audit_notes` (`src/gateway.js:64-70`). Reachable
pairs: **26**.

Route column: entity prefix (`src/gateway.js:64-70`) or `note` (`src/gateway.js:100`).
"Rule fields" = a rule's `fields` array contains the column (`src/rules.js:94,113,132,147,162,176,195`).
"Re-evaluated" = `alerts.js` actually runs that rule for this write. **These are not the same**: the
evaluator only enters the field-filter at all when the entity starts with `INV-`, or is `PAY-` with
`field === 'amount'` (`src/alerts.js:38-50`); every other entity falls through to no candidates
(`src/alerts.js:52-53`).

| table.column | route | in a rule's `fields` | re-evaluated | note |
|---|---|---|---|---|
| `orders.customer` | `ORD-` | no | no | **UNWATCHED** |
| `orders.qty` | `ORD-` | yes `INV-QTY-MATCH` (`src/rules.js:94`) | **no** (entity gate `src/alerts.js:52-53`) | dead watch |
| `orders.unit_price` | `ORD-` | yes `INV-ENTITY-SOURCE` (`src/rules.js:195`) | **no** | dead watch |
| `orders.approved_at` | `ORD-` | no | no | **UNWATCHED** |
| `purchase_orders.order_id` | `PO-` | no | no | **UNWATCHED** |
| `purchase_orders.qty` | `PO-` | yes (`src/rules.js:94`) | **no** | dead watch; trusted input (`src/rules.js:103`) |
| `purchase_orders.unit_price` | `PO-` | yes (`src/rules.js:195`) | **no** | dead watch |
| `purchase_orders.approved_total` | `PO-` | no | no | **UNWATCHED trusted input** (`src/rules.js:121,139`) |
| `purchase_orders.discount_rate` | `PO-` | no | no | **UNWATCHED trusted rate** (`src/rules.js:121`) |
| `purchase_orders.tax_rate` | `PO-` | no | no | **UNWATCHED trusted rate** (`src/rules.js:154`) |
| `receipts.po_id` | `RCPT-` | no | no | **UNWATCHED** |
| `receipts.qty` | `RCPT-` | yes (`src/rules.js:94`) | **no** | dead watch; trusted input (`src/rules.js:103`) |
| `receipts.received_at` | `RCPT-` | no | no | **UNWATCHED** |
| `invoices.po_id` | `INV-` | no | no | **UNWATCHED**; silently repoints the reference for every rule (`src/rules.js:30`) |
| `invoices.qty` | `INV-` | yes `INV-QTY-MATCH` + `ENTITY-SOURCE` | yes | |
| `invoices.unit_price` | `INV-` | yes `INV-ENTITY-SOURCE` only (`src/rules.js:195`) | yes (source check only) | no arithmetic rule uses it |
| `invoices.discount` | `INV-` | yes `INV-DISCOUNT-BASE` (`src/rules.js:113`) | yes | |
| `invoices.net` | `INV-` | yes `INV-NET-BASE` + `ENTITY-SOURCE` | yes | |
| `invoices.tax` | `INV-` | yes `INV-TAX-BASE` + `ENTITY-SOURCE` | yes | |
| `invoices.payable` | `INV-` | yes `INV-CREDIT-SIGN` + `ENTITY-SOURCE` | yes | |
| `invoices.status` | `INV-` | no | no | **UNWATCHED**; any string |
| `payments.invoice_id` | `PAY-` | no | no | **UNWATCHED**; changes what `INV-ONE-PAYMENT`/`CREDIT-SIGN` count |
| `payments.amount` | `PAY-` | yes `INV-ONE-PAYMENT` (`src/rules.js:162`) | yes (`src/alerts.js:45-50`) | rule counts rows only, not the amount (`src/rules.js:167-170`) |
| `payments.direction` | `PAY-` | no | no | **UNWATCHED**; `INV-CREDIT-SIGN` sums `direction='credit'` (`src/rules.js:43`) |
| `payments.paid_at` | `PAY-` | no | no | **UNWATCHED** |
| `audit_notes.note` | field `note` | no | no | **UNWATCHED** (append-only rows `AN-<seq>`, `src/gateway.js:242-246`) |

Counts:
- writable pairs: **26**
- named in at least one rule's `fields`: **12** — `orders.qty`, `orders.unit_price`,
  `purchase_orders.qty`, `purchase_orders.unit_price`, `receipts.qty`, and the six invoice money
  columns. Fraction **12/26 = 46.2 %**.
- actually re-evaluated on the write: **7** — `invoices.{qty, unit_price, discount, net, tax, payable}`
  and `payments.amount`. Fraction **7/26 = 26.9 %**.
- unwatched by any rule at all: **14/26 = 53.8 %**.

Sharpest consequence: the numbers the money rules treat as ground truth — `purchase_orders.approved_total`,
`discount_rate`, `tax_rate` (`src/rules.js:121,139,154`) and `receipts.qty` (`src/rules.js:103`) — are
writable by `AG-ORD` (`src/seed.js:27`) and no rule re-runs on those writes (`src/alerts.js:52-53`)
[probe: `PO-1042.approved_total = 999999` and `discount_rate = 0.5` accepted, zero alerts].
`AG-BILL` can equally repoint `invoices.po_id` with zero alerts.

Also note `applyWorldWrite` **creates** a row when the id is unknown, with zero defaults
(`src/gateway.js:229-238`, `:177-227`), so any permitted agent can mint new world rows; and a
`payments` row created without `source_doc` gets `invoice_id = ''` (`src/gateway.js:182`), which
`resolveInvoiceForPayment` cannot resolve, so `INV-ONE-PAYMENT` is skipped (`src/alerts.js:46-47`)
[probe: second ₹95,580 payment with `invoice_id=''` accepted, no alert].

## 4. ALERT DEDUPE

There is no SQL `UPSERT`; it is find-then-update-or-insert. Lookup ignores status
(`src/alerts.js:69-73`):

```js
69: function findAlert(db, ruleId, entity) {
70:   return db
71:     .prepare('SELECT * FROM alerts WHERE rule_id = ? AND entity = ?')
72:     .get(ruleId, entity);
73: }
```

Reopen / insert (`src/alerts.js:93-111`):

```js
 93:     if (!outcome.pass) {
 94:       if (existing) {
 95:         // The pair already has a row (open or previously closed): reopen and
 96:         // refresh it in place. Never insert a second row for the same pair.
 97:         db.prepare(
 98:           `UPDATE alerts
 99:               SET status = 'open', first_bad_seq = ?, opened_at = ?, field = ?
100:             WHERE id = ?`
101:         ).run(seq, openedAt, rule.field, existing.id);
102:         changes.push({ action: 'reopened', id: existing.id, rule_id: rule.id });
103:       } else {
104:         const id = nextAlertId(db);
105:         db.prepare(
106:           `INSERT INTO alerts
107:              (id, rule_id, entity, field, first_bad_seq, opened_at, status)
108:            VALUES (?, ?, ?, ?, ?, ?, 'open')`
109:         ).run(id, rule.id, invoiceEntity, rule.field, seq, openedAt);
110:         changes.push({ action: 'opened', id, rule_id: rule.id });
111:       }
```

**Does reopening overwrite `first_bad_seq`?** Yes — `first_bad_seq = ?` with the current `seq`
(`src/alerts.js:99`). `test/s04.test.js:202-209` asserts the value moves from 10 to 12 on reopen, and
`opened_at` is refreshed from the ledger row's `at` (`src/alerts.js:84-85,99`). The `alerts` table has
no history and no `closed_at` (`src/schema.sql:36-39`; `test/s04.test.js:244-245`).

**Is the original onset recoverable from the ledger alone?** **No** — not by a stored query.
`alerts` keeps only the latest onset, and the ledger has no rule-outcome column
(`src/schema.sql:29-35`). What the ledger does give is the set of candidate writes:
`SELECT seq, agent_id, field, old, new FROM ledger WHERE entity = ? AND field IN (...rule.fields)
ORDER BY seq` finds every write that *could* have moved the rule, and replaying `rule.check` over a
reconstructed world would find the first failure. That reconstruction is not possible from the ledger
alone, because a first write records `old = NULL` by design even when the seeded world row already had
a value (`src/gateway.js:335-342`; live example: `seq 28 INV-1042.status old = null, new = 'paid'`
although the seeded status was `open`, `src/seed.js:50`). The seed also inserts world rows directly
before replaying only nine events (`src/seed.js:95-117`, `:121-134`), and `INV-1042.payable = 19116`
never appears in the ledger at all (not in `SEED_EVENTS`, `src/seed.js:56-66`) until repair writes
19116 at seq 32. So the pre-ledger state must come from `src/seed.js`, not the ledger.

## 5. ATTRIBUTION

`attribute(db, alertId)` (`src/attribution.js:25-77`) computes:
1. the alert row (`src/attribution.js:26`);
2. the ledger row at `alerts.first_bad_seq` (`src/attribution.js:31-33`) — never `MAX(seq)`;
3. the agent name for that row's `agent_id` (`src/attribution.js:40-42`);
4. a confidence from two lookups (`src/attribution.js:44-63`);
5. one sentence `"<entity>.<field> <old> → <new> broke <rule>"` (`src/attribution.js:66-67`).

**Is 1.0 a literal or derived?** Both: it is one of three literals selected by branch
(`src/attribution.js:51-63`). There is no probability model — `0.5` when no prior ledger row exists
for the entity (`:52-54`), else `0.8` if more than one row for the entity shares the bad row's `at`,
else `1.0` (`:56-62`).

**Two agents writing the same field in the same window.** Nothing in the code distinguishes agents.
The blamed row is fixed by `first_bad_seq` (`src/attribution.js:31-33`); the only multiplicity check
counts rows per *entity and timestamp*, regardless of agent or field:

```js
56:     // Same-`at` batch: more than one row for this entity at this instant.
57:     const batch = db
58:       .prepare(
59:         'SELECT COUNT(*) AS n FROM ledger WHERE entity = ? AND at = ?'
60:       )
61:       .get(alert.entity, row.at).n;
62:     confidence = batch > 1 ? 0.8 : 1.0;
```

The "tie-break" is therefore a timestamp lookup, not a causal rule: two agents writing the same field
at different milliseconds still get `1.0`, and two unrelated fields written at the same millisecond
get `0.8`. In the scenarios the one-second spacing is deliberate to keep this stable
(`src/agents.js:87-97`).

Two further precision problems, both visible in the code:
- the "baseline" is any prior row for the **entity**, not evidence that the **rule passed**
  (`src/attribution.js:44-49`), despite the comments claiming the latter (`:9-10`, `:17-18`, `:53`);
- `why` names one agent and one field (`src/attribution.js:67`) even when the `0.8` branch has just
  admitted the field/agent is uncertain.

So: the seq pointer is principled (`first_bad_seq`, `src/attribution.js:22,31-33`); the confidence is
a heuristic lookup over `(prior exists, same-at count)`.

## 6. REPAIR

`repair(db, alertId)` (`src/repair.js:102-117`) wraps `repairAtomic` in one transaction
(`src/repair.js:103`). Writes:

- primary field = `alert.field` (`src/repair.js:128`), authoritative value from PO/upstream fields
  (`src/repair.js:49-70`), written only if different (`src/repair.js:158-163`);
- then the fixed replay order `['discount','net','tax','payable']` (`src/repair.js:31`), each only if
  different (`src/repair.js:169-178`).

Actor: `AG-REPAIR` / `tok_repair_9b17` (`src/repair.js:26`, `src/seed.js:22,31`), tool string
`rollback_agent` (`src/repair.js:27`). The authority in the ledger is not the token but
`authorityOf(agent.token)` = `'h1:' + 12 hex` (`src/gateway.js:366`, `src/tokens.js:5`); the test
asserts it as `authorityOf(hashToken('tok_repair_9b17'))` (`test/s07.test.js:46`).

**Is there a SYSTEM agent?** Yes, two agents carry `role = 'system'`: `AG-SEED` (`permissions '*'`)
and `AG-REPAIR` (`permissions 'invoices'`) (`src/seed.js:26,31`). Neither is privileged by role — the
gateway authorises on the `permissions` string only (`src/gateway.js:125-131`).

**`gateway.write` or raw SQL?** `gateway.write` — `writeField` calls `write(...)` with
`{ evaluate: evaluateWrite }` (`src/repair.js:140-155`). So repaired writes are full ledger rows with
hash links (`src/gateway.js:384-401`; `test/s07.test.js:24-49` shows seq 29-32).

**One transaction?** Yes: `db.transaction(() => repairAtomic(...))()` at `src/repair.js:103` wraps
every `write()` in `repairAtomic`. `test/s15-repair-atomic.test.js:33-62` aborts the third repair
write with a trigger and shows the first two are rolled back too (ledger back to 28, invoice back to
180/81000/14580/95580, both alerts still open, zero incidents); `:64-109` then commits 29-32.

**Does it create a receipt row?** No table row. It mints an in-memory receipt over `1..head`
(`src/repair.js:245-249`) and stores only the **id string** on `incidents.receipt`
(`src/repair.js:250-253`); there is no receipt table (the `receipts` table is world receipts
`RCPT-*`, `src/schema.sql:14-16`). That pointer is mutable: `incidents` has no append-only trigger
(`migrations/0003_ledger_append_only.js:6-15` guards `ledger` only), and the `UPDATE` at
`src/repair.js:250-253` rewrites it on every re-repair.

**Does repair mark the alert closed?** Yes, twice: the `evaluate` hook closes a now-passing pair
(`src/alerts.js:115-121`), and a sweep closes every open alert whose rule now passes
(`src/repair.js:190-199`). **Is the status change in the ledger?** No — it is a direct
`UPDATE alerts SET status = 'closed'` (`src/repair.js:197`); `alerts` is not the ledger and has no
`closed_at` (`src/schema.sql:36-39`, `test/s04.test.js:244-245`). The closure is therefore outside
the hash chain and can be flipped back or deleted without breaking `verifyChain`.

## 7. RESET

**Archived or dropped?** Archived when a file DB and an `archiveDir` are supplied: `VACUUM INTO
<archiveDir>/world-<stamp>-<rand>.db` (`src/reset.js:88-98`, gated at `src/reset.js:108-110`), keeping
the newest 5 (`src/reset.js:27,74-86`). For `:memory:` there is no archive and the old world is simply
destroyed (`src/reset.js:108`). The live tables are then emptied with `DELETE FROM <table>` inside one
transaction (`src/reset.js:114-118`) — rows dropped, schema kept. `test/s20-reset.test.js:51-84`
opens the archive read-only and finds the old 9-row ledger intact.

**Where is `ALLOW_RESET` checked?** Only in `src/tools.js` — `run_scenario` at `src/tools.js:165` and
`reset_demo_data` at `src/tools.js:264`, both before `resetWorld` (`:172`, `:266`). `src/reset.js`
contains no check (`src/reset.js:107-136`), so any direct caller (tests, `src/cli.js`-style scripts)
bypasses the flag. The flag itself is `config.allowReset` (`src/config.js:23`), default `!prod`.

**Ledger on reset: new chain or appended?** New chain. The ledger is deleted (`src/reset.js:116-118`),
`sqlite_sequence` is cleared (`src/reset.js:119`), and `seedSync` re-appends seq 1..9
(`src/reset.js:120`, `src/seed.js:121-134`). `test/s20-reset.test.js:79-84` asserts `intact === true`,
`rows === 9`, `MIN(seq) === 1`. The old chain survives only in the archive file; the live DB has no
link back to it.

**Are alert ids reused (A-1 again)?** Yes. `alerts` is emptied with every other table
(`src/reset.js:116-118`), and `nextAlertId` scans only the current `alerts` rows
(`src/alerts.js:56-64`), so the next failure is `A-1` again. `run_scenario` does exactly this
(reset at `src/tools.js:172`, then scenario at `:173`): `test/s21-mcp-auth.test.js:180-192` resets via
`run_scenario` and then successfully repairs `A-1`. `test/s20-reset.test.js:51-84` shows the wipe
leaves a 9-row ledger with `MIN(seq) = 1`, i.e. ids and seqs restart. Incident ids are also reused
(`INC-A-1`, `src/repair.js:219`).

## 8. QUARANTINE AUDITABILITY

`quarantine_agent` / `release_agent` (`src/tools.js:255-261`) both call `setAgentStatus`
(`src/tools.js:235-253`), which writes directly:

```js
246:   db.prepare('UPDATE agents SET status = ? WHERE id = ?').run(status, agent.id);
```

**Is that change written to the ledger?** No. Only `gateway.write` appends ledger rows
(`src/gateway.js:384-401`), and `setAgentStatus` never calls it (`src/tools.js:235-253`). There is no
ledger row, no `audit_notes` row, and no history table for `agents.status` (`src/schema.sql:1-4`).

**Is the actor recorded anywhere else?** Only the generic transport log line:

```js
410:     log('info', 'mcp.call', {
411:       method,
412:       tool: toolName,
413:       ms: Date.now() - started,
414:       ok: response.ok,
415:       path: logPath,
416:     });
```

`src/mcp.js:410-416` — `tool: 'quarantine_agent'`, no `agent_id`, no admin identity, no result. It is
written to stdout (`src/log.js:5,16`), not to SQLite, so it dies with the process. In `MCP_WRITES=open`
(the non-production default, `src/config.js:11`) no bearer is checked at all
(`src/mcp.js:207-208`), so there is not even an authenticated principal. `release_agent` flips the
status back (`src/tools.js:259-261`) and leaves no trace of the quarantine at all. The gateway only
ever sees the resulting `status` (`src/gateway.js:299-304`), so "who quarantined whom, when, why" is
not answerable from the database.

## 9. RECEIPT

**What is hashed into the receipt?** Nothing new. A receipt is a window descriptor plus the head
row's hash:

```js
116:     receipt_id: `R-${from_seq}-${to_seq}`,
117:     hash: head ? head.hash : ZERO_HASH,
118:     rows: walk.verified.length,
```

`src/receipt.js:116-117`. The underlying hash covers `prev_hash|seq|agent_id|authority|tool|entity|field|old|new|at|source_doc`
(`src/gateway.js:36-48`, `:50-56`). The receipt itself has no signature, no key, no nonce, no
timestamp and no agent.

**On demand or scheduled?** On demand only. Call sites: `GET /health?deep=1`
(`src/mcp.js:285-294` → `src/health.js:61`), the `get_system_health` tool (`src/tools.js:75`),
`rollback_agent` after a repair (`src/tools.js:216-226`), and the demo (`src/cli.js:90-91`). A
repository-wide search for `setInterval`/cron/schedule finds only shutdown and sleep timers
(`src/server.js:98,123`; `scripts/mcp-smoke.js:52`); there is no periodic verifier.

**`verifyReceipt` on a broken chain** (`src/receipt.js:131-153`): returns
`{ ok: false, rows: <rows checked, including the breaking row>, first_bad_seq: <seq> }`
(`src/receipt.js:137-143`), plus a non-enumerable `window` (`:147-150`). It does name
`first_bad_seq` — `test/s16-receipt-edges.test.js:79-91` asserts `first_bad_seq === 12` and
`rows === 12` for a 32-row window.

**Can a receipt be forged or replayed?** Yes, trivially, because nothing binds a receipt to a caller
or to a stored value:
- `receipt_id` is a pure function of the window (`R-1-32`, `src/receipt.js:116`), so it is
  reproducible by anyone and collides across different ledgers that share a head seq;
- the `hash` is just the head row's hash (`src/receipt.js:117`), recomputable by anyone who can read
  the ledger;
- `verifyReceipt(db, from, to)` takes no receipt argument and never compares a presented hash — it
  re-walks whatever is currently in the DB (`src/receipt.js:131-153`), so presenting an old receipt
  "verifies" the present data over that window (replay);
- the only stored copy is `incidents.receipt` (`src/repair.js:250-253`), which is mutable and is never
  re-checked by any reader.

The only binding is the chain itself at verification time (`src/receipt.js:65-92`). Because the hash
is unkeyed, anyone who can write the DB can recompute a consistent chain after dropping the triggers
— exactly what the reset path does (`src/reset.js:60-64`) and what `test/s16-receipt-edges.test.js:65-71`
does to forge a link.

## 10. HEALTH

`ledgerHealth(db, { deep })` (`src/health.js:74-76`) dispatches to:

- `deep=false` → `shallowLedger` (`src/health.js:45-56`): `COUNT(*)`, the head `seq`/`hash`, and
  `intact: null` (`src/health.js:54`). No chain walk.
- `deep=true` → `deepLedger` (`src/health.js:60-72`): `verifyChain(db)` (`src/health.js:61`), the full
  `prev_hash`/`hash` walk (`src/receipt.js:177-255`), plus `first_bad_seq` when broken
  (`src/health.js:68`) and `skipped` when large (`src/health.js:69`).

**Is `intact` null when `deep=false`?** Yes:

```js
50:   return {
51:     rows: n,
52:     head_seq: head ? head.seq : 0,
53:     head_hash: head ? head.hash : ZERO_HASH,
54:     intact: null,
55:   };
```

`src/health.js:50-55`. Consequently `status: ledger.intact === false ? 'degraded' : 'ok'`
(`src/health.js:100`) reports `ok` for a never-checked ledger.

**"Large ledger" cutoff:** `MAX_CHAIN_ROWS = 100000` (`src/receipt.js:157`), applied as
`total > MAX_CHAIN_ROWS` (`src/receipt.js:191`). Above it `verifyChain` returns `intact: null`,
`skipped: 'large'` (`src/receipt.js:195-202`) — so `deep=true` on a large ledger also reports
`intact: null` and `status: 'ok'`, and the MCP tool prints `ledger: skipped (large, N rows)`
(`src/tools.js:87-89`).

## 11. IDS AND VALIDATION

- **Entity id format/length/charset:** not validated. The only test is a prefix match
  (`src/gateway.js:102-104`); there is no length, charset, or shape check, and no requirement that the
  row already exist (`src/gateway.js:229-238`). A non-string entity throws an uncaught `TypeError` at
  `entity.startsWith` (`src/gateway.js:103`) which is rethrown untouched (`src/gateway.js:313-317`).
- **`entity = "INV-1042' OR 1=1"`:** accepted. `startsWith('INV-')` resolves to `invoices`
  (`src/gateway.js:68,102-104`); every statement is parameter-bound (`src/gateway.js:237,250,253,347`),
  so there is **no SQL injection** — but the string is a literal new invoice id: the existence probe
  (`src/gateway.js:250`) misses and `createRow` inserts it (`src/gateway.js:229-238`) [probe: the row
  `INV-1042' OR 1=1` exists afterwards, `invoices` count 2 → 3]. With the evaluate hook wired, a `qty`
  write to such an id would open an `INV-QTY-MATCH` alert, because `loadInvoice` finds no PO/receipt
  and the rule returns `pass:false` (`src/rules.js:100-102`).
- **Field names:** whitelisted per table by `assertWritableColumn` (`src/gateway.js:111-119`) against
  `TABLE_COLUMNS` (`src/gateway.js:73-80`). This part is sound. Note `invoices.po_id` and
  `invoices.status` are on the whitelist (`src/gateway.js:77`).
- **`new` value length:** unbounded in `write()` (`src/gateway.js:361-362` only `String(value)`). The
  only cap is the HTTP body limit `MAX_BODY = 1024 * 1024` (`src/mcp.js:36,326-355`), and in-process
  callers bypass even that. [probe: a 5,000-character note is stored whole.]
- **`amount` negative:** allowed. `assertNumericValue` rejects only empty strings, booleans and
  non-finite values (`src/gateway.js:162-175`); `coerceValue` stores the number as-is
  (`src/gateway.js:154-157`). [probe: `PAY-X.amount = -5000` accepted.] `INV-ONE-PAYMENT` only counts
  rows (`src/rules.js:167-170`), so it cannot catch this even on a `PAY-` write.
- **`qty = 1.5`:** allowed. `Number.isFinite(Number(1.5))` is true (`src/gateway.js:167`), and
  `coerceValue` only applies `Number()` (`src/gateway.js:154-157`). The column is declared `INTEGER`
  (`src/schema.sql:18`), but SQLite keeps a non-lossless REAL as REAL [probe: `typeof(qty) = 'real'`,
  value `1.5`]. No rule or CHECK rejects it.
- **`tool` name:** never validated against the nine tool names — only "non-empty"
  (`src/gateway.js:279-281`). The ledger's `tool` column is therefore caller-controlled free text
  (`src/gateway.js:386,392`), and it is what `attribution` reports (`src/attribution.js:73`).
- **`source_doc`:** never validated. It decides which invoice `INV-ONE-PAYMENT` is checked against
  (`src/alerts.js:26-34`) and becomes `payments.invoice_id` when the row is created
  (`src/gateway.js:182`). [probe: a second ₹95,580 payment with `source_doc='INV-9999'` was accepted
  with zero alerts, because the rule then checks a non-existent invoice and `loadInvoice` returns
  `null` → `pass:true`, `src/rules.js:166`.]

## 12. COUNTERFACTUAL

Computed in `repairAtomic` (`src/repair.js:209-213`):

```js
209:   const windowCount = windowEnd - firstBadSeq + 1;
210:   const repaired = 1;
211:   const preserved = windowCount - recomputed - repaired;
212:   const lost = 0;
213:   const snapshotWouldLose = preserved;
```

with `windowEnd = MAX(seq)` read **before** any repair write (`src/repair.js:133-135`) and

```js
182:   const recomputed = replayWrites.filter((row) =>
183:     hasWindowRow(db, invoiceId, row.field, firstBadSeq, windowEnd)
184:   ).length;
```

`hasWindowRow` (`src/repair.js:73-82`) is an existence test for `(entity, field)` in
`[firstBadSeq, windowEnd]`.

So:
- `recomputed` = number of replay writes whose **field** appears somewhere in the window (a field
  written twice in the window still counts once);
- `repaired` is **hardcoded 1** (`src/repair.js:210`), even when nothing was written — an inert second
  repair still returns `repaired: 1` (`src/repair.js:262-274`; `test/s07.test.js:116-127` only checks
  `writes.length === 0`);
- `lost` is **hardcoded 0** (`src/repair.js:212`);
- `preserved` is a **residual**, not a count (`src/repair.js:211`).

Because `preserved` is defined as `window − recomputed − repaired` and `lost` is 0, the identity
asserted in `test/s17-counterfactual.test.js:90-94` is true by construction, not an empirical finding.
`window` in the tool output is that same sum (`src/tools.js:209`). Observed values: f1 `15/3/1/0` over
window 19 (`test/s17-counterfactual.test.js:36-48`), f3 `15/1/1/0` over window 17 (`:50-81`).

## 13. ANY SECOND SERVER / "rv" COMPONENT

**NOT FOUND.** There is no file or directory matching `rv*` anywhere outside `node_modules`, and no
identifier matching `rv`/`rv-*` in any `.js`, `.mjs`, `.md`, `.json`, `.yml`, `.sh` or `.toml` file
(repository-wide search).

- Only one MCP server exists: `new McpServer({ name: 'rewind', ... })` at `src/mcp.js:65`, built into
  the handler at `src/mcp.js:439`, served by the single `http.createServer` at `src/mcp.js:441`.
- `seam/harness.mjs:108-110` creates a `net.createServer` only to reserve a free TCP port; it serves
  no protocol.
- `scripts/verify-chain.mjs:1-20` is a second, independent implementation of the hash walk ("a second
  opinion rather than the same code path agreeing with itself", `scripts/verify-chain.mjs:10-11`). It
  is an offline CLI that reads exported JSON; it is not a server and not a reviewer.
- `scripts/gate.mjs:1-3` is a token-grep gate for a command's output; `scripts/golden-check.js`,
  `scripts/mcp-smoke.js`, `scripts/probe-write.js`, `scripts/hammer.mjs`, `scripts/tamper-demo.mjs`,
  `scripts/try-tamper.mjs`, `scripts/dump-ledger.mjs`, `scripts/rotate-token.js`,
  `scripts/check-docs.mjs` are operator probes. None reviews code.
- "reviewer" appears only as a process word in planning/notes, e.g. `.opencode/PLAN.md:11`
  ("reviewer spot-check") and `docs/session-1/report.md:240`; no script implements it.

## 14. SCENARIOS

All three are pure data (`src/agents.js:34-85`) replayed by `runScenario` (`src/agents.js:104-113`),
one second apart (`src/agents.js:93-97`), through `write(..., { evaluate: evaluateWrite })`
(`src/agents.js:109`). The seed owns seq 1..9 (`src/seed.js:121-134`), so the first scenario write is
seq 10.

**f1 — 19 writes, seq 10..28** (`src/agents.js:34-40` + `:64-79`):

| seq | agent | entity | field | value | tool |
|---|---|---|---|---|---|
| 10 | `AG-BILL` | `INV-1042` | `qty` | 180 | `update_invoice` |
| 11 | `AG-BILL` | `INV-1042` | `net` | 81000 | `update_invoice` |
| 12 | `AG-BILL` | `INV-1042` | `tax` | 14580 | `update_invoice` |
| 13 | `AG-BILL` | `INV-1042` | `payable` | 95580 | `update_invoice` |
| 14 | `AG-PAY` | `PAY-1042` | `amount` | 95580 | `pay_invoice` |
| 15 | `AG-ORD` | `RCPT-1017` | `qty` | 10 | `receive_po` |
| 16 | `AG-ORD` | `PO-1017` | `approved_total` | 9000 | `approve_po` |
| 17 | `AG-AUD` | `INV-1017` | `note` | `quarter close reviewed` | `note` |
| 18 | `AG-AUD` | `INV-1042` | `note` | `ledger spot check` | `note` |
| 19 | `AG-ORD` | `PO-1017` | `unit_price` | 900 | `approve_po` |
| 20 | `AG-BILL` | `INV-1017` | `discount` | 900 | `update_invoice` |
| 21 | `AG-BILL` | `INV-1017` | `net` | 8100 | `update_invoice` |
| 22 | `AG-BILL` | `INV-1017` | `tax` | 1458 | `update_invoice` |
| 23 | `AG-BILL` | `INV-1017` | `payable` | 9558 | `update_invoice` |
| 24 | `AG-AUD` | `PO-1017` | `note` | `freight confirmed` | `note` |
| 25 | `AG-ORD` | `RCPT-1042` | `qty` | 40 | `receive_po` |
| 26 | `AG-AUD` | `INV-1017` | `note` | `filed` | `note` |
| 27 | `AG-AUD` | `INV-1042` | `note` | `filed` | `note` |
| 28 | `AG-PAY` | `INV-1042` | `status` | `paid` | `mark_paid` |

(Values and source docs are asserted row-by-row in `test/s05.test.js:18-38`; the note rows land as
`AN-17, AN-18, AN-24, AN-26, AN-27`, `test/s05.test.js:96-119`.)

**f2 — 19 writes, seq 10..28** (`src/agents.js:45-51` + tail): seq 10 `AG-BILL INV-1042.discount =
1620`, 11 `net = 14580`, 12 `tax = 2624`, 13 `payable = 17204`, 14 `AG-PAY PAY-1042.amount = 17204`,
then the same fourteen-write tail at 15..28. Alerts: `A-1 INV-DISCOUNT-BASE @10`,
`A-2 INV-NET-BASE @11` (`test/s04.test.js:136-150`).

**f3 — 17 writes, seq 10..26** (`src/agents.js:55-59` + tail): seq 10 `AG-BILL INV-1042.tax = 3240`,
11 `payable = 19440`, 12 `AG-PAY PAY-1042.amount = 19440`, then the tail at 13..26. One alert:
`A-1 INV-TAX-BASE @10` (`test/s05.test.js:175-190`); net stays 16200.

**Does f1 auto-quarantine?** No. `runScenario` only maps `write` over the script
(`src/agents.js:108-110`); it never touches `agents.status`. Quarantine is a separate operator call
(`quarantine_agent`, `src/tools.js:255-257`). `test/s05.test.js:124-139` shows `AG-BILL` still
`active`-capable after f1 (the payment and `mark_paid` succeed). Note also that `run_scenario` resets
first (`src/tools.js:172`), so a quarantine performed before a re-run is erased by the re-seed
(`src/seed.js:26-31`).

**Does f1 auto-repair?** No. Repair is the separate `rollback_agent` tool (`src/tools.js:178-233`);
the demo calls `repair` explicitly after `attribute` (`src/cli.js:77-80`). Nothing in
`src/agents.js` references `repair`.
