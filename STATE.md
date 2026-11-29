# Rewind — state

## tasks
P0.1 | PASS | 0c749dd
P0.2 | SKIPPED | 887f957
P1.1 | PASS | 45e7826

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
P1.2 — node scripts/gate.mjs "node --test test/s13-migrate.test.js && npm test" "pass 5" "pass 58" "fail 0"

### P1.2 plan
1. Assumption: `src/schema.sql` is the frozen v0 baseline; migration 0001 wraps it and db.js stops reading it directly.
2. Each pending migration runs inside `db.transaction` with `user_version` set in the same transaction, so a throw rolls back both DDL and the version.
3. v0 adoption only when the sorted table set exactly equals BASELINE; any extra or missing table refuses instead of guessing.
4. `open()` keeps its signature and default config; file DBs switch to WAL, all DBs get busy_timeout and synchronous=FULL before migrating.
5. Side effect: existing seeded DBs (v0, 10 tables) are adopted in place with no data loss; `:memory:` skips WAL only.
6. Trade-off: WAL leaves `-wal`/`-shm` files beside file DBs; tests must close every DB so temp dirs can be removed.
7. Test 5 passes a custom `list` whose `up` creates a table then throws, proving the version stays 0 and no partial table remains.

## deviations
- D-011: `bash` absent on Windows → `scripts/gate.mjs` implements the identical whole-token gate; `scripts/gate.sh` kept for POSIX.
- D-012: `docker` absent → P0.2 gate SKIPPED; P4.2/P4.3 will take the plan's SKIPPED paths; P4.1 writes the Dockerfile but skips its gate.
- D-013: session-1 artifacts (`report.md`, `session-rewind-1.md`) moved to `docs/session-1/`; `docs/session-1-export.md` kept.
- D-014: `.opencode/` is orchestrator scaffolding (worktrees/state) and is gitignored; `session-2/` and `STATE.md` remain tracked.
- D-015: session-2 bootstrap files (PLAN.md, AGENTS.md, EXECUTE-PROMPT.md, transfer.md, CONTEXT.md, CLAUDE-PROMPT.md, session-2/) were untracked at baseline; P0.1's commit adds them because the plan presumes they are already in the repo.
- D-016: a commit cannot embed its own sha; from P1.2 onward each task makes its exact-subject commit first, then a separate `chore(state): record <id>` commit writes the real sha into STATE.md and LOG.md (no amend). P0.1/P0.2/P1.1 were amended and their recorded pre-amend shas are corrected by a `chore(state)` commit.
