# Rewind — Build Report & Handoff

> **Purpose of this file:** a self-contained status report you can paste into another LLM so it can
> propose the next commands. It records what exists, what is proven, what is frozen, what is still
> open, and where the landmines are. It is *not* the spec — `OVERNIGHT-SPEC.md` is the contract.

---

## 1. TL;DR

| Fact | Value |
|---|---|
| Project | **Rewind** — field-level write history, fault attribution to the first write that broke a rule, single-field repair without discarding other writes |
| Status | **Complete for tonight's scope.** All 11 spec steps (S1–S11) built, verified, merged, tagged |
| Repo | `C:\Users\Intel\Desktop\projects\rewind` (git repo, branch `main`) |
| Commits | 11 step commits `S1:` … `S11:` + 2 `chore:` commits |
| Tags | `gate-S1` … `gate-S11` (11) |
| Last green gate | **`gate-S11` = `41f473cc8d2e2cc12cbff86eb2595d3d83cb09ca`** (`S11: tools over MCP`) |
| HEAD | `4371893` (`chore: record final handoff state`) |
| Tests | **49 passing, 0 failing** (`node --test`) |
| Demo | `npm run demo` → 8 sections, matches spec §10 byte-for-byte |
| MCP | `npm run mcp-smoke` → `mcp-smoke: 4/4` |
| Golden | `npm run golden-check` → `golden: ok` |
| Dependency | **only** `better-sqlite3@^13.2.0` (ESM, no build step, no network) |

**One-line product claim:** the write path can prove *who* broke *what*, at *which write*, and repair
that one field while preserving the other 15 writes in the window.

---

## 2. What the system does

1. **Gateway** — every mutation goes through `write()` with an agent **token** (not a caller-supplied
   id). It appends an immutable, hash-chained `ledger` row (`seq`, agent, authority, tool, entity,
   field, old, new, at, source_doc, prev_hash, hash).
2. **Rules** — 7 invariants read the world (never caller values) and are evaluated only for the
   entity/field a write touched.
3. **Alerts** — one per `(rule_id, entity)`; opened on pass→fail, closed on fail→pass.
4. **Attribution** — alert → `first_bad_seq` → the ledger row → agent + confidence (1.0 / 0.8 / 0.5).
5. **Repair** — recompute the authoritative value from the PO/reference fields, restore the named
   field, replay `discount → net → tax → payable`, close alerts, record an incident, mint a receipt.
6. **Counterfactual** — report `preserved / recomputed / lost` for the scenario window.
7. **MCP** — a loopback-only, hand-rolled JSON-RPC endpoint exposing 9 tools over the same functions.

Contract and rationale live in `OVERNIGHT-SPEC.md` (acceptance values), `agent.md` (short rules),
and `rewind-case-file.pdf` (the *why*).

---

## 3. Repository map

| Path | Lines | Responsibility | Key exports |
|---|---:|---|---|
| `src/schema.sql` | 45 | 10 tables, **verbatim spec §2** (frozen) | — |
| `src/db.js` | 26 | `open(path)`; applies schema only when no user tables; WAL off | `open` |
| `src/seed.js` | 138 | 6 agents + 8 world rows (direct SQL) then 9 ledger events via gateway; idempotent | `seed(db)` |
| `src/gateway.js` | 319 | token identity, permissions, row create/update, ledger append, hash chain, rule hook | `write(db, input, opts)`, `computeRowHash(row)` |
| `src/rules.js` | 228 | the 7 invariants + world read model | `rules`, `hydrate(db)` |
| `src/alerts.js` | 127 | open/close one alert per (rule, entity) | `evaluateWrite(db, {seq, entity, field, agent_id})` |
| `src/agents.js` | 120 | scripted actors, scenarios f1/f2/f3 | `runScenario(db, id)`, `TOKENS`, `SCENARIOS` |
| `src/attribution.js` | 79 | alert → ledger row → agent + confidence + `why` | `attribute(db, alertId)` |
| `src/repair.js` | 255 | restore + replay + counterfactual + incident + receipt wiring | `repair(db, alertId)` |
| `src/receipt.js` | 125 | hash-chain walk, mint/verify | `mintReceipt`, `verifyReceipt` |
| `src/cli.js` | 153 | `npm run demo` → 8-section transcript | — |
| `src/tools.js` | 398 | 9 MCP tool defs + handlers (single source of names) | `tools`, `toolNames` |
| `src/mcp.js` | 287 | `POST /mcp`, `GET /health`, loopback JSON-RPC | — |
| `scripts/mcp-smoke.js` | 194 | spawns server, 4 assertions, kills it | — |
| `scripts/golden-check.js` | 79 | normalises 64-hex + ISO timestamps, diffs golden | — |
| `test/s01..s11.test.js` | 1–284 each | one file per step, **frozen once that gate passed** | — |
| `GOLDEN/demo.txt` | 33 | regression lock, generated once at S9 (frozen) | — |
| `README.md` | 60 | setup, commands, demo, §8 limitation, MCP tools | — |

**Module signatures (copy-paste accurate):**

```js
// gateway.js
write(db, { token, tool, entity, field, value, source_doc }, { evaluate? })
  // -> { seq, hash, agent_id, authority, tool, entity, field, old, new }
computeRowHash(row) // -> sha256 hex, spec §9 field order

// rules.js
rules  // [{ id, sentence, fields, field, check(db, entity) -> {pass, detail} }]
hydrate(db) // pure read of invoices ⋈ purchase_orders ⋈ receipts

// alerts.js
evaluateWrite(db, { seq, entity, field, agent_id })

// agents.js
runScenario(db, 'f1' | 'f2' | 'f3') // -> { id, writes }

// attribution.js
attribute(db, alertId) // -> { agent_id, agent_name, seq, tool, confidence, why }

// repair.js
repair(db, alertId) // -> { alert_id, repaired_field, repaired_seq, repaired,
                    //      preserved, recomputed, lost, snapshot_would_lose,
                    //      writes, incident_id, receipt_id }

// receipt.js
mintReceipt(db, { from_seq, to_seq }) // -> { receipt_id, hash, rows, summary }
verifyReceipt(db, from, to)           // -> { ok, rows, first_bad_seq? }
```

---

## 4. Data model (10 tables)

`agents`, `orders`, `purchase_orders`, `receipts`, `invoices`, `payments`, `audit_notes`,
`ledger`, `alerts`, `incidents`.

Load-bearing details:

- Money is **integer rupees** everywhere. `purchase_orders.discount_rate` / `tax_rate` are REAL
  **data** (0.10 / 0.18 from the seed); no rule contains a literal rate.
- `ledger.entity` is a **row id** (`INV-1042`), not a table. `ledger.field` is a **column** (`qty`).
  `old`/`new` are TEXT (`String()`-ified), `old` is `NULL` on the first write per (entity, field).
- `authority` = token string; `agent_id` = the agent the token resolved to. Both from the token row.
- `payments.invoice_id` has **no unique key** (deliberate).
- `alerts` has **no `closed_at` column** (deliberate); closing = `status='closed'`.
- `ledger.seq` is `INTEGER PRIMARY KEY AUTOINCREMENT` → SQLite also creates `sqlite_sequence`.
  A raw `type='table'` count is therefore **11**, not 10; the S1 test counts `name NOT LIKE 'sqlite_%'`.

---

## 5. Acceptance values (do not drift)

### Seed (ledger seq 1–9, actor `AG-SEED` / `tok_seed_0000`)

| seq | entity | field | new | source_doc |
|---:|---|---|---:|---|
| 1 | PO-1042 | qty | 40 | ORD-1042 |
| 2 | PO-1042 | unit_price | 450 | ORD-1042 |
| 3 | PO-1042 | approved_total | 18000 | ORD-1042 |
| 4 | INV-1042 | unit_price | 450 | PO-1042 |
| 5 | RCPT-1042 | qty | 40 | PO-1042 |
| 6 | INV-1042 | qty | 40 | PO-1042 |
| 7 | INV-1042 | discount | 1800 | PO-1042 |
| 8 | INV-1042 | net | 16200 | PO-1042 |
| 9 | INV-1042 | tax | 2916 | PO-1042 |

World: INV-1042 = qty 40, discount 1800, net 16200, tax 2916, **payable 19116**.
INV-1017 = discount 900, net 8100, tax 1458, payable 9558.
`node src/seed.js` twice → `seed: ok (9 rows)` then `seed: ok (already seeded)`.

### Scenario f1 (seq 10–28, 19 writes)

Fault by **BillingBot**: seq 10 qty **180**, 11 net **81000**, 12 tax **14580**, 13 payable **95580**.
PayBot pays **PAY-1042 = 95580** at seq 14, and marks INV-1042 `paid` at seq 28.
14 ordinary writes (15–28) are deliberately untouched by repair.

### Alerts on f1 — exactly two

| id | rule | entity | field | first_bad_seq |
|---|---|---|---|---:|
| A-1 | `INV-QTY-MATCH` | INV-1042 | qty | 10 |
| A-2 | `INV-NET-BASE` | INV-1042 | net | 11 |

`INV-TAX-BASE` **passes** (18% of 81,000 really is 14,580). Do **not** invent a third alert.

### Attribution

`BillingBot`, seq **10**, confidence **1.0**, `why` = `INV-1042.qty 40 → 180 broke INV-QTY-MATCH`.
Never PayBot / never seq 14 or 28.

### Repair (as `AG-REPAIR` / `tok_repair_9b17`, tool `rollback_agent`, source `PO-1042`)

| seq | field | old → new |
|---:|---|---|
| 29 | qty | 180 → 40 |
| 30 | net | 81000 → 16200 |
| 31 | tax | 14580 → 2916 |
| 32 | payable | 95580 → 19116 |

Counterfactual: **preserved 15 / recomputed 3 / lost 0**; repaired 1; `snapshot_would_lose 15`.
**PAY-1042 stays 95,580 — never rewritten.**

### Receipt

`verifyReceipt(1, 32)` → `{ ok: true, rows: 32 }`; tamper `seq 12` → `ok:false`,
`first_bad_seq:12`, mint throws exactly `receipt: chain broken at seq 12`.
Incident `INC-A-1.receipt = R-1-32`.

Transcript consequence line, verbatim:

```
PAY-1042 was issued for ₹95,580 against the broken payable. Not rewritten; re-issue it.
```

---

## 6. Decisions & resolved spec tensions (do NOT "fix" these)

These were deliberate resolutions. A future model that "corrects" them will break frozen tests.

1. **S1 needs the schema.** `src/schema.sql` was created at S1 although §12 lists it under S2.
2. **`alerts` has no `closed_at`** despite §6 prose. Closing sets `status='closed'`.
3. **`mark_paid` exception.** AG-PAY only holds `payments`, but seq 28 writes `invoices.status`.
   `gateway.js` has exactly one explicit exception (`tool==='mark_paid' && invoices.status && AG-PAY`);
   every other off-permission write is rejected.
4. **Row-creating writes.** Target table from the entity prefix (`ORD-/PO-/RCPT-/INV-/PAY-`), except
   field `note` → always `audit_notes`. Defaults: `payments.invoice_id ← source_doc`,
   `direction='debit'`, `paid_at = at`; `audit_notes.id = AN-<seq>`; new invoices `po_id ← source_doc`,
   numerics 0, `status='open'`.
5. **`golden-check` script** was added to `package.json` at S9.
6. **S1 table count** excludes `sqlite_%` because `AUTOINCREMENT` adds `sqlite_sequence`.
7. **S6 confidence 0.8** — `ledger.seq` is a unique PK, so "several fields written at that seq" is
   literally impossible. It is implemented as **same entity + same `at` timestamp** (documented in
   `src/attribution.js`). Scenario `at` values are deterministic so f1 seq 10 stays 1.0.
8. **Alert reopen, not duplicate.** Fail→close→fail reuses the same alert row (§6 "one per pair,
   never duplicated"); only a brand-new pair gets the next `A-n`.
9. **`GOLDEN/demo.txt`** was generated from clean `node src/cli.js` output (UTF-8, no npm banner),
   not `npm run demo > file`. It is a regression lock, never hand-edited.

---

## 7. Hard constraints (frozen)

- **Only dependency** `better-sqlite3`. No TypeScript, no build step, no MCP SDK, no ORM, no test
  framework beyond `node:test`, no network calls. MCP binds `127.0.0.1` only.
- **Never edit** `test/sNN.test.js` or `GOLDEN/demo.txt` after that step's gate passed, and never
  edit `src/schema.sql`. If a test looks wrong: write `BLOCKERS.md` and stop, do not change the test.
- **Never invent a value.** Every amount, qty, id, token, rule id, seq and string in the spec is exact.
- **Never** `git push`, never deploy, never touch `rewind-case-file.pdf`, `.git/config`.
- Money is integer rupees; rate math uses `Math.round`.

---

## 8. Verification evidence (reproducible)

```bash
npm test            # 49 tests, 49 pass, 0 fail  (s01=1 s02=8 s03=8 s04=9 s05=6 s06=3 s07=3 s08=5 s09=2 s10=2 s11=2)
npm run demo        # exit 0, 8 sections; "Recomputed 3. Preserved 15. Lost 0. Repaired 1."
npm run mcp-smoke   # mcp-smoke: 4/4
npm run golden-check# golden: ok
node src/seed.js    # seed: ok (9 rows) / seed: ok (already seeded)
git log --oneline   # 11 "S<n>:" commits + 2 chore commits
git tag --list 'gate-*'  # gate-S1 .. gate-S11
```

Every step was implemented in its own git worktree, reviewed read-only against the spec (including
independent hash recomputation over all 32 ledger rows and an adversarial repair check that values
come from the PO, not the broken row), then fast-forward merged and tagged.

---

## 9. Known low-severity notes (not blockers)

- `src/receipt.js` skips the `prev_hash` link check when the window's predecessor row is absent
  (only the `1..32` window is gated).
- An empty/inverted window (`from > to`) mints a "valid" 0-row receipt (hash = 64 zeros).
- `verifyReceipt` on failure returns `rows` = rows examined (12 for the seq-12 tamper), not window size.
- `repair()` is not wrapped in a single transaction around minting; a pre-tampered ledger could leave
  the incident with `receipt=''`.
- `README.md` says "Node 24 or newer" but `package.json` has no `engines` field.
- `test/s10` and `test/s11` use randomized high ports (disjoint ranges) to avoid collisions.
- **Operational gotcha on this machine:** `npm install` in the repo root tried a node-gyp source build
  and failed. A working install (better-sqlite3 13.2.0, prebuilt) exists in `node_modules`; tests pass.
  Reuse it (or reinstall from a cache) rather than running a fresh `npm install` blindly.

---

## 10. Open question (needs a decision)

**f3 counterfactual.** Spec §4 says f3's counterfactual is **17 / 1 / 0**, but f3 is 17 writes with
2 fault writes (tax@10, payable@11) plus 15 ordinary writes. With `repaired=1` and `recomputed=1`,
the window arithmetic gives **preserved 15**, not 17. This is **not gated** (only f1's 15/3/0 is
asserted) and `runScenario('f3')` is not covered by a counterfactual test.

Options for the next session:
1. Leave as-is (f3 runs, alert set is asserted; counterfactual untested) — *current state*.
2. Add an f3 counterfactual test asserting `15 / 1 / 0` (arithmetically consistent) and document the
   spec typo.
3. Add an f3 counterfactual test asserting the literal `17 / 1 / 0` — would require a different
   counterfactual definition and would contradict f1's gated math. **Not recommended.**

---

## 11. What is NOT built (tomorrow's work, per spec §15)

- Deploy (Fly.io, one warm machine, volume) and any public URL.
- A real `@modelcontextprotocol/server` transport (current `src/mcp.js` is a hand-rolled stand-in that
  replaces one file and leaves every tool untouched).
- The Claude/ChatGPT connector; re-checking the nine tool names against the pack (C26).
- README "judge script", the three-minute video, and any dashboard/UI (explicitly out of scope).

---

## 12. How to continue safely

1. Read `OVERNIGHT-SPEC.md` in full, then `AGENTS.md`, then `.opencode/HANDOFF.md`.
2. Resume from the last line of `.overnight/STATE.md`; confirm with `git log --oneline` and `git tag`.
3. One task at a time, in a fresh worktree:
   `git worktree add .opencode/worktrees/<task> -b task/<task>`
   (this machine: junction `node_modules` in rather than reinstalling).
4. Verify the branch (diff vs `main`, full `npm test`, gate command) before merging.
5. Merge only on a pass; commit subject exactly `S<n>: <title>` (or `chore: …`), tag `gate-S<n>`,
   append one `.overnight/STATE.md` line, remove the worktree and branch.
6. Same gate fails 3× → `git reset --hard gate-S<n-1>`, record command + output in `BLOCKERS.md`,
   commit it, stop.

---

## 13. Paste-ready brief for another LLM

> You are continuing **Rewind**, a Node 24 ESM + `better-sqlite3` project at
> `C:\Users\Intel\Desktop\projects\rewind`. The contract is `OVERNIGHT-SPEC.md`; read it in full,
> then `AGENTS.md` and `README.md`.
>
> Status: all 11 spec steps are done, merged on `main`, and tagged `gate-S1`..`gate-S11`
> (last green gate `41f473c`). `npm test` = 49 pass, `npm run demo` prints the 8 sections,
> `npm run mcp-smoke` = `4/4`, `npm run golden-check` = `golden: ok`.
> Hard constraints: only dependency `better-sqlite3`; no network; integer-rupee money;
> never edit `test/sNN.test.js`, `GOLDEN/demo.txt`, or `src/schema.sql`; never `git push`.
> Do not "fix" the deliberate traps: only two alerts fire on f1 (`INV-TAX-BASE` passes), and
> `PAY-1042` is never rewritten (stays 95,580). Attribution must blame `first_bad_seq` (seq 10,
> BillingBot, 1.0), never the last writer.
>
> Open item: f3's spec counterfactual (17/1/0) is arithmetically inconsistent with its 17-write
> window; it is not gated. Decide whether to leave it, test 15/1/0, or escalate.
>
> Next, propose a short ordered plan of concrete commands/tasks for the remaining work in spec §15
> (deploy, real MCP SDK transport, connector, judge script, video). For each: the exact files,
> the verification command, and the risk. Do not modify frozen files.
