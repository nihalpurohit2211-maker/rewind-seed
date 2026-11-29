# PRD — Rewind, finish line

Generated from `session-3/REPORT.md` and verified against source at `b54e1d8`.
Executed by sessions 4–7. `GOAL.md` holds the standing objective; this file holds the tasks.

## 0. How to use this document

Each task is atomic: one deliverable, one gate, one commit. Work top to bottom inside a wave; waves
do not overlap. A task is done only when its gate command prints the expected output on the working
tree that will be committed. If a gate fails twice for the same reason, `git reset --hard HEAD`, mark
the task BLOCKED in `STATE.md`, skip its dependents, continue with the next independent task.

Commit subject, exactly:

```
<ID>: <what changed> — gate: <command> → <observed>
```

## 1. Verified starting state

| Fact | Value | Evidence |
|---|---|---|
| HEAD | `b54e1d8` | `git log --oneline -1` |
| In-process tests | 89 pass, 0 fail | `npm run verify` |
| Seam tests | 10 pass, 0 fail | `npm run test:seam` |
| Container seam | 10 pass, 0 fail in CI | GitHub Actions run `46261746626` |
| Live `/health?deep=1` | `rows:9`, `alerts.open:0`, `intact:true` | curl |
| Live `GET /` | `404 {"error":"not_found"}` | curl |
| Live Origin probe | `200` for `https://evil.example` | curl |
| Bare `server/discover` | `400 -32602` (needs `_meta`) | curl |
| Writable columns constrained | 5 of 26 (19.2%) | `session-3/REPORT.md` §6 |

## 2. What must not change

| Invariant | Checked by |
|---|---|
| `GOLDEN/demo.txt` bytes | `npm run golden-check` |
| Demo contract: `A-1@10`, `A-2@11`, 32 rows, `15/3/1/0`, window 19 | `npm run demo`, `test/s17` |
| Existing 89 test assertions | `npm test` |
| Seam S1–S5 behaviour | `npm run test:seam` |
| `f1` write list (19 writes, incl. `PO-1017.approved_total` at seq 16) | `test/s05.test.js:18-38` |
| No dependency added | `git diff package.json package-lock.json` empty |

If a task cannot pass without touching any row above, the task is wrong. Reduce its scope.

---

## 3. Wave 1 — demo-critical

### W1.1 — Origin and Host validation

| Field | Value |
|---|---|
| Goal | A request carrying a foreign `Origin` or `Host` is refused with 403 on both the legacy and the 2026 path, local and live. |
| Files | `src/mcp.js`, `src/config.js`, `test/s23-origin.test.js` (new) |
| Why | The only defect a judge can demonstrate against the project in one browser tab. Guardrail bonus. |
| Minutes | 30 |

Implementation notes (verified against the installed SDK):

- `@modelcontextprotocol/server@2.4.0` exports `originValidationResponse(req, allowedHostnames)` and
  `hostHeaderValidationResponse(req, allowedHostnames)` from `dist/index.mjs:1352,1441`. Both take a
  web `Request` and return a 403 `Response` or `undefined`.
- `src/mcp.js:143-160` `forwardHeaders()` strips `host` (it is in `HOP_HEADERS`). The `Request` built at
  `:403` therefore has no host, so `hostHeaderValidationResponse` would see `null` and pass. Build the
  `Request` with the real authority (`http://${req.headers.host ?? '127.0.0.1'}`) or validate
  `req.headers.host` directly before constructing it. Do not remove `host` from `HOP_HEADERS` — the SDK
  must not receive it.
- A missing `Origin` must pass (non-browser clients send none).
- Allowlist must include `rewind-ledger.fly.dev`, `localhost`, `127.0.0.1`, `[::1]`. The seam harness
  connects to `127.0.0.1:<port>`; omitting it breaks all 10 seam tests.
- Add `MCP_ALLOWED_ORIGINS` / `MCP_ALLOWED_HOSTS` to `loadConfig()` with those defaults; `fly.toml`
  needs no change because the default already contains the production host.

Acceptance:

| # | Criterion |
|---|---|
| 1 | `Origin: https://evil.example` on `initialize` → 403, body `{"jsonrpc":"2.0","error":{"code":-32000,...}}` |
| 2 | Same on `server/discover` with `_meta` → 403 |
| 3 | No `Origin` header → unchanged behaviour (200) |
| 4 | `Host: evil.example` → 403 |
| 5 | `Origin: https://rewind-ledger.fly.dev` → 200 |
| 6 | All 10 seam tests still pass |

Gate:

```
npm run verify:all   → tests 89 pass / 0 fail, smoke 4/4, golden ok, seam 10/10
curl -s -o NUL -w "%{http_code}" -X POST http://127.0.0.1:8790/mcp -H "Content-Type: application/json" -H "Origin: https://evil.example" --data-binary "@body-init.json"   → 403
```

Rollback: `git checkout -- src/mcp.js src/config.js && rm test/s23-origin.test.js`.

### W1.2 — Live world sits mid-incident

| Field | Value |
|---|---|
| Goal | The deployment shows an open, unrepaired f1 incident to a tokenless visitor. |
| Files | none (operator action) |
| Why | A judge's first 30 seconds currently show 9 rows and `No alerts.` |
| Minutes | 10 |

Steps: `curl` `run_scenario` with `{"id":"f1"}` and the admin bearer, then leave it alone. Do not
repair. `ALLOW_RESET=true` is already in `fly.toml`, so the reset inside `run_scenario` is permitted.
This wipes the 9-row seed world first — that is intended.

Acceptance:

| # | Criterion |
|---|---|
| 1 | `/health?deep=1` → `alerts.open: 2`, `rules.failing: 2`, `ledger.rows: 28`, `intact: true` |
| 2 | `get_alerts` (legacy path) → `A-1 INV-QTY-MATCH INV-1042.qty first_bad_seq=10`, `A-2 INV-NET-BASE INV-1042.net first_bad_seq=11` |
| 3 | `get_action_log {"entity":"INV-1042","field":"qty"}` → seq 6, 10 rows present |

Gate:

```
curl -s "https://rewind-ledger.fly.dev/health?deep=1"   → "alerts":{"open":2}, "rows":28
```

Rollback: `reset_demo_data` with the admin bearer, or re-run `f1`.

### W1.3 — Landing page at `/`

| Field | Value |
|---|---|
| Goal | `GET /` returns 200 with a one-screen explanation, three live numbers and two links. |
| Files | `src/landing.js` (new), `src/mcp.js`, `test/s24-landing.test.js` (new) |
| Why | The URL currently answers `{"error":"not_found"}`. This is the first click. |
| Minutes | 25 |

Content, all numbers read from the DB at request time: product name, one-sentence thesis, ledger row
count, open alert count, rules passing `x/7`, chain state, and links to `/health?deep=1`, `/proof`,
`/mcp`. Inline CSS, no assets, no framework, no JavaScript. Insert the route in `handle()` before the
`isMcp` branch at `src/mcp.js:296`, and before the 404 at `:298`.

Acceptance: `GET /` → 200; body contains `Rewind`, the current row count, and `/proof`; `GET /nope` still 404.

Gate:

```
curl -s -o NUL -w "%{http_code}" http://127.0.0.1:8790/   → 200
curl -s http://127.0.0.1:8790/ | Select-String "INV-1042|rows|/proof"   → at least one match each
```

Rollback: revert `src/mcp.js`, delete `src/landing.js`.

### W1.4 — `/proof` route and `docs/proof.html`

| Field | Value |
|---|---|
| Goal | One page, five bands, rendered from the DB on every request; the same renderer writes `docs/proof.html`. |
| Files | `src/proof.js` (new, extracted from `session-3/render-proof.mjs`), `src/mcp.js`, `scripts/build-proof.mjs` (new), `docs/proof.html` (generated), `test/s25-proof.test.js` (new) |
| Why | The video needs a frame that proves `lost 0` and the counterfactual; engineering score. |
| Minutes | 60 |

Bands, in order: (1) ledger spine with seq 10–28 bracketed and the failing seq in red; (2) world state —
invoices, payments, the amber broken row; (3) seven invariants with `INV-TAX-BASE` marked PASS and the
`18% × 81,000 = 14,580` sentence generated from `po.tax_rate`; (4) four recovery modes priced from the
repair return value; (5) receipt id, rows, verified, head hash, plus a "still wrong" list generated
from the DB.

Rules: every number derived at render time; no 64-hex literal in the source; the footer states
`rendered <ISO> from <db path>`; no external assets, no framework, no interactivity, no auth.

Acceptance: `/proof` → 200 with `32 rows`; `docs/proof.html` regenerates byte-identically except the
timestamp; `session-3/render-proof.mjs` either delegates to `src/proof.js` or is deleted.

Gate:

```
node scripts/build-proof.mjs            → exit 0, "wrote docs/proof.html"
node scripts/build-proof.mjs            → exit 0, second run identical apart from the timestamp
curl -s http://127.0.0.1:8790/proof | Select-String "15 preserved|R-1-32"   → matches
```

Rollback: delete `src/proof.js`, `scripts/build-proof.mjs`, `docs/proof.html`; revert `src/mcp.js`.

Note: this is a UI. Record the deviation in `STATE.md ## deviations` as **D-060**, quoting the
`AGENTS.md` line it overrides and why a read-only, input-free exhibit is not a second interface.

### W1.5 — Documentation truth pass

| Field | Value |
|---|---|
| Goal | No sentence in `README.md`, `JUDGE.md`, `DEMO.md` is contradicted by one command. |
| Files | `README.md`, `JUDGE.md`, `DEMO.md` |
| Why | Four of this session's findings were doc claims, not code defects. |
| Minutes | 20 |

| Claim | Fix |
|---|---|
| `POST /mcp server/discover → 200` | Show the request with the `_meta` envelope; note the bare form is `-32602` by SDK design |
| "Bad input … never a throw" | True only after W1.6; keep the sentence and let W1.6 make it true, or soften it here |
| `JUDGE.md` Q2 "pass→fail transition" | Reword to "the first write that breaks a rule", which is what `attribution.js` does |
| `GOLDEN/demo.txt` pins `aa16eccb…` | Do not edit the golden file. Add one line to `DEMO.md`: the head is run-dependent because repair rows carry wall-clock timestamps; the check normalises it |
| `README.md` "7 invariants" | Add the coverage sentence from `session-3/REPORT.md` §6: 5 of 26 writable columns are constrained |

Gate: `node scripts/check-docs.mjs` → exit 0; `Select-String -Path README.md -Pattern "_meta"` → ≥1 match.

Rollback: `git checkout -- README.md JUDGE.md DEMO.md`.

### W1.6 — Non-string entity returns `isError`, not a throw

| Field | Value |
|---|---|
| Goal | `gateway.write` refuses a non-string `entity` or `field` with a `bad_input` rejection; the MCP call returns `isError:true`. |
| Files | `src/gateway.js`, `test/s26-input.test.js` (new) |
| Why | Makes the README's strongest sentence true, and it is five lines. |
| Minutes | 10 |

Add `typeof entity !== 'string' || entity.length === 0` to the pre-transaction validation block at
`src/gateway.js:282-287`, alongside the existing falsy check. Same for `field`. Do not change any
other validation — `assertNumericValue` and the column whitelist stay as they are.

Gate: `npm run verify:all` → 89 pass, seam 10/10; a `tools/call` with `{"entity": 42}` → `isError:true`, no `-32603`.

Rollback: `git checkout -- src/gateway.js`.

### W1.7 — `scripts/preflight.mjs`

| Field | Value |
|---|---|
| Goal | One command, one PASS/FAIL table, non-zero exit on any FAIL. |
| Files | `scripts/preflight.mjs` (new), `package.json` (one script entry) |
| Why | A judge can run it; it is also the only thing that stops a bad push. |
| Minutes | 45 |

Checks, in order: (1) `npm test`; (2) `npm run test:seam`; (3) `golden-check`; (4) Origin probe → 403;
(5) `Host` probe → 403; (6) receipt verification over the full chain on a temp DB; (7) quarantine then
a refused write, on a temp DB; (8) one regression check per Wave-1 fix.

Constraints: uses `node:test`'s runner or plain `child_process`; no new dependency; writes only to
`os.tmpdir()`; never touches `data/world.db`.

Gate: `node scripts/preflight.mjs` → table with 8 PASS rows, exit 0, twice in a row.

Rollback: delete the file and the `package.json` entry.

---

## 4. Wave 2 — credibility

These are not demo-visible. They are the questions a judge asks after the video.

### W2.1 — `INV-ONE-PAYMENT` actually fires

| Field | Value |
|---|---|
| Goal | A second payment against the same invoice raises an alert. |
| Files | `src/rules.js`, `test/s27-one-payment.test.js` (new) |
| Why | Today the rule counts `payments WHERE invoice_id = <PAY-id>`, which is always 0. It has never fired. |
| Minutes | 30 |

Fix: resolve the payment row from the ledger entity, then count payments for that row's `invoice_id`.
If the entity is not a payment row, pass. The `detail` string must name the invoice and the count.
`f1` has exactly one payment, so the golden transcript is unchanged.

Gate: `npm run verify:all` → 89 pass, golden ok; new test asserts a second payment produces a FAIL with `n=2`.

Rollback: `git checkout -- src/rules.js`.

### W2.2 — Narrow the writable surface

| Field | Value |
|---|---|
| Goal | `invoices.po_id`, `purchase_orders.discount_rate`, `purchase_orders.tax_rate` are no longer writable through the gateway. |
| Files | `src/gateway.js`, `test/s28-writable.test.js` (new) |
| Why | Repointing `po_id` silently defeats every rule. Nothing writes `po_id` today — verified across `test/`, `seam/`, `scripts/`. |
| Minutes | 20 |

Verified safe: `po_id` appears in zero test, seam or script writes. `discount_rate` / `tax_rate` are
inserted directly by `seed.js:86`, not through the gateway, and `f1` writes neither. Do **not** remove
`approved_total` or `qty` from `purchase_orders` — `f1` writes `PO-1017.approved_total` at seq 16 and
`seed.js:59` writes `PO-1042.approved_total`; removing either breaks the golden transcript.

Gate: `npm run verify:all` → 89 pass, golden ok; new test asserts a `po_id` write is rejected with `bad_input`.

Rollback: `git checkout -- src/gateway.js`.

### W2.3 — `ALLOW_RESET` enforced in `reset.js`

| Field | Value |
|---|---|
| Goal | `resetWorld` itself refuses when reset is disabled, not only its two callers. |
| Files | `src/reset.js`, `test/s29-reset-gate.test.js` (new) |
| Why | The gate currently lives at `src/tools.js:165,264`. Any future caller bypasses it. |
| Minutes | 15 |

`resetWorld(db, { archiveDir, allow })` throws when `allow !== true`; both tool callers pass
`config.allowReset`. Tests that call `resetWorld` directly pass `allow: true`.

Gate: `npm run verify:all` → 89 pass, seam 10/10; new test asserts a throw when `allow` is false.

Rollback: `git checkout -- src/reset.js src/tools.js`.

### W2.4 — Fly health check verifies the chain

| Field | Value |
|---|---|
| Goal | The platform health check uses `deep=1`, so a tampered volume is not reported healthy. |
| Files | `fly.toml` |
| Why | `fly.toml` currently probes `/health`, which returns `intact:null` by design. |
| Minutes | 10 |

Change `path = "/health"` to `path = "/health?deep=1"`. Risk: a tampered production volume now fails
health and Fly restarts the machine. Accept it — that is the correct behaviour — but do not run the
tamper demo against production.

Gate: `flyctl deploy` succeeds and `flyctl checks list` shows one passing check.

Rollback: revert `fly.toml` and redeploy.

### W2.5 — Dashboard controls call existing tools only

| Field | Value |
|---|---|
| Goal | The proof page's control strip triggers `run_scenario f1`, `rollback_agent`, `quarantine_agent`, `reset_demo_data` — nothing new. |
| Files | `src/proof.js` (buttons are links to a documented curl, or POST to a token-gated form), `DEMO.md` |
| Why | The reference screenshots show fault injection and a supervised window; those must not become new backend features. |
| Minutes | 30 |

Hard constraint: no new tool, no new endpoint that mutates state, no new rule. If a control cannot be
built from the five existing write tools, cut the control and keep the static page. The page stays
read-only by default; a control is a link to a copy-pasteable `curl`, not a button that fires
unauthenticated.

Gate: `grep` the diff for new tool registrations → none; `npm run verify:all` green.

Rollback: revert the page.

---

## 5. Wave 3 — delivery

### W3.1 — Video

| Field | Value |
|---|---|
| Goal | Under 3:00, six beats, matches the transcript, shows the proof page once. |
| Files | none in repo except `DONE.md` recording the URL |
| Minutes | 60 |

Beats from `DEMO.md`, retimed against the live world: 0:00 the 404-free landing; 0:25 `/health?deep=1`
showing 2 alerts; 0:55 `get_alerts` naming BillingBot at seq 10; 1:25 `rollback_agent A-1` and the
`15/3/1/0` line; 2:05 the receipt and the ₹76,464 overpayment; 2:35 the proof page and the limits.

Gate: file exists; duration < 180 s; the receipt head in the video equals the head printed by the run
shown (not a pinned constant).

### W3.2 — README/JUDGE final alignment

| Field | Value |
|---|---|
| Goal | Every number in the docs matches the recorded video. |
| Files | `README.md`, `JUDGE.md`, `DEMO.md` |
| Minutes | 20 |

Gate: `node scripts/check-docs.mjs` → 0; every count in `README.md` matches a fresh `npm run demo`.

### W3.3 — Submission

| Field | Value |
|---|---|
| Goal | Entry filed with the live URL, repo URL and video URL. |
| Minutes | 10 |

Gate: confirmation captured in `DONE.md`. File this before any further polish.

### W3.4 — Tag and close

| Field | Value |
|---|---|
| Goal | `v1.1.0-demo` tagged, `DONE.md` written, `seedlocal` synced. |
| Minutes | 15 |

`DONE.md`: the seven-binary table with observed values, the commit range, the submission URL. Then
stop touching the repo. Sync `seedlocal` from the tagged tree, excluding `.secrets/`, `node_modules/`,
`data/`.

Gate: `git tag -l v1.1.0-demo` → one line; `DONE.md` exists with 7 filled rows.

---

## 6. Wave 4 — documented limits (no code)

Add to `README.md ## Limits`, one sentence each. These are not fixed; they are disclosed.

| Limit | Why it is not fixed |
|---|---|
| `f1` legitimately moves `PO-1017.approved_total` at seq 16, so a PO write can move the reference truth | Closing it changes the demo contract and the golden transcript |
| A drip (50 invoices each 1% off) is invisible | All seven rules are exact identities on one entity |
| Reads are not audited | Write audit is the thesis; read exfil is monitoring scope |
| Alert reopen moves `first_bad_seq` forward; the original onset is not recoverable from the ledger alone | The ledger stores no rule outcome |
| Quarantine and release are not ledger rows | Accepted; the actor is the admin bearer, recorded only in the `mcp.call` log line |
| The receipt is unsigned and verifiable only by recomputation | Anchoring `head_hash` outside the app is manual by design |

Gate: `node scripts/check-docs.mjs` → 0.

---

## 7. Session mapping

| Session | Tasks | Exit criterion |
|---|---|---|
| 4 | W1.1, W1.2, W1.3 | Origin 403 locally, live world mid-incident, `/` returns 200 |
| 5 | W1.4, W1.5, W1.6, W1.7 | `/proof` renders, docs pass, preflight green twice |
| 6 | W2.1–W2.5, W3.1 | Wave 2 green, video recorded |
| 7 | W3.2–W3.4, Wave 4 | Tagged, `DONE.md`, submission filed |

If only one session is available, do W1.1 → W1.2 → W1.3 → W3.1 → W3.3. That is the 60-minute floor:
a URL that shows an incident, a security check that passes, a video, and a filed entry.

## 8. Risk register

| Risk | Trigger | Response |
|---|---|---|
| Origin fix breaks seam tests | Host allowlist omits `127.0.0.1` | Add it; rerun `npm run test:seam` before committing |
| Golden drift from a Wave-2 rule change | `golden-check` fails | Revert; the task is wrong, not the golden file |
| Live f1 wipes something wanted | `run_scenario` resets first | Accept — it is demo data; `reset_demo_data` is the rollback |
| `/proof` becomes a dashboard | More than five bands or any filter | Cut to the five bands in W1.4 |
| Video exceeds 3:00 | Second take runs long | Cut Beat 5 (tamper); it is the only beat that needs a local terminal |
| Preflight flakes | Seam timing on Windows | Raise the harness deadline, never lower an assertion |
