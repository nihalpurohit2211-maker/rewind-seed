# Session 4 — log
Append only. One entry per task, six lines maximum. Never rewrite an entry.

<!-- template
- W1.1 — PASS — <sha>
  - gate: <command> → <result>
  - did: <one line, past tense>
  - decided: none | D-0NN
  - next: <next task>
-->

- W1.1 — PASS — 46cffd7
  - gate: `node --test test/s23-origin.test.js` → pass 4, `npm run verify:all` → fail 0
  - did: added the Origin/Host allowlist guard for every path (403 on a foreign Origin; POST-only /mcp)
  - decided: D-055 (STATE deviations; the guard also covered /health, resolved by W1.1b)
  - next: W1.1b

- W1.1b — PASS — 4c563d4
  - gate: `node --test test/s23-origin.test.js` → pass 4, `npm run verify:all` → fail 0
  - did: exempted `GET /health` from the Host guard so Fly's internal probe is not refused
  - decided: D-061
  - next: W1.2

- W1.2 — PASS — 9da60d9
  - gate: `/health?deep=1` → alerts.open 2, rules.failing 2, rows 28, intact true
  - did: ran f1 live on the deployed machine and left it unrepaired (mid-incident demo world)
  - decided: none
  - next: W1.3

- W1.3 — PASS — 1fab475
  - gate: `node --test test/s24-landing.test.js` → pass 3
  - did: added the one-screen landing page at `/` (rows, alerts, rules, links; no inputs)
  - decided: none
  - next: W1.6

- W1.6 — PASS — 177a31f
  - gate: `node --test test/s26-input.test.js` → pass 2, `npm test` → fail 0
  - did: reject non-string entity/field as bad_input instead of coercing
  - decided: none
  - next: W1.4

- W1.4 — PASS — 31c0ca4
  - gate: `node --test test/s25-proof.test.js` → pass 3
  - did: `/proof` renders from the DB; `docs/proof.html` is reproducible after the determinism fix (first cut b418cb0) — two builds differ only in the render timestamp line
  - decided: D-062
  - next: W1.5

- W1.5 — PASS — c16592b
  - gate: `node scripts/check-docs.mjs` → docs: ok
  - did: corrected the four README/JUDGE claims a judge can falsify against the shipped product
  - decided: none
  - next: W1.7

- W1.7 — PASS — a26a8c1
  - gate: `node scripts/preflight.mjs` → PASS 8/8, exit 0 (twice)
  - did: added `scripts/preflight.mjs` with eight self-checks and the `preflight` npm script
  - decided: none
  - next: W2.1

- W2.1 — PASS — 632aa7d
  - gate: `node --test test/s27-one-payment-rule.test.js` → pass 2, `npm run verify` → golden: ok
  - did: resolved PAY- entities so INV-ONE-PAYMENT is caller-independent
  - decided: none
  - next: W2.1b

- W2.1b — PASS — b4d4a62
  - gate: `node --test test/s27-one-payment-rule.test.js` → pass 2
  - did: kept INV-ONE-PAYMENT safe on a null entity (no crash, no false pass)
  - decided: none
  - next: W2.2

- W2.2 — PASS — 8be4ac1
  - gate: `node --test test/s28-writable.test.js` → pass 3, `npm run verify` → golden: ok
  - did: removed po_id and the two rates from the writable surface
  - decided: none
  - next: W2.3

- W2.3 — PASS — 7e34936
  - gate: `node --test test/s29-reset-gate.test.js` → pass 2, `npm run verify:all` → fail 0
  - did: enforced ALLOW_RESET inside resetWorld, not only in the tool wrapper
  - decided: none
  - next: W2.3b

- W2.3b — PASS — ba3df64
  - gate: `node session-3/render-proof.mjs` → ok, `npm run verify:all` → fail 0
  - did: passed `allow:true` in the session-3 proof renderer so its reset path still works
  - decided: none
  - next: W2.4

- W2.4 — PASS — c75c9c6
  - gate: `Select-String fly.toml` → 1 match
  - did: added the Fly deep health check path to fly.toml
  - decided: none
  - next: W2.5

- W2.5 — PASS — 6359219
  - gate: `node scripts/check-docs.mjs` → docs: ok, `src/tools.js` → 9 tools
  - did: turned the proof page controls into five copyable commands
  - decided: none
  - next: W2.5b

- W2.5b — PASS — 5c21c6b
  - gate: `Select-String docs/proof.html` → 4 matches
  - did: regenerated docs/proof.html with the five command blocks
  - decided: none
  - next: W3.2

- W3.2 — PASS — b755895
  - gate: `node scripts/check-docs.mjs` → docs: ok
  - did: aligned README and JUDGE with the shipped product; scoped the writable-column/403 claims (38c3cda, then b755895)
  - decided: none
  - next: WAVE4

- WAVE4 — PASS — 49c1dd9
  - gate: `node scripts/check-docs.mjs` → docs: ok
  - did: disclosed six limits and the proof/head caveats in README
  - decided: none
  - next: W3.1

- W3.1 — PASS — ab44be9
  - gate: `ffmpeg -i demo.mp4` → Duration 00:02:46.00
  - did: recorded the 2:46 demo video from deterministic text slides
  - decided: D-064
  - next: W3.3

- W3.3 — BLOCKED — 434451b
  - gate: `Select-String DONE.md` → submission line present (checklist + PENDING)
  - did: recorded the submission checklist as PENDING; the external form URL is not in the repo
  - decided: D-065
  - next: W3.4

- W3.4 — PASS — 434451b
  - gate: `git tag -l v1.1.0-demo` → present; `Select-String DONE.md -Pattern '^\| [1-7] '` → 7
  - did: closed the release; the seven-binary table landed in ab44be9, the tag was moved to 434451b at close
  - decided: none
  - next: T1

- T1 — PASS — d8442cc
  - gate: `node scripts/preflight.mjs` → PASS 8/8
  - did: run preflight in CI and probe deep health in the image
  - decided: none
  - next: T3

- T3 — PASS — a23b267
  - gate: `node --test test/s24-landing.test.js` → pass 3
  - did: labelled the MCP endpoint POST-only and pinned the landing row cell
  - decided: none
  - next: T4

- T4 — PASS — ac474ac
  - gate: `node scripts/preflight.mjs` → PASS 8/8 (twice)
  - did: pinned the test count and tightened the s27/s29 assertions
  - decided: none
  - next: T2

- T2 — PASS — 62f970c
  - gate: `node scripts/check-docs.mjs` → docs: ok
  - did: linked the evidence and corrected DEPLOY.md (docs navigation); this is the last branch to merge, on task/t2
  - decided: none
  - next: T2b

- T2b — PASS — 62a05c2
  - gate: `node scripts/check-docs.mjs` → docs: ok
  - did: separated the live and completed proof, and corrected the test count to 109
  - decided: none
  - next: T6

- T6 — PASS — 98f672e
  - gate: `node --test test/s30-health-status.test.js` → pass 1
  - did: deep `/health` now answers 503 when the chain is broken (shallow stays 200)
  - decided: D-063
  - next: T5 (open the session-4 why-log)

## Checkpoint — final
- tasks done: W1.1, W1.1b, W1.2, W1.3, W1.6, W1.4, W1.5, W1.7, W2.1, W2.1b, W2.2, W2.3, W2.3b, W2.4, W2.5, W2.5b, W3.2, WAVE4, W3.1, W3.3 (BLOCKED), W3.4, T1, T3, T4, T2, T2b, T6, T5
- gates green: 109 tests, smoke 4/4, golden ok, seam 10/10, preflight PASS 8/8, docs ok, live probes (/, /proof 200; Origin evil 403; /health?deep=1 rows 28 / alerts 2 / rules 2 / intact true)
- BLOCKED: W3.3 submission — the external form URL is not in the repo
- remaining: upload demo.mp4, file the form, paste the URL into DONE.md
- release: `v1.1.0-demo` is re-pointed at the merged HEAD (after T2/T2b land) so the release includes T6 and the polish round
- next command: `npm run verify:all`

- post-tag commits: T6 (98f672e, deep-health 503), T1 (d8442cc, CI preflight + image deep probe), T3 (a23b267, landing POST label), T4 (ac474ac, count pin), T5 (2a6c0ad, this journal), T2 (62f970c, docs navigation + DEPLOY truth), T2b (62a05c2, separate live/completed proof + count 109); the tag is re-pointed at the final HEAD so the release includes them.

- T7 — PASS — 51114da
  - gate: `node scripts/check-docs.mjs` → docs: ok; `Select-String DONE.md -Pattern '^\| [1-7] '` → 7
  - did: recorded the polish round in DONE.md (commit rows, why, tag note, live re-probe)
  - decided: none
  - next: re-tag v1.1.0-demo at the final HEAD and push

- correction (append-only, not a rewrite) — the T2/T2b shas above (`62f970c`, `62a05c2`) were the pre-rebase commits; the shas that landed on main are `078ad59` (T2) and `2111258` (T2b). Both merge commits are identical in content to the reviewed branches.
  - also: the LOG's W3.4 sha is `434451b` (tag target at close); the tag now targets `51114da`.
  - also: the tree is at 109 tests, not 108; DONE.md row 1 and the submission table carry 109.

## Checkpoint — final (after T7)
- tasks done: W1.1, W1.1b, W1.2, W1.3, W1.6, W1.4, W1.5, W1.7, W2.1, W2.1b, W2.2, W2.3, W2.3b, W2.4, W2.5, W2.5b, W3.2, WAVE4, W3.1, W3.3 (BLOCKED), W3.4, T1, T3, T4, T6, T5, T5b, T2, T2b, T7
- gates green: 109 tests, smoke 4/4, golden ok, seam 10/10, preflight PASS 8/8 (pinned), docs ok, live probes
- BLOCKED: W3.3 submission — the external form URL is not in the repo
- remaining: upload demo.mp4, file the form, paste the URL into DONE.md
- release: `v1.1.0-demo` targets the final HEAD `51114da`
- next command: `npm run verify:all`
