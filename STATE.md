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

## failures

## env
SESSION_DIR=session-2
DOCKER=absent
FLY=absent
BASH=absent
SDK=ok
SCHEMA_BRIDGE=zod
NEEDS_BUILD_TOOLS=unknown
DEPLOY_APP=
DEPLOY_URL=PENDING_HUMAN

## resume
P2.2 — node scripts/gate.mjs "npm run verify" "pass 86" "fail 0" "mcp-smoke: 4/4" "golden: ok"

### P2.2 plan
1. Keep `tools`/`handler` signatures; add `WRITE_TOOLS` and register each tool with a Standard Schema.
2. `schema-bridge.js` `toZod`: zod validation, original JSON Schema emitted verbatim for `tools/list`.
3. `mcp.js` `createApp`: route/auth/size/content-type in front of `createMcpHandler`; SSE `data:` unwrapped to JSON.
4. `server.js` `start()`: config → open → seed → createApp → listen → log; fixture-token warning.
5. `mcp-smoke` spawns `src/server.js`; `test/s21` covers bearer denial + open pass.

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
