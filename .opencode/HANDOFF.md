# Rewind — handoff state

## Current position
- Repo initialized, scaffolding created. No steps built yet.
- Next task: **T01 / S1 scaffold**.

## Branch / worktree state
- `main` = initial commit (spec + AGENTS.md + plan). No step worktrees yet.
- No `task/*` branches.

## Decisions
- Orchestrator dispatches one fresh `worker` per step in `.opencode/worktrees/sNN`,
  verifies with `reviewer`, then fast-forward merges into `main`, commits exact
  subject `S<n>: <title>`, tags `gate-S<n>`, appends `.overnight/STATE.md` line.

## Open questions
- none (spec gaps pre-decided in AGENTS.md / agent.md).

## Failing tests
- none.

## Exact next task
- T01 / S1 scaffold: create package.json (type module, better-sqlite3, scripts),
  src/db.js, src/schema.sql (verbatim spec §2), test/s01.test.js. Gate: `npm test`
  1 passing test opening `:memory:`, applying schema, asserting 10 tables.
