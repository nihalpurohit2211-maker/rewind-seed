# Rewind — state

## tasks
P0.1 | PASS | 0c749dd
P0.2 | SKIPPED | 887f957
P1.1 | PASS | 45e7826
P1.2 | PASS | e624548
P1.3 | PASS | 3935642
P1.4 | PASS | 4c15505ab4534a252ac91d4c13c77d0f89ab49f7
P1.5 | PASS | ca71434
P1.6 | PASS | aee09f9
P1.7 | PASS | 9a0abfa
P1.8 | PASS | 3c84f3a9274b02e18dc41c193c76172ba0de9991
P1.9 | PASS | cb84ddc5f442ccdca06862c2a085b1924e6fa3a6
P2.1 | PASS | e0fb758b583498d7b520f4dcc72ed885ed6801e1
P2.2 | PASS | 75824da3f6facb4a668563601b4241e8fe490a8d
P2.3 | PASS | e3e6f499821955d906682979fb283cff08b0abf6
P3.1 | PASS | c4434c47f21b452c1c1ac3985d9e0f559d61dfc7
P3.2 | PASS | 85ad9c30f1991cdc1366ac0e22eee8ee92fbac9e
P3.3 | PASS | 65f5d9a4b8a694f84e8a55bfa5e97dcb194c1d81
P3.4 | PASS | b259fc13427c6bc3072e873b230961dfb5c1e7be
P4.1 | SKIPPED | b82e9f366e9e26f638b7e3268153fc3b2b2e9b5e
P4.2 | SKIPPED | 0f714a0045a3694c843ec6c6417697a615db1768
P4.3 | PASS | 7ab49587f4cb1b454ebaf72109dc871d6358bef6
P5.1 | PASS | dde516123f8e34214de54bcda5fb04fac026464a
P5.2 | PASS | d360d86

## failures

## env
SESSION_DIR=session-2
DOCKER=absent
FLY=present
BASH=absent
SDK=ok
SCHEMA_BRIDGE=zod
NEEDS_BUILD_TOOLS=unknown
DEPLOY_APP=rewind-ledger
DEPLOY_URL=https://rewind-ledger.fly.dev

## resume
DONE
- proven: a fresh `git clone --branch task/p52` + `npm ci` + `npm run verify:all` -> pass 89 / mcp-smoke 4/4 / golden ok / seam pass 10 / fail 0; demo contract (BillingBot seq 10 conf 1.0, repair seq 29-32, 15/3/1/0, receipt 32 verified), tamper at seq 12, restart, auth and concurrency all green.
- not proven on this Windows host: P0.2 SKIPPED, and P4.1's local Docker build gate + P4.2 local container run remain unproven (`DOCKER=absent`);
  but the container path is now exercised by GitHub Actions (`.github/workflows/verify.yml` job `container`), and the live Fly deploy IS proven (`post-deploy: ok head=32 intact=true restarted=true`).
- env: SDK=ok, SCHEMA_BRIDGE=zod; release tags `v1.0.0-prod` and `ck-3` on the release commit.

## deviations
- D-011: `bash` absent on Windows → `scripts/gate.mjs` implements the identical whole-token gate; `scripts/gate.sh` kept for POSIX.
- D-012: `docker` absent → P0.2 gate SKIPPED; P4.2/P4.3 will take the plan's SKIPPED paths; P4.1 writes the Dockerfile but skips its gate.
- D-013: session-1 artifacts (`report.md`, `session-rewind-1.md`) moved to `docs/session-1/`; `docs/session-1-export.md` kept.
- D-014: `.opencode/` is orchestrator scaffolding (worktrees/state) and is gitignored; `session-2/` and `STATE.md` remain tracked.
- D-015: session-2 bootstrap files (PLAN.md, AGENTS.md, EXECUTE-PROMPT.md, transfer.md, CONTEXT.md, CLAUDE-PROMPT.md, session-2/) were untracked at baseline; P0.1's commit adds them because the plan presumes they are already in the repo.
- D-016: a commit cannot embed its own sha; from P1.2 onward each task makes its exact-subject commit first, then a separate `chore(state): record <id>` commit writes the real sha into STATE.md and LOG.md (no amend). P0.1/P0.2/P1.1 were amended and their recorded pre-amend shas are corrected by a `chore(state)` commit.
- D-018: plan listed 7 assertions under "(6)"; grouped invalid-window assertions to honour the gate's `pass 6`.
- D-020: `npm run demo` is the human interface → `src/cli.js` silences the log sink with `setSink(() => {})` before opening the DB, so the transcript is clean bare; tests set their own sink.
- D-021: P1.8 hashed tokens → frozen authority literals changed only at `test/s03.test.js:26,57,61`, `test/s05.test.js:83-91` and `test/s07.test.js:46` (D4 allowance); `test/s13-migrate.test.js:27,48` now assert `migrations.at(-1).id` instead of a hardcoded version, so adding migration 0003 needs no test edit (no test count changed).
- D-022: `gateway.write` hashes presented tokens with `hashToken()`'s default `loadConfig()` secret, which reads `process.env`. Every runtime path (`open()` from config, seed, rotate-token) uses env config, so this is correct today; but a caller that passes a custom `tokenConfig` to `open()` without setting `TOKEN_SECRET` in env would hash with a different secret and fail to authenticate. Signature not refactored now; revisit in P2.2 if a non-env config path appears.
- D-025: P1.9's only frozen-test edits are the six `db.exec('DROP TRIGGER IF EXISTS ledger_no_update')` lines before tamper UPDATEs in `test/s08.test.js` (2), `test/s16-receipt-edges.test.js` (2) and `test/s18-chain.test.js` (2), plus `test/s19-tokens.test.js:83` changing its hardcoded `user_version` 2 to `migrations.at(-1).id` because migration 0003 necessarily moves the head (same unavoidable class as D-021's s13 fix). No test contains `DELETE FROM ledger`; no assertion or test count changed.
- D-029: P2.2's `/health` returns `{status:'ok', ok:true}` rather than only `{status:'ok'}` because frozen s11 polls `body.ok===true`; mcp-smoke accepts either and P2.3 widens the body without dropping `ok`.
- D-042: P4.2 also removes `scripts/run-seam.mjs`'s `container mode requires P4.2` placeholder (the file list named only `seam/harness.mjs`), because the plan's own `npm run test:seam:container` gate is unreachable otherwise; the harness container branch is the substance. DOCKER=absent, so the gate is SKIPPED.
- D-045: container mode bridges host export files via `docker cp` (running container) / read-only directory mount (stopped one-shot) and runs hammer children via `docker exec`, so S2.2's `rows.json` and S5's four hammer processes cross the host/container boundary without host DB access; the container gate remains SKIPPED (`DOCKER=absent`) and R3 is unproven on this host.
- D-046: P4.3 was SKIPPED at the time — `FLY=absent` (D-012). `fly.toml`, `seam/post-deploy.mjs` and `DEPLOY.md` were written and sanity-checked, `DEPLOY_URL=PENDING_HUMAN`, and no `fly` command was run. Superseded by D-053.
- D-048: the P5.2 clean-clone gate clones `--branch task/p52` from the worktree, not the plan's bare `git clone .` (which would clone `main`); the container path was unproven at that time (`DOCKER=absent`). See DECISIONS.md D-048.
- D-049: `package-lock.json`'s better-sqlite3 entry gains `"gypfile": false` so `npm ci` loads the tarball's bundled prebuild instead of running `node-gyp rebuild` (which fails without Visual Studio on this host). No dependency or dev dependency was added; `npm install` already skipped the build. See DECISIONS.md D-049.
- D-050: session-1 artifacts moved to docs/session-1/ (agent.md, prompt.txt, OVERNIGHT-SPEC.md, rewind-case-file.pdf, session-1-export.md, overnight-STATE.md); .overnight/ removed; docs/README.md is the documentation map.
- D-051: Fly region `bom` (Mumbai) is retired; `fly.toml primary_region` is `sin` (Singapore), the closest live region. Deviation from PLAN.md D14.
- D-052: the account has one org, slug `personal` (display "Nihal Purohit"); no `nihal-purohit` org slug exists, so the app is owned by `personal`.
- D-053: P4.3 executed for real (not SKIPPED): flyctl installed locally, image built by Fly's remote builder (`--remote-only`, so no local Docker), volume + secrets created, live restart proof passed.
