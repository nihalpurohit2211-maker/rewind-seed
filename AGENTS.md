# AGENTS.md — Rewind program v2

This repository is executing `PLAN.md` against `PRD.md` v2. Authority order: passing code and tests →
`PRD.md` → everything else is historical. `docs/transfer.md`, `REWIND-PROJECT-DETAILS.md`,
`docs/archive/*`, `session-1..4/` and `DONE.md` describe the finished v1 prototype; never treat them
as spec, and never edit them to satisfy a task.

## Start of every session — do exactly this, nothing more

1. `git status --short && git log --oneline -3 && cat STATE.md`
2. Open `PLAN.md` and read §0, §1, then only the phase section named in `STATE.md ## Now`.
3. Run the task named in `STATE.md ## Now`. If that section is missing, start at P1-01.

Do not read `PLAN.md` end to end. Do not read `PRD.md` end to end: `grep -n "<REQ-ID>" PRD.md`.
Do not ask the human questions: the defaults are in PRD §17 and `STATE.md ## Human`, and a question
costs a round trip the plan already paid for.

## The loop

`read the task → write the failing test → make the smallest change → run the task's gate → commit
with the plan's subject → update STATE.md in place`. One task at a time, in plan order, respecting
the task's dependencies. No parallel workers, no worktrees.

Commit subjects come from the plan: `P2-05: ledgered quarantine [LED-02]`.

## Failure policy

Log every failed attempt in `STATE.md ## Failed-log` as `task | tried | root cause`. Never retry a
logged solution. Two failed approaches on one task → mark the task BLOCKED, skip its dependants,
continue with the next independent task. If a BLOCKED task is P0, stop and report `STATE.md`.

## Stop-the-line (PRD §5.1, frozen)

If any of these change unexpectedly, revert the task, log it, diagnose: the 109 in-process / 10 seam
floor; any file in `GOLDEN/`; the hash test vector; migrations `0001–0003`; the nine-tool `tools/list`
snapshot; the Legacy Contract numbers. Never edit a golden, a snapshot, a migration or a floor to make
a gate green. Goldens change only through a logged D15 decision.

## Human gates

H1 (rotate the leaked bearer everywhere and confirm 401), H3 (judging contract), H4 (`flyctl` auth and
deploy approval), H5 (`CHECKPOINT_KEY` host secret) need a person. Mark them `HUMAN-PENDING` in
`STATE.md`, continue every independent task, never fake completion, never claim an external effect you
did not observe.

## Non-negotiables

- No LLM in detection, attribution, policy, planning or repair. Deterministic rules only; a model may
  ask, never decide. (`PLANNER=llm` is optional, P2 cut-line, default off, always gated.)
- Money is integer rupees. Rates are data on the purchase order; no literal rate in a rule.
- The ledger is append-only. Repairs are new rows. Reset archives the old world and is behind
  `ALLOW_RESET`.
- Identity comes from the token, never from a payload. No schema accepts `agent_id` or `principal_id`.
- Attribution names `first_bad_seq`, never the last writer.
- The payment is never rewritten: flagged, named as downstream, left for a human to re-issue.
- Exactly two alerts on f1; `INV-TAX-BASE` passes by construction.
- The product surface is MCP. Phase 5 adds the read-only console and `/api/*` required by PRD
  `DSH-01..05`; that is a client of the same engine and auth, never a second implementation, and no
  storefront (`NG5`). The v1 "no UI" rule is superseded by the PRD.
- Approval & execution integrity (`C-1`, `C-2`): `approve_plan` and `execute_plan` require `plan_hash`
  (`PLAN_HASH_REQUIRED` / `PLAN_HASH_MISMATCH`); `approver` is bound to the authenticated principal (or
  `APPROVER_ALLOWLIST` in open/test mode). `revise_plan` allows only restorative actions (`restore`,
  `recompute`) on `qty`, `unit_price`, `discount`, `net`, `tax` with finite numeric values (no `status`
  or `payable` mutations).
- Gateway & health guards (`C-3`, `C-4`, `C-5`, `H-1..H-5`): External `gateway.write` / `agent_action`
  rejects non-existent entities, `invoices.status`/`payable`, unknown tools, and `source_doc > 2000`
  chars; console `Location` notices are sanitized and capped. Deep health returns `503` when
  `control.intact === false` or `ledger.intact === false` (`ok` mirrors `status`). Alerts close only
  when `verification.outcome === 'verified'` (never `partially_verified`); `reconcile_world` and
  corrective `execute_plan` transition `open`/`reconciling` -> `resolved` when rules pass.
- No new runtime dependency without a one-line justification in `STATE.md`. No dev dependency unless
  a task's own gate cannot run without it, and log it first.

## Style and safety

ESM, Node 24, plain JavaScript, two-space indent, single quotes, `node:`-prefixed builtins. Match the
surrounding file. Every error message names the thing that failed and the value that broke it. Complete
code only: no placeholders, no truncation, no empty `catch`, no arbitrary sleep (use the injectable
clock). Tests use `node:test`; titles carry `[REQ-ID]`.

Never print, log, commit or store a token. Do not open `REWIND-PROJECT-DETAILS.md`; P1-02 edits it only
through the throwaway script the task describes. Every test and gate run uses a throwaway DB under
`os.tmpdir()`; never run reset, demo or seam commands against a shared or live DB.

## Environment

Windows, Node 24, SQLite WAL, one process. No local Docker: the container seam runs in CI
(`npm run test:seam` is the native-process seam). Deploy is `fly deploy --remote-only`. npm scripts must
avoid bash-only syntax. Run `npm test` with a clean environment — an exported `ALLOW_RESET=false`
breaks `s11`.

## Where things are

`src/` server, gateway, rules, repair, receipt, tools · `migrations/` numbered, forward-only ·
`test/` in-process (`s01..s30` today; new files are additive) · `seam/` HTTP tests against a real
process or container · `scripts/` gate, seam runner, operator probes · `docs/` historical reference and
`docs/archive/` for superseded plans · `STATE.md` the only memory that survives a context reset.
