# Rewind — state

## tasks
P0.1 | PASS | 0c749dd
P0.2 | SKIPPED | 887f957
P1.1 | PASS | 45e7826
P1.2 | PASS | e624548
P1.3 | PASS | 3935642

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
P1.4 — node scripts/gate.mjs "node --test test/s15-repair-atomic.test.js && npm test" "pass 3" "pass 64" "fail 0"

### P1.4 plan
1. Wrap the whole repair body in one `db.transaction(...)()` (gateway writes nest as savepoints).
2. Log `repair.done` after commit only, with alert_id/seqs/preserved/recomputed/repaired/lost.
3. Map a thrown repair in `rollback_agent` to `repair failed and was rolled back: <msg>`.
4. Three tests: injected tax trigger aborts repair and leaves 28 rows / open alerts / no incident; drop trigger then repair gives 29–32 and 15/3/1/0; tool handler reports `isError`.

## deviations
- D-011: `bash` absent on Windows → `scripts/gate.mjs` implements the identical whole-token gate; `scripts/gate.sh` kept for POSIX.
- D-012: `docker` absent → P0.2 gate SKIPPED; P4.2/P4.3 will take the plan's SKIPPED paths; P4.1 writes the Dockerfile but skips its gate.
- D-013: session-1 artifacts (`report.md`, `session-rewind-1.md`) moved to `docs/session-1/`; `docs/session-1-export.md` kept.
- D-014: `.opencode/` is orchestrator scaffolding (worktrees/state) and is gitignored; `session-2/` and `STATE.md` remain tracked.
- D-015: session-2 bootstrap files (PLAN.md, AGENTS.md, EXECUTE-PROMPT.md, transfer.md, CONTEXT.md, CLAUDE-PROMPT.md, session-2/) were untracked at baseline; P0.1's commit adds them because the plan presumes they are already in the repo.
- D-016: a commit cannot embed its own sha; from P1.2 onward each task makes its exact-subject commit first, then a separate `chore(state): record <id>` commit writes the real sha into STATE.md and LOG.md (no amend). P0.1/P0.2/P1.1 were amended and their recorded pre-amend shas are corrected by a `chore(state)` commit.
