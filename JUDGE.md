# Rewind — judge brief

Six questions, six answers. Each answer ends with the command that proves it.

### Q1 — Why not an audit log or event sourcing?

An audit log records what changed but not which change was wrong, and event sourcing gives history and replay without naming the first bad write. Rewind evaluates seven rules on every write and blames the first write that breaks a rule, so attribution is a verdict, not a log. Prove it with `npm run demo`.

### Q2 — How do you know it was seq 10, not seq 14?

Attribution names the first write that breaks a rule: INV-QTY-MATCH passes at seq 6 and fails at seq 10, while PayBot's later writes at seq 14 and seq 28 touch the same invoice but not the rule that broke first. `attribution.js` proves a prior ledger row exists for the entity before `first_bad_seq` and that this write stands alone; it does not replay the rule over history. The evaluation is deterministic, so the same world always names the same seq. Prove it with `node --test seam/01-repair.seam.mjs`.

### Q3 — What happens when two agents write the same field at once?

SQLite serialises every write through one immediate transaction with a busy timeout, so concurrent writers take turns and both rows survive with last-writer-wins on the value. The first bad write is still attributable after the race. Prove it with `node --test seam/05-concurrency.seam.mjs`.

### Q4 — Can the ledger be edited?

Append-only triggers block UPDATE and DELETE through SQL, and the sha256 hash chain detects an edit to the file, naming the tampered seq. Someone with file access can still rewrite the whole chain consistently, so record `head_hash` from `/health` somewhere you trust to anchor it. Prove it with `node --test seam/02-tamper.seam.mjs`.

### Q5 — Why is the payment not fixed?

The payment is never rewritten: ₹95,580 left an account, and silently restating it is worse than the original error. Rewind flags it, names it as a downstream consequence, and leaves a human to re-issue. Prove it with `node --test test/s11.test.js`.

### Q6 — What does a restart do, and what does production mean here?

The database is one SQLite file with WAL on and a busy timeout, so a restart against a persistent disk re-opens the same world and the ledger, alerts and agents survive. On Render, the free-tier single-container deployment uses an ephemeral `/data` disk that idempotently re-seeds on restart, probes `/health?deep=1` to verify the full hash chain on every health check, and handles graceful SIGTERM, with no high availability and no horizontal scale. The server serves a landing page at `/`, a zero-JS walkthrough at `/console`, and a read-only `/proof`, refuses a disallowed `Origin` or `Host` with `403` (the platform probe `GET /health` is exempt so internal health checks can reach it; every other path enforces the allowlist), and gates `run_scenario` and `reset_demo_data` behind `ALLOW_RESET`. Prove it with `node --test seam/03-restart.seam.mjs`.
