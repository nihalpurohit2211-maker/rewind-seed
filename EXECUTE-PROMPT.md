# The prompt for a fresh session

Start a new chat, open the `rewind` repo, paste everything between the lines. Nothing else is
needed: `AGENTS.md` is read automatically, and `PLAN.md` is already in the repo. If the previous
session got as far as P0.1, `STATE.md` holds the resume point and the next command.

Cost of this prompt: ~1 page. It does not restate the plan, and it must not — that is the point.

---

Execute `PLAN.md` in this repo, top to bottom, in orchestrator mode. Obey `PLAN.md` §0 and
`AGENTS.md`. Do not ask me questions: every choice is already made in `PLAN.md` §3.

**Resume, do not restart.** If `STATE.md` exists, its `## resume` section names the next task and
the next command — continue there. If it does not exist, start at P0.1. Never re-plan, never
reorder phases, never skip a gate, never re-derive a decision that §3 already made.

**Token discipline — this is a 12-hour job and the budget is real:**
- Read only the files the current task names, plus the `T§` sections it cites. Use `sed -n` ranges
  for large files. Never read `PLAN.md` end to end again; it is ~750 lines and unchanged.
- One task per block of work: build → gate → commit → update `STATE.md`. No narration between
  tool calls, no progress essays, no restating the task back to me, no code dumps in chat.
- When a gate fails, show the failing lines only, not the whole output.
- If you have lost something from context, read that section — not the document.

**Mechanics that are not optional:**
- `bash scripts/gate.sh "<command>" "<expect>" …` decides every task: exit 0 and every expect token
  present, or the task failed.
- Commit every task with the exact subject the plan gives. Always leave the tree clean.
- Frozen: `test/s01..s11` and `GOLDEN/demo.txt` — never edited to go green. The only exception is
  the trigger-line edits named in P1.9.
- Maintain `STATE.md`: `## tasks` (one line per task: id, status, sha), `## resume` (next task id and
  next command), `## failures` (one-line root causes), `## deviations` (where reality disagrees with
  `PLAN.md`), `## env` (`KEY=value` findings only).
- Keep the record in `session-2/` (the folder named by `SESSION_DIR` in `STATE.md ## env`): a six-line
  entry in `LOG.md` in every task's commit, a numbered block in `DECISIONS.md` before any choice that
  `PLAN.md` §3 does not already make, and the ◆ plan plus each gate root cause in `THINKING.md`.
  Append only, never rewrite. That folder is the history of why; write it during the work, not from
  memory at the end.
- Two consecutive failures of the same gate → `git reset --hard HEAD`, run that task's `rollback`,
  mark BLOCKED, skip every task in its `blocks` chain, continue with the next independent task.
- A **[CORE]** task blocked (P1.4, P1.5, P1.6, P3.2) → stop and report `STATE.md`. If f1 cannot
  reproduce seq 29–32, `15/3/1/0` and a 32-row verified receipt, the claim is false and nothing else
  matters.
- Never edit `PLAN.md`. Deviations go in `STATE.md`.

**Environment:** Node 24, ESM, `better-sqlite3`, no TypeScript, no build step. Docker and flyctl are
optional — record their absence in `STATE.md ## env` and take the plan's SKIPPED paths rather than
installing things.

**Every reply, at most three lines:** task id · gate result · commit sha · next task id. If something
is genuinely blocked, say which task, which gate, and the one-line cause.

Start now.
