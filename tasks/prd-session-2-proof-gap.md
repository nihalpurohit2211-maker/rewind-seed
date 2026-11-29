# PRD: Rewind — Close the Session-2 Proof Gap

**Status:** draft · **Date:** 2026-11-29 · **Owner:** Nihal
**Source of truth for what happened:** `STATE.md`, `session-2/LOG.md`, `session-2/DECISIONS.md`
**Not a code PRD.** Most acceptance criteria here are "run the gate that was skipped." The blocker is environment, not implementation.

---

## 1. Introduction / Overview

Session 2 took Rewind from prototype to `v1.0.0-prod`. It finished. `STATE.md ## resume` says `DONE`, all 23 tasks are PASS or SKIPPED, and the clean-clone gate is green: 89 in-process tests, `mcp-smoke 4/4`, `golden: ok`, seam `pass 10 / fail 0`.

So there is nothing to fix in the sense of a broken gate. What session 2 left behind is a **proof gap plus three unproven workarounds and two journal defects**. This PRD closes those, in that order of value.

The central problem: four tasks were SKIPPED for one reason — this Windows host has no Docker and no flyctl. Everything downstream of them is written but never executed. The README's claim "deployable by construction" is currently an assertion about files that exist, not about a container that ran.

---

## 2. Goals

- Execute the four SKIPPED gates on a host that has Docker and flyctl, or record a permanent, explicit reason they will never run.
- Prove the three Windows workarounds behave correctly on Linux, or replace them with something that does.
- Make the release reproducible: a stranger can re-run the clean-clone gate exactly as written.
- Repair the two journal defects so the audit trail matches `AGENTS.md`'s own rules.
- Remove the dead prompt file so the root has one cold-start prompt, not three.

---

## 3. What is actually true right now

Stated plainly, because the PRD depends on it.

### 3.1 Nothing is broken

| Check | State | Evidence |
|---|---|---|
| All tasks resolved | 19 PASS, 4 SKIPPED, 0 BLOCKED | `STATE.md ## tasks` |
| In-process tests | 89 pass, 0 fail | `LOG.md` T-P5.2 |
| MCP smoke | 4/4 | `LOG.md` T-P5.2 |
| Golden transcript | ok | `LOG.md` T-P5.2 |
| Seam suite (process mode) | 10 pass, 0 fail | `LOG.md` T-P5.2 |
| Working tree | clean | `git status --short` empty |
| Release tags | `v1.0.0-prod`, `ck-3` | `git tag` |

### 3.2 The four SKIPPED tasks

| Task | Gate that never ran | Why |
|---|---|---|
| P0.2 | Linux `npm ci` in a container | `DOCKER=absent` (D-012) |
| P4.1 | `docker build` + config probe | `DOCKER=absent` (D-012) |
| P4.2 | `npm run test:seam:container` | `DOCKER=absent` (D-012) |
| P4.3 | `seam/post-deploy.mjs` against a live URL | `FLY=absent` (D-046) |

`DEPLOY_URL=PENDING_HUMAN`. No live `/health` has ever been read.

### 3.3 Three workarounds that are load-bearing and Linux-unproven

| Decision | What it does | Why it is risky |
|---|---|---|
| D-011 | `scripts/gate.mjs` replaces `scripts/gate.sh` because bash is absent | Two implementations of the same gate semantics can drift. Every session-2 gate ran through `gate.mjs`, so the POSIX path is untested. |
| D-031 | Dev-only `POST /__shutdown` because Windows cannot deliver a catchable SIGTERM | A test-only HTTP surface that must never appear in production. Guarded by `config.env !== 'production'`, but that guard has only been exercised on Windows. |
| D-049 | `"gypfile": false` hand-added to the `better-sqlite3` lock entry | Pins behaviour of a lockfile field a different npm version may ignore or strip. `npm install` removes it again (D-049 records this). |

### 3.4 Two journal defects

1. **D-022 and D-042 exist only in `STATE.md ## deviations`.** Every other decision lives in `session-2/DECISIONS.md`. `AGENTS.md` says the journal holds "every choice not already in `PLAN.md` §3", and `DECISIONS.md` is append-only and never rewritten — so these two are now the only decisions a resume cannot find where it is told to look.
2. **The P5.2 gate is not reproducible as written.** It clones `--branch task/p52` (D-048). That branch no longer exists: `git branch -a` shows only `main` and `prod-hardening`, both at `6559974`. Re-running the gate today fails at the clone.

### 3.5 Dead file in the root

Three prompt files: `EXECUTE-PROMPT.md` (the cold-start prompt for `PLAN.md`), `agent.md` (overnight rules for `OVERNIGHT-SPEC.md`), and `promt.txt` — a near-duplicate of `agent.md` with a misspelled filename. `promt.txt` is unreferenced by any document and its typo invites someone to treat it as load-bearing.

---

## 4. User Stories

### US-001: Prove the container path actually runs

**Description:** As the person who will deploy this, I want the four SKIPPED gates executed on a host with Docker, so that "deployable by construction" is a fact and not a file listing.

**Acceptance Criteria:**
- [ ] `docker version` succeeds on the execution host; `STATE.md ## env` records `DOCKER=present`
- [ ] P0.2 gate passes: `npm ci` in `node:24-bookworm-slim` prints `sqlite-1`
- [ ] P4.1 gate passes: `docker build -t rewind:local .` succeeds and the config probe prints `cfg-8080`
- [ ] P4.2 gate passes: `npm run test:seam:container` → `pass 10`, `fail 0`
- [ ] `STATE.md ## tasks` flips P0.2, P4.1, P4.2 from SKIPPED to PASS with real shas
- [ ] If any gate fails, the failure is root-caused in `STATE.md ## failures` and the task is BLOCKED, not silently re-skipped

### US-002: Prove or retire the three Windows workarounds

**Description:** As a maintainer, I want each workaround exercised on Linux, so I know whether it is a portability fix or a Windows-only crutch.

**Acceptance Criteria:**
- [ ] `scripts/gate.sh` runs the P5.2 gate command on Linux and produces the same verdict as `scripts/gate.mjs` on the same commit
- [ ] A POSIX run confirms `POST /__shutdown` returns 404 when `REWIND_ENV=production`
- [ ] A POSIX run confirms SIGTERM alone produces `server.shutdown.complete` and exit 0, with no reliance on the shutdown route
- [ ] `npm ci` on Linux succeeds from the committed lockfile containing `"gypfile": false`
- [ ] Each result is recorded as a new `D-0NN` entry in `session-2/DECISIONS.md`

### US-003: Make the release re-runnable

**Description:** As a reviewer, I want to run the clean-clone gate exactly as `PLAN.md` P5.2 writes it, so the release proof is reproducible rather than historical.

**Acceptance Criteria:**
- [ ] A branch or tag exists that the P5.2 gate can clone by name, or the gate command is corrected to a ref that does exist
- [ ] The corrected command is recorded in `STATE.md ## deviations` with the reason
- [ ] Re-running it produces `pass 89`, `mcp-smoke: 4/4`, `golden: ok`, `pass 10`, `fail 0`
- [ ] `PLAN.md` is not edited (it is frozen; deviations go in `STATE.md`)

### US-004: Repair the two journal defects

**Description:** As a resume, I want every decision in `DECISIONS.md`, so the append-only journal is complete and `AGENTS.md`'s rule holds.

**Acceptance Criteria:**
- [ ] `D-022` is appended to `session-2/DECISIONS.md` in the standard seven-field shape, sourced from `STATE.md ## deviations`
- [ ] `D-042` is appended the same way
- [ ] Both entries cross-reference `STATE.md ## deviations` as their origin
- [ ] No existing entry is rewritten (append-only)
- [ ] `STATE.md ## deviations` keeps its lines; the journal copies them, it does not move them

### US-005: Remove the dead prompt file

**Description:** As anyone opening this repo, I want one cold-start prompt, so I do not have to work out which of three files is authoritative.

**Acceptance Criteria:**
- [ ] `promt.txt` is deleted
- [ ] `grep -rn "promt.txt"` across the repo returns nothing
- [ ] `EXECUTE-PROMPT.md` and `agent.md` remain, and each states in its first paragraph which spec it drives
- [ ] `README.md` is unchanged (it does not reference any of the three)

---

## 5. Functional Requirements

- **FR-1:** The execution host must have Docker and flyctl, or the PRD's US-001 and US-002 are deferred with a recorded reason rather than attempted.
- **FR-2:** Every gate must be run through the repo's own gate helper (`scripts/gate.mjs` or `scripts/gate.sh`), never by eyeballing output.
- **FR-3:** A gate that fails twice must follow `PLAN.md` §0.1 step 6: `git reset --hard HEAD`, run the task's rollback, mark BLOCKED, continue.
- **FR-4:** `STATE.md` must be updated in the same commit as each task's work, per D-016 (task commit, then a separate `chore(state): record <id>` commit).
- **FR-5:** `PLAN.md` must not be edited. Reality disagreeing with it goes in `STATE.md ## deviations`.
- **FR-6:** `test/s01..s11` and `GOLDEN/demo.txt` must not be edited to make a gate green.
- **FR-7:** `session-2/DECISIONS.md` is append-only. US-004 adds entries; it never rewrites one.
- **FR-8:** No new dependency may be added to satisfy any story here.

---

## 6. Non-Goals (Out of Scope)

- **Not a rewrite of session 2.** Nothing here reopens a PASS task.
- **Not a Fly deploy if no account exists.** US-001 covers the container; P4.3 needs a Fly account and is deferred unless one is available.
- **Not a fix for `D-049`.** The lockfile field is proven or retired in US-002, not redesigned.
- **Not a CI service.** `npm run verify:all` remains the CI, per `PLAN.md` §9.
- **Not a documentation pass.** `README.md`, `DEMO.md` and `JUDGE.md` passed `check-docs` and are not in scope.
- **Not new rules, scenarios, or a third f1 alert.** `INV-TAX-BASE` passes by construction and stays that way.
- **Not a UI.** The interface is the chat and the terminal transcript.

---

## 7. Design Considerations

- The four SKIPPED tasks are ordered by dependency: P0.2 → P4.1 → P4.2 → P4.3. Each blocks the next.
- US-002 depends on US-001 having a working Linux environment; it cannot run first.
- US-003 and US-004 are independent of everything else and can be done today, on this host, with no Docker.
- US-005 is a one-line deletion and can go first.

Suggested order: **US-005 → US-004 → US-003 → US-001 → US-002 → (P4.3 if a Fly account exists)**.

---

## 8. Technical Considerations

- `scripts/gate.mjs` and `scripts/gate.sh` must agree. The gate uses whole-token matching so `pass 1` is not satisfied by `pass 10`; that semantic is the thing to compare, not the exit code alone.
- The container harness (`seam/harness.mjs`, `MODE==='container'`) bridges host files via `docker cp` and a read-only mount (D-045). That bridge has never executed. Expect it to be the first thing that breaks in P4.2.
- `POST /__shutdown` is guarded by `config.env !== 'production'` and requires the admin bearer (D-031). The POSIX check in US-002 must confirm the 404 in production, not just that SIGTERM works.
- The `gypfile: false` field is validated by `npm ci` against `package.json` without complaint today. A different npm major may behave differently; record the npm version alongside the result.
- `D-048` records that the P5.2 gate clones `--branch task/p52` because a bare `git clone .` from a worktree proves the wrong branch. That reasoning is still correct; only the ref name is stale.

---

## 9. Success Metrics

- 4 of 4 previously-SKIPPED tasks either PASS with a real gate result or are BLOCKED with a root cause in `STATE.md ## failures`.
- 0 tasks remain SKIPPED for a reason that a different host could fix.
- 3 of 3 Windows workarounds have a recorded Linux verdict.
- The P5.2 gate command runs to green from a fresh clone, today.
- `DECISIONS.md` contains every `D-0NN` referenced by `STATE.md` and `LOG.md`.
- `grep -c "promt.txt" -r .` returns 0.

---

## 10. Open Questions

1. **Is there a Docker host available?** Without one, US-001 and US-002 cannot start. Options: install Docker Desktop on this machine, use a Linux VM, or use a remote builder.
2. **Is there a Fly account?** If not, P4.3 stays SKIPPED permanently and `DEPLOY_URL=PENDING_HUMAN` becomes the documented end state rather than a pending item.
3. **Should `task/p52` be recreated as a tag, or should the gate be corrected to `prod-hardening`?** A tag is more durable; a corrected command is more honest about what was actually released.
4. **Should `D-022` and `D-042` be moved out of `STATE.md ## deviations` once copied?** No — `## deviations` is the record of where reality disagreed with `PLAN.md`, and the journal is the record of why. They are different things and both should exist.
