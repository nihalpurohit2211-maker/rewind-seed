# AGENTS.md — Rewind

Rewind is one MCP server exposing nine tools over SQLite. It answers: *who broke this number, at
which write, was it repaired at field level, and can I prove it later* — deterministically, with a
hash-chained ledger and a receipt. `docs/transfer.md` (repo root until P0.1 moves it) is the ground truth about the prototype.
`PLAN.md` is the build plan you execute; it is the only source of task order.

## Start of every session — do exactly this, nothing more

1. `git status --short && git log --oneline -3 && cat STATE.md`
2. Read `PLAN.md` §0, then §3, then the single task named in `STATE.md ## resume`.
3. Continue that task. No `## resume` section → start at P0.1. No `STATE.md` at all → P0.1 creates it.

Do not read `PLAN.md` end to end. Do not summarise it, restate the task, or describe what you are
about to do. Tool calls and their results, then a commit. Do not ask the human questions: the
answers are in `PLAN.md` §3, and a question costs a round trip that the plan already paid for.

## The loop

`read the task → build exactly what **build** says → run **gate** → commit with the exact subject →
update STATE.md`. One task at a time, in plan order. Complete code only: no placeholders, no empty
`catch`, no sleeps (poll with a deadline). If a task is marked ◆, append a numbered plan to
`STATE.md` before writing code.

Two failures of the same gate: `git reset --hard HEAD`, run the task's **rollback**, mark BLOCKED,
skip its `blocks` chain, continue with the next independent task. A **[CORE]** task (P1.4, P1.5,
P1.6, P3.2) BLOCKED → stop and report `STATE.md`.

## Session record — `session-2/` (the folder in `STATE.md ## env` as `SESSION_DIR`)

`STATE.md` remembers *where* the work is; `session-2/` remembers *why*. Nothing needed to resume
may live only in the journal, and the journal must never be the place you look first.

- **`LOG.md`** — after every task commit, one six-line entry: id, status, gate result, sha, one line
  of what happened, next task. At each sitting boundary (after P1.9, P4.1, P5.2) a `## Checkpoint`
  block: tasks done, gates green, BLOCKED list, remaining estimate, next command.
- **`DECISIONS.md`** — before the code, for every choice not already in `PLAN.md` §3: numbered
  `D-0NN`, context, options, chose, because (with the strongest counter-argument), gave up,
  reversible. A choice that contradicts `PLAN.md` also goes in `STATE.md ## deviations`.
- **`THINKING.md`** — a ◆ task's numbered plan before you start it, and the root cause of every
  failed gate. Bullets, 20 lines per task.

Append only never rewrite an entry. Six lines per LOG entry, no code, no restating the task. During
work these files are write-only; read them only when resuming after an interruption and `STATE.md`
is not enough. Inside a single long task, add `- t+30:` one-liners so a killed session shows where it
died. A new session copies the three templates to `session-<n>/` and points `SESSION_DIR` at it.

## Never

- Edit `PLAN.md`. Reality disagreeing with it goes in `STATE.md ## deviations`.
- Edit `test/s01..s11` or `GOLDEN/demo.txt` to make a gate green. Only exception: the trigger-line
  edits named in P1.9, logged in `STATE.md`.
- Skip the `session-2/LOG.md` entry, or rewrite an old one. The journal is the only record of a
  decision that was later reversed.
- Change an expected `pass N` to match output. Recount; if it is still wrong, read the failing file.
- Add a dependency beyond D12 (`better-sqlite3`, `@modelcontextprotocol/server`, `zod` only if
  P2.1 proves it is required). No dev dependencies; tests use `node:test`.
- Add a REST API, a dashboard, a UI, a second scenario, a third f1 alert, TypeScript, or a build step.
- Put a secret in a file, a log line, a commit, or chat. `.secrets/` and `.env` stay untracked.
- Destroy a Fly volume, or touch production data outside the plan's commands.

## Non-negotiables (a task that violates one is wrong)

- No LLM in detection, attribution or repair. Deterministic rules only; a model may ask, never decide.
- Money is integer rupees. Rates are data on the purchase order; no literal rate in a rule.
- The ledger is append-only. Repairs are new rows. Reset archives the old world and is behind
  `ALLOW_RESET`.
- Identity comes from the token, never from a caller-supplied id.
- Attribution blames `first_bad_seq`, never the last writer.
- The payment is never rewritten: flagged, named as downstream, left for a human to re-issue.
- Exactly two alerts on f1; `INV-TAX-BASE` passes by construction.
- The interface is the chat and the terminal transcript. No UI.

## The demo contract (if these stop holding, stop working)

BillingBot at seq 10, confidence 1.0 · repair writes seq 29–32 · `15 preserved / 3 recomputed /
1 repaired / 0 lost` over a 19-write window · receipt 32 rows verified · tamper at seq 12 is
reported broken at seq 12. f3 is `15/1/1/0` over window 17 (D2), not the overnight spec's 17 preserved.

## Style

ESM, Node 24, plain JavaScript, two-space indent, single quotes, no semicolon-free style changes to
existing files. Match the surrounding file. Import `node:` builtins with the prefix. Every error
message names the thing that failed and the value that broke it. Commit subjects come from the plan;
one commit per task.

## Where things are

`src/` server, gateway, rules, repair, receipt, tools · `migrations/` numbered, forward-only ·
`test/` in-process tests (`s01..s22`) · `seam/` HTTP tests against a real process or container ·
`scripts/` gate, seam runner, operator probes · `docs/` transfer.md, CONTEXT.md, sdk-notes.md ·
`session-2/` the why-log: LOG, DECISIONS, THINKING · `STATE.md` the only memory that survives a
context reset.
