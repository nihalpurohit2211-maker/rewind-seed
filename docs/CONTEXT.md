# CONTEXT — the pack, the job, and what must be true at the end

**This file is the requirements half of the handoff.** `transfer.md` is the knowledge: everything
about Rewind as it exists. This file is the brief: what it is for, what must be built on top of it,
what may never change, and what the output of your planning must look like.

Read `transfer.md` first, completely. Then read this. Then plan.

---

## 1. What you are holding

Four documents. Each has one job, and they do not overlap on purpose.

| File | What it contains | Read it when |
|---|---|---|
| `transfer.md` | Everything: the story, the schema, the seed, the scenarios, the seven rules, alerts, attribution, repair, counterfactual, receipt, transcript, nine tools, all numbers, all decisions, all known bugs, the environment | First, in full. This is the source of truth |
| `CONTEXT.md` | This file: the job, the hard requirements, the non-negotiables, the definition of done, the shape of the plan you must produce | Second, in full |
| `SPINE.md` | A five-hour operational sequence for finishing the prototype: verify, harden, deploy, connect, submit | Only if you need the human's near-term sequence. It is a subset of what you are planning |
| `rewind-case-file.pdf` | The argument for a judge: why the problem exists, why audit logs fail, the arithmetic, the schema, the jury questions | Only for tone and the reasoning behind decisions. Do not mine it for requirements |

**A note on conflict.** `transfer.md` §19.4 records a real disagreement between two source documents
about the f3 counterfactual. That kind of disagreement is expected, and the rule is: never resolve one
silently. Name it, show both readings, pick one, and say why.

---

## 2. The job

Take Rewind from "works on one machine, proven by 49 tests and a transcript" to **a production-ready
system that a stranger can run, deploy, and trust**.

Concretely, that means planning and specifying:

1. **The service.** An MCP-first server: the nine tools are the interface, the HTTP transport is the
   official SDK, the process is deployable and restartable, the database is persistent.
2. **The hardening.** The four known defects in `transfer.md` §19 — repair atomicity, the two receipt
   edge cases, and the f3 decision — closed with tests that would have caught them.
3. **The substrate.** Configuration from the environment, schema migrations, token handling that is not
   a plaintext token table, structured logs, a health surface, graceful shutdown, and explicit
   transaction boundaries.
4. **The proof.** Acceptance tests that run against the deployed shape, not in-process: a full
   repair cycle over HTTP, a tampered-ledger test, a restart test, an unauthorised-write test, and a
   concurrency test.
5. **The human artifacts.** A README that states the limits, a three-minute demo script, and a
   six-question judge brief.

You are not being asked to write the code now. You are being asked to produce a **plan** that a model
or an engineer can execute unattended, without asking questions, and without silently dropping a
requirement.

---

## 3. Hard requirements

These are requirements, not suggestions. A plan that omits one is incomplete.

**R1 — MCP first.** The nine tools in `transfer.md` §15 are the product surface. `initialize`,
`tools/list` and `tools/call` must work in both protocol eras, and `tools/list` must answer without a
prior `initialize`. No REST API is added alongside it in this phase.

**R2 — The official transport.** Replace the hand-rolled handler with the official Node SDK
(`@modelcontextprotocol/server`, `createMcpHandler`). One file changes; every tool definition stays in
`src/tools.js`. Record that this breaks the one-dependency rule and say what the new dependency set is.

**R3 — Deployable by construction.** A Dockerfile that builds on Linux with a clean `npm ci`, a
persisted volume for the database, the port and bind address from the environment, a health endpoint,
a graceful shutdown, and a proven restart that preserves the world, the ledger and the alerts.

**R4 — Configuration, not literals.** Database path, port, host, log level, token secret, and any
scenario switch come from the environment with documented defaults. Nothing is hard-coded to a path on
someone's laptop.

**R5 — Schema migrations.** A versioned migration path. The current "apply the schema only when there
are no user tables" rule is a data-loss footgun and must not survive into production.

**R6 — Token handling.** Tokens hashed at rest, rotatable, scoped per agent, and every rejected write
logged with the reason. The six seeded tokens in `transfer.md` §6.1 are demo fixtures and must be
marked as such.

**R7 — All four known defects closed.** Repair in a single transaction with a mid-repair failure test;
`mintReceipt` throwing on an empty or inverted window; the `prev_hash` link checked when the
predecessor exists; and an explicit, recorded decision on the f3 counterfactual with a test.

**R8 — Integrity on demand.** A way to answer "is the ledger intact right now" over the whole chain
without minting a receipt, exposed as a read tool or a health field.

**R9 — Concurrency and durability.** WAL on, one writer, a busy timeout, explicit transaction
boundaries, and a documented answer to "two agents write the same field at once".

**R10 — Tests at the seams.** Over HTTP, against the deployed shape: full repair cycle, tampered ledger,
restart survival, unauthorised write, and concurrency. Plus the existing 49 in-process tests staying
green.

**R11 — The human artifacts.** README with the honest limits; a three-minute demo script in six beats;
a six-question judge brief. Written, not implied.

---

## 4. Non-negotiables

These may never change. They are what makes the claim true.

- **No LLM in detection, attribution or repair.** Deterministic rules only. A model may ask; it may
  never decide.
- **Money is integer rupees.** No floats. Rates live on the purchase order as data; no rule contains a
  literal rate.
- **The ledger is append-only.** No updates, no deletes, ever. Repairs are new rows.
- **Identity comes from the token.** Never from a caller-supplied id.
- **Attribution blames `first_bad_seq`**, never the last writer.
- **The counterfactual arithmetic stands:** 19 writes = 15 preserved + 3 recomputed + 1 repaired + 0
  lost. The repaired write is never counted as preserved.
- **The payment is never rewritten.** It is flagged, named as a downstream consequence, and left for a
  human to re-issue.
- **Only two alerts fire on f1.** `INV-TAX-BASE` passes by construction. Do not add a third.
- **No dashboard, no UI.** The interface is the chat and the terminal transcript.
- **The demo numbers are the contract:** BillingBot, seq 10, confidence 1.0, receipt 32 rows, tamper at
  seq 12 fails at seq 12.

---

## 5. Environment and constraints

- Node 24 LTS, ESM, no TypeScript, no build step unless you argue for one explicitly.
- One dependency today (`better-sqlite3`). The SDK transport adds more; state the full set.
- SQLite only. No Postgres, no queue, no multi-service compose.
- Linux is the production target; Windows is where the prototype lives.
- The judge sees a three-minute demo and a chat. Every requirement should be traceable to something
  visible in that demo, or to a test that backs it.
- Assume a capable but literal executor: it does exactly what the plan says and will not infer a
  missing step. Ambiguity becomes a bug, so write the plan for that reader.

---

## 6. Definition of done

The plan is complete when a reader can answer all of these from the plan alone:

1. What is being built, in what order, and what each step proves?
2. Which exact file each task creates or changes?
3. What command decides whether the task passed, and what output proves it?
4. What is committed, with what message, and what happens on a second consecutive failure?
5. How does the system get deployed, and how is survival across a restart verified?
6. What are the five tests that prove the claim at the seams, and what do they assert?
7. Which requirements in §3 are covered by which phase, with no gaps?
8. What was deliberately left out, and why?
9. Which contradictions in the source documents were found, and how were they resolved?
10. What is the one thing that, if it fails, means the whole thing should stop?

---

## 7. How the output must be shaped

A single file, `PLAN.md`, with this shape. Deviating from it makes the plan unusable.

```
# title, one line of scope, one line of premise
## 0. How to use this plan          (the loop, the gate discipline, the stop rule)
## 1. Current state                 (what exists, what is proven, what is not)
## 2. Target state                  (what "done" means, in testable sentences)
## 3. Decisions to settle first     (each contradiction, the choice, the reason)
## 4. Phase map                     (table: phase, goal, tasks, gate, est)
## 5. Phases                        (one section per phase; tasks numbered P<phase>.<n>)
## 6. Acceptance tests              (the seam tests, each with the assertion it makes)
## 7. Deployment and operations      (image, volume, env, health, restart, rollback)
## 8. Requirement traceability       (R1..R11 → phase.task, no gaps)
## 9. Explicit non-goals             (what is out, and the sentence that says why)
## 10. Risk register                 (risk, likelihood, impact, mitigation, early signal)
## 11. Definition of done            (the checklist a reviewer runs at the end)
## 12. First ten commands            (what the executor runs in its first hour)
```

Every task inside §5 must carry, in this order, without exception:

- **id** — `P3.4`
- **goal** — one sentence, no "and"
- **files** — exact paths created or modified
- **build** — what to write, specific enough that two engineers would produce the same thing
- **gate** — the single command that decides pass or fail
- **expect** — the literal output or assertion that proves it
- **commit** — the exact commit subject
- **rollback** — what to do if the gate fails twice
- **est** — minutes
- **blocks** — which later task ids depend on it

The plan must be **executable in order, top to bottom, with no gaps and no forward references**. If
task P4.2 needs something, it must be built by a task before it.

---

## 8. Boilerplate is expected, not optional

The executor will not invent things. Include the actual content, not a description of it, for:

- `package.json` (scripts, engines, dependencies with versions)
- `Dockerfile` and `.dockerignore`
- a deployment manifest (Fly.io `fly.toml`, or whatever the plan chooses — say which and why)
- `.env.example` with every variable and its default
- the migration runner and the first migration
- the MCP handler skeleton (both protocol eras)
- the health endpoint's response shape
- the structured log line shape
- the test harness for the seam tests (how the server is started, how the DB is reset, how it is torn
  down)
- the README skeleton with the limits section already worded

If a snippet is long, give the shape and the exact function signatures, and mark it
`[full listing in P<n>.<m>]`. Never write "add appropriate error handling" — say which errors, which
codes, which messages.

---

## 9. Efficiency rules for you, the planner

- No preamble, no restating this brief, no summary of `transfer.md`.
- Tables over prose wherever the content is tabular.
- Never repeat a number that is already correct in `transfer.md`; cite it (`§17`) instead.
- Do not pad estimates. If a task is five minutes, say five.
- Prefer fewer, larger tasks with one gate each over many small ones with many gates.
- If the whole plan will not fit in one response, emit it in numbered parts, each starting with
  `## PART <n> of <m>` and repeating nothing. Do not drop a section to fit.
- When you are unsure between two designs, pick the one with fewer moving parts, and write one line
  saying what you gave up.
