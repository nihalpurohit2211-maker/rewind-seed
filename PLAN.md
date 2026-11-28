# PLAN.md — Rewind: prototype → production

**Scope:** harden, deploy and prove Rewind (nine MCP tools, SQLite, one container). **Premise:** the claim (who broke what, at which write, repaired at field level, receipted) is already true in-process (T§20); this plan makes it true on a stranger's machine, across restarts, tampering and concurrency.

---

## 0. How to use this plan

**Human, once:** put `PLAN.md`, `AGENTS.md`, `transfer.md`, `CONTEXT.md`, `CLAUDE-PROMPT.md` in the repo root, then paste `EXECUTE-PROMPT.md` in a fresh session (it assumes `AGENTS.md` and `STATE.md` carry the persistent state, so a new session costs ~1 page to start). Executor needs shell, git, Node 24, network. Docker and flyctl are optional (P0.2, P4.3). `T§n` = `transfer.md` section n; `C§n` = `CONTEXT.md` section n. After P0.1 both live in `docs/`; read them there.

### 0.1 The loop (strictly sequential, one task at a time)

1. Read the task, every file it names, and the cited `T§` sections. For tasks marked ◆ first append a numbered plan (assumptions, trade-offs, side effects) to STATE.md.
2. Build exactly what `build` says. Complete code only: no placeholders, no empty `catch`, no sleeps (poll with a deadline).
3. Gate: `bash scripts/gate.sh "<command>" "<expect 1>" "<expect 2>" …`. Pass = exit 0 and every expect string present as a whole token.
4. Pass → `git add -A && git commit -m "<commit>"`; update STATE.md in place (one line per task: id, status, short sha). Update `## resume` to the next task id. Append the `session-2/LOG.md` entry (§0.3) in the same commit as the task.
5. Fail → read the real error, log a one-line root-cause hypothesis under `## failures` in STATE.md, fix, rerun. Never re-apply a fix already logged as failed.
6. Second consecutive failure of the same gate → `git reset --hard HEAD`, run the task's `rollback`, mark BLOCKED, skip every task in its `blocks` chain, continue with the next independent task.

### 0.2 Session mechanics (this plan is ~12 hours; treat it as one long session)

- **STATE.md is the memory, not your context window.** After every commit it must be sufficient, alone, to resume: current task, next command, env findings, deviations, decisions changed.
- **Read narrowly.** Read only the files a task names, and cited `T§` sections only. Never re-read PLAN.md in full after the first pass; re-read §0, §3 and the current task. For a large file, `sed -n '120,260p' file` rather than `cat`.
- **Commit every task.** Recovery after any interruption is `git log --oneline` + STATE.md, never re-derivation.
- **Sitting boundaries:** after P1.9, after P4.1, after P5.2. At each: `git status --short` empty, `git tag ck-<n>`, one line in STATE.md `## resume`, and a `## Checkpoint` block in `session-2/LOG.md` (§0.3). Never end a sitting with an uncommitted half-task.
- **Never edit PLAN.md.** If reality contradicts it, write the deviation in STATE.md under `## deviations` (what the plan said, what is true, what you did instead) and continue. A plan that is silently rewritten cannot be audited.
- **Numbers are the contract.** If a gate's `pass N` is off by exactly the tests you added, recount — do not edit assertions. If it is off by anything else, stop and read the failing file.
- **Context-pressure rule:** if you have read more than ~15 files without a commit, you are off-plan. Go back to the last commit and the current task.

### 0.3 Session record (every task, without exception)

`session-2/` holds the history of *why*; `STATE.md` holds *where*. Never mix them: anything needed to resume lives in STATE.md only, and the journal never contains a fact you cannot work without.

| File | Holds | Written |
|---|---|---|
| `session-2/LOG.md` | one entry per task: id, status, gate result, sha, one line of what happened, next task | after every task's commit |
| `session-2/DECISIONS.md` | numbered `D-0NN` blocks for every choice **not already in §3**: context, options, chose, because, gave up, reversible | when the choice is made, before the code |
| `session-2/THINKING.md` | the ◆ task's numbered plan, and the root cause of each failed gate | before a ◆ task; after every failed gate |

Cadence beyond that: a `## Checkpoint` block in LOG.md at each sitting boundary (after P1.9, P4.1, P5.2) — tasks done, gates green, BLOCKED list, remaining estimate, next command — and a one-line `- t+30:` note every 30 minutes spent inside one task, so a killed session still shows where it died.

Append only: never rewrite or delete an entry. If an entry contradicts PLAN.md, the deviation also goes in `STATE.md ## deviations`. Cost control: 6 lines per LOG entry, 20 per THINKING task, no code, no restating the task. Write during work; read only when resuming after an interruption (`STATE.md ## resume` first, the journal as fallback). A new session creates `session-<n>/` from the same three templates and records `SESSION_DIR=session-<n>` in `STATE.md ## env`.

### 0.4 Fixed points

**Frozen:** `test/s01..s11` and `GOLDEN/demo.txt`. Never edit them to go green. Only exception: the tamper-test edits named in P1.9. Scenario seq numbers are the contract (T§21.10).
**STATE.md** headings, exactly: `## tasks`, `## failures`, `## env`, `## resume`, `## deviations`.
**STATE.md `## env`** holds only `KEY=value` lines: `DOCKER`, `NEEDS_BUILD_TOOLS`, `FLY`, `SDK`, `SCHEMA_BRIDGE`, `SESSION_DIR`, `DEPLOY_APP`, `DEPLOY_URL`.
**Tags:** ◆ = write a plan first. **[CORE]** = the claim itself.
**Stop rule (the one failure that ends the run):** a [CORE] task (P1.4, P1.5, P1.6, P3.2) BLOCKED → STOP and report STATE.md. If f1 cannot reproduce seq 29–32, `15/3/1/0` and a 32-row verified receipt, the claim is false and nothing else matters.
**Cut order if time runs out:** P4.3 → P2.1 (use its fallback) → P5.1 prose. Never cut P1.4–P1.6 or P3.2.

---

## 1. Current state

- **Exists and proven (T§20):** schema, seed, gateway with hash chain, 7 rules, alerts, 3 scenarios, attribution, repair+counterfactual, receipt, 8-section transcript, 9 tools over a loopback hand-rolled JSON-RPC, 49 tests, `mcp-smoke 4/4`, `golden: ok`, 11 gate tags. Demo contract: BillingBot, seq 10, 1.0, repair seq 29–32, `15/3/1/0`, receipt 32 rows, tamper seq 12 (T§14, T§17).
- **Not built:** deploy, SDK transport, auth beyond static tokens, migrations, observability, concurrency handling, restart proof, backups, human artifacts (T§20). **Known defects:** repair not atomic (T§19.1), receipt edge cases (T§19.2), f3 counterfactual undecided (T§19.4), install landmine (T§19.3).

## 2. Target state (each sentence is gated)

1. A fresh Linux clone runs `npm ci && npm run verify:all` green (P5.2).
2. The image builds from clean and runs from env vars only (P4.1, P4.2).
3. After SIGTERM and after SIGKILL, restart on the same volume yields identical ledger rows, head hash and alerts (P3.3, P4.2, P4.3).
4. f1 over HTTP reproduces the demo contract (P3.2).
5. A tampered row at seq 12 is reported as broken at 12 by the server and by an offline verifier (P3.2).
6. No write tool succeeds without the secret; every rejected write logs a reason; no secret appears in logs (P2.2, P3.4).
7. 20 parallel rollbacks produce exactly one repair; 200 cross-process writes leave a contiguous intact chain (P3.4).
8. Ledger rows cannot be UPDATEd or DELETEd without dropping a trigger, and tampering is still detected (P1.9, P3.2).
9. Tokens are hashed at rest, rotatable, and never written to the ledger (P1.8).
10. README, demo script and judge brief exist and pass a check (P5.1).

## 3. Decisions to settle first

| # | Conflict / gap | Decision | Why | Gave up |
|---|---|---|---|---|
| D1 | SDK package and surface unverified in the brief (T§15, T§24.1) | **Verified 2026-11-28:** `@modelcontextprotocol/server` is real (v2.4.0, the 2026-07-28 revision; replaces v1 `@modelcontextprotocol/sdk`). `createMcpHandler(factory, options?)` takes a **factory returning a fresh `McpServer`** and returns a handler whose `handler.fetch(Request) → Response` serves the modern revision and, by default, falls back to stateless 2025-era serving. P2.1 still spikes the installed version and records the exact signatures in `docs/sdk-notes.md`; if the installed surface differs, follow `docs/sdk-notes.md`, not this row | A plan that guesses an API dies at hour six | Nothing |
| D2 | f3 counterfactual: spec `17/1/0` vs build report `15/1/0` (T§19.4) | **`15/1/1/0`**: preserved = window − recomputed − repaired; f3 window 17 → 17−1−1=15. Same formula as f1 (19−3−1). Plus an identity test over f1/f2/f3 | The literal 17 contradicts f1's definition | The spec's 17 |
| D3 | Non-negotiable "no deletes ever" vs `reset_demo_data` / `run_scenario` which rebuild the world | Append-only enforced by triggers. Reset = `VACUUM INTO` archive, then one transaction that drops triggers, wipes, re-seeds, recreates triggers; only when `ALLOW_RESET=true`; keep newest 5 archives | The demo needs reset; the ledger of an epoch is never silently edited | In-place reset convenience |
| D4 | Tokens "hashed at rest" (R6) vs `ledger.authority` = "token id" (T§5); if it holds the plaintext token, the ledger leaks it forever | Store tokens as `h1:<HMAC-SHA256 hex>`; `authority` = first 15 chars of that hash (`h1:`+12 hex). Frozen tests asserting a literal authority value may change only that assertion; log in STATE.md | A hashed table plus a plaintext ledger is theatre | Old rows in legacy DBs keep the old authority (cannot scrub an append-only ledger; rotate tokens) |
| D5 | Brief never says who authenticates MCP callers; a public `reset_demo_data` is an open wound | Five write tools (`run_scenario`, `quarantine_agent`, `release_agent`, `rollback_agent`, `reset_demo_data`) need `Authorization: Bearer <ADMIN_TOKEN>` **or** the capability URL `POST /mcp/<ADMIN_TOKEN>` (for clients that only accept a URL). Reads, `initialize`, `tools/list` stay open, and this is stated in README limits. `MCP_WRITES=open` is the default outside production only | Smallest control that makes a public URL safe | Per-user identity, read privacy |
| D6 | Confidence 0.8 cannot occur with unique seq (T§10) | Keep same-entity + same-`at` (T§18.7), add a test, state it in README limits | A txn id changes the hash input and every frozen test | True batch semantics |
| D7 | "Loopback only" (T§15) vs a container | `HOST` env, default `127.0.0.1`; image sets `0.0.0.0` | Config, not a literal | — |
| D8 | R5 migrations vs "ten tables" | Version in `PRAGMA user_version`, no migrations table. Legacy prototype DB (v0, exactly the 10 baseline tables) is adopted as v1; any other v0 DB with tables is refused | Keeps the table count; kills the data-loss footgun | A visible history table |
| D9 | `MCP_PORT` (T§15) vs platform `PORT` | Read `PORT`, fall back to `MCP_PORT`, default 8790 | Fly/Render convention | — |
| D10 | `verifyReceipt` returns rows-examined on failure (T§19.2) | Keep `rows`, add `window` (= to−from+1) always | Additive, breaks nothing | — |
| D11 | R9 asks for "two agents write the same field at once" but no tool writes arbitrary fields | Documented answer: writes serialize (one process, `BEGIN IMMEDIATE`), `old` is read inside the transaction, so each row's `old` equals the previous row's `new`; last writer wins on the world value, both rows stay. Proven by cross-process `scripts/hammer.mjs` | Honest test of the real seam | Optimistic locking parameter |
| D12 | R2 breaks the one-dependency rule | Final prod set, exact: `better-sqlite3@13.2.0`, `@modelcontextprotocol/server` (v2, exact), plus `zod@^4` **only if** P2.1's recorded surface requires a Standard Schema for `registerTool` (D16). No dev dependencies; tests use `node:test`. `npm ls --omit=dev --all` output is pasted into `docs/sdk-notes.md` | State it, don't hide it | — |
| D13 | T§17 prints "79,200? No — 81,000" | Already settled: the scenario writes net 81000 directly. Do not "fix" | T§21.3 | — |
| D14 | Hosting | **Fly.io**, one machine, one volume, region `bom`, `--ha=false`. Two machines = two volumes = split brain | Volumes + remote Linux builder (proves T§19.3) | Render/Railway simplicity |
| D15 | SQLite durability | `journal_mode=WAL`, `synchronous=FULL`, `busy_timeout=5000` | Ledger integrity over throughput | Write speed |
| D16 | `src/tools.js` holds plain JSON Schema; the SDK registers tools with a Standard Schema | P2.1 records whether `registerTool` accepts the existing JSON Schema object. If yes, pass it straight through (`SCHEMA_BRIDGE=json`). If no, add `src/schema-bridge.js` (`toZod`) covering exactly the subset the nine tools use (string/integer/number/boolean/array/object, `properties`, `required`, `enum`, `description`, `default`) and a snapshot test proving `tools/list` output for all nine tools is unchanged (`SCHEMA_BRIDGE=zod`) | Tool definitions must stay in one file, and `tools/list` fidelity is what `mcp-smoke` asserts | A dependency we may not need |

## 4. Phase map

| Phase | Goal | Tasks | Gate | Est (min) | Proves |
|---|---|---|---|---|---|
| P0 | Lock baseline | P0.1–P0.2 | `npm run verify` green; clean Linux `npm ci` | 30 | Prototype is the stated starting point; install works on Linux |
| P1 | Close defects, build substrate (in-process) | P1.1–P1.9 | `npm test` → `pass 84` | 290 | Repair is atomic, receipts hold at the edges, f3 decided, chain verifiable, tokens hashed, ledger append-only |
| P2 | Real service | P2.1–P2.3 | `npm run verify` → `pass 89` | 115 | SDK transport (or documented fallback), auth, health, graceful shutdown |
| P3 | Seam tests | P3.1–P3.4 | `npm run test:seam` → `pass 10` | 150 | The claim holds over HTTP, under tamper, restart, attack, concurrency |
| P4 | Container + deploy | P4.1–P4.3 | `npm run test:seam:container` → `pass 10`; post-deploy check | 90 | The deployed shape survives a restart |
| P5 | Human artifacts + final | P5.1–P5.2 | `npm run verify:all` on a fresh clone | 55 | A stranger can run, deploy, trust |
| **Total** | | **23 tasks** | | **730** (≈12 h 10 m of executor time) | |

**Direct answers.**
- *Built first and why:* P0 locks the baseline, then P1 hardens in-process. Transport, container and seam tests all rest on atomic repair, migrations and config; a deploy that cannot restart safely is worth less than a hardened local build.
- *Defects closed:* repair atomicity → P1.4 · receipt empty/inverted window → P1.5 · receipt `prev_hash` link → P1.5 · f3 decision → P1.6. (Install landmine T§19.3 → P0.2, P4.1.)
- *Restart survival:* P3.3 (SIGTERM and SIGKILL, process), P4.2 (same, container + named volume), P4.3 (`fly apps restart`; `uptime_s` drops, `head_seq`/`head_hash` unchanged).
- *Five seam tests:* S1 full repair cycle, S2 tampered ledger, S3 restart survival, S4 unauthorised write, S5 concurrency (§6).
- *Stop failure:* S1 / the f1 contract.

## 5. Phases

### PHASE 0 — Baseline

### P0.1 [Lock the baseline]
- **goal:** Freeze the prototype as a verified starting point with a gate helper and state file.
- **files:** `scripts/gate.sh`, `STATE.md`, `session-2/LOG.md`, `session-2/DECISIONS.md`, `session-2/THINKING.md`, `docs/transfer.md`, `docs/CONTEXT.md`, `docs/CLAUDE-PROMPT.md`, `package.json`, `.gitignore`
- **build:** `git switch -c prod-hardening` (**the only place this branch is created**). `mkdir -p docs && mv transfer.md CONTEXT.md CLAUDE-PROMPT.md docs/`. Create `scripts/gate.sh`:
```bash
#!/usr/bin/env bash
# usage: bash scripts/gate.sh "<command>" "<expected token>"...
set -u
cmd="$1"; shift
out="$(bash -c "$cmd" 2>&1)"; code=$?
printf '%s\n' "$out" | tail -n 40
[ "$code" -eq 0 ] || { echo "GATE FAIL: exit $code"; exit 1; }
for s in "$@"; do
  # whole-token match: "pass 1" must not be satisfied by "pass 10"
  pat="(^|[^[:alnum:]_])$(printf '%s' "$s" | sed 's/[][\.*^$()+?{|]/\\&/g')([^[:alnum:]_]|$)"
  printf '%s' "$out" | grep -qE -- "$pat" || { echo "GATE FAIL: missing '$s'"; exit 1; }
done
echo "GATE PASS"
```
Create STATE.md with the five headings from §0.4, and write `SESSION_DIR=session-2` under `## env`. `session-2/` already exists from the planning session — **append to it, never overwrite or reformat it**. If it is missing, create the three append-only files with this shape and nothing else:
```md
<!-- session-2/LOG.md -->
# Session 2 — log
Append only. One entry per task, six lines maximum. Never rewrite an entry.

<!-- template
- T-P0.1 — PASS — <sha>
  - gate: `npm run verify` → pass 49, golden: ok
  - did: <one line, past tense>
  - decided: none | D-001
  - next: P0.2
-->
```
```md
<!-- session-2/DECISIONS.md -->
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
```
```md
<!-- session-2/THINKING.md -->
# Session 2 — working notes
Append only. The ◆ tasks' numbered plans and the root cause of failed gates. Bullets, not prose. 20 lines per task maximum; anything longer is a decision.
```
**`package.json`: keep the existing `test`, `demo`, `seed`, `mcp-smoke` and `golden-check` scripts byte-for-byte** — do not invent a `test` command, and do not change the test file glob (a changed glob changes `pass 49`). Add only what is missing, plus `"engines":{"node":">=24 <25"}` and:
```json
"start": "node --env-file-if-exists=.env src/server.js",
"mcp": "node --env-file-if-exists=.env src/server.js",
"test:seam": "node scripts/run-seam.mjs process",
"test:seam:container": "node scripts/run-seam.mjs container",
"verify": "npm test && npm run mcp-smoke && npm run golden-check",
"verify:all": "npm run verify && npm run test:seam",
"token:rotate": "node --env-file-if-exists=.env scripts/rotate-token.js"
```
`.gitignore` add `.env`, `.secrets/`, `data/`, `node_modules/`. Confirm `package-lock.json` is committed. `git tag baseline-49` after commit.
- **gate:** `npm run verify`
- **expect:** `pass 49` · `fail 0` · `mcp-smoke: 4/4` · `golden: ok`
- **commit:** `chore: baseline gate helper, engines, state file`
- **rollback:** If the untouched prototype fails `verify`, STOP; the plan presumes T§20.
- **est:** 15
- **blocks:** all

### P0.2 [Prove a clean Linux install]
- **goal:** Prove `npm ci` works in a Linux container before any deploy config exists.
- **files:** none (throwaway); `STATE.md`
- **build:** If `docker version` fails, write `DOCKER=absent` to STATE.md, skip the gate (P4.2 skipped, P4.3 uses Fly's remote builder). Else (Git Bash: `export MSYS_NO_PATHCONV=1`) run the gate. If it fails on `node-gyp`, rerun with `apt-get update && apt-get install -y python3 make g++ &&` prefixed inside `sh -c` and write `NEEDS_BUILD_TOOLS=true` to STATE.md; else `false`. Write `DOCKER=present`.
- **gate:** `docker run --rm -v "$(pwd -W 2>/dev/null || pwd)":/src:ro node:24-bookworm-slim sh -c 'cp -r /src /app && cd /app && rm -rf node_modules data && npm ci --omit=dev && node -e "const D=require(\"better-sqlite3\");console.log(\"sqlite-\"+new D(\":memory:\").prepare(\"select 1 x\").get().x)"'`
- **expect:** `sqlite-1`
- **commit:** `chore: record linux install proof`
- **rollback:** Both variants fail → `DOCKER=absent`, note root cause in STATE.md, continue (Dockerfile in P4.1 installs build tools regardless).
- **est:** 15
- **blocks:** P4.1

### PHASE 1 — Close defects, build the substrate (in-process, no new dependencies)

### P1.1 [Config and structured logs]
- **goal:** Replace every literal path, port and secret with validated environment config and one JSON log line shape.
- **files:** `src/config.js`, `src/log.js`, `.env.example`, `test/s12-config.test.js`
- **build:** `src/config.js`:
```js
import { dirname, join } from 'node:path';
export const DEV_SECRET = 'dev-only-token-secret-not-for-production-0000';
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(String(v).toLowerCase()));
export function loadConfig(env = process.env) {
  const errors = [];
  const rewindEnv = env.REWIND_ENV || 'development';
  if (!['development', 'test', 'production'].includes(rewindEnv)) errors.push('REWIND_ENV must be development|test|production');
  const prod = rewindEnv === 'production';
  const port = Number(env.PORT || env.MCP_PORT || 8790);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('PORT must be an integer 1-65535');
  const writes = env.MCP_WRITES || (prod ? 'bearer' : 'open');
  if (!['bearer', 'open'].includes(writes)) errors.push('MCP_WRITES must be bearer|open');
  const tokenSecret = env.TOKEN_SECRET || (prod ? '' : DEV_SECRET);
  if (tokenSecret.length < 32) errors.push('TOKEN_SECRET must be at least 32 characters (required in production)');
  const adminToken = env.ADMIN_TOKEN || (prod ? '' : 'dev-admin-token-0000');
  if (writes === 'bearer' && !/^[A-Za-z0-9_-]{16,}$/.test(adminToken)) errors.push('ADMIN_TOKEN must be 16+ chars of [A-Za-z0-9_-] when MCP_WRITES=bearer');
  const logLevel = env.LOG_LEVEL || 'info';
  if (!['debug', 'info', 'warn', 'error'].includes(logLevel)) errors.push('LOG_LEVEL must be debug|info|warn|error');
  if (errors.length) throw new Error('config: ' + errors.join('; '));
  const dbPath = env.DB_PATH || './data/world.db';
  return Object.freeze({ env: rewindEnv, host: env.HOST || '127.0.0.1', port, dbPath,
    archiveDir: env.ARCHIVE_DIR || join(dirname(dbPath), 'archive'), logLevel, tokenSecret, adminToken, writes,
    allowReset: bool(env.ALLOW_RESET, !prod), busyTimeoutMs: Number(env.BUSY_TIMEOUT_MS || 5000),
    shutdownGraceMs: Number(env.SHUTDOWN_GRACE_MS || 10000) });
}
```
`src/log.js`:
```js
const ORDER = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /token|secret|authorization|bearer/i;
const std = (line) => process.stdout.write(line + '\n');
let sink = std;
export const setSink = (fn) => { sink = fn ?? std; };
export function log(level, event, fields = {}) {
  const def = process.env.NODE_TEST_CONTEXT ? 'error' : 'info';
  if (ORDER[level] < (ORDER[process.env.LOG_LEVEL ?? def] ?? 20)) return;
  const clean = {};
  for (const [k, v] of Object.entries(fields)) clean[k] = SECRET_KEY.test(k) ? '[redacted]' : v;
  sink(JSON.stringify({ ts: new Date().toISOString(), level, event, ...clean }));
}
```
**Log line shape:** `{"ts":"2026-11-29T10:15:30.123Z","level":"info","event":"write.ok","seq":10,"agent_id":"AG-BILL","entity":"INV-1042","field":"qty","tool":"update_invoice"}`. Events: `server.listen`, `server.shutdown.begin|complete`, `migrate.applied`, `write.ok`, `write.rejected` (`reason`), `alert.opened|closed`, `repair.done`, `mcp.call` (`method`,`tool`,`ms`,`ok`), `mcp.denied` (`reason`), `token.rotated`, `reset.done`, `demo_fixture_tokens`. `.env.example`:
```
# Rewind — every variable and its default. Copy to .env locally; never commit .env.
REWIND_ENV=development      # development | test | production
HOST=127.0.0.1              # bind address; the container image sets 0.0.0.0
PORT=8790                   # MCP_PORT is read as a fallback
DB_PATH=./data/world.db     # SQLite file; its directory must be writable
ARCHIVE_DIR=                # default: <dir of DB_PATH>/archive
LOG_LEVEL=info              # debug | info | warn | error
TOKEN_SECRET=               # required in production, >= 32 chars; built-in dev default otherwise
ADMIN_TOKEN=                # 16+ chars [A-Za-z0-9_-]; required in production when MCP_WRITES=bearer
MCP_WRITES=                 # bearer | open; default bearer in production, open otherwise
ALLOW_RESET=                # true | false; default false in production, true otherwise
BUSY_TIMEOUT_MS=5000
SHUTDOWN_GRACE_MS=10000
```
Tests (4): dev defaults valid; production with no secrets throws a message naming `TOKEN_SECRET` and `ADMIN_TOKEN`; `PORT` falls back to `MCP_PORT`, `PORT=abc` throws `PORT must be an integer 1-65535`; `ALLOW_RESET` defaults false in production, true otherwise.
- **gate:** `node --test test/s12-config.test.js && npm test`
- **expect:** `pass 4` · `pass 53` · `fail 0`
- **commit:** `feat(config): env config, structured logger, .env.example`
- **rollback:** `git reset --hard HEAD`; keep only `.env.example` and rerun later.
- **est:** 25
- **blocks:** P1.2, P1.3, P1.8, P2.2

### P1.2 [Versioned migrations] ◆
- **goal:** Replace "apply schema if no tables" with a versioned, transactional migration runner.
- **files:** `src/migrate.js`, `migrations/index.js`, `migrations/0001_baseline.js`, `src/schema.sql` (only if it does not exist yet), `src/db.js`, `test/s13-migrate.test.js`
- **build:** **First:** if `src/schema.sql` does not exist, extract the schema DDL from `src/db.js` into it byte-for-byte and have `db.js` read that file instead — no DDL changes, and `npm test` must stay at 49 before you continue. `src/migrate.js`:
```js
import { migrations as defaults } from '../migrations/index.js';
import { log } from './log.js';
const BASELINE = ['agents','alerts','audit_notes','incidents','invoices','ledger','orders','payments','purchase_orders','receipts'];
export function migrate(db, ctx = {}, list = defaults) {
  let current = db.pragma('user_version', { simple: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
  if (current === 0 && tables.length > 0) {
    if (tables.join(',') !== BASELINE.join(',')) throw new Error(`migrate: unrecognised database (tables: ${tables.join(',')}); refusing to modify it`);
    db.pragma('user_version = 1'); current = 1;
  }
  const latest = list.at(-1).id;
  if (current > latest) throw new Error(`migrate: database schema ${current} is newer than this build (${latest})`);
  for (const m of list.filter(m => m.id > current)) {
    db.transaction(() => { m.up(db, ctx); db.pragma(`user_version = ${m.id}`); })();
    log('info', 'migrate.applied', { id: m.id, name: m.name });
  }
  return db.pragma('user_version', { simple: true });
}
```
`migrations/0001_baseline.js`:
```js
import { readFileSync } from 'node:fs';
export const id = 1;
export const name = 'baseline';
// src/schema.sql is frozen at v0.1.0; never edit it, add a migration.
export function up(db) { db.exec(readFileSync(new URL('../src/schema.sql', import.meta.url), 'utf8')); }
```
`migrations/index.js`: `import * as m0001 from './0001_baseline.js'; export const migrations = [m0001];`. `src/db.js`: keep the `open(path)` signature; add optional second arg `config = loadConfig()`. After opening: if path ≠ `:memory:` run `PRAGMA journal_mode=WAL`; always `PRAGMA busy_timeout=<config.busyTimeoutMs>`, `PRAGMA synchronous=FULL`; then `migrate(db, { config })`. Remove the old apply-if-empty code. Tests (5): fresh file DB → `user_version` equals last migration id and 10 user tables; legacy DB (10 tables, v0, one ledger row) is adopted and the row survives; a v0 DB with a table `foo` throws `unrecognised database`; reopening is a no-op; an injected failing migration leaves `user_version` unchanged and no partial table (pass `list` argument).
- **gate:** `node --test test/s13-migrate.test.js && npm test`
- **expect:** `pass 5` · `pass 58` · `fail 0`
- **commit:** `feat(db): versioned migrations via user_version, WAL, busy timeout`
- **rollback:** Reset; if `user_version` is not transactional in the installed SQLite, set it after the transaction commits instead and keep test 5.
- **est:** 35
- **blocks:** P1.8, P1.9

### P1.3 [Gateway transaction and rejection logging]
- **goal:** Make each write atomic and log every rejection with its reason.
- **files:** `src/gateway.js`, `test/s14-gateway-tx.test.js`
- **build:** Wrap steps 4–7 of `write()` (T§3: read old, write, ledger append, rule evaluation, alert open/close) in `db.transaction(fn).immediate()`. Steps 1–3 stay outside. Add a `reason` property (additive, existing messages and shapes unchanged) to every rejection: `unknown_token`, `agent_quarantined`, `no_permission`, `bad_input`; on rejection `log('warn','write.rejected',{reason,agent_id,entity,field,tool})`; on success `log('info','write.ok',{seq,agent_id,entity,field,tool})`. Export `REJECTION_REASONS`. Tests (3, set `process.env.LOG_LEVEL='debug'`, use `setSink`): (1) fault injection by SQL trigger `CREATE TRIGGER boom BEFORE INSERT ON alerts BEGIN SELECT RAISE(ABORT,'boom'); END;` then the f1 seq-10 write throws, ledger count and `invoices.qty` unchanged; (2) each of the four rejection reasons leaves the ledger length unchanged and emits `write.rejected` with that reason; (3) 100 sequential writes give contiguous seq and `verifyReceipt(1,head).ok`.
- **gate:** `node --test test/s14-gateway-tx.test.js && npm test`
- **expect:** `pass 3` · `pass 61` · `fail 0`
- **commit:** `feat(gateway): immediate transaction per write, logged rejections with reasons`
- **rollback:** Reset; ship rejection logging alone, skip the transaction wrapper only if a frozen test breaks and record why.
- **est:** 30
- **blocks:** P1.4, P3.1

### P1.4 [Repair in one transaction] ◆ [CORE]
- **goal:** Make repair all-or-nothing, closing T§19.1.
- **files:** `src/repair.js`, `src/tools.js`, `test/s15-repair-atomic.test.js`
- **build:** Wrap the whole of `repair(db, alertId)` (restore, replay, alert closes, incident insert, receipt mint) in one `db.transaction(...)()`; on commit `log('info','repair.done',{alert_id,seqs,preserved,recomputed,repaired,lost})`. In `tools.js` make `rollback_agent` catch any thrown repair error and return `isError:true` with `repair failed and was rolled back: <message>`. Tests (3): (1) seed + f1, add trigger `CREATE TRIGGER inject BEFORE INSERT ON ledger WHEN NEW.agent_id='AG-REPAIR' AND NEW.field='tax' BEGIN SELECT RAISE(ABORT,'injected'); END;`, run repair → throws; assert ledger count 28, `INV-1042` still qty 180 / net 81000 / tax 14580 / payable 95580, A-1 and A-2 still open, `incidents` empty; (2) drop trigger, repair again → seqs 29–32 (`40/16200/2916/19116`), `preserved 15 / recomputed 3 / lost 0`, all seven rules pass, `PAY-1042.amount` 95580; (3) the tool handler maps the injected failure to `isError:true` with the message prefix.
- **gate:** `node --test test/s15-repair-atomic.test.js && npm test`
- **expect:** `pass 3` · `pass 64` · `fail 0`
- **commit:** `fix(repair): single transaction with mid-repair failure test (T§19.1)`
- **rollback:** Reset. Two failures = STOP per §0.
- **est:** 30
- **blocks:** P1.5, P1.6, P3.2

### P1.5 [Receipt edge cases] [CORE]
- **goal:** Make receipts reject invalid windows and verify the `prev_hash` link, closing T§19.2.
- **files:** `src/receipt.js`, `src/gateway.js` (export `rowHash(row)` only if not already exported), `test/s16-receipt-edges.test.js`
- **build:** In `mintReceipt` and `verifyReceipt`: require `Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to >= from && to <= MAX(seq)`, else throw `receipt: invalid window <from>..<to>`. An empty ledger therefore throws on any window (R7). Walk the window requiring: seq contiguous; each row's recomputed hash equals stored hash; row `from` has `prev_hash` = hash of row `from-1` when `from > 1`, or 64 zeros when `from = 1`; each later row's `prev_hash` equals the previous row's stored hash. Failure message stays `receipt: chain broken at seq <n>`. `verifyReceipt` returns `{ok, rows (examined), window (to-from+1), first_bad_seq?}`. Tests (6): inverted window throws; `from=0` throws; `to` beyond head throws; empty ledger throws `invalid window`; partial window 5..20 verifies with `window:16`; forged row 5 (new `prev_hash` and its own recomputed `hash` stored consistently) fails at `first_bad_seq 5`; f1+repair then `UPDATE ledger SET new='999999' WHERE seq=12` → `{ok:false, first_bad_seq:12, rows:12, window:32}` (existing semantics kept).
- **gate:** `node --test test/s16-receipt-edges.test.js && npm test`
- **expect:** `pass 6` · `pass 70` · `fail 0`
- **commit:** `fix(receipt): reject invalid windows, verify prev_hash link, report window (T§19.2)`
- **rollback:** Reset. Two failures = STOP per §0.
- **est:** 30
- **blocks:** P1.6, P1.7, P3.2

### P1.6 [Decide and gate the f3 counterfactual] [CORE]
- **goal:** Record decision D2 as code and tests.
- **files:** `src/repair.js` (only if f3 differs), `test/s17-counterfactual.test.js`
- **build:** Counterfactual definition in code: `window = head_seq_before_repair − first_bad_seq + 1`; `preserved = window − recomputed − repaired`; `lost = 0`. Comment `// D2: see PLAN §3. f3 is 15/1/1/0, not the overnight spec's 17.` Tests (3): f1 → `preserved 15, recomputed 3, repaired 1, lost 0`, window 19; f3 → alerts exactly `[A-1 INV-TAX-BASE @10]`, repair writes tax 3240→2916 and payable 19440→19116, `preserved 15, recomputed 1, repaired 1, lost 0`, window 17; identity over f1, f2, f3: `preserved+recomputed+repaired+lost === window` and `lost === 0`.
- **gate:** `node --test test/s17-counterfactual.test.js && npm test`
- **expect:** `pass 3` · `pass 73` · `fail 0`
- **commit:** `test(repair): gate f3 counterfactual at 15/1/1/0, decision D2 (T§19.4)`
- **rollback:** Reset. Two failures = STOP per §0. Never edit an expected number to pass; fix the definition.
- **est:** 25
- **blocks:** P3.2

### P1.7 [Chain integrity on demand]
- **goal:** Answer "is the ledger intact now" over the whole chain without minting a receipt.
- **files:** `src/receipt.js`, `src/tools.js`, `test/s18-chain.test.js`
- **build:** Add `export function verifyChain(db)` → `{intact, rows, head_seq, head_hash, first_bad_seq?, checked_at}`; walk via `.iterate()` using the same rules as P1.5 from seq 1; empty ledger → `{intact:true, rows:0, head_seq:0, head_hash:'0'×64}`; if `rows > 100000` return `{intact:null, skipped:'large'}`. In `get_system_health` add `ledger: verifyChain(db)` to `structuredContent` and append one text line `ledger: intact (<n> rows)` or `ledger: BROKEN at seq <n>`; keep every existing line (smoke asserts `INV-QTY-MATCH`). Tests (4): seeded → intact, rows 9; f1 → rows 28 intact; tamper seq 12 → `intact:false, first_bad_seq:12`; tool text contains `ledger: BROKEN at seq 12`.
- **gate:** `node --test test/s18-chain.test.js && npm run verify`
- **expect:** `pass 4` · `pass 77` · `mcp-smoke: 4/4` · `golden: ok`
- **commit:** `feat(integrity): verifyChain and ledger status in get_system_health (R8)`
- **rollback:** Reset; if golden breaks, the transcript formatter was touched; revert that part.
- **est:** 25
- **blocks:** P2.3, P3.2

### P1.8 [Hashed, rotatable tokens] ◆
- **goal:** Store tokens only as keyed hashes and make them rotatable.
- **files:** `src/tokens.js`, `migrations/0002_hash_tokens.js`, `migrations/index.js`, `src/gateway.js`, `src/seed.js`, `scripts/rotate-token.js`, `test/s19-tokens.test.js`
- **build:** `src/tokens.js`:
```js
import { createHmac, randomBytes } from 'node:crypto';
import { loadConfig } from './config.js';
export const hashToken = (token, secret = loadConfig().tokenSecret) => 'h1:' + createHmac('sha256', secret).update(token).digest('hex');
export const newToken = (prefix) => `${prefix}_${randomBytes(24).toString('base64url')}`;
export const authorityOf = (storedHash) => storedHash.slice(0, 15);   // 'h1:' + 12 hex
```
Migration 0002: for each agent whose `token` does not start with `h1:`, `UPDATE agents SET token = hashToken(token, ctx.config.tokenSecret)`; register in `migrations/index.js`. `gateway.js`: resolve with `WHERE token = hashToken(presented)`; first run `grep -n authority src/gateway.js`; if `authority` is set from the plaintext token or any prefix of it, set it to `authorityOf(agent.token)` instead (D4); a frozen test asserting a literal authority may change only that assertion; log the edit in STATE.md. `seed.js`: export `FIXTURE_TOKENS` (the six from T§6.1) with header comment `DEMO FIXTURES ONLY: scripted actors use these; rotate or never expose`; insert `hashToken(token)`. `scripts/rotate-token.js <AGENT_ID>`: open DB from config, set a new `newToken(<prefix>)` hash, print `<AGENT_ID> new token: <token>` once to stdout, `log('info','token.rotated',{agent_id})`, exit 1 for an unknown agent. Tests (4): after seed no token column value is plaintext and all start `h1:`; a write with the fixture plaintext works and the ledger `authority` contains no `tok_`; a legacy DB with plaintext tokens at v1 is upgraded on `open()` and still authenticates; rotating `AG-PAY` rejects the old token with reason `unknown_token` and accepts the new one.
- **gate:** `node --test test/s19-tokens.test.js && npm test`
- **expect:** `pass 4` · `pass 81` · `fail 0`
- **commit:** `feat(auth): hashed tokens at rest, rotation script, fixtures marked (R6)`
- **rollback:** Reset; if frozen tests resist the authority change, keep hashing and leave authority untouched, note the leak in README limits.
- **est:** 40
- **blocks:** P1.9, P2.2, P3.4

### P1.9 [Append-only ledger and archived reset] ◆
- **goal:** Enforce "no updates, no deletes" in the database and make reset an archived, explicit operation.
- **files:** `migrations/0003_ledger_append_only.js`, `migrations/index.js`, `src/reset.js`, `src/tools.js`, `src/agents.js`, `src/seed.js`, `test/s08*.test.js`, `test/s16-receipt-edges.test.js`, `test/s18-chain.test.js`, `test/s20-reset.test.js`
- **build:** Migration 0003 `up`: `CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END;` and the same for `DELETE` (`ledger_no_delete`). `src/reset.js` exports `resetWorld(db, { archiveDir } = {})`:
  1. If `archiveDir` and the DB is a file: `mkdir -p`, then `db.prepare('VACUUM INTO ?').run(<archiveDir>/world-<UTC compact ts>-<4 random hex>.db)` outside any transaction (the suffix avoids a same-second collision, and `VACUUM INTO` fails if the file exists), then prune to the newest 5 archives.
  2. One transaction: drop both triggers, delete all rows of every user table, `DELETE FROM sqlite_sequence`, run the existing seed logic (world rows + 9 gateway writes), recreate both triggers.
  3. **`try { … } finally { recreate both triggers if absent }`** around step 2, so a throwing seed can never leave the ledger writable. Re-check with `SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name LIKE 'ledger_no_%'` and throw `reset: append-only triggers missing` if it is not 2.
  4. `log('info','reset.done')`.
  Run `grep -rnE "DELETE FROM|DROP TABLE|rmSync|unlinkSync" src scripts`; every row-level wipe in `src/` goes through `resetWorld` (file-level deletes in `cli.js` and tests stay). `tools.js`: `reset_demo_data` and `run_scenario` return `isError:true`, text `reset disabled (ALLOW_RESET=false)` when `config.allowReset` is false; when true they call `resetWorld(db, {archiveDir: config.archiveDir})`. Allowed frozen-test edit: in every test containing `UPDATE ledger` (`grep -ln "UPDATE ledger" test/`), insert `db.exec('DROP TRIGGER IF EXISTS ledger_no_update')` before the tamper `UPDATE`; list the files in STATE.md. **The edit must not change any file's test count**; if it does, the `pass 84` below changes in the same commit and the reason is written in STATE.md. New `test/s20-reset.test.js` (3): `UPDATE ledger` raises `ledger is append-only`; `DELETE FROM ledger` raises the same; `resetWorld` on a file DB writes one archive that opens and holds the old ledger, then the live ledger restarts at seq 1 with 9 rows, `verifyChain` is intact, and both triggers exist again.
- **gate:** `npm test && npm run mcp-smoke && npm run golden-check`
- **expect:** `pass 84` · `fail 0` · `mcp-smoke: 4/4` · `golden: ok`
- **commit:** `feat(ledger): append-only triggers, archived reset behind ALLOW_RESET (D3)`
- **rollback:** Reset; keep the triggers, drop the archive pruning if it is the failing part.
- **est:** 50
- **blocks:** P2.2, P3.2

### PHASE 2 — Real service

### P2.1 [SDK spike] ◆
- **goal:** Learn the real SDK surface before writing against it.
- **files:** `package.json`, `package-lock.json`, `docs/sdk-notes.md`, `STATE.md`
- **build:** `npm install --save-exact @modelcontextprotocol/server`. (It is real: v2 line, the `2026-07-28` revision; v1 was `@modelcontextprotocol/sdk`.) Print its exports and read its README plus type definitions under `node_modules/@modelcontextprotocol/server`. Write `docs/sdk-notes.md` with: exact installed version; the exact signature of `createMcpHandler(factory, options?)`; the factory's expected return (`McpServer` or low-level `Server`) and how to construct it; how a tool is registered (`registerTool(name, config, handler)` or otherwise) and **exactly what `config.inputSchema` accepts** — a Standard Schema (which library and version) or a plain JSON Schema object (this settles D16); whether the handler is `fetch`-shaped (`handler.fetch(Request) → Response`) and what `handler.close()` does; whether `tools/list` answers with no prior `initialize`; which protocol-version strings it serves; whether responses are JSON or SSE; how the 2025-era fallback is chosen; and the full output of `npm ls --omit=dev --all` (the prod dependency set, D12). Record `SCHEMA_BRIDGE=json|zod` and `SDK=ok` in STATE.md. If a Standard Schema is required, `npm install --save-exact zod@^4` in the same task and record it.
- **gate:** `node --input-type=module -e "import('@modelcontextprotocol/server').then(m=>{if(typeof m.createMcpHandler!=='function')process.exit(1);console.log('sdk-ok')})"`
- **expect:** `sdk-ok`
- **commit:** `chore(deps): add official MCP SDK v2, record its surface in docs/sdk-notes.md`
- **rollback:** Run `npm uninstall @modelcontextprotocol/server`, write `SDK=absent` and the cause to STATE.md, continue; P2.2 then keeps the hand-rolled dispatch (D1 fallback).
- **est:** 20
- **blocks:** P2.2

### P2.2 [Transport, auth, routes] ◆
- **goal:** Serve the nine tools over the official handler behind write-tool authentication.
- **files:** `src/mcp.js`, `src/server.js`, `src/tools.js`, `src/schema-bridge.js` (only when `SCHEMA_BRIDGE=zod`), `scripts/mcp-smoke.js`, `test/s21-mcp-auth.test.js`
- **build:** Before editing, read `test/s10*`, `test/s11*`, `scripts/mcp-smoke.js` and list the exports and spawn command they use; keep those names and signatures (add, never rename). `tools.js` exports `tools` (name, description, inputSchema, annotations, handler) and `WRITE_TOOLS = new Set(['run_scenario','quarantine_agent','release_agent','rollback_agent','reset_demo_data'])`; tool names stay defined only there. `src/mcp.js` — the handler is **fetch-shaped**, so build one `Request` from the buffered body and pipe the `Response` back; per-tool auth needs the body, so buffer first:
```js
import http from 'node:http';
import { Readable } from 'node:stream';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';   // exact surface per docs/sdk-notes.md
import { tools, WRITE_TOOLS } from './tools.js';
import { log } from './log.js';

export const DEFAULT_PROTOCOL = '2026-07-28';
export const MAX_BODY = 1024 * 1024;
const eq = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());

function buildServer(db, config) {
  const server = new McpServer({ name: 'rewind', version: PKG_VERSION });
  for (const t of tools) {
    server.registerTool(t.name, { description: t.description, inputSchema: schemaFor(t.inputSchema) }, async (args) => t.handler({ db, config }, args));
  }
  return server;
}
// schemaFor: identity when SCHEMA_BRIDGE=json; toZod(t.inputSchema) from ./schema-bridge.js when zod.
export function createApp({ db, config }) {
  const handler = createMcpHandler(() => buildServer(db, config));
  const server = http.createServer(/* routes below */);
  return { server, handler, close: () => Promise.resolve(handler.close?.()) };
}
```
Routes and behaviour, exactly: `GET /health` (P2.3). `POST /mcp` and `POST /mcp/<secret>`: reject `content-length > MAX_BODY` **or** a body that grows past `MAX_BODY` while reading → 413 code `-32600` `request too large`; non-`application/json` content-type → 415 `-32600` `unsupported media type`; invalid JSON → 400 `-32700` `parse error`; then `authorize`: when `config.writes==='bearer'` and the parsed `method==='tools/call'` and `WRITE_TOOLS.has(params.name)`, require `eq(bearer, config.adminToken) || eq(pathSecret, config.adminToken)`, else 401 `-32001` `unauthorized` with `WWW-Authenticate: Bearer` and `log('warn','mcp.denied',{tool,reason:'missing_bearer'|'bad_bearer'})`. Authorised (and all read/`initialize`/`tools/list`/`ping`) requests are forwarded **unchanged**: `handler.fetch(new Request('http://127.0.0.1' + url.pathname, { method:'POST', headers: <incoming, minus host>, body: rawBytes }))`, then `res.writeHead(response.status, Object.fromEntries(response.headers))` and `Readable.fromWeb(response.body).pipe(res)`; never re-serialise the body. `GET /mcp` → 405 with `Allow: POST`. Unknown method → `-32601`. Any other path → 404 `{"error":"not_found"}`. Log the path as `/mcp/[redacted]` when a secret segment is present; emit `mcp.call` per request (`method`,`tool`,`ms`,`ok`); set `MCP-Protocol-Version` to the request's value or `DEFAULT_PROTOCOL`. Both eras come from the handler: `initialize` works with or without session headers; `tools/list` and `tools/call` work with no prior `initialize`; `notifications/initialized` → 202. If `SDK=absent`, keep the existing dispatch inside `createApp` and add only auth, limits and routes. `src/server.js`: `loadConfig()` → `open(config.dbPath, config)` → `createApp` → `listen(config.port, config.host)` → `log('info','server.listen',{host,port,env,schema_version})`; fixture warning: `log('warn','demo_fixture_tokens',{agents:[ids]})` when any agent's hash equals a fixture hash. `scripts/mcp-smoke.js` spawns `node src/server.js` and sets both `PORT` and `MCP_PORT`. Tests (2, in-process `createApp` on port 0): with `writes:'bearer'` a `rollback_agent` call with no bearer gets 401 `-32001`, with the bearer or `/mcp/<secret>` it passes, reads need none; with `writes:'open'` it passes without either.
- **gate:** `npm run verify`
- **expect:** `pass 86` · `fail 0` · `mcp-smoke: 4/4` · `golden: ok`
- **commit:** `feat(mcp): official SDK v2 transport, write-tool auth, request limits (R1, R2)`
- **rollback:** Reset; retry once with `SDK=absent` behaviour and set `SDK=absent`.
- **est:** 60
- **blocks:** P2.3, P3.1

### P2.3 [Health and graceful shutdown]
- **goal:** Expose a cheap health surface and shut down without losing a transaction.
- **files:** `src/mcp.js`, `src/server.js`, `src/health.js`, `test/s22-server.test.js`
- **build:** If the `get_system_health` handler computes rules inline, extract it to `src/health.js` `systemHealth(db)` and call it from both. `GET /health` shape (200 unless the DB is unreachable → 503 `{"status":"error","error":"db_unreachable"}`):
```json
{"status":"ok","version":"0.1.0","env":"production","schema_version":3,"uptime_s":12,
 "db":{"journal_mode":"wal"},
 "rules":{"total":7,"failing":0},"alerts":{"open":0},
 "ledger":{"rows":32,"head_seq":32,"head_hash":"<64 hex>","intact":null},
 "auth":{"writes":"bearer","fixture_agents":6},
 "counters":{"writes_ok":0,"writes_rejected":0,"mcp_denied":0}}
```
`?deep=1` runs `verifyChain`, sets `intact` true/false and `status` `"degraded"` when false (still HTTP 200). `version` comes from `package.json`. Counters increment in the log helper hooks. `server.js`: on SIGTERM/SIGINT log `server.shutdown.begin`, `server.close()`, wait for connections up to `shutdownGraceMs`, `await app.close()` (the SDK handler), `db.pragma('wal_checkpoint(TRUNCATE)')`, `db.close()`, log `server.shutdown.complete`, exit 0; on timeout exit 1. Tests (3): shallow `/health` has every key above with `intact:null`; `?deep=1` gives `intact:true` on seeded f1+repair data; spawned `node src/server.js` receives SIGTERM, exits 0 within 5 s, stdout contains `server.shutdown.complete`.
- **gate:** `npm run verify`
- **expect:** `pass 89` · `fail 0` · `mcp-smoke: 4/4` · `golden: ok`
- **commit:** `feat(service): health surface, deep integrity check, graceful shutdown (R3, R8)`
- **rollback:** Reset; ship `/health` without `deep` and keep shutdown.
- **est:** 35
- **blocks:** P3.1

### PHASE 3 — Seam tests (HTTP, real process, real files)

### P3.1 [Harness and operator scripts]
- **goal:** Start the real server as a child process on a fresh database and tear it down cleanly.
- **files:** `seam/harness.mjs`, `seam/00-harness.seam.mjs`, `scripts/run-seam.mjs`, `scripts/probe-write.js`, `scripts/hammer.mjs`, `scripts/try-tamper.mjs`, `scripts/dump-ledger.mjs`
- **build:** `seam/harness.mjs` exports `MODE`, `ADMIN`, `SECRET`, `freePort`, `start({dir,writes,extraEnv})`, `stop(h,sig)`, `restart(h,sig)`, `rpc`, `tool`, `health(h,deep)`, `runScript(h,script,args)`, `cleanup(h)`. Listing:
```js
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
export const MODE = process.env.REWIND_MODE ?? 'process';           // 'container' added in P4.2
export const ADMIN = 'seam-admin-token-0123456789';
export const SECRET = 'seam-secret-seam-secret-seam-secret-00';
export const freePort = () => new Promise((ok, no) => { const s = net.createServer(); s.on('error', no);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const baseEnv = (h, writes, extra) => ({ ...process.env, REWIND_ENV: 'test', HOST: '127.0.0.1', PORT: String(h.port),
  DB_PATH: join(h.dir, 'world.db'), TOKEN_SECRET: SECRET, ADMIN_TOKEN: ADMIN, MCP_WRITES: writes, ALLOW_RESET: 'true',
  ALLOW_TAMPER_DEMO: 'true', LOG_LEVEL: 'info', ...extra });
export async function start({ dir, writes = 'bearer', extraEnv = {} } = {}) {
  const h = { dir: dir ?? mkdtempSync(join(tmpdir(), 'rewind-seam-')), port: await freePort(), out: [], writes, extraEnv };
  h.env = baseEnv(h, writes, extraEnv);
  h.proc = spawn(process.execPath, ['src/server.js'], { env: h.env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [h.proc.stdout, h.proc.stderr]) s.on('data', d => h.out.push(String(d)));
  h.exit = new Promise(r => h.proc.once('exit', (code, signal) => r({ code, signal })));
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${h.port}/health`)).ok) return h; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error('seam: server not healthy within 10s\n' + h.out.join(''));
}
export const stop = (h, sig = 'SIGTERM') => { h.proc.kill(sig); return h.exit; };
export async function restart(h, sig = 'SIGTERM') { const exit = await stop(h, sig); return { exit, h2: await start({ dir: h.dir, writes: h.writes, extraEnv: h.extraEnv }) }; }
export async function rpc(h, method, params = {}, { bearer, path = '/mcp', headers = {} } = {}) {
  const res = await fetch(`http://127.0.0.1:${h.port}${path}`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers } });
  const text = await res.text();
  const body = (res.headers.get('content-type') || '').includes('event-stream')
    ? JSON.parse(text.split('\n').filter(l => l.startsWith('data:')).pop().slice(5)) : (text ? JSON.parse(text) : null);
  return { status: res.status, body, result: body?.result, error: body?.error };
}
export const tool = (h, name, args = {}, opts) => rpc(h, 'tools/call', { name, arguments: args }, opts);
export const health = async (h, deep = false) => (await fetch(`http://127.0.0.1:${h.port}/health${deep ? '?deep=1' : ''}`)).json();
export const runScript = (h, script, args = []) => { const r = spawnSync(process.execPath, [script, ...args], { env: h.env, encoding: 'utf8' }); return { code: r.status, stdout: r.stdout, stderr: r.stderr }; };
export async function cleanup(h) { if (h.proc.exitCode === null) await stop(h); rmSync(h.dir, { recursive: true, force: true }); }
```
`scripts/run-seam.mjs <process|container>`: sets `REWIND_MODE` and runs `node --test --test-concurrency=1 seam/*.seam.mjs` via `spawnSync` with stdio inherited, exiting with its status. `scripts/probe-write.js <token> <tool> <entity> <field> <value> [source_doc]`: open DB from config, call `gateway.write` exactly as `agents.js` does, print one JSON line `{"ok":true,"seq":N}` or `{"ok":false,"reason":"<reason>"}`, exit 0/1. `scripts/hammer.mjs <token> <count> <entity> <field>`: one DB handle, write `String(1000+i)` for `i<count` with tool `update_order`, print `{"written":N,"errors":[...]}`, exit 0 only when `errors` is empty. `scripts/try-tamper.mjs <seq>`: open `DB_PATH`, attempt `UPDATE ledger SET new='999999' WHERE seq=?` **without dropping triggers**, print `append-only <message>` and exit 0 when SQLite raises `ledger is append-only`, else print `WROTE` and exit 1 — this is the only host-independent way to assert the trigger, and it is what S2 uses so container mode never reads the DB file from the host. `scripts/dump-ledger.mjs`: print every ledger row as one JSON array (`seq, agent_id, authority, tool, entity, field, old, new, at, source_doc, prev_hash, hash`), used by S2's offline export and S5's `old`/`new` check. `seam/00-harness.seam.mjs` (1 test): start, `/health` 200, `tools/list` with no `initialize` returns 9 tools each with `name`, `description`, `inputSchema`, SIGTERM exits 0, cleanup.
- **gate:** `node --test seam/00-harness.seam.mjs`
- **expect:** `pass 1` · `fail 0`
- **commit:** `test(seam): process harness, probe-write, hammer, tamper and dump scripts`
- **rollback:** Reset; if the SDK answers SSE, fix `rpc` parsing, not the tests.
- **est:** 40
- **blocks:** P3.2, P3.3, P3.4, P4.2

### P3.2 [S1 full repair cycle, S2 tampered ledger] [CORE]
- **goal:** Prove the demo contract over HTTP and prove tampering is caught two ways.
- **files:** `seam/01-repair.seam.mjs`, `seam/02-tamper.seam.mjs`, `scripts/verify-chain.mjs`, `scripts/tamper-demo.mjs`, `src/tools.js` (only if a field below is absent)
- **build:** Read each tool's `inputSchema` in `src/tools.js` and use its exact property names. Ensure `get_action_log` rows carry every ledger column including `prev_hash` and `hash`, and `rollback_agent`'s `structuredContent` carries `attribution {agent_name, seq, confidence, why}`, `counterfactual`, `receipt` (add additively if missing). `scripts/verify-chain.mjs <rows.json>`: zero dependencies, `node:crypto` only, independent of `src/`; recompute each hash per T§13 (pipe-joined `prev_hash|seq|agent_id|authority|tool|entity|field|old|new|at|source_doc`, null → `\N`, sha256 hex, first `prev_hash` = 64 zeros), require contiguous seq; print `chain ok <n> rows head <hash>` exit 0, or `chain broken at seq <n>` exit 1. `scripts/tamper-demo.mjs <seq>`: refuse unless `REWIND_ENV!=='production' || ALLOW_TAMPER_DEMO==='true'`; open `DB_PATH` with better-sqlite3, drop both ledger triggers, `UPDATE ledger SET new='999999' WHERE seq=?`, print `tampered seq <n>`. S1 (1 test): `run_scenario f1` with `ADMIN`; `get_alerts` returns exactly A-1 `INV-QTY-MATCH` first_bad_seq 10 and A-2 `INV-NET-BASE` 11; `rollback_agent A-1` returns attribution BillingBot, seq 10, confidence 1.0, counterfactual `preserved 15 / recomputed 3 / repaired 1 / lost 0`, receipt rows 32 verified true; `get_action_log` for `INV-1042.qty` yields seqs `[6,10,29]` by `AG-SEED, AG-BILL, AG-REPAIR`; `get_system_health` all seven PASS and text contains `ledger: intact (32 rows)`; `PAY-1042.amount` last value `95580` with no `AG-REPAIR` row; cleanup. S2 (2 tests): (1) after f1+repair stop the server; `runScript(h,'scripts/try-tamper.mjs',['12'])` exits 0 with `append-only`, then `runScript(h,'scripts/tamper-demo.mjs',['12'])` exits 0 with `tampered seq 12`, restart: `get_system_health` text contains `ledger: BROKEN at seq 12`, `/health?deep=1` has `intact:false`, `status:"degraded"`, `first_bad_seq` 12; (2) export all rows with `get_action_log` to a temp JSON: `verify-chain.mjs` on the untampered export exits 0 with `chain ok 32 rows`, on the tampered export exits 1 with `chain broken at seq 12`.
- **gate:** `node --test seam/01-repair.seam.mjs seam/02-tamper.seam.mjs`
- **expect:** `pass 3` · `fail 0`
- **commit:** `test(seam): S1 repair cycle and S2 tampered ledger over HTTP, offline verifier`
- **rollback:** Reset. Two failures = STOP per §0. Fix code, never the asserted numbers.
- **est:** 45
- **blocks:** P3.3, P3.4

### P3.3 [S3 restart survival]
- **goal:** Prove state survives a graceful stop and a hard kill.
- **files:** `seam/03-restart.seam.mjs`
- **build:** Test 1 (graceful): f1+repair; capture `health(deep)` (rows 32, `head_seq` 32, `head_hash`, `intact` true, `journal_mode` `wal`, `schema_version`), full `get_action_log` JSON, `get_alerts` with all statuses (A-1, A-2 closed), `list_agents` (6, no `token` key). `restart(h,'SIGTERM')`: exit `{code:0}`; after restart every captured value is deep-equal except `uptime_s`. Test 2 (hard kill): f1 (no repair); `restart(h,'SIGKILL')` (exit signal `SIGKILL`); after restart rows 28, `intact` true, alerts A-1 and A-2 open, then `rollback_agent A-1` succeeds with receipt rows 32.
- **gate:** `node --test seam/03-restart.seam.mjs`
- **expect:** `pass 2` · `fail 0`
- **commit:** `test(seam): S3 restart survival, graceful and SIGKILL`
- **rollback:** Reset; if SIGKILL loses rows, root-cause `synchronous`/WAL pragmas in `src/db.js` first.
- **est:** 25
- **blocks:** P4.2

### P3.4 [S4 unauthorised write, S5 concurrency]
- **goal:** Prove writes are refused without authority and serialize correctly under load.
- **files:** `seam/04-unauthorised.seam.mjs`, `seam/05-concurrency.seam.mjs`
- **build:** S4 (2 tests, `writes:'bearer'`): (1) HTTP: each of the five write tools without a bearer → HTTP 401, code `-32001`; with a wrong bearer → 401; `POST /mcp/<ADMIN>` works for `run_scenario`; `POST /mcp/wrong` → 401; `get_action_log` head unchanged after every denied call; reads need no bearer; `list_agents` has no `token` key; after the whole file the captured server output contains none of `ADMIN`, `SECRET`, nor any of the six fixture token strings. (2) Gateway: via `runScript(h,'scripts/probe-write.js',…)` against the live DB: unknown token → `{"ok":false,"reason":"unknown_token"}`; `AG-PAY` token writing `INV-1042 qty` → `no_permission`; quarantine `AG-BILL` via HTTP, then its token writing `INV-1042 qty` → `agent_quarantined`; `release_agent`, same write now `{"ok":true}`; ledger head unchanged by every refusal. S5 (2 tests): (1) f1; 20 parallel `rollback_agent A-1` → exactly 1 non-error, 19 `isError:true`, `head_seq` 32, deep `intact` true. (2) record head; spawn 4 `scripts/hammer.mjs` children (tokens `AG-SEED` ×2, `AG-ORD` ×2; `ORD-1042 qty`, 50 each) concurrently with the server running; every child prints `errors:[]`; new head = old + 200; seq contiguous; `runScript(h,'scripts/dump-ledger.mjs')` and check that for each row with `entity='ORD-1042' AND field='qty'` its `old` equals the previous such row's `new`; deep `intact` true. This is the documented answer of D11.
- **gate:** `node --test seam/04-unauthorised.seam.mjs seam/05-concurrency.seam.mjs`
- **expect:** `pass 4` · `fail 0`
- **commit:** `test(seam): S4 unauthorised writes and S5 concurrency`
- **rollback:** Reset; if `ORD-1042 qty` triggers a rule, switch both processes to `ORD-1017 qty`; if `SQLITE_BUSY` appears raise `busy_timeout` default via `BUSY_TIMEOUT_MS`, not the test.
- **est:** 40
- **blocks:** P4.2, P5.2

### PHASE 4 — Container and deploy

### P4.1 [Image]
- **goal:** Build a Linux image from a clean `npm ci` that runs from env vars alone.
- **files:** `Dockerfile`, `.dockerignore`
- **build:** `Dockerfile`:
```dockerfile
# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:24-bookworm-slim
ENV NODE_ENV=production REWIND_ENV=production HOST=0.0.0.0 PORT=8080 DB_PATH=/data/world.db LOG_LEVEL=info
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY migrations ./migrations
COPY scripts ./scripts
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME ["/data"]
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","src/server.js"]
```
`.dockerignore`: `node_modules`, `data`, `.git`, `.env`, `.secrets`, `test`, `seam`, `docs`, `GOLDEN`, `*.md`, `STATE.md`, `Dockerfile`, `.dockerignore`, `fly.toml`. If `DOCKER=absent`: skip the gate, mark SKIPPED, continue.
- **gate:** `docker build -t rewind:local . && docker run --rm -e TOKEN_SECRET=0123456789012345678901234567890123 -e ADMIN_TOKEN=0123456789abcdef0123 rewind:local node -e "import('./src/config.js').then(m=>console.log('cfg-'+m.loadConfig().port))"`
- **expect:** `cfg-8080`
- **commit:** `build(docker): multi-stage Linux image, non-root, volume, healthcheck (R3)`
- **rollback:** If `npm ci` fails natively, confirm the builder stage installed `python3 make g++`; if still failing, pin `better-sqlite3` to the prebuilt version recorded in P0.2 and note it.
- **est:** 20
- **blocks:** P4.2, P4.3

### P4.2 [Run the seam tests against the container]
- **goal:** Run the five seam tests against the deployed shape: container, named volume, production env.
- **files:** `seam/harness.mjs`
- **build:** Add `MODE==='container'` branches only to `start`, `stop`, `restart`, `runScript`, `cleanup`. `start`: `docker volume create rewind-seam-<rand>`; `docker run -d --name rewind-seam-<rand> -p <port>:8080 -v <vol>:/data -e TOKEN_SECRET -e ADMIN_TOKEN -e MCP_WRITES=<writes> -e ALLOW_RESET=true -e ALLOW_TAMPER_DEMO=true rewind:local` (do not set `REWIND_ENV`; the image's production env is the point). **Do not pass `--user`**: the image already runs as `node` (uid 1000) and a fresh named volume inherits `/data`'s ownership from the image; forcing the host uid makes `/data` unwritable on Linux and is the usual cause of a container that starts and immediately dies. `stop`: SIGTERM → `docker stop -t 15`, exit code from `docker inspect -f '{{.State.ExitCode}}'`; SIGKILL → `docker kill`. `restart`: stop then `docker start` and wait healthy. `runScript`: running → `docker exec <name> node <script> <args>`; stopped → `docker run --rm -v <vol>:/data -e DB_PATH=/data/world.db -e REWIND_ENV=production -e TOKEN_SECRET -e ADMIN_TOKEN rewind:local node <script> <args>`. Server output = `docker logs`. `cleanup`: `docker rm -f`, `docker volume rm`. Never read the DB file from the host (WAL over a VM boundary is unsafe); every assertion that needs the file goes through `runScript` (`try-tamper`, `tamper-demo`, `dump-ledger`). If `DOCKER=absent`: mark SKIPPED.
- **gate:** `npm run test:seam:container`
- **expect:** `pass 10` · `fail 0`
- **commit:** `test(seam): run S1-S5 against the container with a named volume (R3, R10)`
- **rollback:** Reset the harness changes; record which seam fails in STATE.md; if only S2/S3 fail the deploy may proceed but mark R3 unproven in README limits.
- **est:** 30
- **blocks:** P4.3

### P4.3 [Fly.io deploy and live restart check]
- **goal:** Run the image on Fly with a persistent volume and prove it survives a platform restart.
- **files:** `fly.toml`, `seam/post-deploy.mjs`, `DEPLOY.md`, `STATE.md`
- **build:** Prerequisite: `fly auth whoami` succeeds. If not, write `DEPLOY.md` (the commands below, verbatim), set `DEPLOY_URL=PENDING_HUMAN` in STATE.md, mark the task SKIPPED and continue. `fly.toml`:
```toml
app = "rewind-ledger"
primary_region = "bom"
kill_signal = "SIGTERM"
kill_timeout = 15

[env]
  REWIND_ENV = "production"
  HOST = "0.0.0.0"
  PORT = "8080"
  DB_PATH = "/data/world.db"
  LOG_LEVEL = "info"
  MCP_WRITES = "bearer"
  ALLOW_RESET = "true"

[[mounts]]
  source = "rewind_data"
  destination = "/data"

[http_service]
  internal_port = 8080
  force_https = true
  auto_stop_machines = "off"
  auto_start_machines = true
  min_machines_running = 1

[[http_service.checks]]
  grace_period = "10s"
  interval = "15s"
  method = "GET"
  path = "/health"
  timeout = "3s"

[[vm]]
  size = "shared-cpu-1x"
  memory = "256mb"
```
Commands, in order — **do not use `fly launch`**: it prompts, and `--copy-config` copies another app's config. Use `APP=rewind-ledger-$(openssl rand -hex 2)`, then `fly apps create "$APP"`, `sed -i.bak "s/^app = .*/app = \"$APP\"/" fly.toml`, `fly volumes create rewind_data --region bom --size 1 --app "$APP" --yes`, generate secrets with node (`randomBytes(32).toString('hex')` for `TOKEN_SECRET`, `randomBytes(24).toString('hex')` for `ADMIN_TOKEN`), write the admin token to `.secrets/admin_token` (gitignored, never printed, never committed), `fly secrets import --app "$APP" < <(printf 'TOKEN_SECRET=%s\nADMIN_TOKEN=%s\n' "$TS" "$AT")`, `fly deploy --app "$APP" --ha=false --remote-only`, `fly scale count 1 --app "$APP" --yes`. Record `DEPLOY_APP=$APP` and `DEPLOY_URL=https://$APP.fly.dev` in STATE.md, and `fly status --app "$APP"` must show exactly one machine. `seam/post-deploy.mjs` (env `BASE_URL`, `ADMIN_TOKEN`, `RESTART_CMD`): run `run_scenario f1` then `rollback_agent A-1` over HTTPS; read `/health?deep=1` (record `uptime_s`, `head_seq`, `head_hash`, alerts); run `RESTART_CMD`; poll `/health` up to 90 s; assert `uptime_s` is lower than before, `head_seq` and `head_hash` equal, deep `intact` true, `alerts.open` 0, then print `post-deploy: ok head=<n> intact=true restarted=true`.
- **gate:** `APP=$(grep '^DEPLOY_APP=' STATE.md | cut -d= -f2) && BASE_URL=https://$APP.fly.dev ADMIN_TOKEN=$(cat .secrets/admin_token) RESTART_CMD="fly apps restart $APP" node seam/post-deploy.mjs`
- **expect:** `post-deploy: ok` · `intact=true` · `restarted=true`
- **commit:** `deploy(fly): single-machine volume-backed deployment and live restart proof (R3)`
- **rollback:** `fly apps destroy <app> --yes` only if the app is new and broken; otherwise `fly releases` then `fly deploy --image <previous>`. Never destroy the volume.
- **est:** 40
- **blocks:** —

### PHASE 5 — Human artifacts and final proof

### P5.1 [README, demo script, judge brief]
- **goal:** Write the three human artifacts with the limits stated plainly.
- **files:** `README.md`, `DEMO.md`, `JUDGE.md`, `scripts/check-docs.mjs`
- **build:** README skeleton: `# Rewind` (one paragraph: the sentence from T§0), `## Run` (`npm ci`, `npm run demo`, `npm start`), `## Tools` (table of the nine, T§15), `## Verify` (`npm run verify:all`, `npm run test:seam:container`), `## Deploy` (pointer to `DEPLOY.md`; `Live URL:` value from STATE.md `DEPLOY_URL`, or `not deployed in this run, see DEPLOY.md` when `PENDING_HUMAN`), `## Configuration` (pointer to `.env.example`), and **`## Limits`** with exactly these:
1. The payment is never rewritten. It is flagged, named as a downstream consequence, and left for a human to re-issue.
2. Seven rules, all about invoices. A rule cannot catch an error derived consistently from another error (`INV-TAX-BASE` passes on f1 by construction).
3. Attribution names the first write that broke a rule, not intent. Confidence 0.5 means no baseline; 0.8 means same entity and same timestamp, not a true batch.
4. The ledger is tamper-evident, not tamper-proof. Triggers block edits through SQL and the hash chain detects edits to the file, but someone with file access can rewrite the whole chain consistently. Record `head_hash` from `/health` somewhere you trust to anchor it; this is not automated.
5. One process, one SQLite file on one volume; every write is serialised by one immediate transaction, so concurrent writers take turns and both rows survive with last-writer-wins on the value. No high availability, no horizontal scale; backups are provider volume snapshots plus `VACUUM INTO`.
6. Auth is one admin secret for the five write tools; reads, `initialize` and `tools/list` are deliberately unauthenticated, and the alternative capability URL puts that secret in a path (logged as `/mcp/[redacted]`). Scripted agents use demo fixture tokens that are never reachable from the network. No per-user identity, no rate limiting. Rotating `TOKEN_SECRET` invalidates every token; rotate each agent afterwards.
7. Money is integer rupees; rates are data on the purchase order; rounding is `Math.round`.
8. Reset archives the old world and starts a new one; it is disabled unless `ALLOW_RESET=true`. Scripted agents only; no LLM decides anything.
`DEMO.md`: six beats totalling 180 s, each `### Beat <n> (<start>–<end>)` with the exact tool call and the exact line to say: 1 (0:00–0:25) the problem, ₹19,116 vs payment ₹95,580, nineteen writes between truth and now; 2 (0:25–0:55) `get_system_health` two alerts, BillingBot, seq 10, confidence 1.0, not PayBot; 3 (0:55–1:30) `rollback_agent A-1`, writes seq 29–32, `preserved 15 / recomputed 3 / repaired 1 / lost 0`, snapshot would lose 15; 4 (1:30–2:05) receipt 32 rows verified, ledger intact, payment untouched, re-issue; 5 (2:05–2:40) `scripts/tamper-demo.mjs 12` locally, health shows `BROKEN at seq 12`, `scripts/verify-chain.mjs` agrees, `reset_demo_data` restores; 6 (2:40–3:00) limits 1, 3 and 4 stated aloud, nine tools, one URL. `JUDGE.md`: six `### Q<n>` entries, each answer at most three sentences ending with the command that proves it: Q1 why not an audit log or event sourcing (T§2); Q2 how do you know seq 10 not seq 14 (first pass→fail, deterministic, S1); Q3 two agents write the same field at once (D11, S5); Q4 can the ledger be edited (triggers + chain + the anchoring limit, S2); Q5 why is the payment not fixed (limit 1); Q6 what does restart do and what does production mean here (WAL, volume, S3, post-deploy). `scripts/check-docs.mjs`: assert README contains `## Limits` and each of the eight limit sentences' first five words; `DEMO.md` has exactly six `### Beat` headings and contains `BillingBot`, `seq 10`, `1.0`, `32`, `seq 12`; `JUDGE.md` has exactly six `### Q` headings; print `docs: ok`.
- **gate:** `node scripts/check-docs.mjs`
- **expect:** `docs: ok`
- **commit:** `docs: README with honest limits, 3-minute demo script, judge brief (R11)`
- **rollback:** Reset; ship README with the Limits section alone.
- **est:** 40
- **blocks:** P5.2

### P5.2 [Clean-clone proof and release tag]
- **goal:** Prove a stranger can run everything from a fresh clone.
- **files:** `STATE.md`
- **build:** Commit everything; `git status --short` must be empty. Tag after the gate passes: `git tag v1.0.0-prod`. If `DOCKER` is present also run `npm run test:seam:container` once and record its result in STATE.md. Fill `## resume` with `DONE` and a three-line summary of what is proven and what is not (SKIPPED tasks, `SDK=absent`, `DEPLOY_URL`).
- **gate:** `D=$(mktemp -d) && git clone -q . "$D" && cd "$D" && npm ci && npm run verify:all`
- **expect:** `pass 89` · `mcp-smoke: 4/4` · `golden: ok` · `pass 10` · `fail 0`
- **commit:** `chore(release): clean-clone verify:all green, tag v1.0.0-prod`
- **rollback:** Diagnose from the first failure line; common cause is a file missing from git (`git status --ignored`).
- **est:** 15
- **blocks:** —

## 6. Acceptance tests (the seam tests)

| Id | File | Setup | Asserts |
|---|---|---|---|
| S1 | `seam/01-repair.seam.mjs` | process (and container), fresh DB, bearer | f1 → A-1/A-2; attribution BillingBot seq 10 conf 1.0; repair seq 29–32; `15/3/1/0`; receipt 32 verified; qty history `[6,10,29]`; payment untouched; 7 rules PASS |
| S2 | `seam/02-tamper.seam.mjs` | after S1 flow, server stopped | raw UPDATE blocked by trigger (`scripts/try-tamper.mjs`); after trigger drop + edit at seq 12 the server reports `BROKEN at seq 12`, deep health `intact:false`; offline verifier agrees |
| S3 | `seam/03-restart.seam.mjs` | same DB across restarts | SIGTERM exit 0 and state identical; SIGKILL loses nothing, repair still completes |
| S4 | `seam/04-unauthorised.seam.mjs` | `MCP_WRITES=bearer` | 401 `-32001` for five write tools without/with wrong secret; URL secret works; gateway refusals `unknown_token`/`no_permission`/`agent_quarantined`; ledger head never moves on refusal; no secret in output |
| S5 | `seam/05-concurrency.seam.mjs` | live server + 4 writer processes | 20 parallel rollbacks → one repair; 200 cross-process writes → contiguous chain, `old`=previous `new`, intact |
Plus `00-harness` (smoke), and the 89 in-process tests (49 original + 40 new) staying green.

Every assertion above goes through HTTP or `runScript`, so the identical files run in `process` and `container` mode with no host access to the database file.

## 7. Deployment and operations

| Item | Value |
|---|---|
| Image | `node:24-bookworm-slim`, multi-stage, non-root, `/data` volume, port 8080 (P4.1) |
| Host | Fly.io, one machine, volume `rewind_data` at `/data`, region `bom`, `--ha=false` (D14) |
| Required env | `TOKEN_SECRET` (32+), `ADMIN_TOKEN` (16+ `[A-Za-z0-9_-]`); the rest per `.env.example` |
| Health | `GET /health` (shallow, platform check), `GET /health?deep=1` (full chain) |
| Auth | Writes: bearer or `/mcp/<ADMIN_TOKEN>`; reads, `initialize`, `tools/list`: open (D5, stated in README limits) |
| Deploy | `fly deploy --app "$APP" --ha=false --remote-only`, then `node seam/post-deploy.mjs` |
| Restart | SIGTERM → drain → SDK handler close → WAL checkpoint → close → exit 0; Fly `kill_timeout=15` |
| Backup | Before any deploy: `fly ssh console -C "node -e \"require('better-sqlite3')('/data/world.db').prepare('VACUUM INTO ?').run('/data/pre-deploy.db')\""`; Fly volume snapshots are provider-level (verify with `fly volumes snapshots list`) |
| Rollback | `fly releases` → `fly deploy --image <previous>`; migrations are forward-only, so restore `/data/pre-deploy.db` if a migration shipped |
| Rotate agent token | `fly ssh console -C "node scripts/rotate-token.js AG-PAY"` (prints once); rotating a fixture agent breaks its scripted scenario until reset |
| Rotate `TOKEN_SECRET` | Invalidates all tokens; set the secret, then rotate every agent |
| Demo window | If a client cannot send a bearer header, use the capability URL `POST /mcp/<ADMIN_TOKEN>`; last resort `fly secrets set MCP_WRITES=open` for a disposable sandbox only |

## 8. Requirement traceability

| Req | Task(s) |
|---|---|
| R1 MCP first | P2.2 (handler serves both eras), P2.3, P3.1 (`tools/list` with no initialize), P3.2 |
| R2 Official transport | P2.1 (verified package, surface recorded, D16), P2.2 (D1 fallback if SDK absent) |
| R3 Deployable | P2.3, P4.1, P4.2, P4.3 |
| R4 Configuration | P1.1, P2.2 |
| R5 Migrations | P1.2 (P1.8, P1.9 use it) |
| R6 Tokens | P1.3 (rejection log), P1.8, P2.2, P3.4 |
| R7 Four defects | P1.4 (atomic), P1.5 (empty/inverted window, `prev_hash`), P1.6 (f3) |
| R8 Integrity on demand | P1.7, P2.3, P3.2 |
| R9 Concurrency, durability | P1.2 (WAL, busy timeout, synchronous), P1.3 (immediate txn), P3.4 (S5), D11 |
| R10 Tests at the seams | P3.1–P3.4, P4.2 |
| R11 Human artifacts | P5.1 |
No gaps: every R appears against at least one task, and every task appears under at least one R.

## 9. Explicit non-goals

| Out | Why |
|---|---|
| REST API, dashboard, UI | The interface is the chat and the terminal (C§4). |
| Any LLM in detection, attribution or repair | A model that can be wrong cannot prove who was wrong. |
| Postgres, queue, compose, HA | One writer on SQLite is the smallest honest system. |
| Rewriting the payment | Money that left an account is not restated. |
| Rate limiting, OAuth, RBAC | Single-tenant demo; writes are gated by one secret. |
| CI service | `npm run verify:all` is the CI; wiring it is an afternoon later. |
| Real batch/transaction ids on the ledger | Changes the hash input and every frozen test (D6). |
| Automated head-hash anchoring | Exposed in `/health`, anchoring is a stated limit. |
| New scenarios or rules; a third f1 alert | `INV-TAX-BASE` passes by construction (T§9). |
| TypeScript, build step | No benefit at this size. |

## 10. Risk register

| Risk | L | I | Mitigation | Early signal |
|---|---|---|---|---|
| Installed SDK v2 surface differs from `docs/sdk-notes.md` expectations | M | M | P2.1 records the real signatures before P2.2 writes against them; D16 fallback to the hand-rolled dispatch | `sdk-ok` fails, or `registerTool` rejects the JSON Schema |
| `registerTool` demands a Standard Schema and the bridge changes `tools/list` | M | M | `SCHEMA_BRIDGE=zod` path plus a snapshot test on all nine schemas | `mcp-smoke` mismatch |
| Native `better-sqlite3` build fails in Docker | M | H | P0.2 first, builder stage has `python3 make g++` | `npm ci` error in P0.2 |
| Fly creates two machines, volumes diverge | M | H | `--ha=false`, `fly scale count 1`, `fly status` shows one machine | two machines listed |
| Container dies at start from `/data` permissions | M | M | Image runs as `node`; never pass `--user` (P4.2) | `docker logs` shows `SQLITE_CANTOPEN` |
| Frozen test breaks from trigger/authority edits | M | M | Only the named edits, logged in STATE.md, test counts unchanged | red `s03`/`s08` |
| Executor loops on test-count mismatch | M | L | Counts are exact; diagnose, never tweak the number | repeated gate fail |
| Secrets in logs or repo | L | H | Redacting logger, S4 output scan, `.secrets/` ignored | S4 scan fails |
| Reset disabled breaks the demo | L | M | `ALLOW_RESET=true` in `fly.toml` | `reset disabled` text |
| Client cannot send bearer | M | M | Capability URL `/mcp/<secret>` | connector auth error |
| Session loses context mid-phase | M | M | STATE.md `## resume` + a commit per task; `session-2/LOG.md` as the fallback record (§0.3) | cannot state the current task id |
| Time overrun | M | M | Cut order in §0.4; 730 min budget with sitting boundaries | P3 not started at 6 h |

## 11. Definition of done (reviewer runs these)

1. `git status --short` is empty; `git tag --list 'v1*'` shows `v1.0.0-prod`.
2. Fresh clone: `npm ci && npm run verify:all` → `pass 89`, `mcp-smoke: 4/4`, `golden: ok`, `pass 10`, `fail 0`.
3. `npm run test:seam:container` → `pass 10` (or STATE.md says `DOCKER=absent`).
4. `curl -s <URL>/health` matches the §P2.3 shape; `?deep=1` → `"intact":true`.
5. `seam/post-deploy.mjs` printed `post-deploy: ok` (or STATE.md says `DEPLOY_URL=PENDING_HUMAN`).
6. `node scripts/check-docs.mjs` → `docs: ok`.
7. `grep -c BLOCKED STATE.md` → `0`.
8. The three demo numbers hold live: BillingBot seq 10 confidence 1.0; receipt 32 rows; tamper seq 12 fails at 12.
9. STATE.md `## resume` says `DONE` and names every SKIPPED task with its reason.

## 12. First ten commands

Read-only probes. They change nothing; branch and file moves belong to P0.1 alone.

```bash
git status --short                      # expect empty (commit or stash anything else first)
node -v && npm -v                       # expect v24.x
npm ci
npm test                                # expect pass 49, fail 0
npm run mcp-smoke                       # expect mcp-smoke: 4/4
npm run golden-check                    # expect golden: ok
grep -c '"test"' package.json           # note the existing test script verbatim
docker version --format '{{.Server.Version}}'   # absent → STATE.md DOCKER=absent
fly version                             # absent → STATE.md FLY=absent
git log --oneline -1                    # expect 4371893 or the caller's HEAD
```
Then start P0.1.
