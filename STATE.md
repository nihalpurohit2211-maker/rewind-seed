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

## failures

## env
SESSION_DIR=session-2
DOCKER=absent
FLY=absent
BASH=absent
SDK=available-2.4.0
SCHEMA_BRIDGE=pending
NEEDS_BUILD_TOOLS=unknown
DEPLOY_APP=
DEPLOY_URL=PENDING_HUMAN

## resume
P1.8 — node scripts/gate.mjs "node --test test/s19-tokens.test.js && npm test" "pass 4" "pass 81" "fail 0"
### P1.8 plan
- Hash tokens at rest with `h1:`+HMAC-SHA256(token, TOKEN_SECRET); authority = `authorityOf(storedHash)` = `h1:`+12 hex (D4).
- Migration 0002 hashes legacy plaintext agent tokens; seed stores only hashes and exports FIXTURE_TOKENS; rotate-token.js mints a new token and prints it once.
- Frozen authority literals in s03/s05/s07 change only where asserted; s13 version 1→2 because 0002 is the new head. Gate: pass 4 / pass 81 / fail 0.

## deviations
- D-011: `bash` absent on Windows → `scripts/gate.mjs` implements the identical whole-token gate; `scripts/gate.sh` kept for POSIX.
- D-012: `docker` absent → P0.2 gate SKIPPED; P4.2/P4.3 will take the plan's SKIPPED paths; P4.1 writes the Dockerfile but skips its gate.
- D-013: session-1 artifacts (`report.md`, `session-rewind-1.md`) moved to `docs/session-1/`; `docs/session-1-export.md` kept.
- D-014: `.opencode/` is orchestrator scaffolding (worktrees/state) and is gitignored; `session-2/` and `STATE.md` remain tracked.
- D-015: session-2 bootstrap files (PLAN.md, AGENTS.md, EXECUTE-PROMPT.md, transfer.md, CONTEXT.md, CLAUDE-PROMPT.md, session-2/) were untracked at baseline; P0.1's commit adds them because the plan presumes they are already in the repo.
- D-016: a commit cannot embed its own sha; from P1.2 onward each task makes its exact-subject commit first, then a separate `chore(state): record <id>` commit writes the real sha into STATE.md and LOG.md (no amend). P0.1/P0.2/P1.1 were amended and their recorded pre-amend shas are corrected by a `chore(state)` commit.
- D-018: plan listed 7 assertions under "(6)"; grouped invalid-window assertions to honour the gate's `pass 6`.
- D-020: `npm run demo` is the human interface → `src/cli.js` silences the log sink with `setSink(() => {})` before opening the DB, so the transcript is clean bare; tests set their own sink.
