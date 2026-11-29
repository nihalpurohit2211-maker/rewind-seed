# PRD — Rewind, final execution

Built from `GOAL.md` and `session-3/REPORT.md`, verified against source at `1075687` on 2026-11-29.
`GOAL.md` holds the objective; this file holds the tasks. §1 facts were produced by the command
beside them; anything not run says **not verified**.

## 0. How to use this document

One task = one deliverable = one gate = one commit. Done means the gate prints the expected string
on the tree being committed. Two same-cause failures: `git reset --hard HEAD`, run the rollback, mark
BLOCKED in `STATE.md`, skip dependents. A BLOCKED CORE task stops the session.

Commit subject, exactly:

```
<ID>: <what changed> — gate: <command> → <observed>
```

Deploy once after W1.1, W1.3, W1.4 and W1.6 are green
(`flyctl deploy --app rewind-ledger --ha=false --remote-only`), then run W1.2 and the live probes.

**Full-run order (one sitting, deps respected):** W1.1 → W1.3 → W1.6 → W1.4 → *deploy* → W1.2 →
W1.5 → W1.7 → W2.1 → W2.2 → W2.3 → W2.4 → *deploy* → W2.5 → W3.1 → W3.2 → Wave 4 → W3.3 → W3.4.
Never edit `GOLDEN/demo.txt` or existing assertions; add no dependencies. Stop when all seven
binaries hold.

## 1. Verified starting state

| Fact | Value | Command |
|---|---|---|
| HEAD / tree | `1075687`, clean | `git log --oneline -1`; `git status --short` |
| Full suite | 89 declarations; **not verified** here; last green 89/89 at `7dcdaf9` | `npm run verify` |
| One-payment test | 9 pass / 0 fail | `node --test test\s04.test.js` |
| SDK guards | host:1352, origin:1441 | grep `dist/index.mjs` |
| `host` stripped | `src/mcp.js:43` | read `src/mcp.js:42-50` |
| Request without host | `headers.get('host') === null` | `node -e` one-liner |
| Live `/health?deep=1` | `rows:9`, `alerts.open:0`, `intact:true` | `curl.exe -s` |
| Live `/` / Origin evil | `404` / `200` | `curl.exe` |
| Modern, no `_meta` | `400 -32602` | POST + `MCP-Protocol-Version: 2026-07-28` |
| Bare `server/discover` | `200 -32601` | POST, no version header |
| `docs/proof.html` | absent | `Test-Path docs\proof.html` |
| Docker ships `docs/` | no | `Dockerfile`; `.dockerignore` |
| `npm run preflight` | absent | `package.json` |
| Fly check | `path = "/health"` | `fly.toml:30` |
| `resetWorld` | `{ archiveDir } = {}`, no `allow` | `src/reset.js:107` |

## 2. What must not change

| Invariant | Check |
|---|---|
| `GOLDEN/demo.txt` bytes | `npm run golden-check` → `golden: ok`; `git diff --stat GOLDEN` empty |
| `A-1@10`, `A-2@11`, 32 rows, `15/3/1/0`, 19 writes | `node --test test\s04.test.js test\s05.test.js` → `fail 0` |
| 89 existing assertions | `npm test` → `ℹ fail 0`; `git diff --stat test/s01* … test/s22*` empty |
| f1 list incl. `PO-1017.approved_total` seq 16 | `node --test test\s05.test.js`; file unchanged |
| Seam S1–S5 | `npm run test:seam` → `ℹ pass 10` |
| No dependency | `git diff package.json` shows scripts only |

`s20-reset.test.js:58` is the one permitted test edit: W2.3 adds `allow: true`; no assertion changes.

## 3. Wave 1 — demo-critical

### W1.1 — Origin and Host return 403

**Files:** `src/mcp.js`, `src/config.js`, `test/s23-origin.test.js` (new). **Why:** the only defect a
judge demonstrates in one browser tab. **Min/deps:** 30 / none.

Call `originValidationResponse`/`hostHeaderValidationResponse` on a `Request` built with the real authority; a missing host is 403, not a pass. Allowlist:
`['rewind-ledger.fly.dev','localhost','127.0.0.1','[::1]']`; keep `host` in `HOP_HEADERS`.

1. Evil Origin → 403; evil Host → 403.
2. No Origin → 200; production Origin → 200.
3. Seam 10/10 still green.

Gate:

```
node --test test\s23-origin.test.js        → ℹ pass 4 / ℹ fail 0
npm run verify:all                         → ℹ fail 0, mcp-smoke: 4/4, golden: ok, seam 10/10
curl.exe -s -o NUL -w "%{http_code}" -X POST https://rewind-ledger.fly.dev/mcp -H "Content-Type: application/json" -H "Origin: https://evil.example" --data-binary '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"p","version":"0"}}}'   → 403
```

Rollback: `git checkout -- src/mcp.js src/config.js; Remove-Item test\s23-origin.test.js`.

### W1.2 — Live world sits mid-incident

**Files:** none (operator). **Why:** a judge's first 30 seconds currently show 9 rows and
`No alerts.` **Min/deps:** 10 / W1.1 deploy.

Read the bearer from `.secrets\admin_token`; never print it. Do not repair.

1. `run_scenario {"id":"f1"}` → `isError:false`, `writes:19`.
2. `/health?deep=1` → `alerts.open:2`, `rules.failing:2`, `rows:28`, `intact:true`.
3. `get_alerts` → `A-1 … first_bad_seq=10`, `A-2 … first_bad_seq=11`.

Gate:

```
$admin = (Get-Content .secrets\admin_token -Raw).Trim()
curl.exe -s -X POST https://rewind-ledger.fly.dev/mcp -H "Authorization: Bearer $admin" -H "Content-Type: application/json" --data-binary '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"run_scenario","arguments":{"id":"f1"}}}'   → "isError":false
curl.exe -s "https://rewind-ledger.fly.dev/health?deep=1"   → "alerts":{"open":2} and "rows":28
```

Rollback: re-run `run_scenario f1`, or `reset_demo_data` with the bearer.

### W1.3 — Landing page at `/`

**Files:** `src/landing.js` (new), `src/mcp.js`, `test/s24-landing.test.js` (new). **Why:** the URL
currently answers `{"error":"not_found"}`; this is the first click. **Min/deps:** 25 / none.

Render from `systemHealth(db, config, { deep: true })`: name, thesis, rows, open alerts, rules
`x/7`, chain state, links to `/health?deep=1`, `/proof`, `/mcp`. Inline CSS, no assets, no
JavaScript. Insert before `isMcp` at `src/mcp.js:296`.

1. `GET /` → 200, body has `Rewind`, the row count, `/proof`.
2. `GET /nope` → 404; no `<script`, `<form`, `<button`.

Gate:

```
node --test test\s24-landing.test.js       → ℹ pass 3 / ℹ fail 0
curl.exe -s -o NUL -w "%{http_code}" https://rewind-ledger.fly.dev/   → 200
curl.exe -s https://rewind-ledger.fly.dev/ | Select-String -Pattern "Rewind","/proof","/health"   → 3 matches
```

Rollback: delete `src/landing.js`, the test; `git checkout -- src/mcp.js`.

### W1.4 — `/proof` route and `docs/proof.html`

**Files:** `src/proof.js` (new), `src/mcp.js`, `scripts/build-proof.mjs` (new), `docs/proof.html`
(generated), `test/s25-proof.test.js` (new). **Why:** the video needs a frame that proves `lost 0`
and the counterfactual. **Min/deps:** 45 / W1.3.

Bands: spine with seq 10–28 bracketed; world with the broken row amber; seven rules from
`evaluateRules(db)`; four recovery modes from the latest receipt, or “not yet repaired”; receipt id,
rows, verified, head, plus the open-alert “still wrong” list. Render at request time; the build
script uses a temp f1+repair DB; no 64-hex literal, no `<script>`.

1. Live `/proof` → 200; while unrepaired it shows `28 rows` and “incident open”.
2. `docs/proof.html` shows `32 rows`, `15 preserved`, `R-1-32`.
3. Two builds differ only in the timestamp line.

Gate:

```
node scripts/build-proof.mjs               → wrote docs/proof.html
Select-String docs\proof.html -Pattern "32 rows","15 preserved","R-1-32"   → 3 matches
node --test test\s25-proof.test.js         → ℹ pass 3 / ℹ fail 0
curl.exe -s -o NUL -w "%{http_code}" https://rewind-ledger.fly.dev/proof   → 200
```

Rollback: delete `src/proof.js`, the script, the page, the test; revert `src/mcp.js`.

Deviation **D-060**: `AGENTS.md` forbids a UI. A read-only, input-free exhibit is not a second
interface; record the override in `STATE.md ## deviations`. See judgement (b).

### W1.5 — Documentation truth pass

**Files:** `README.md`, `JUDGE.md`, `DEMO.md`. **Why:** four audit findings were doc claims, not code
defects. **Min/deps:** 20 / W1.4, W1.6.

| Claim | Fix |
|---|---|
| `README:35` “never a throw” | “Bad input returns `isError:true` plus a sentence; a stack trace is a bug.” |
| `JUDGE:7,11` “pass→fail transition” | “the first write that breaks a rule”; `attribution.js:44-49` only proves a prior row exists |
| `GOLDEN:31` pinned head | Do not edit it. Add to `DEMO.md`: the head is run-dependent; `golden-check` normalises 64-hex |
| `README:73` live health | Add `rows` and `alerts.open` |
| `DEMO:3` “no UI” | Add “`/proof` is a read-only exhibit with no inputs and no write path.” |

1. `node scripts/check-docs.mjs` → `docs: ok`.
2. No `never a throw` or `pass→fail` string remains.
3. Every changed sentence is true against current source.

Gate:

```
node scripts/check-docs.mjs                → docs: ok
Select-String README.md,JUDGE.md -Pattern "never a throw|pass.fail transition"   → no match
```

Rollback: `git checkout -- README.md JUDGE.md DEMO.md`.

### W1.6 — Non-string entity returns `isError`

**Files:** `src/gateway.js`, `test/s26-input.test.js` (new). **Why:** makes the README sentence true
and closes a one-line crash. **Min/deps:** 10 / none.

At `src/gateway.js:282-287` add `typeof entity !== 'string' || entity.length === 0` and the same for
`field`. Do not change `assertNumericValue` or the column whitelist.

1. `{"entity":42}` → `isError:true`, no `-32603`.
2. `{"field":{}}` → `isError:true`.

Gate:

```
node --test test\s26-input.test.js         → ℹ pass 2 / ℹ fail 0
npm test                                   → ℹ fail 0
```

Rollback: `git checkout -- src/gateway.js`.

### W1.7 — `scripts/preflight.mjs`

**Files:** `scripts/preflight.mjs` (new), `package.json` (one script). **Why:** a judge can run it;
it is the only thing that stops a bad push. **Min/deps:** 45 / W1.1, W1.3, W1.4, W1.6.

Eight checks: `npm test`; `test:seam`; `golden-check`; Origin 403; Host 403; receipt verification on
a 32-row temp DB; quarantine then a refused write; `/` 200, `/proof` 200, non-string `isError`. Use
No dependency; write only to `os.tmpdir()`; never touch `data/world.db`.

1. `node scripts/preflight.mjs` → `PASS 8`, exit 0.
2. Second run identical.

Gate:

```
node scripts/preflight.mjs                 → PASS 8, exit 0
node scripts/preflight.mjs                 → PASS 8, exit 0
```

Rollback: delete the file and the script entry.

## 4. Wave 2 — credibility

### W2.1 — Make `INV-ONE-PAYMENT` caller-independent

**Files:** `src/rules.js`, `test/s27-one-payment-rule.test.js` (new). **Why:** the audit claim is
stale (C1); the residual defect is `check(db,'PAY-…')` passing without counting. **Min/deps:** 15 /
none.

Resolve `PAY-` via `payments.invoice_id`; pass if absent. Health and alerts already pass `INV-1042`,
so the golden transcript is unchanged.

1. Direct `check(db,'PAY-1042')` with one payment → PASS.
2. With a second payment → FAIL, detail names `INV-1042` and `2`.

Gate:

```
node --test test\s27-one-payment-rule.test.js   → ℹ pass 2 / ℹ fail 0
npm run verify                                  → ℹ fail 0, golden: ok
```

Rollback: `git checkout -- src/rules.js`.

### W2.2 — Narrow the writable surface

**Files:** `src/gateway.js`, `test/s28-writable.test.js` (new). **Why:** repointing `po_id` silently
defeats every rule; the rates move the reference truth. **Min/deps:** 20 / none.

Remove only `invoices.po_id`, `purchase_orders.discount_rate`, `purchase_orders.tax_rate` from
`TABLE_COLUMNS` (`src/gateway.js:75,77`). Never remove `approved_total`/`qty`/`unit_price`: f1 seq 16
and `seed.js:59` need them. Rates are inserted at `seed.js:86`; `po_id` is written by no test, seam
or script.

1. `po_id` write → `bad_input`.
2. `discount_rate` / `tax_rate` write → `bad_input`.
3. `approved_total` still accepted; `golden: ok`.

Gate:

```
node --test test\s28-writable.test.js      → ℹ pass 3 / ℹ fail 0
npm run verify                             → ℹ fail 0, golden: ok
```

Rollback: `git checkout -- src/gateway.js`.

### W2.3 — `ALLOW_RESET` enforced in `reset.js`

**Files:** `src/reset.js`, `src/tools.js`, `test/s20-reset.test.js` (call site),
`test/s29-reset-gate.test.js` (new). **Why:** the gate lives at `src/tools.js:165,264`; any future
caller bypasses it. **Min/deps:** 15 / none.

Throw unless `allow === true`; callers pass `config.allowReset`; `s20:58` adds `allow: true`. No
assertion changes.

1. `allow:false` throws.
2. `allow:true` archives and reseeds.

Gate:

```
node --test test\s29-reset-gate.test.js    → ℹ pass 2 / ℹ fail 0
npm run verify:all                         → ℹ fail 0, seam 10/10
```

Rollback: `git checkout -- src/reset.js src/tools.js test/s20-reset.test.js`.

### W2.4 — Fly health check verifies the chain

**Files:** `fly.toml`. **Why:** `fly.toml:30` probes `/health`, which returns `intact:null` by
design. **Min/deps:** 10 / W1.2.

Change `path = "/health"` to `path = "/health?deep=1"`. A mid-incident world is still `intact:true`;
do not tamper production to test.

1. `fly.toml` contains the deep path.
2. Deploy succeeds; one passing check. **Not verified here**; the command settles it.

Gate:

```
Select-String fly.toml -Pattern 'path = "/health\?deep=1"'   → 1 match
& "$env:USERPROFILE\.fly\bin\flyctl.exe" checks list -a rewind-ledger   → one passing check
```

Rollback: revert `fly.toml` and redeploy.

### W2.5 — Proof page controls are documentation, not a dashboard

**Files:** `src/proof.js`, `DEMO.md`. **Why:** reference screenshots imply fault-injection controls;
those must not become backend features. **Min/deps:** 20 / W1.4.

Five fenced curls, no `<button>`/`<form>`/`<input>`, no new tool, no new mutating route.

1. `src/tools.js` still defines exactly nine tools.
2. Proof HTML has no `<button`, `<form`, `<input`.

Gate:

```
(Select-String -Path src\tools.js -Pattern "name: '" | Measure-Object).Count   → 9
Select-String src\proof.js -Pattern "<button|<form|<input"                      → no match
node scripts/check-docs.mjs                                                     → docs: ok
```

Rollback: revert `src/proof.js` and `DEMO.md`.

## 5. Wave 3 — delivery

### W3.1 — Video under 3:00

**Files:** `DONE.md` (URL only). **Why:** 10 points, no substitute. **Min/deps:** 45 / W1.2, W1.3,
W1.4.

Beats: landing, health, attribution, repair, receipt, proof. Tamper locally only.

1. File exists; duration `< 180 s`.
2. The receipt head shown equals the run's head, not a pinned constant.

Gate:

```
Get-Item demo.mp4                                  → exists
ffprobe -v error -show_entries format=duration -of csv=p=0 demo.mp4   → < 180
```

If `ffprobe` is absent: **not verified**; use the recorder's duration readout.
Rollback: re-record; no repo change.

### W3.2 — README/JUDGE final alignment

**Files:** `README.md`, `JUDGE.md`, `DEMO.md`. **Why:** a judge tests claims. **Min/deps:** 20 /
W3.1.

1. `node scripts/check-docs.mjs` → `docs: ok`.
2. `npm run demo` prints 32 rows and `15/3/1/0`.

Gate:

```
node scripts/check-docs.mjs                → docs: ok
npm run demo | Select-String "32|15|Preserved"   → 32 and 15 present
```

Rollback: `git checkout -- README.md JUDGE.md DEMO.md`.

### W3.3 — Submission

**Files:** `DONE.md`. **Why:** no form, no entry. **Min/deps:** 10 / W3.1.

1. `DONE.md` holds the submission URL and timestamp.
2. The confirmation page is captured in `DONE.md`.

Gate: `Select-String DONE.md -Pattern "submission"` → one line with a URL. **Not verified** until
the form confirms.

Rollback: none; file only after W3.1.

### W3.4 — Tag `v1.1.0-demo` and close

**Files:** `DONE.md`, git tag. **Why:** a reproducible artifact and the seven-binary record.
**Min/deps:** 15 / W3.2, W3.3.

`DONE.md`: seven-binary table with observed values, commit range, submission URL.

Gate:

```
git tag -l v1.1.0-demo                    → v1.1.0-demo
(Select-String DONE.md -Pattern "^\| [1-7] " | Measure-Object).Count   → 7
```

Rollback: `git tag -d v1.1.0-demo`.

## 6. Wave 4 — documented limits, no code

Add one sentence per row to `README.md ## Limits`. New bullets do not break `check-docs`.

| ID | Limit | Why not fixed |
|---|---|---|
| L1 | A `purchase_orders` write can move the reference truth | f1 seq 16 and `seed.js:59` require `approved_total`; removing it breaks `GOLDEN` and `test/s05:25` |
| L2 | A drip (50 invoices each 1% off) is invisible | All seven rules are exact identities on one entity |
| L3 | Reads are not audited | Write audit is the thesis; read exfil is monitoring scope |
| L4 | Alert reopen moves `first_bad_seq`; the onset is not recoverable from the ledger alone | The ledger stores no rule outcome |
| L5 | Quarantine and release are not ledger rows | Recorded only in the `mcp.call` log line |
| L6 | The receipt is unsigned; verification is recomputation | Anchoring `head_hash` is manual by design |

Also disclose: `/proof` is a read-only exhibit (no controls) and the receipt head is run-dependent.
Gate: `node scripts/check-docs.mjs` → `docs: ok`; `Select-String README.md -Pattern "approved_total"`
→ ≥1 match.

## 7. Session mapping and the 60-minute floor

| Session | Tasks | Exit criterion |
|---|---|---|
| 4 | W1.1, W1.2, W1.3 | Origin 403 live, world mid-incident, `/` 200 |
| 5 | W1.4, W1.5, W1.6, W1.7 | `/proof` renders, docs pass, preflight green twice |
| 6 | W2.1–W2.5, W3.1 | Wave 2 green, video recorded |
| 7 | W3.2–W3.4, Wave 4 | Tagged, `DONE.md`, submission filed |

**60-minute floor:** W1.1 (25) → W1.2 (8) → W1.3 (12) → W3.1 rough one-take (15). Outside the
floor: `/proof`, preflight, the tamper beat.

## 8. Risk register

| Risk | Trigger | Response |
|---|---|---|
| Origin guard breaks seams or health | Allowlist misses `127.0.0.1` or the internal Host | Add it; run `npm run test:seam` before commit |
| Golden drift from Wave 2 | `golden-check` mismatch | Revert; the task is wrong, not the golden file |
| W2.2 removes a column f1 writes | Mismatch at seq 16/19 | Restore `approved_total`/`unit_price`/`qty` |
| W2.3 breaks `s20` | Direct call throws | Add `allow: true` to the call site only |
| Route shadows `/mcp` | `/mcp` returns HTML | Match exact `pathname`; insert after `isMcp` |
| Preflight corrupts demo | Opens `data/world.db` | Use `os.tmpdir()` only |
| Live f1 wipes data | `run_scenario` resets | Accept; `reset_demo_data` is rollback |
| Video over 3:00 | Long take | Cut the tamper beat |
| Deploy restarts mid-incident | Fly restart | Volume persists; verify `rows:28` |

## Judgements

**(a) The Wave-2 task that cannot be done.** W2.2's implied removal of
`purchase_orders.approved_total` cannot ship: f1 writes `PO-1017.approved_total = 9000` at seq 16
(`src/agents.js:66`), `test/s05:25` pins it, and `seed.js:59` writes `PO-1042.approved_total`.
Removing it breaks `GOLDEN` and an existing assertion. It stays writable; the residual circular-truth
hole moves to **Wave 4 L1**. W2.2 ships only `po_id`, `discount_rate`, `tax_rate`. Separately, W2.5's
“controls” cannot be buttons without a UI; it ships as curls and Wave 4 discloses it.

**(b) `/proof` is a route plus a generated static file.** A static file alone cannot be the live
page: `Dockerfile` copies only `src`, `migrations`, `scripts`, `package.json`, and `.dockerignore`
excludes `docs`, so `docs/proof.html` would 404 in production. GOAL binary 6 requires `/proof` to
render from the DB. The static file is the video artifact and README link. The `AGENTS.md` “No UI”
deviation is **D-060**; the smallest defensible version is read-only, no inputs, no auth, no
JavaScript, five bands, a footer naming the DB and render time, and no write path. `DEMO.md` gains
one sentence saying so.

## Corrections

| # | Correction |
|---|---|
| C1 | “`INV-ONE-PAYMENT` has never fired” is **stale**. `src/alerts.js:45-49` resolves a payment to its invoice and `test/s04:249-271` passes (9/9 in that file). Residual: `rules.js:164-170` passes when called directly with `PAY-…`; W2.1 hardens that. |
| C2 | Bare `server/discover` is `200 -32601` without `MCP-Protocol-Version`, `400 -32602` with `2026-07-28` and no `_meta`. |
| C3 | The `server/discover → 200` claim lives in `PLAN.md`/`transfer.md`, not the three docs; the truth pass targets `README:35`, `JUDGE:7,11`, the head label. |
| C4 | Previous PRD said `b54e1d8`; HEAD is `1075687`; the audit was at `7dcdaf9`. |
| C5 | SDK lines: host:1352, origin:1441. |
| C6 | A `Request` without `host` is 403, not a pass; use the real authority. |
| C7 | Live today: `rows:9`, 0 alerts, `intact:true`, `/` 404, Origin evil 200. |
| C8 | `docs/proof.html` is absent; `session-3/proof.html` is 33,894 B. The image excludes `docs/`, so the route renders at runtime. |
| C9 | GOAL binaries 6 (“both 32 rows”) and 4 (“unrepaired”) conflict. Resolution: live `/proof` shows the 28-row open incident; `docs/proof.html` shows the completed 32-row run. Do not repair live after the video. |
| C10 | “89 tests” is declarations, not coverage; `npm run verify` settles it. Rates come from `seed.js:86`; `po_id` is written by no test, seam or script. |

## Session 4 first three tasks

1. W1.1
2. W1.2
3. W1.3
