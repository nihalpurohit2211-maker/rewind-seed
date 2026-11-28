# Session 2 — decisions
Append only. Only choices that are not already in PLAN.md §3. If one contradicts the plan, it also goes in STATE.md `## deviations`.

<!-- template
- D-001 — <title> (<task id>)
  - context: <what forced a choice>
  - options: <a> | <b> | <c>
  - chose: <one>
  - because: <one line, including the strongest counter-argument>
  - gave up: <what this makes impossible later>
  - reversible: yes | no (<how>)
-->

- D-011 — gate.mjs replaces gate.sh on Windows (P0.1)
  - context: `bash` is absent on this Windows machine, so the plan's `scripts/gate.sh` cannot run.
  - options: port gate.sh to ESM | require Git Bash | skip the gate | use npm scripts only
  - chose: `scripts/gate.mjs` with identical whole-token semantics; keep `scripts/gate.sh` for POSIX.
  - because: the gate must run here with no new tooling; counter-argument: two implementations can drift.
  - gave up: a single shared gate implementation.
  - reversible: yes (delete gate.mjs when bash is available).

- D-012 — docker absent, P0.2 SKIPPED (P0.2)
  - context: `docker version` fails; P0.2 needs a Linux container to prove `npm ci`.
  - options: skip and record absent | install docker | use a remote builder now | mark BLOCKED
  - chose: `DOCKER=absent`, P0.2 SKIPPED, take the plan's SKIPPED paths for P4.2/P4.3.
  - because: no docker here and installing it is out of scope; counter-argument: Linux install proof slips to P4.2.
  - gave up: early proof that `npm ci` works on Linux.
  - reversible: yes (run the gate later when docker exists).

- D-013 — archive session-1 artifacts (P0.1)
  - context: `report.md` and `session-rewind-1.md` clutter the repo root.
  - options: leave at root | move to `docs/session-1/` | delete
  - chose: move both to `docs/session-1/`; keep `docs/session-1-export.md` where it is.
  - because: keeps the root clean while preserving history; counter-argument: adds a nested docs directory.
  - gave up: nothing functional.
  - reversible: yes (move back).

- D-014 — `.opencode/` is gitignored (P0.1)
  - context: `.opencode/` holds orchestrator worktrees/state, not product code.
  - options: track it | gitignore all of `.opencode/` | gitignore only `worktrees/`
  - chose: add `.opencode/` to `.gitignore`; keep `session-2/` and `STATE.md` tracked.
  - because: worktrees are machine-local and must not leak into history; counter-argument: shared PLAN/HANDOFF copies are no longer versioned.
  - gave up: versioning orchestrator scaffolding.
  - reversible: yes (remove the ignore line).
