# Rewind — agent notes

**Spec-first, greenfield.** There is no code yet: only `OVERNIGHT-SPEC.md` (the contract),
`agent.md` (the short overnight rules), `promt.txt` (the kickoff prompt), and the case-file PDF.
Do not assume `src/`, `test/`, `package.json`, or `GOLDEN/` exist — build them per the spec.

## Read order

1. `OVERNIGHT-SPEC.md` in full — it is the contract. Values in it are exact acceptance values.
2. `agent.md` — the condensed rules; if it ever disagrees with the spec on a value, **the spec wins**.
3. `rewind-case-file.pdf` — the *why*. Note: the spec references `rewind-case-file.md`, but only the
   PDF exists; do not go hunting for a missing `.md`.

## This is not a git repo yet

The S1..S11 protocol commits and tags per step, so `git init` first. Then per step, in order:
`npm test` passes → `git commit -m "S<n>: <title>"` → `git tag gate-S<n>` → append one line to
`.overnight/STATE.md` (`S<n> | pass | <sha> | <minutes> | <note>`). Never start S<n+1> before S<n> is
committed and tagged. Step titles are exact: `S1 scaffold · S2 schema and world · S3 gateway ·
S4 rules and alerts · S5 scenarios · S6 attribution · S7 repair · S8 receipt · S9 transcript ·
S10 MCP · S11 tools over MCP`.

**Three strikes:** same gate fails 3× → `git reset --hard gate-S<n-1>`, write the command + output to
`BLOCKERS.md`, commit that file, stop. Never `git push`, never deploy.

## Commands

- `npm test` — runs every `test/sNN.test.js`; uses `data/test.db`, deleted at the start of each file.
- `npm run demo` — deletes/rebuilds `data/world.db`, seeds, runs `f1`, prints the 8-section transcript.
- `npm run mcp-smoke` — spawns the server on `MCP_PORT` (default 8790), asserts 4 checks, must exit.
- `npm run golden-check` — S9 only; add this script to `package.json` at S9.
- `node src/seed.js` — must be idempotent (`seed: ok (9 rows)` then `seed: ok (already seeded)`).
- `node src/cli.js` — runs source directly; there is no build step.

## Hard constraints (easy to violate)

- **Only dependency is `better-sqlite3`.** No TypeScript, no build step, no MCP SDK, no ORM, no test
  framework beyond `node:test`. No network calls in code; MCP binds loopback only.
- **Money is integer rupees** — never float, never string. Rate math uses `Math.round`.
- **Never edit `test/` or `GOLDEN/` after that step's gate has passed.** If a test seems wrong, write
  it to `BLOCKERS.md` and stop — do not change the test. Never edit `GOLDEN/demo.txt` to match output.
- **Never invent a value.** Every amount, qty, id, token, rule id, seq number, and string is exact.
- The token is the only way in: `agent_id` and `authority` come from the token lookup, never the caller.

## Deliberate traps — do not "fix" these

- **Only two alerts fire** (A-1 `INV-QTY-MATCH` @ seq 10, A-2 `INV-NET-BASE` @ seq 11).
  `INV-TAX-BASE` correctly passes because tax was derived from the already-broken net. Do not invent a third.
- **The payment is never rewritten.** `PAY-1042` stays at 95580; the transcript names it as a
  consequence needing re-issue. Repair restores `INV-1042` only.
- Attribution blames **`first_bad_seq`** (seq 10, BillingBot, confidence 1.0), never `MAX(seq)`/PayBot.
- Only re-evaluate rules for the entity the write touched, and open **one alert per (rule, entity)**.

## Pre-decided spec gaps (already resolved — do not stop for these)

1. Create `src/schema.sql` at S1 (verbatim from spec §2) even though §12 lists it under S2.
2. `alerts` has **no** `closed_at` column despite §6 — closing sets `status='closed'`.
3. `mark_paid` needs one explicit exception in `gateway.js` letting AG-PAY write `invoices.status`;
   reject every other off-permission write.
4. Row-creating writes: target table from entity prefix (`ORD-`/`PO-`/`RCPT-`/`INV-`/`PAY-`), except
   field `note` → always `audit_notes`. See the `agent.md` gap list for required-column defaults.
5. Add the `golden-check` npm script at S9.

Record which gap you applied in that step's `.overnight/STATE.md` line. Any *other* gap/contradiction →
`BLOCKERS.md` and stop.

## Never touch

`rewind-case-file.pdf`, `build_pdf.py`, `fonts/`, `preview/`, `.git/config`. Keep `.overnight/`,
`node_modules/`, and `data/*.db` in `.gitignore`.

## Done means

`npm test` green · `npm run demo` prints 8 sections · `npm run mcp-smoke` prints `mcp-smoke: 4/4` ·
11 `S<n>:` commits + 11 `gate-S<n>` tags · `.overnight/STATE.md` has 11 step lines.
