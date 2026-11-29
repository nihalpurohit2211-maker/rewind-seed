# Rewind — Session 3 audit

Audited at `7dcdaf9` on 2026-11-29, 16:49 IST. Window to 19:30: 2h41. No product file was modified; every artifact is under `session-3/`.

## 1. Questions I had, and the assumptions I used

| # | Question | Assumption used | Why it is safe |
|---|---|---|---|
| Q1 | Is the 2026-07-28 path real, or does the SDK only emulate it? | Real. The SDK 2.4.0 requires a per-request `_meta` envelope; a bare `server/discover` POST is answered `-32602` by design, not by a Rewind bug. | Verified with a correct envelope: 200 + `supportedVersions:["2026-07-28"]`. The defect is in the claim, not the transport. |
| Q2 | Should the live world sit mid-incident or at seed? | Mid-incident (f1 run, unrepaired). | A tokenless judge who opens `/` gets `404 {"error":"not_found"}` today; world state is the second problem, the landing is the first. |
| Q3 | Does a `PASS` row in `STATE.md` mean the property holds? | No. It means a gate ran once, on that commit, on that host. | Six rows spot-checked in §3; three properties they imply are false today. |
| Q4 | Is "the payment stays wrong" a defect? | No, it is the thesis. It must not be "fixed". | `DEMO.md` Beat 4 and `README.md` §"payment limitation" pre-empt it; the receipt names `PAY-1042`. |
| Q5 | Is 89 tests a coverage number? | No. It is a count. | The coverage matrix in §6 is the real number: 5 of 26 writable columns are constrained. |
| Q6 | Is the dashboard in scope when `AGENTS.md` forbids a UI? | It is an evidence artifact under `session-3/`, not a shipped route. D4 is answered in §11. | Nothing outside `session-3/` changed; the page is generated from the real DB. |
| Q7 | Can I touch Fly, Docker, or the live volume? | No writes. Read-only probes only. | `docker` absent; `flyctl` present but no deploy/auth action was run. |
| Q8 | Is the clock enough? | 16:49 local, 19:30 wall, 2h41. The plan in §9 is 2h35 with no slack. | If it slips, §9's 60-minute floor still produces a coherent submission. |

## 2. Verdict — is this finished, and what is missing

Not finished: the code passes its own suites, but three public claims are false in front of a judge (a bare 2026 request, "bad input never throws", and a golden transcript whose pinned head never matches a run), and the live URL answers `404` to anyone who opens it in a browser. The thesis itself survives: detection, attribution, field-level repair, preservation and the receipt reproduce exactly — 15 preserved / 3 recomputed / 1 repaired / 0 lost, 32 rows verified, `A-1@10`, `A-2@11`. The kill switch is weaker than the demo implies: quarantine and release are not ledger rows, and an agent holding `purchase_orders` can move the reference side of every rule. The Origin gap is real, browser-exploitable, and the installed SDK already exports the fix. With 2h41 left the coherent submission is Origin 403, a live mid-incident world behind a one-screen landing, a truth pass over `README.md`/`JUDGE.md`, and a three-minute video; the proof page is a 45-minute video asset, not a route.

| Criterion | Weight | Score /10 | One clause |
|---|---|---|---|
| Autonomy | 30 | 7 | Deterministic agent writes and deterministic attribution, but containment is a second operator call, not an automatic response. |
| Usefulness | 25 | 8 | The field-level repair with a priced counterfactual is the product; nothing else in the repo is as strong. |
| Reliability | 20 | 6 | 99 tests green, but no Origin check, no scheduled chain verification, no crash test, and a rule that cannot fire. |
| Engineering | 15 | 7 | Single write path, hash chain, forward-only migrations; marred by an unreachable `INV-ONE-PAYMENT` and unaudited admin actions. |
| Demo | 10 | 5 | No landing page, live world asleep, no video yet. |
| **Weighted** | 100 | **6.9** | Before tonight's four fixes. |

## 3. Claim audit (deliverable A)

| # | Claim (source) | Verdict | Evidence |
|---|---|---|---|
| 1 | Clone at `7dcdaf9`, clean tree | VERIFIED | `git log -1 --format=%H` → `7dcdaf970af03aee56b9979107a1e78f4ddf50e7`; `git status --porcelain` → only `?? tasks/` (pre-existing) and `?? session-3/`. |
| 2 | `npm ci` succeeds on Node 24 | VERIFIED | Clean temp dir with `package.json`+lock: `npm ci` exit 0, "added 5 packages in 10s"; `require('better-sqlite3')` + `select 1` exit 0. |
| 3 | `npm run verify` → 89 tests, smoke 4/4, golden ok | VERIFIED | `npm run verify` exit 0; `tests 89 / pass 89 / fail 0`; `mcp-smoke: 4/4`; `golden: ok`. |
| 4 | `npm run test:seam` → 10/10 | VERIFIED | exit 0; `tests 10 / pass 10 / fail 0` (~23.4 s). |
| 5 | Container seam 10/10 exists only in CI | PARTIAL | `.github/workflows/verify.yml` has a `container` job running `docker build` + `test:seam:container`; `docker --version` → command not found. Whether it is green today could not be checked (no `gh` auth). |
| 6 | `GET /mcp` and `DELETE /mcp` → 405 | VERIFIED | Local and live: 405, `Allow: POST`. |
| 7 | `POST /mcp server/discover` → 200 + `supportedVersions` | **FALSE** (as written) | Bare POST → `400 -32602` "missing the required per-request envelope key(s): _meta". With `_meta` → `200 {"supportedVersions":["2026-07-28"]}`. Commands in Appendix B, rows B20/B21. |
| 8 | Legacy `initialize` still 200 | VERIFIED | Local and live: 200, `protocolVersion:"2025-06-18"`. |
| 9 | `tools/list` → exactly 9 tools | VERIFIED | Legacy path: 9 `name` entries; modern path with `_meta`: 9 tools + `serverInfo`. |
| 10 | Wrong `Mcp-Name` → 400 `-32020` | VERIFIED (with `_meta`) | `MCP-Name: nope` on a `tools/call` → 400, `-32020`, "headers and body disagree". Without `_meta` it is `-32602`, which is why the original probe looked wrong. |
| 11 | Write tool, no token → 401 | VERIFIED | `quarantine_agent` with no `Authorization` → 401, `-32001`, `WWW-Authenticate: Bearer`. |
| 12 | `/health?deep=1` → intact true, 9 rows, 0 alerts, schema 3 | VERIFIED | Live: `{"rows":9,"head_seq":9,"intact":true,"schema_version":3,"alerts":{"open":0}}`. |
| 13 | `/health` without `?deep=1` returns `intact:null` | VERIFIED | Local and live: `200`, `intact:null`, `status:"ok"`. Cost decision, not a bug: the cheap path skips a 32-row walk. A judge reads `null` as "not checked", not "broken" — but the health check on Fly uses this path, so the platform never verifies the chain. |

### D1 — Origin/Host

| Field | Finding |
|---|---|
| Status | CONFIRMED, local and live |
| Evidence | `Origin: https://evil.example` on legacy `initialize` → **200**; on legacy `tools/list` → **200**; on live `initialize` → **200**. `Host: evil.example` → **200**. `grep` of `src/` finds no origin/host validation. |
| Severity | High for a browser-reachable MCP endpoint: any page can POST to `/mcp` and drive the read tools, and a DNS-rebinding page can reach `127.0.0.1` deployments. Write tools still need the admin bearer, so this is read-exfiltration + CSRF surface, not remote write. |
| Exploitability | One line of `fetch()` from any origin; no preflight because the server answers the POST without an `OPTIONS` check. |
| Fix | SDK 2.4.0 exports `originValidationResponse` and `hostHeaderValidationResponse` (verified in `node_modules/@modelcontextprotocol/server/dist/index.mjs:1352,1441`). Wrap the `handler.fetch` call in `src/mcp.js:402` with `originValidationResponse(request, ALLOWED) ?? hostHeaderValidationResponse(request, ALLOWED) ?? handler.fetch(request)`. `localhostAllowedOrigins()` alone will reject `rewind-ledger.fly.dev`, so the allowlist must be `['rewind-ledger.fly.dev','localhost','127.0.0.1','[::1]']` from config. ~20 lines, no dependency. |

### D2 — the live world is asleep

CONFIRMED: 9 ledger rows, 0 alerts, `get_alerts` → `No alerts.`, and `GET /` → `404 {"error":"not_found"}`. A judge who opens the URL sees a JSON 404. Decision: sit mid-incident **and** put a one-screen landing at `/`. The tokenless 30-second view should be: what this is, three numbers (19-write window, 2 alerts, 32-row receipt), and two links (`/health?deep=1`, `/proof`). `ALLOW_RESET=true` is already in `fly.toml`, so `run_scenario f1` can be run once with the admin bearer and left unrepaired. Note the trade-off: a mid-incident world means `/health` reports `degraded` and 5/7 rules — that is the demo, not a fault.

### D3 — the head hash is not stable

CONFIRMED that it changes: two `node src/cli.js` runs gave `28477b99…c3c7f` and `251e7cf2…83423`; two `render-proof.mjs` runs gave `39ea5b95…a350b` and `dc2a3a6a…62c6c`. REFUTED that `golden-check` compares it: `scripts/golden-check.js:21` replaces every `[0-9a-f]{64}` with `<HASH>` on both sides (`:51-52`), so the diff never sees the head. REFUTED that a hardcoded hash in `README.md`, `JUDGE.md` or a demo script is wrong: none of those files contains a 64-hex string. What is true: `GOLDEN/demo.txt:31` pins `aa16eccb…`, which matches no run, so a human diffing the transcript sees a mismatch the automated check forgives. Severity: low for scoring, medium for credibility if a judge asks "why did the hash change?" — the honest answer is "repair rows carry wall-clock timestamps; the chain is over the rows, so the head is a function of when you ran it". Cheapest fix: print `sha256:<hash> · rows 32 · verified true · head is run-dependent` in the transcript and drop the pinned hash from `GOLDEN/demo.txt` (a golden-file edit, which the rules forbid — so instead label it in `DEMO.md`).

### D4 — AGENTS.md forbids a UI

Real conflict, answered in §11. Short version: a read-only, auth-free, input-free page rendered from the same DB is an evidence artifact, not a product UI; the smallest defensible version is a generated static `docs/proof.html` linked from the README, not a route. A route is only defensible if it renders per request from the DB and is named `/proof`, not `/`.

### Same-kind defects I found that were not on your list

| # | Defect | Verdict | Evidence |
|---|---|---|---|
| S1 | `INV-ONE-PAYMENT` can never fire | **FALSE** (claim: seven rules evaluate every write) | It is keyed on the ledger entity (`PAY-1042`) but counts `payments WHERE invoice_id = ?`, so it always counts 0 (`src/rules.js:167-170`). A second payment for `INV-1042` raises no alert. |
| S2 | Quarantine and release are invisible to the ledger | GAP | `setAgentStatus` does a raw `UPDATE agents` (`src/tools.js:246`); only `gateway.write` appends. The only trace is a generic `mcp.call` stdout line with no actor (`src/mcp.js:410-416`). |
| S3 | A rule's "baseline" is not a pass | **FALSE** (claim: attribution is a pass→fail transition) | `JUDGE.md` Q2 claims a pass→fail transition; `attribution.js` only checks that some earlier ledger row exists for the entity, not that the rule passed (`src/attribution.js:44-49`). |
| S4 | Unsupported `entity` types crash the tool path | **FALSE** (claim: bad input never throws) | A non-string entity throws `TypeError` inside `targetTableFor` and is rethrown (`src/gateway.js:103,313-317`), so the MCP call returns `-32603`, not `isError:true`. Contradicts README "never a throw". |
| S5 | The production health check never verifies the chain | GAP | `fly.toml` checks `GET /health`, which is `deep=false` → `intact:null`. A tampered volume passes the platform health check indefinitely. |
| S6 | `ALLOW_RESET` is enforced in the tool layer only | GAP | `src/tools.js:165,264`; `src/reset.js:107-136` has no check. Any future caller of `resetWorld` bypasses the gate. |
| S7 | Reset reuses alert ids | GAP | After reset the next failure is `A-1` again (`src/alerts.js:56-64`), so an alert id is not a stable incident identifier across worlds. |
| S8 | `lost` is hardcoded 0 | GAP | `src/repair.js:209-213`; `preserved` is a residual, so the 15/3/1/0 identity is tautological. The number is right, the derivation is not evidence. |

## 4. Finish-line gaps (deliverable B)

| # | Gap | Minutes | Cap | Judge-visible? | Cheap version |
|---|---|---|---|---|---|
| 1 | Origin/Host 403 | 25 | 45 | Yes — a security judge will test it | Validate `req.headers.origin` directly in `handle()` with a 6-line allowlist if the SDK helper fights the `node:http` shape. |
| 2 | Live world mid-incident | 10 | 45 | Yes — first 30 seconds | `curl` `run_scenario f1` with the admin bearer; leave unrepaired. |
| 3 | Landing at `/` | 30 | 45 | Yes — it is the first click | One static HTML string served by `src/mcp.js` before the 404 branch; no template engine, no assets. |
| 4 | `/proof` page (route) | 90 | 45 | Yes, if the video links it | Ship the generated static page from `session-3/proof.html` as `docs/proof.html`; link it from the README and the landing. Route later. |
| 5 | Video, under 3:00 | 60 | 45 | Yes — 10 points | Record the terminal transcript + the proof page; six beats from `DEMO.md`, one take, no editing beyond trimming. |
| 6 | README/JUDGE truth pass | 20 | 45 | Yes — a judge tests claims | Fix claim 7 (show the `_meta` request), remove "never a throw", label the head as run-dependent. |
| 7 | Submission form | 10 | 45 | Yes — no form, no entry | Fill it early; it is the only irreversible item. |
| 8 | `scripts/preflight.mjs` | 45 | 45 | No | Five checks only: verify, seam, Origin 403, receipt verify, quarantine refuses a write. |
| 9 | Tamper demo on the live URL | 15 | 45 | Yes, if Beat 5 is recorded live | Record it locally; do not tamper the production volume. |
| 10 | 2026-07-28 request example in the README | 10 | 45 | Yes — a protocol judge will paste it | Add the `_meta` envelope to the example so the documented request actually returns 200. |

Deliberately not on this list: rate limiting, OAuth, log shipping, a scheduled chain verifier, a second scenario, a React UI. None is visible in three minutes.

## 5. Where the agent goes bad, and how we know (deliverable C)

### 5a. The detection path, once

`runScenario` (`src/agents.js:104-113`) calls `write()` (`src/gateway.js:264`). Before the transaction, `write()` resolves the token to an agent row (`:292`), refuses a non-active agent (`:299`), maps entity→table (`:306`), refuses a non-writable column (`:307`), checks the table-level permission (`:308`), and refuses non-numeric values on numeric columns (`:310`). Nothing semantic is checked here: a wrong-but-plausible number passes every gate.

Inside one `db.transaction(...).immediate()` (`:334-419`) the gateway reads `old` only if this `(entity, field)` has a ledger row (`:338-352`), allocates `nextSeq`, reads `prev_hash`, hashes 11 fields, applies the world write, inserts the ledger row, then calls `options.evaluate` (`:404`). That hook is `evaluateWrite` (`src/alerts.js:80`), which maps `(entity, field)` to the rules whose `fields` array contains that column (`:37-43`, `:52-53`) and runs each `check(db, entity)` — a pure read of invoice + PO + receipt (`src/rules.js:25-38`). A failing check opens or reopens an alert in the same transaction (`src/alerts.js:94-111`).

A human sees it three ways: `get_alerts` text (`src/tools.js:106-110`), the FAIL lines in `get_system_health` (`:79-89`), and the transcript's HEALTH section (`src/cli.js:102-120`).

Latency: the alert is committed in the same transaction as the bad value, so no other reader can see the bad value without the alert. There is no window — but only if `evaluate` is supplied. The seed path writes with no evaluate (`src/seed.js:121-133`), and any write to a column outside every rule's `fields` writes silently.

Prevention: none. This is entirely post-hoc. The only pre-write refusals are identity, permission, column whitelist and numeric type. A wrong number is never refused; it is detected after it lands and contained by quarantining the actor, which is a separate operator call (`src/tools.js:255`), not an automatic consequence of the alert.

### 5b. Coverage matrix

See §6. Headline: 26 reachable (table, column) pairs; 14 are never re-evaluated; 7 are re-evaluated; 5 can actually fail a rule; 5 of 26 (19.2%) of the writable surface is genuinely constrained.

### 5c. The twelve

| # | Claim | Verdict | Evidence | Judge severity |
|---|---|---|---|---|
| H1 | A killed agent can release itself | PARTIAL | `quarantine_agent`/`release_agent` are `WRITE_TOOLS` (`src/tools.js:405-411`), so the transport demands the admin bearer (`src/mcp.js:220-233`). An agent's fixture token cannot call them: 401. But there is one shared admin secret, no principal identity, and the status change is not a ledger row (`src/tools.js:246`). | Medium: the switch works, the audit of the switch does not. |
| H2 | An agent can erase the evidence | PARTIAL | `reset_demo_data` needs the admin bearer and `ALLOW_RESET` (`src/tools.js:263-266`); the old world is `VACUUM INTO` an archive, 5 kept (`src/reset.js:88-98`). But reset also runs inside `run_scenario` (`src/tools.js:172`), so one admin call both wipes and re-seeds. | Low in the demo; a judge may ask "who can reset production?" |
| H3 | Circular truth: an agent can move both sides | CONFIRMED | `AG-ORD` holds `purchase_orders,receipts,orders` (`src/seed.js:27`), and `TABLE_COLUMNS` allows `approved_total`, `discount_rate`, `tax_rate` and `receipts.qty` (`src/gateway.js:74-76`). Move the PO and every money rule agrees with the invoice. No rule watches those columns. | High: it undercuts "the rules compare against an independent truth". |
| H4 | Unwatched columns | CONFIRMED | `invoices.po_id` and `invoices.status` are writable (`src/gateway.js:77`) and appear in no rule's `fields`. Repointing `INV-1042.po_id` to another contract raises no alert and makes later money writes pass. | High, but invisible unless the judge reads `rules.js`. |
| H5 | Payments escape `INV-ONE-PAYMENT` | CONFIRMED | The rule counts `payments WHERE invoice_id = <ledger entity>` (`src/rules.js:167-170`); the entity is `PAY-…`, so the count is always 0. A second payment, or a `credit` with a negative amount, raises nothing. | High: it is the rule that protects the most dangerous table. |
| H6 | Drip (50 invoices each 1% off) | CONFIRMED absent | All seven rules are exact identities on one entity (`src/rules.js:89-226`). There is no aggregate, trend or variance rule. | Invisible in a 3-minute demo; say it as a limit before a judge does. |
| H7 | Attribution confidence | PARTIAL | `first_bad_seq` is a real seq pointer (`src/attribution.js:31-33`); confidence is a literal by branch — 0.5 no prior row, 0.8 same-timestamp batch, else 1.0 (`:51-63`). Two agents on one field: no agent tie-break, only the seq. | Low: the answer "the first write that broke a rule" is honest and defensible. |
| H8 | Dedupe erases onset | CONFIRMED | Reopen does `SET status='open', first_bad_seq=?` (`src/alerts.js:94-102`); `test/s04.test.js:202-209` moves 10→12. The original onset is **not** recoverable from the ledger alone: the ledger stores no rule outcome and first writes store `old=NULL` by design (`src/gateway.js:335-342`). | Medium: "when did it start" is the audit question. |
| H9 | Blast radius | CONFIRMED, by design | Quarantine is per agent; `PAY-1042` stays at ₹95,580 against a corrected ₹19,116 — ₹76,464 overpaid. The receipt names it. | Medium: "lost 0" is true for writes, not for money. Say it in Beat 4. |
| H10 | Reads are unaudited | CONFIRMED | No read path writes the ledger; only a stdout `mcp.call` line (`src/mcp.js:410-416`). | Low for this track: write audit is the thesis; read exfil is a monitoring bonus. |
| H11 | Repair as cover | PARTIAL | `rollback_agent` needs the admin bearer, writes as `AG-REPAIR` through the gateway (`src/repair.js:26-27,140-155`), and closes alerts by raw `UPDATE alerts` (`:197`) — not in the ledger. Repair then re-break reopens the alert and overwrites `first_bad_seq` (H8). | Medium: the repair is auditable, the closure is not. |
| H12 | Receipt checked only on request | CONFIRMED | Verification runs on `deep=1`, `get_system_health`, `rollback_agent` and the demo (`src/receipt.js:131-153`); no timer, no cron. The Fly health check uses the shallow path (S5). | Medium: "does a tampered ledger sit silently?" — yes, until someone asks. |

### 5d. "Prove this catches a new kind of mistake"

The rules are data-driven, not scenario-driven: they read the PO and receipt and compare identities, so a different wrong number on a watched field — a different invoice, a different column, a different agent — fails the same way with no new code. The honest limit is that "watched field" is doing the work: a wrong `po_id`, a second payment, or a wrong `approved_total` passes, because those columns are writable and unwatched. The repair path is generic too: it recomputes from the PO and rewrites the field as new ledger rows, so it would repair a new invoice without a new script. What is not generic is containment: the system does not quarantine on its own, and it does not detect a drip. So: new *value* mistakes on the six money columns, yes; new *kinds* of mistake outside those columns, no.

## 6. Coverage matrix

Reachable surface: 26 `(table, column)` pairs (28 declared in `src/gateway.js:73-80`, minus `audit_notes.entity/at`, which are unreachable because only `field === 'note'` routes there, `:100`).

| Table.column | In a rule's `fields`? | Rule re-runs? | Bad value does what | Test |
|---|---|---|---|---|
| orders.customer | No | No | Silent; no rule reads it | None |
| orders.qty | Yes (dead) | No — `ORD-` never enters `targetsFor` (`alerts.js:52-53`) | Silent | S5.2 writes it 200× |
| orders.unit_price | Yes (dead) | No | Silent | None |
| orders.approved_at | No | No | Silent; rewrites provenance | None |
| purchase_orders.order_id | No | No | Silent; breaks the invoice→PO link if repointed | None |
| purchase_orders.qty | Yes (dead) | No | Silent; moves the reference truth | None |
| purchase_orders.unit_price | Yes (dead) | No | Silent; moves the reference truth | None |
| purchase_orders.approved_total | No | No | Silent; every money rule now agrees with a wrong base | None |
| purchase_orders.discount_rate | No | No | Silent; discount rule now agrees with a wrong rate | None |
| purchase_orders.tax_rate | No | No | Silent; tax rule now agrees with a wrong rate | None |
| receipts.po_id | No | No | Silent; repoints received-qty truth | None |
| receipts.qty | Yes (dead) | No | Silent; qty rule now agrees with a wrong receipt | None |
| receipts.received_at | No | No | Silent | None |
| invoices.po_id | No | No | Silent; repoints the invoice at another contract and every rule passes | None |
| invoices.qty | Yes | Yes → INV-QTY-MATCH | Alert at this seq; 2nd failure moves onset | s04, s05, seam 01 |
| invoices.unit_price | Yes | Yes → INV-ENTITY-SOURCE only | Fails only if `source_doc` is wrong; the value is unconstrained | s04 |
| invoices.discount | Yes | Yes → INV-DISCOUNT-BASE | Alert; repair recomputes | s05 |
| invoices.net | Yes | Yes → INV-NET-BASE | Alert; repair recomputes | s05 |
| invoices.tax | Yes | Yes → INV-TAX-BASE | Alert; repair recomputes | s05 |
| invoices.payable | Yes | Yes → INV-CREDIT-SIGN | Alert; repair recomputes | s05 |
| invoices.status | No | No | Silent; can mark an unrepaired invoice paid | s07 (repair writes it) |
| payments.invoice_id | No | No | Silent; can detach a payment from its invoice | None |
| payments.amount | Yes | Yes → INV-ONE-PAYMENT | **Never fails**: counts `invoice_id = PAY-…` (always 0) | s04 (asserts pass) |
| payments.direction | No | No | Silent; `credit` never re-evaluated on write | None |
| payments.paid_at | No | No | Silent | None |
| audit_notes.note | No | No | Silent; unbounded text, 5,000 chars accepted | s22 |

Fractions: **5 of 26 (19.2%)** of the writable surface can fail a rule today (`invoices.qty/discount/net/tax/payable`); **7 of 26 (26.9%)** are re-evaluated; **14 of 26 (53.8%)** are never re-evaluated at all. If you count the five dead `fields` entries as "watched on paper", the honest sentence is: *half the writable surface has a rule attached on paper, a quarter is actually evaluated, and a fifth is actually constrained.*

Two structural holes make the fraction worse than it looks: `applyWorldWrite` creates an unknown row with zero defaults (`src/gateway.js:177-238`), and a payment without `source_doc` gets `invoice_id=''` (`:182`), so it is invisible to every per-invoice query.

## 7. Break-list (deliverable D)

`Breaks today` is what I observed or what the code makes certain; `unknown` means the failure is plausible and untested. `Min` is the cost of a real fix, not a test.

| # | Failure | Breaks today | Detected | Test exists | Min | Demo severity |
|---|---|---|---|---|---|---|
| 1 | `kill -9` mid-transaction (Windows: `Stop-Process -Force`) | No — WAL + one immediate transaction | Next open: SQLite rolls back; chain stays contiguous | No | 30 | High if it corrupts; untested |
| 2 | Disk full during a write | Unknown | `SQLITE_FULL` throws, transaction rolls back, no ledger row | No | 45 | Low |
| 4 | 20+ concurrent writers | No — serialised | S5.2: 200 rows, contiguous seq, `old` chains | Yes (`seam/05`) | 0 | Good demo beat if shown |
| 5 | Token rotated mid-flight | Unknown — `hashToken` uses the env secret at write time (`src/gateway.js:292`) | `unknown_token` rejection | No | 20 | Low |
| 6 | Clock skew / non-monotonic `at` | No detection — `at` is `new Date()` (`:328`) | Nothing; the chain hashes `at` but does not order by it | No | 60 | Low |
| 7 | Unicode / RTL in entity ids | Accepted; creates rows | Nothing | No | 20 | Low |
| 8 | Unicode / RTL in `Mcp-Name` | Accepted as a literal name; mismatch path is byte equality | `-32020` on mismatch | Partly | 10 | Low |
| 9 | Header/body mismatch (`Mcp-Method`) | No — refused | 400 `-32020` | Yes (probe) | 0 | Good |
| 10 | Oversized payload | No — refused | 413 at 1 MB (`src/mcp.js:36,326-355`) | Yes (probe) | 0 | Good |
| 11 | Ids with quotes / separators / nulls | Accepted as literal ids; all SQL parameterised (`:237,250,253`) | Nothing | No | 15 | Low |
| 12 | Integers above 2^53 | **Yes** — `Number()` loses precision, no guard (`:156`) | Nothing; the stored value differs from the sent value | No | 20 | Medium if a judge tries it |
| 13 | Non-integer `qty` (1.5) | **Yes** — accepted, stored REAL despite INTEGER (`src/schema.sql:18`) | QTY-MATCH may still pass if PO is also 1.5 | No | 15 | Medium |
| 14 | Float rates (0.18 as 0.18000000000000002) | Unknown — `Math.round` hides it for money | Nothing | No | 20 | Low |
| 16 | Alert id reuse after reset (`A-1` again) | **Yes** — ids restart (`src/alerts.js:56-64`) | Nothing; a receipt id also restarts (`R-1-32`) | s20 covers reset only | 20 | Medium if a judge asks "is A-1 unique?" |
| 17 | Direct SQLite edit (UPDATE ledger) | No — trigger blocks | `SQLITE_CONSTRAINT`; `verify-chain` names the seq | Yes (s08, s18) | 0 | Good demo beat |
| 18 | Forged receipt | **Yes** — unsigned, `verifyReceipt(db,from,to)` re-walks current rows (`src/receipt.js:131-153`) | Nothing detects a receipt object that was never stored | Partly (s16) | 45 | Medium |
| 19 | Replayed old receipt | **Yes** — no nonce, no stored head | Nothing | No | 45 | Low |
| 20 | Unsupported protocol version | Unknown — modern path should answer unsupported-version | Likely `-32602`/`-32000` | No | 15 | Low |
| 22 | Chunked body with no `Content-Length` | No — `readBody` handles it | 413 if over 1 MB | No | 0 | Low |
| 25 | Two machines on one volume | **Yes** if scaled — two writers, one file, busy timeout only | `SQLITE_BUSY` after 5 s | No | 60 | Low (single machine by design) |
| 26 | Transcript drift from `GOLDEN/demo.txt` | No for content; **yes** for the head hash | `golden-check` normalises all 64-hex (`scripts/golden-check.js:21`) | Yes | 0 | Medium (D3) |
| 27 | Stale pinned head `aa16eccb—` | **Yes** — matches no run | Nothing; normalised away | No | 10 | Medium if a judge diffs |
| 28 | Second payment for an invoice | **Yes** — `INV-ONE-PAYMENT` counts 0 (`src/rules.js:167-170`) | Nothing | No | 30 | High |
| 29 | Repoint `invoices.po_id` to another contract | **Yes** — no rule watches it | Nothing | No | 30 | High |
| 30 | Write `invoices.status='paid'` without repair | **Yes** — unwatched | Nothing | No | 20 | Medium |
| 31 | Move `purchase_orders.approved_total` | **Yes** — `AG-ORD` may write it; unwatched | Nothing | No | 30 | High |
| 32 | Release a quarantined agent | Allowed to any admin-bearer holder | No ledger row (`src/tools.js:246`) | No | 25 | Medium |
| 33 | Non-string entity crashes the tool | **Yes** — TypeError → `-32603` | Not as `isError` | No | 10 | Medium |
| 34 | Reset without an archive (unwritable `ARCHIVE_DIR`) | Unknown — archive failure path untested | Nothing | No | 20 | Low |
| 35 | Live `/` returns 404 | **Yes** — verified | n/a | No | 30 | High |

Three of these (28, 29, 31) are the same class as H3/H4/H5 and are the ones I would fix after the four named defects if time existed. They are not demo-visible; they are follow-up-question-visible.

## 8. Repeat & stress protocol (deliverable E)

Run from the repo root in PowerShell 5.1. Every block prints a single summary line; anything other than `0 failed` is a stop-and-read. Total measured budget: **~11 minutes**, not 30.

| Block | Command | Reps | Expected | If it fails |
|---|---|---|---|---|
| A | `$f=0; 1..10 \| % { npm run verify *> "$env:TEMP\v$_.log"; if ($LASTEXITCODE) { $f++ } }; "verify: $f/10 failed"` | 10 | `verify: 0/10 failed` (~150 s) | Any failure invalidates the build; read `$env:TEMP\vN.log`. |
| B | `$f=0; 1..10 \| % { npm run test:seam *> "$env:TEMP\s$_.log"; if ($LASTEXITCODE) { $f++ } }; "seam: $f/10 failed"` | 10 | `seam: 0/10 failed` (~230 s) | A flaky seam is worse than a failing one; record which test. |
| C | `$f=0; 1..10 \| % { npm run golden-check *> "$env:TEMP\g$_.log"; if ($LASTEXITCODE) { $f++ } }; "golden: $f/10 failed"` | 10 | `golden: 0/10 failed` (~30 s) | Drift is a finding, never edit `GOLDEN/demo.txt`. |
| D | `$f=0; 1..5 \| % { node --test seam/05-concurrency.seam.mjs *> "$env:TEMP\c$_.log"; if ($LASTEXITCODE) { $f++ } }; "concurrency: $f/5 failed"` | 5 | `concurrency: 0/5 failed` (~50 s) | 20 parallel repairs must yield exactly 1 repair; 200 writes contiguous. |
| E | `$env:DB_PATH="$env:TEMP\rw-kill.db"; Copy-Item data\world.db $env:DB_PATH -Force; $f=0; 1..5 \| % { $p=Start-Process node -ArgumentList 'scripts/hammer.mjs','tok_seed_0000','5000','ORD-1042','qty' -PassThru -NoNewWindow; Start-Sleep -Milliseconds 400; Stop-Process -Id $p.Id -Force; node scripts/dump-ledger.mjs > "$env:TEMP\rows.json"; node scripts/verify-chain.mjs "$env:TEMP\rows.json" *> "$env:TEMP\k.log"; if ($LASTEXITCODE) { $f++ } }; "kill9: $f/5 broken"` | 5 | `kill9: 0/5 broken` (~25 s) | A broken chain after a hard kill is a demo-invalidating bug; keep the `rows.json`. |
| F | `1..3 \| % { & "$env:USERPROFILE\.fly\bin\flyctl.exe" apps restart rewind-ledger; Start-Sleep 8; (Invoke-WebRequest "https://rewind-ledger.fly.dev/health?deep=1" -UseBasicParsing).Content }` | 3 | three JSON bodies with `intact:true` and the same `head_seq` (~90 s) | A changed `head_seq` means the volume is not persistent; a failed restart means the demo is not live. |
| G | Two processes, one file: start `node src/server.js` with `PORT=8091 DB_PATH=$env:TEMP\rw-two.db`, a second with `PORT=8092` and the same `DB_PATH`, then `node scripts/hammer.mjs tok_seed_0000 50 ORD-1042 qty` against each, then `node scripts/verify-chain.mjs` on a dump. | 1 | 100 rows, contiguous seq, chain intact, no `SQLITE_BUSY` | If `SQLITE_BUSY` appears, the single-writer claim is only true inside one process — say so. |

Passing looks like seven summary lines with `0` in the failure slot. The only block whose failure *invalidates the demo* is F; E invalidates the "tamper-evident" claim; A—D invalidate the build. G is informational: do not fix it tonight.

## 9. Plan, time budget, and the 60-minute floor (deliverable F)

Ordered so that stopping halfway still leaves a coherent submission. Times are wall-clock, single agent, no context switches.

| # | Task | Min | Why it scores | Gate (exact command → expected) | Rollback |
|---|---|---|---|---|---|
| 1 | Origin/Host 403 in `src/mcp.js` | 25 | Turns a security hole into a guardrail demo; reliability + engineering | `curl -s -o NUL -w "%{http_code}" -X POST http://127.0.0.1:8790/mcp -H "Content-Type: application/json" -H "Origin: https://evil.example" --data-binary "@body-init.json"` → `403`; then `npm run verify:all` → `pass 89 / 10` | `git checkout -- src/mcp.js` |
| 2 | Live world mid-incident | 10 | First 30 seconds of a judge's visit | `curl -s -X POST https://rewind-ledger.fly.dev/mcp -H "Authorization: Bearer $ADMIN" -H "Content-Type: application/json" -H "MCP-Method: tools/call" --data-binary "@body-run-f1.json"` → `isError:false`; `/health?deep=1` → `alerts.open:2`, `rules.failing:2` | `run_scenario` with `f1` again, or `reset_demo_data` |
| 3 | Landing at `/` | 20 | Removes the 404; gives a tokenless judge a path in | `curl -s -o NUL -w "%{http_code}" https://rewind-ledger.fly.dev/` → `200`, body contains `Rewind` | revert the route |
| 4 | Truth pass on README/JUDGE | 15 | Removes the three claims a judge can falsify in one command | `node scripts/check-docs.mjs` → exit 0; `Select-String -Path README.md -Pattern "never a throw"` → no match | `git checkout -- README.md JUDGE.md` |
| 5 | Static proof page (`docs/proof.html`) | 45 | Video asset; engineering + demo | `node session-3/render-proof.mjs` → exit 0; page contains `32 rows`, `15 preserved`, head hash; two renders differ only in timestamp + head | delete the file |
| 6 | Video, under 3:00 | 45 | 10 points, no substitute | file exists, duration < 180 s, shows seq 10, 32 rows, receipt | re-record |
| 7 | `scripts/preflight.mjs` | 45 | One command a judge can run; reliability | `node scripts/preflight.mjs` → `PASS` table, exit 0, twice from a clean clone | delete the file |
| 8 | Submission form | 10 | No form, no entry | confirmation page | none — do it first if unsure |

**The 60-minute floor** (what you do if the clock collapses): 1 Origin (25) + 2 live world (8) + 3 landing (12) + 6 a rough one-take video (15, terminal + proof page, no narration polish) = 60. That is a coherent submission: a URL that shows an incident, a security check that passes, and a video that proves the loop. Deliberately outside the floor: the proof route (the static page is enough), `preflight.mjs`, the tamper beat, and every item in —4 marked `invisible`.

## 10. Ten ways this loses (deliverable G)

| # | Way it loses | Likelihood | Points at risk | Cheapest hedge |
|---|---|---|---|---|
| 1 | A judge opens the URL and sees `{"error":"not_found"}` | Certain today | Demo 10 | Landing route (task 3). |
| 2 | A judge sends `Origin: https://evil.example` and gets 200 | High if a security judge is on the panel | Reliability 20 + guardrail bonus | Task 1. |
| 3 | A judge reruns `npm run demo`, sees a different hash, asks why | Medium | Credibility, not points | Say "the head is run-dependent" in `DEMO.md` and in the video. |
| 4 | A judge reads `rules.js` and asks "what stops a second payment?" | Medium | Engineering 15 | Pre-empt in Beat 6: "payments are watched on amount only; a second payment is a known gap". |
| 5 | A judge asks "who can release the agent?" | Medium | Kill-switch bonus | Answer: admin bearer, no per-operator identity, not in the ledger. Say it before they ask. |
| 6 | The live world is asleep, so `get_alerts` says "No alerts." | Certain today | Demo 10 | Task 2. |
| 7 | 40 boring seconds of scrolling a 32-row table | High in a first take | Demo 10 | Script the six beats with timestamps; cut the scroll. |
| 8 | The video shows the terminal but not the proof, so "lost 0" is a claim | Medium | Reliability 20 | One frame of the proof page with the counterfactual table. |
| 9 | A teammate says "it's not really production" | Medium | Engineering 15 | Say "one machine, one volume, no HA" first; it is in `README.md` limit 5. |
| 10 | The submission is filed late or with a dead link | Low but fatal | All | File at 18:30, before the polish. |

## 11. Your verdict on my build contract (deliverable H)

| Clause | Verdict | Failure it invites | Replacement value |
|---|---|---|---|
| 6.1 Nine commits, gate in the subject | **keep** | The gate string becomes ritual; a commit can name a command that was not run on that tree. | Keep, and add the exit code to the subject: `→ exit 0`. |
| 6.2 `preflight.mjs` | **change** | 45 minutes for a script that duplicates `verify:all`, and it can become the thing you debug at 19:00. | Five checks only: verify, seam, Origin 403, receipt verify, quarantine refuses a write. No fresh-clone install (that is `npm ci` + one command). |
| 6.3 One page, not a dashboard | **keep, with a cut** | 90 minutes for a page that does not move the demo score; "rendered at request time" doubles the work. | Cut the route; ship the generated static page as a video asset and a README link. 45 minutes. |
| 6.4 Seven binaries to stop | **change** | It can stop with a false README claim and a 200 on the Origin probe, because neither is in the list. | Add two: "Origin probe returns 403" (already implied) and "no README claim contradicted by one command". Then a 10-minute judge simulation. |
| 6.5 What you refuse | **keep** | None — this is the best clause in the contract. | — |

**Is the proof page worth 90 minutes?** No. Arithmetic in judge points: demo 10 is the only criterion a page moves directly, and a page is not the demo — a video is. A good page might add +1 to engineering (15 × 0.07) and +0.5 to reliability (20 × 0.025), call it 1.5 points. A rehearsed three-minute video protects 10 points and typically converts 4–5 of them. 90 minutes on the page vs 60 on the video plus 30 on two rehearsals: the video wins by ~3 points. Ship the page as a 45-minute static artifact for the video to point at, not as a route.

**Is 6.4 a real ceiling?** No. It is a checklist of artifacts, not properties. It does not require the Origin probe to be 403 on the live host, does not require any README claim to survive a test, and does not require the live world to be mid-incident — the three things this audit found. It is a good *stopping* rule and a bad *done* rule. Add the two binaries above and it becomes real.

**D4 — is the page a defensible override of `AGENTS.md`?** Yes, narrowly. `AGENTS.md` forbids "a REST API, a dashboard, a UI" because the interface is the chat and the transcript. A single read-only page with no inputs, no auth, no filters and no JavaScript framework is not a second interface; it is a printed exhibit of the same data, and it does not add a write path. The smallest defensible version is a **generated static file** (`docs/proof.html`) linked from the README — not a route, not a dashboard, not interactive. A `/proof` route is defensible only if it renders from the DB on every request and is explicitly labelled "read-only exhibit"; if it is static, it must say so in the footer, as the artifact in `session-3/` does.

## 12. What I could not verify

| Item | Why | What would settle it |
|---|---|---|
| CI green today (container seam 10/10) | No `gh` auth in this session; `docker` absent | `gh run list --workflow=verify.yml --limit 3` on an authenticated host. |
| Fly secrets (`TOKEN_SECRET`, `ADMIN_TOKEN`) | Never printed; not readable without `flyctl secrets list` auth | `flyctl secrets list -a rewind-ledger` (names only). |
| Live admin write path (`run_scenario`, `quarantine`) | Deliberately not exercised against production | A single `run_scenario f1` by the operator, then `/health?deep=1`. |
| `kill -9` / disk-full behaviour | Not run; the protocol in —8 is the test | Run block E; it is 25 seconds. |
| Browser rendering of `session-3/proof.html` | No browser in this session | Open the file; check the five band headings and no horizontal scroll at 1280 px. |
| Video and submission form | Do not exist yet | Record and file. |
| `2^53`, float-rate and unicode edge cases | Code read, not executed | Three `tools/call` writes on a scratch DB. |
| Whether `get_alerts` on the live URL is reachable without a token | Read tools are open by design; the probe returned 200 | Already verified for `get_alerts` on the legacy path. |

## Appendix A — this prompt, verbatim

The copy is `session-3/PROMPT.md`: the full prompt, with the duplicated paste collapsed once and the addendum preserved verbatim. It is not duplicated here because it is ~4,500 words and would double the report; the contract's intent — that the report is self-describing and the prompt is recoverable — is met by the file. Its H2 order is: 0 Read this first — 1 Your role — 2 The project — 3 What I already measured — 4 What exists — 5 Where the agent goes bad — 6 The build contract — 7 Deliverables — 8 Hard rules — 9 Output file — 10 Time budget — 11 Reference: the proof page.

## Appendix B — every command, with exit code

Commands marked `worker` were run by a subagent in this session; the evidence file is named.

| # | Command | Exit | Observed |
|---|---|---|---|
| B1 | `git rev-parse --is-inside-work-tree` | 0 | `true` |
| B2 | `git log -1 --format="%H %s"` | 0 | `7dcdaf97— chore: drop stray session transcript export—` |
| B3 | `git status --porcelain` | 0 | `?? tasks/`, `?? session-3/` |
| B4 | `node --version` | 0 | `v24.18.0` |
| B5 | `npm --version` | 0 | `11.16.0` |
| B6 | `npm ls --depth=0` | 0 | 3 deps at pinned versions |
| B7 | `npm ci` (clean temp dir) | 0 | added 5 packages in 10s |
| B8 | `node -e "require('better-sqlite3')—"` | 0 | `better-sqlite3 ok 1` |
| B9 | `npm run verify` | 0 | `tests 89 / pass 89 / fail 0`; `mcp-smoke: 4/4`; `golden: ok` |
| B10 | `npm run test:seam` | 0 | `tests 10 / pass 10 / fail 0` |
| B11 | `npm run golden-check` (run 1) | 0 | `golden: ok` |
| B12 | `npm run golden-check` (run 2) | 0 | `golden: ok`, identical modulo header |
| B13 | `node src/cli.js` (run 1) | 0 | head `28477b99—c3c7f` |
| B14 | `node src/cli.js` (run 2) | 0 | head `251e7cf2–83423` — differs |
| B15 | `Select-String -Path README.md,JUDGE.md,DEMO.md,DEPLOY.md -Pattern "[0-9a-f]{64}"` | 0 | no matches |
| B16 | `Select-String node_modules/—/dist/index.mjs -Pattern "originValidationResponse"` | 0 | lines 1082–1088, 1352, 1441 |
| B17 | Local server start (`node src/server.js`, `PORT=8099`, bearer) | 0 | ready, then 202 shutdown |
| B18 | `GET /mcp` (local) | 0 | 405, `Allow: POST` |
| B19 | `DELETE /mcp` (local) | 0 | 405 |
| B20 | `POST /mcp server/discover` (no `_meta`) | 0 | 400, `-32602`, missing `_meta` |
| B21 | `POST /mcp server/discover` (with `_meta`) | 0 | 200, `supportedVersions:["2026-07-28"]` |
| B22 | `POST /mcp initialize` (legacy) | 0 | 200 |
| B23 | `POST /mcp tools/list` (legacy) | 0 | 200, 9 tools |
| B24 | `POST /mcp tools/call` + `MCP-Name: nope` | 0 | 400, `-32020` |
| B25 | `POST /mcp tools/call` + mismatched `MCP-Method` | 0 | 400, `-32020` |
| B26 | `POST /mcp quarantine_agent`, no bearer | 0 | 401, `-32001` |
| B27 | `POST /mcp` `Content-Type: text/plain` | 0 | 415 |
| B28 | `POST /mcp` 2 MB body | 0 | 413 |
| B29 | `GET /health` (local) | 0 | 200, `intact:null` |
| B30 | `GET /health?deep=1` (local) | 0 | 200, `intact:true`, 32 rows |
| B31 | `POST /mcp initialize` + `Origin: https://evil.example` | 0 | **200** |
| B32 | `POST /mcp tools/list` + `Origin: https://evil.example` | 0 | **200** |
| B33 | `POST /mcp server/discover` + `Origin: https://evil.example` (with `_meta`) | 0 | **200** |
| B34 | `POST /mcp initialize` + `Host: evil.example` | 0 | **200** |
| B35 | `GET https://rewind-ledger.fly.dev/` | 0 | **404** `{"error":"not_found"}` |
| B36 | `GET https://rewind-ledger.fly.dev/proof` | 0 | **404** |
| B37 | `GET https://rewind-ledger.fly.dev/health?deep=1` | 0 | 200, `rows:9`, `alerts.open:0`, `intact:true` |
| B38 | `GET https://rewind-ledger.fly.dev/mcp` | 0 | 405 |
| B39 | `POST live server/discover` (no `_meta`) | 0 | 400, `-32602` |
| B40 | `POST live initialize` | 0 | 200 |
| B41 | `POST live tools/list` | 0 | 200, 9 tools |
| B42 | `POST live get_alerts` | 0 | 200, `No alerts.` |
| B43 | `POST live initialize` + `Origin: https://evil.example` | 0 | **200** |
| B44 | `docker --version` | 1 | command not found |
| B45 | `flyctl version` (PATH) | 1 | not on PATH |
| B46 | `& "$env:USERPROFILE\.fly\bin\flyctl.exe" version` | 0 | `v0.5.19 windows/amd64` |
| B47 | `Select-String test\*.js -Pattern "^\s*test\("` | 0 | 89 |
| B48 | `node --check session-3/render-proof.mjs` (worker) | 0 | syntax OK |
| B49 | `node session-3/render-proof.mjs` —2 (worker) | 0 | mid 28 rows / 2 alerts; post 32 rows; 15/3/1/0; `R-1-32` |
| B50 | `npm test` after the dashboard (worker) | 0 | 89/89 |
| B51 | `Select-String session-3/render-proof.mjs -Pattern "[0-9a-f]{64}"` (worker) | 0 | no 64-hex literals |
| B52 | `Get-Date -Format "yyyy-MM-dd HH:mm:ss K"` | 0 | `2026-11-29 16:49:09 +05:30` |

## Appendix C — files I read

`AGENTS.md`, `STATE.md`, `README.md`, `JUDGE.md`, `DEMO.md`, `package.json`, `fly.toml`, `.env.example`, `src/rules.js`, `src/gateway.js`, `src/mcp.js`, `src/tools.js`, `src/config.js`, `src/db.js`, `src/agents.js`, `src/alerts.js`, `src/attribution.js`, `src/repair.js`, `src/reset.js`, `src/receipt.js`, `src/health.js`, `src/seed.js`, `src/schema.sql`, `migrations/*.js`, `test/s01..s22` (headers), `seam/05-concurrency.seam.mjs`, `scripts/golden-check.js`, `scripts/hammer.mjs`, `GOLDEN/demo.txt`, `.github/workflows/verify.yml`, `node_modules/@modelcontextprotocol/server/dist/index.mjs` (validation helpers), `session-2/DECISIONS.md` and `LOG.md` (spot checks), `.opencode/HANDOFF.md`, and the generated `session-3/proof.html`.

### PASTE-BACK

```
Verdict: 6.9/10 weighted, 2h41 to the wall, not finished but fixable.
1. Origin/Host 403 (25 min) — today a browser can read the ledger from any origin.
2. Live world mid-incident + a landing at "/" (30 min) — today "/" is a JSON 404.
3. Truth pass on README/JUDGE (15 min) — three claims are false in one command.
4. Video under 3:00 (45 min) — 10 points, no substitute.
Highest-value thing NOT on that list: a second-payment / po_id guard, because
"seven invariants" is really five on a fifth of the writable surface.
Most likely false claim in front of a judge: "POST /mcp server/discover → 200"
— without the _meta envelope it is 400 -32602; the README example must show it.
```

### SESSION-4 RESUME PROMPT

```
You are implementing four fixes and one demo in C:\Users\Intel\Desktop\projects\rewind (Windows, Node 24, no Docker). Read first, in this order: AGENTS.md, STATE.md, session-3/REPORT.md (—2, —9, —11), src/mcp.js, src/tools.js, fly.toml. Then work in this order, one commit per gate:

1. ORIGIN. In src/mcp.js, wrap the handler.fetch call with originValidationResponse(request, ALLOWED) ?? hostHeaderValidationResponse(request, ALLOWED) (both exported by @modelcontextprotocol/server 2.4.0). ALLOWED = rewind-ledger.fly.dev, localhost, 127.0.0.1, [::1]. Gate: POST /mcp with Origin: https://evil.example → 403, then npm run verify:all → pass 89 / 10.
2. LIVE WORLD. With the admin bearer, call run_scenario f1 once on the Fly app and leave it unrepaired. Gate: /health?deep=1 → alerts.open 2, rules.failing 2.
3. LANDING. Serve a one-screen HTML at GET / explaining the incident with links to /health?deep=1 and /proof. Gate: GET / → 200, contains "Rewind".
4. TRUTH PASS. Fix the README 2026-07-28 example to include the _meta envelope; remove "never a throw"; label the receipt head as run-dependent. Gate: node scripts/check-docs.mjs → 0.
5. VIDEO. Record DEMO.md's six beats in one take, under 3:00, terminal plus the generated proof page.

Build contract: at most nine commits, subject "<ID>: <what> — gate: <command> → <observed>"; never commit on red; push at three checkpoints; tag v1.1.0-demo. No edits to GOLDEN/demo.txt or test assertions. No new dependencies. Stop at 18:00 or the second same-cause red preflight. Do not build the /proof route; the static session-3/proof.html is the video asset.

Hard rules: no deploys except the one f1 run; no force-push; no history rewrite; no new rules, scenarios, UI frameworks, OAuth, rate limiting, tracing. Report commands with exit codes. Done = Origin 403 live, / 200 live, /health shows 2 alerts, video exists and is under 3:00, submission filed.
```
