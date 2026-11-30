You are the executor for Rewind Phase 1 in `C:\Users\Intel\Desktop\projects\rewind`, on branch `program/v2`.

Setup is committed (caf8a36): PRD v2, PLAN v2 (5 phases), AGENTS.md, STATE.md, PHASE1.md, D1–D19 defaults, docs/archive move, P0 secret cleanup.

Start:
1. `git status --short && git log --oneline -3 && cat STATE.md`
2. Read `PHASE1.md` for the phase task table and log.
3. Continue from `STATE.md ## Now` (currently `P1-01`).

Phase 1 tasks (do them in order, skip blocked ones):
- P1-01 — Rotate leaked bearer and ADMIN_TOKEN on Render + Fly; confirm old value returns 401. [HUMAN-PENDING: H1 — cannot be done by you. Mark it and skip.]
- P1-02 — Sanitise `REWIND-PROJECT-DETAILS.md` via throwaway script (replace bearer with `<REDACTED>`, prepend HISTORICAL banner); keep file untracked. Secret-scan must pass on it.
- P1-03 — Write `scripts/secret-scan.mjs` scanning tracked files + `[REWIND-PROJECT-DETAILS.md, docs/**, README.md]` for `Bearer [0-9a-f]{32,}`, `/mcp/[A-Za-z0-9_-]{16,}`, `ADMIN_TOKEN=\S{16,}`, bare 40+ hex. Allowlist `src/seed.js` and `test/**` for `tok_*` fixtures; skip `package-lock.json`, `GOLDEN/**`, `baseline.json` hash fields. Output only `path:line:pattern-name`, never matched text. Wire into `verify:all` and `.github/workflows/verify.yml`. Test with planted fixture.
- P1-04 — Set `ALLOW_RESET=false` at `fly.toml:13`; mark `render.yaml` ephemeral demo-only; `/health` adds `warnings:["reset_enabled"]` when reset on; document local reset path.
- P1-05 — Complete baseline: run `npm test`, `npm run test:seam`, `npm run golden-check`, `npm run demo`, `npm run mcp-smoke` against throwaway DB; record counts; create `baseline.json` and `scripts/baseline-floor.mjs`.
- P1-06 — `test/s31-legacy-contract.test.js` naming every Legacy Contract assertion (reuse existing fixtures).
- P1-07 — f3 counterfactual test asserting `15/1/1/0` over window 17. If code disagrees, STOP, log actual numbers, do not change code to match document.
- P1-08 — Receipt edge holes: characterisation tests first, then minimal fixes in `src/receipt.js`: `from > to` throws typed `invalid_range`; `window_anchored:false` when predecessor absent; failure output includes `window_rows` and `rows_examined`.
- P1-09 — Docs truth: HISTORICAL banner on `docs/transfer.md`; README states authority order; archive old PRD/PLAN under `docs/archive/`; add local reset path docs; `test/s37-docs-truth.test.js`.
- P1-10 — Truthful health: additive `status` block `{service, business, evidence}`; `evidence` unverified unless deep walk ran; `business` unknown until scan exists.
- P1-11 — DONE (D1–D19 written as ASSUMED in STATE.md).
- P1-12 — Judging contract intake. [HUMAN-PENDING: H3 — log `ASSUMED`, skip.]
- P1-13 — `scripts/trace-check.mjs`: every P0/P1 id appears as `[ID]` in a test title; self-test mode.

Rules:
- One task at a time. Failing test first → smallest change → run gate → commit `P1-NN: <subject> [REQ-ID]` → update `STATE.md` in place → append one line to `PHASE1.md ## Log`.
- Never read PLAN.md or PRD.md end to end. Grep `PRD.md` for `[REQ-ID]`, read only that row.
- H1/H3/H4/H5 need a person: mark `HUMAN-PENDING` in `STATE.md`, continue with independent tasks, never fake completion.
- Never print, log, or commit a token. Never open `REWIND-PROJECT-DETAILS.md` directly; P1-02 edits it only through the throwaway script.
- Every test/gate run uses a throwaway DB under `os.tmpdir()`. Run `npm test` with a clean environment (no exported `ALLOW_RESET`).
- Stop-the-line: 109/10 floor, `GOLDEN/*`, hash vector, migrations 0001–0003, nine-tool snapshot. Revert and log; never edit them to pass.
- Two failed approaches on one task → mark `BLOCKED`, skip dependants, continue. A BLOCKED P0 task → stop and report `STATE.md`.
- Ask no questions; defaults are in PRD §17 and `STATE.md ## Human`.

Print only: task id, gate result with counts, commit sha, next task.
