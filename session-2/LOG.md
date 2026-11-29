# Session 2 — log
Append only. One entry per task, six lines maximum. Never rewrite an entry.

<!-- template
- T-P0.1 — PASS — <sha>
  - gate: `npm run verify` → pass 49, golden: ok
  - did: <one line, past tense>
  - decided: none | D-001
  - next: P0.2
-->

- S1 (planning, not execution) — PLAN DELIVERED — 43fbdcd
  - did: audited Claude's PLAN.md against transfer.md and CONTEXT.md, corrected it, added AGENTS.md and the cold-start prompt
  - decided: D-001 … D-010 (see DECISIONS.md); PLAN.md §3 carries D1–D16
  - not done: nothing has run against the prototype repo; every number here is still its claim
  - next: P0.1, in a fresh session, via EXECUTE-PROMPT.md

- T-P0.1 — PASS — 0c749dd
  - gate: `node scripts/gate.mjs "npm run verify" ...` → pass 49, fail 0, mcp-smoke: 4/4, golden: ok
  - did: moved session-1 docs, added gate.mjs/gate.sh, engines, STATE.md, gitignore
  - decided: D-011, D-012, D-013, D-014
  - next: P0.2

- T-P0.2 — SKIPPED — 887f957
  - gate: skipped (docker absent)
  - did: recorded DOCKER=absent and P0.2 SKIPPED in STATE.md
  - decided: D-012
  - next: P1.1

<!-- correction 2026-11-29: S1 entry restored after accidental overwrite; P0.1/P0.2 shas corrected after amend (2b054b8→0c749dd, eb82a7a→887f957). -->

- T-P1.1 — PASS — 9bd6e62
  - gate: `node scripts/gate.mjs "node --test test/s12-config.test.js && npm test" "pass 4" "pass 53" "fail 0"` → pass 4 / pass 53, fail 0, GATE PASS
  - did: added src/config.js, src/log.js, .env.example, test/s12-config.test.js (4 tests)
  - decided: none (PLAN.md §P1.1 code followed verbatim)
  - next: P1.2

<!-- correction 2026-11-29: T-P1.1 sha 9bd6e62 -> 45e7826 after amend; code and tests unchanged. From P1.2: task commit, then a separate chore(state) commit records the sha. -->

- T-P1.2 — PASS — e624548
  - gate: `node scripts/gate.mjs "node --test test/s13-migrate.test.js && npm test" "pass 5" "pass 58" "fail 0"` → pass 5 / pass 58, fail 0, GATE PASS
  - did: added src/migrate.js, migrations/0001_baseline.js, migrations/index.js; db.js now runs migrate with WAL, busy_timeout, synchronous=FULL; test/s13-migrate.test.js (5 tests)
  - decided: none (PLAN.md §P1.2 code followed verbatim)
  - next: P1.3

- T-P1.3 - PASS - 561b005
  - gate: `node scripts/gate.mjs "node --test test/s14-gateway-tx.test.js && npm test" "pass 3" "pass 61" "fail 0"` -> pass 3 / pass 61, fail 0, GATE PASS
  - did: wrapped write steps 4-7 in db.transaction(fn).immediate(); added a reason to every rejection plus write.rejected/write.ok logs; test/s14-gateway-tx.test.js (3 tests)
  - decided: D-017 (bad_input numeric guard; quarantined maps to status != active)
  - note: the rolled-back INV-1042.qty assertion is 40 (set by seq 6), not the "6" in the task prompt
  - next: P1.4

<!-- correction: P1.2 journal encoding repaired; P1.3 follow-up 3935642 below. -->
<!-- correction 2026-11-29: P1.3 follow-up fix 3935642 tightened the bad_input guard (REAL rates, empty string, booleans, non-finite) and repaired the P1.2 journal encoding; gate pass 3 / pass 61, fail 0. -->

- T-P1.4 - PASS - 4c15505
  - gate: `node scripts/gate.mjs "node --test test/s15-repair-atomic.test.js && npm test" "pass 3" "pass 64" "fail 0"` -> pass 3 / pass 64, fail 0, GATE PASS
  - did: wrapped the whole of repair in one db.transaction with a post-commit repair.done log; rollback_agent maps a thrown repair to isError with the rollback prefix; test/s15-repair-atomic.test.js (3 tests)
  - decided: none (PLAN.md P1.4 and the task prompt fixed every choice)
  - next: P1.5

- T-P1.5 - PASS - ca71434
  - gate: `node scripts/gate.mjs "node --test test/s16-receipt-edges.test.js && npm test" "pass 6" "pass 70" "fail 0"` -> pass 6 / pass 70, fail 0, GATE PASS
  - did: mint/verify reject invalid windows; the chain walk checks the first row's prev_hash against its predecessor (or 64 zeros); verifyReceipt reports window; rowHash exported; test/s16-receipt-edges.test.js (6 tests)
  - decided: D-018 (6-test grouping), D-019 (non-enumerable window to preserve s08 deep-equal)
  - next: P1.6

- T-P1.6 - PASS - aee09f9
  - gate: `node scripts/gate.mjs "node --test test/s17-counterfactual.test.js && npm test" "pass 3" "pass 73" "fail 0"` -> pass 3 / pass 73, fail 0, GATE PASS
  - did: added the D2 comment to the existing counterfactual definition (window = head - first_bad_seq + 1; preserved = window - recomputed - repaired; lost = 0) and test/s17-counterfactual.test.js (3 tests: f1, f3, identity over f1/f2/f3); f3 already produced 15/1/1/0, so no behaviour change
  - decided: none (D2 already in PLAN.md §3; the code matched it, only the comment was missing)
  - next: P1.7

- T-P1.7 - PASS - 5909b03
  - gate: `node scripts/gate.mjs "node --test test/s18-chain.test.js && npm run verify" "pass 4" "pass 77" "mcp-smoke: 4/4" "golden: ok"` -> pass 4 / pass 77, mcp-smoke 4/4, golden: ok, GATE PASS
  - did: added verifyChain (iterate from seq 1, 100k skip), the ledger field/line in get_system_health, and test/s18-chain.test.js (4 tests)
  - decided: D-020 (golden-check runs with LOG_LEVEL=error on this host)
  - next: P1.8

<!-- correction 2026-11-29: T-P1.7 recorded sha 5909b03 -> 9a0abfa; the demo-log fix silences the log sink in src/cli.js and the gate passes bare with no LOG_LEVEL prefix. D-020 records the real decision. -->

- T-P1.8 - PASS - b94e553
  - gate: `node scripts/gate.mjs "node --test test/s19-tokens.test.js && npm test" "pass 4" "pass 81" "fail 0"` -> pass 4 / pass 81, fail 0, GATE PASS
  - did: added src/tokens.js, migration 0002, hashed gateway resolution and authority, FIXTURE_TOKENS seed, scripts/rotate-token.js and test/s19-tokens.test.js (4 tests)
  - decided: D-021 (frozen authority literals; s13 now asserts migrations.at(-1).id)
  - next: P1.9

<!-- correction 2026-11-29: T-P1.8 sha b94e553 -> 3c84f3a after reviewer fix; agents.js/repair.js now source tokens from FIXTURE_TOKENS, s13 asserts the dynamic schema head, D-022 records the tokenConfig/secret limit. Gate unchanged: pass 4 / pass 81, fail 0. -->

- T-P1.9 — PASS — cb84ddc
  - gate: `node scripts/gate.mjs "npm test && npm run mcp-smoke && npm run golden-check" "pass 84" "fail 0" "mcp-smoke: 4/4" "golden: ok"` → pass 84, fail 0, mcp-smoke: 4/4, golden: ok
  - did: added migration 0003 append-only triggers, src/reset.js (VACUUM INTO archive + one-transaction rebuild), ALLOW_RESET gating in tools, and test/s20-reset.test.js (3 tests); dropped the trigger in the s08/s16/s18 tamper tests
  - decided: D-023, D-024, D-025
  - next: P2.1

## Checkpoint — sitting boundary after P1.9
- tasks done: P0.1, P1.1-P1.9 (P0.2 SKIPPED: docker absent)
- gates green: last full gate `pass 84 · fail 0 · mcp-smoke: 4/4 · golden: ok` → GATE PASS
- BLOCKED: none
- remaining: 12 tasks, P2.1 through P5.2 (est. ~700 min)
- next command: `node scripts/gate.mjs "node --input-type=module -e \"import('@modelcontextprotocol/server').then(m=>{if(typeof m.createMcpHandler!=='function')process.exit(1);console.log('sdk-ok')})\"" "sdk-ok"`

- T-P2.1 — PASS — e0fb758
  - gate: `node scripts/gate.mjs "node --input-type=module -e \"...createMcpHandler check...\"" "sdk-ok"` → sdk-ok, GATE PASS (cmd.exe needs `^>` and no spaces inside `-e`; same check)
  - did: installed `@modelcontextprotocol/server@2.4.0` + `zod@4.6.7`, recorded the full v2 surface and `npm ls --omit=dev --all` in docs/sdk-notes.md; npm test stays 84 pass
  - decided: D-026 (zod bridge: registerTool requires StandardSchemaWithJSON), D-027 (prebuilt better-sqlite3 preserved through the install)
  - next: P2.2

- T-P2.2 — PASS — 7999683
  - gate: `node scripts/gate.mjs "npm run verify" "pass 86" "fail 0" "mcp-smoke: 4/4" "golden: ok"` → pass 86, fail 0, mcp-smoke: 4/4, golden: ok
  - did: official SDK v2 transport (`createApp`/`buildServer`), write-tool bearer + `/mcp/<secret>` auth with timing-safe compare, 1 MiB/415/400 gates, `toZod` bridge emitting the original JSON Schema, `server.js` start + fixture warning, s21 (2 tests); mcp-smoke spawns `src/server.js`
  - decided: D-028 (zod validator + verbatim JSON Schema, SSE unwrap), D-029 (health keeps `ok:true`), D-030 (non-awaited server.js import)
  - next: P2.3

- T-P2.2 (correction) — PASS — 75824da
  - gate: `node scripts/gate.mjs "npm run verify" "pass 86" "fail 0" "mcp-smoke: 4/4" "golden: ok"` → pass 86, fail 0, mcp-smoke: 4/4, golden: ok
  - did: closed the reviewer's batch auth bypass — `authorize` now iterates every element of a JSON-RPC batch array and denies on the first write-tool element that fails, before the handler; added one batch assertion to the existing s21 bearer test (still 2 tests)
  - decided: no new decision (D-028/D-030 unchanged); the batch loop is a correctness fix, not a design change
  - next: P2.3

- T-P2.3 — PASS — e3e6f49
  - gate: `node scripts/gate.mjs "npm run verify" "pass 89" "fail 0" "mcp-smoke: 4/4" "golden: ok"` → pass 89, fail 0, mcp-smoke: 4/4, golden: ok
  - did: `src/health.js` shares rule evaluation between the tool and GET /health (pinned body + `?deep=1` verifyChain); `src/counters.js` counts write.ok/write.rejected/mcp.denied from log(); graceful SIGTERM/SIGINT shutdown with WAL checkpoint; dev-only `POST /__shutdown` for Windows (D-013); s22 (3 tests)
  - decided: D-031 (dev-only shutdown route), D-032 (process-wide counters), D-033 (non-enumerable health report for the tool)
  - next: P3.1

- T-P3.1 — PASS — c4434c4
  - gate: `node scripts/gate.mjs "node --test seam/00-harness.seam.mjs" "pass 1" "fail 0"` → pass 1, fail 0, GATE PASS; `node scripts/run-seam.mjs process` → pass 1, fail 0
  - did: added seam/harness.mjs + seam/00-harness smoke, scripts/run-seam.mjs, probe-write.js, hammer.mjs, try-tamper.mjs, dump-ledger.mjs
  - decided: D-034, D-035, D-036
  - next: P3.2

- T-P3.2 — PASS — 85ad9c30f1991cdc1366ac0e22eee8ee92fbac9e
  - gate: `node scripts/gate.mjs "node --test seam/01-repair.seam.mjs seam/02-tamper.seam.mjs" "pass 3" "fail 0"` → pass 3, fail 0, GATE PASS; `npm test` → pass 89, fail 0
  - did: S1 f1 repair cycle over HTTP, S2 trigger + tamper-at-12 health and offline verifier; added scripts/verify-chain.mjs (node:crypto only) and scripts/tamper-demo.mjs; rollback_agent structuredContent gains attribution/counterfactual/receipt
  - decided: D-037, D-038
  - next: P3.3

- T-P3.3 — PASS — 65f5d9a4b8a694f84e8a55bfa5e97dcb194c1d81
  - gate: `node scripts/gate.mjs "node --test seam/03-restart.seam.mjs" "pass 2" "fail 0"` → pass 2, fail 0, GATE PASS
  - did: S3 graceful restart deep-equals health/ledger/alerts/agents; SIGKILL leaves 28 rows intact, both alerts open, A-1 repair still receipts 32 rows; list_agents already omitted `token`
  - decided: D-039
  - next: P3.4

- T-P3.4 — PASS — b259fc13427c6bc3072e873b230961dfb5c1e7be
  - gate: `node scripts/gate.mjs "node --test seam/04-unauthorised.seam.mjs seam/05-concurrency.seam.mjs" "pass 4" "fail 0"` → pass 4, fail 0, GATE PASS
  - did: S4 refuses all five write tools without/with a wrong bearer (401/-32001), capability URL works, reads open, no token leak; gateway refusals unknown_token/no_permission/agent_quarantined with head unchanged; S5 20 parallel rollbacks → 1 repair at head 32, 4×hammer 200 writes → contiguous chain with old=previous new
  - decided: D-040, D-041
  - next: P4.1

- T-P4.1 — SKIPPED — b82e9f366e9e26f638b7e3268153fc3b2b2e9b5e
  - gate: SKIPPED — `DOCKER=absent`; Dockerfile/.dockerignore byte-match PLAN.md 564-586/588, every COPY source exists, `npm test` → pass 89, fail 0
  - did: `Dockerfile` (multi-stage `node:24-bookworm-slim`, builder `python3 make g++` + `npm ci --omit=dev`, runtime `node` user, `/data` volume, 8080, SIGTERM, fetch healthcheck) and `.dockerignore` exactly per plan
  - decided: none (D-012 already records DOCKER=absent); no deviation
  - next: P4.2

## Checkpoint - sitting boundary after P4.1
- tasks done: P0.1, P1.1-P3.4, P4.1 (P0.2 SKIPPED: docker absent; P4.1 SKIPPED: docker absent)
- gates green: last full gate `npm run verify` pass 89 / fail 0 / mcp-smoke 4/4 / golden ok (P2.3); seam S1-S5 green in process mode (P3.4); P4.1 gate SKIPPED by DOCKER=absent
- BLOCKED: none; SKIPPED: P0.2, P4.1
- remaining: 4 tasks, P4.2, P4.3, P5.1, P5.2 (container/deploy gates will stay SKIPPED: DOCKER=absent, FLY=absent)
- next command: `git status --short` then P4.2 — add `MODE==='container'` harness branches, skip the gate, mark SKIPPED

- T-P4.2 — SKIPPED — 6bb1163a96cffed9e78f212f318c93ed7d0ed9bb
  - gate: SKIPPED — `DOCKER=absent`; did not run `npm run test:seam:container`; process seam `node scripts/run-seam.mjs process` -> pass 10, fail 0
  - did: `MODE==='container'` branches in `start`/`stop`/`restart`/`runScript`/`cleanup` (named volume, `docker run` prod env without REWIND_ENV/--user, `docker stop -t 15` + inspect exit, `docker kill`, stopped-container `docker run --rm`, `docker logs -f`); removed the run-seam container placeholder
  - decided: D-043, D-044 (D-042 recorded in STATE deviations)
  - next: P4.3

- T-P4.2 (correction) — SKIPPED — 0f714a0045a3694c843ec6c6417697a615db1768
  - gate: SKIPPED — `DOCKER=absent`; `node scripts/run-seam.mjs process` -> pass 10, fail 0; `npm test` -> pass 89, fail 0
  - did: `runScript` bridges host-file args (`docker cp` running / `-v dir:/tmp/host:ro` stopped), new `spawnScript` runs hammers via `docker exec` in container mode, SIGKILL uses `docker wait`, cleanup surfaces rm/volume-rm failures; supersedes 6bb1163
  - decided: D-045
  - next: P4.3

- T-P4.3 — SKIPPED — bfaef3dcad727ef3c0f2435492632ea65888dff5
  - gate: SKIPPED — `FLY=absent`; no `fly` command run; `node --check seam/post-deploy.mjs` -> ok; fly.toml -> all 21 required keys present
  - did: wrote `fly.toml` (app rewind-ledger, bom, kill_timeout 15, /data volume, 8080 health check, shared-cpu-1x/256mb), `seam/post-deploy.mjs` (f1 + A-1, deep health, restart via RESTART_CMD, 90 s poll, head/intact/alerts assertions), `DEPLOY.md` (bash + PowerShell runbook, backup/rollback/rotate); `DEPLOY_URL=PENDING_HUMAN`
  - decided: D-046 (D-012 already records FLY=absent)
  - next: P5.1

- T-P5.1 — PASS — dde516123f8e34214de54bcda5fb04fac026464a
  - gate: `node scripts/check-docs.mjs` -> `docs: ok`; `npm test` -> pass 89, fail 0; `npm run demo` -> 8 sections, 0 JSON log lines
  - did: rewrote README (T§0 sentence, Run, Tools, demo/payment/trap, Verify, Deploy, Configuration, eight verbatim limits); wrote DEMO.md (six beats, 180 s), JUDGE.md (six Q), scripts/check-docs.mjs
  - decided: D-047
  - next: P5.2

- T-P5.2 — PASS — d360d86
  - gate: fresh `git clone --branch task/p52` -> `npm ci` -> `npm run verify:all` -> pass 89, mcp-smoke: 4/4, golden: ok, seam pass 10, fail 0
  - did: proved a stranger runs everything from a fresh clone; added `"gypfile": false` to the better-sqlite3 lock entry so `npm ci` uses the tarball's bundled prebuild (npm 11.16.0 ran node-gyp otherwise); tagged `v1.0.0-prod` + `ck-3`
  - decided: D-048 (clone `--branch task/p52`), D-049 (lockfile gypfile:false)
  - not proven: `DOCKER=absent` -> container seam unproven; `FLY=absent` -> P4.3 SKIPPED
  - next: DONE

## Checkpoint — sitting boundary after P5.2 (final)
- tasks done: P0.1, P1.1-P1.9, P2.1-P2.3, P3.1-P3.4, P5.1, P5.2; SKIPPED: P0.2, P4.1, P4.2, P4.3
- gates green: clean-clone `npm ci && npm run verify:all` -> pass 89, mcp-smoke: 4/4, golden: ok, seam pass 10, fail 0; `node scripts/check-docs.mjs` -> docs: ok
- BLOCKED: none; SKIPPED: P0.2/P4.1/P4.2 (`DOCKER=absent`), P4.3 (`FLY=absent`, `DEPLOY_URL=PENDING_HUMAN`)
- remaining: 0
- next command: `DONE` (release tags `v1.0.0-prod`, `ck-3`)

- T-DEPLOY — PASS — d587dcc
  - gate: Fly `post-deploy: ok head=32 intact=true restarted=true`; GitHub Actions run 46238469579 both jobs green, container seam 10/10
  - did: deployed to Fly `rewind-ledger` (org `personal`, region `sin`) and pushed the public GitHub repo
  - ci: `in-process-and-seam` green (`npm ci`, `verify:all`, `check-docs.mjs`); `container` green (`docker build`, `test:seam:container` 10/10)
  - decided: D-054 (P0.2/P4.1/P4.2 PASS on CI evidence)
  - next: DONE

## Session close — 2026-11-29

- state: 23/23 tasks PASS, 0 SKIPPED, 0 BLOCKED; `main` clean and pushed; live app healthy.
- live: https://rewind-ledger.fly.dev reset to pristine demo state (`rows=9 head=9 intact=true alerts=0`); last full proof `head=32 intact=true restarted=true`.
- optional follow-ups (not required, not started): pin the machine always-warm; rotate the six demo fixture tokens; add a `head_hash` anchor outside the app (README limit 4); run a scheduled Fly volume snapshot check.
- resume: nothing in flight; start from `STATE.md ## resume`.
