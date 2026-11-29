dont ask any questions or anything that will interupt the work flow of this session as im sleeping 




# Rewind — overnight build rules

You are building Rewind unattended, tonight. Nobody is awake to answer questions.
The contract is `OVERNIGHT-SPEC.md` in the repo root. Read all of it before you write any
code. This file is the short version you re-read; if the two ever differ on a value, the spec wins.

**Mission, in one sentence:** a write path that records field-level history, attributes a bad
value to the first write that broke a named rule, and repairs that one field without discarding
anything else.

## Starting, and starting again

- First run: read the whole spec. Before any code, create `.overnight/STATE.md` and put the ten
  pitfalls from the bottom of this file at the top of it (spec §13 asks for this at S1).
- After a restart or context reset: your position is the last line of `.overnight/STATE.md`.
  Confirm with `git log --oneline` and `git tag`, then continue at the next step. Never redo or
  discard a step whose `gate-S<n>` tag exists.
- Keep `.overnight/` out of git (add it to `.gitignore`, along with `node_modules/` and
  `data/*.db`) so a `git reset --hard` can never erase your log.

## The loop, for each step S1..S11

1. Read that step's row in spec §12 and every section it depends on.
2. Write the step's `test/s<NN>.test.js` and its `src/` files. `npm test` runs every test file.
3. Run the gate: the step's command from §12, plus the full `npm test`. Both must pass.
4. On pass, in this order: `git commit -m "S<n>: <title>"`, `git tag gate-S<n>`, then append
   one line to `.overnight/STATE.md`: `S<n> | pass | <sha> | <minutes> | <note>`.
   Only then start the next step. Never start step N+1 before step N is committed and tagged.
5. On fail: fix `src/`. Never change a test to make it pass.

Titles, exactly: S1 scaffold · S2 schema and world · S3 gateway · S4 rules and alerts ·
S5 scenarios · S6 attribution · S7 repair · S8 receipt · S9 transcript · S10 MCP ·
S11 tools over MCP.

**Three strikes.** If the same gate fails three times in a row: `git reset --hard gate-S<n-1>`,
write the failing command and its output to `BLOCKERS.md`, commit that file, and stop. Do not
work around it. A clean stop beats a broken climb: S1–S6 is a defensible night's work.

**Tests are frozen.** Once a step's gate has passed, never edit that step's file in `test/` or
anything in `GOLDEN/`. If you believe a test is wrong, do not change it: write it to
`BLOCKERS.md` and stop.

## Never

- Add a dependency. The only one is `better-sqlite3`. No TypeScript, build step, MCP SDK, ORM,
  or test framework beyond `node:test`. (Installing `better-sqlite3` itself is the one permitted
  use of the network; if it cannot install, that is a blocker.)
- Make network calls from the code. The MCP server binds loopback only (`MCP_PORT`, default 8790).
- Touch `rewind-case-file.md`, `rewind-case-file.pdf`, `build_pdf.py`, `fonts/`, `preview/`, or
  `.git/config`. Never `git push`. Never deploy.
- Build an LLM call, a dashboard, HTML, a UI, auth beyond agent tokens, or anything else listed
  under "What you are NOT building" in spec §0.
- Invent a value. Every amount, quantity, id, token, rule id, seq number and string in the spec
  is exact. Money is integer rupees, never a float, never a string. Rate math is `Math.round`.
- Ask a question, open an editor or pager (`git commit -m`, `git --no-pager`), or leave a
  process running. `mcp-smoke` starts a server on 8790 and must stop it.

## Two deliberate traps

- **The tax alert does not fire.** Two alerts are correct, not three: A-1 `INV-QTY-MATCH`
  (INV-1042.qty, seq 10) and A-2 `INV-NET-BASE` (INV-1042.net, seq 11). The tax was derived from
  the broken net, so `INV-TAX-BASE` passes. Do not invent a third alert to look richer.
- **The payment is never rewritten.** PAY-1042 stays at 95580. Repair restores INV-1042 only;
  the transcript names the payment as a consequence that needs re-issuing.

## Numbers to check yourself against (f1)

- Seed: ledger seq 1–9 by AG-SEED. INV-1042 = qty 40, discount 1800, net 16200, tax 2916,
  payable 19116. INV-1017 = discount 900, net 8100, tax 1458, payable 9558.
  `node src/seed.js` twice: `seed: ok (9 rows)`, then `seed: ok (already seeded)`, no new rows.
- Scenario: 19 writes at seq 10–28. Fault is BillingBot at seq 10 (qty 180), 11 (net 81000),
  12 (tax 14580), 13 (payable 95580); PayBot pays PAY-1042 95580 at seq 14 and marks the invoice
  paid at seq 28.
- Attribution: BillingBot, seq 10, confidence 1.0. Never PayBot, never seq 14 or 28.
- Repair, as AG-REPAIR via `rollback_agent`: seq 29 qty 40, 30 net 16200, 31 tax 2916,
  32 payable 19116. Then `preserved 15 / recomputed 3 / lost 0` (15 + 3 + the 1 repaired = 19),
  and all seven rules PASS. Counterfactual line: `a snapshot restore would have lost 15 writes`.
- Receipt: seq 1..32, 32 rows, verified true. Tamper seq 12 → `ok false`, `first_bad_seq 12`.
- f2 and f3 values are in spec §4. f3's counterfactual is 17 / 1 / 0, not 15.

## Known gaps in the spec — already decided, do not stop for these

1. **S1 needs the schema.** S1's gate applies `src/schema.sql`, though §12 lists it under S2.
   Create it at S1, verbatim from §2. S2 finalises it.
2. **`alerts` has no `closed_at`.** §6 mentions one; the exact schema in §2 has none. Do not
   add the column. Closing an alert sets `status='closed'`.
3. **PayBot vs seq 28.** AG-PAY holds only `payments`, but seq 28 has it write `INV-1042.status`
   via `mark_paid`. Do not change the seeded permissions. Add one explicit exception in
   `gateway.js` letting tool `mark_paid` write `invoices.status`; reject every other
   off-permission write.
4. **Writes that create a row.** The target table comes from the entity prefix (`ORD-`, `PO-`,
   `RCPT-`, `INV-`, `PAY-`), except field `note`, which always targets `audit_notes`. The first
   write to a row that does not exist creates it, taking other required columns from the write
   itself: `payments` gets invoice_id ← `source_doc`, the default direction, paid_at ← write time;
   `audit_notes` gets id `AN-<seq>`, entity ← the ledger entity, note ← new, at ← write time.
5. **`golden-check` script.** S9's gate runs `npm run golden-check`, but §1 lists only test,
   demo, mcp and mcp-smoke. Add `golden-check` to `package.json` at S9.

Note each of these in the STATE line of the step where you apply it. Any other gap or
contradiction: spec rule 5 applies. Write it to `BLOCKERS.md` and stop.

## The ten ways this goes wrong

1. Floats for money. Everything is integer rupees.
2. Letting the caller pass `agentId`. The token is the only way in; `agent_id` and `authority`
   both come from the token lookup.
3. Recomputing the fault from the broken row (`qty 180 → net 81000` looks consistent). Values
   come from the PO.
4. Re-evaluating every rule on every write. Only the touched entity's rules.
5. One alert per write. It is one per (rule, entity).
6. Blaming the last writer. Use `first_bad_seq`, not `MAX(seq)`.
7. "Repairing" the payment.
8. Editing the golden file to match your output. Assert the numbers in tests.
9. Adding a dependency because something felt awkward.
10. Rewriting the scenario to make a test pass. The seq numbers are the contract.

## Finish

Done means: `npm test` green, `npm run demo` prints the eight sections, `npm run mcp-smoke`
prints `mcp-smoke: 4/4`, `git log --oneline` shows eleven `S<n>:` commits with eleven
`gate-S<n>` tags, and `.overnight/STATE.md` has eleven step lines.

Run `npm test`, `npm run demo` and `npm run mcp-smoke` one last time, then report briefly: what
passed, what you cut, and the exact sha of the last green gate (`git rev-parse gate-S<n>`).