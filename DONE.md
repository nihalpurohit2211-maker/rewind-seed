# DONE — Rewind, v1.1.0-demo

Recorded 2026-11-29. Every value below was observed by the command beside it in this session; nothing
is copied from an earlier report. Live host: `https://rewind-ledger.fly.dev` (Fly, region `sin`,
one machine, one 1 GB volume at `/data`).

## The seven binaries

| # | Binary | Observed | Command |
|---|---|---|---|
| 1 | `npm run verify:all` green, twice | tests 109 / pass 109 / fail 0 (89 original + 20 Wave-1/2 regression tests incl. `s30` health-status), mcp-smoke 4/4, golden: ok, seam 10/10, exit 0 (two consecutive runs) | `npm run verify:all` |
| 2 | `npm run preflight` green, twice | `PASS 8/8`, exit 0, identical output both runs | `node scripts/preflight.mjs` (×2) |
| 3 | Live `/` returns 200 and explains the incident | `200`, page shows `Ledger rows 28`, `Open alerts 2`, `Rules passing 5/7`, links to `/health?deep=1`, `/proof`, `/mcp` | `curl.exe -s -o NUL -w "%{http_code}" https://rewind-ledger.fly.dev/` |
| 4 | Live `/health?deep=1` shows the incident unrepaired | `alerts.open:2`, `rules.failing:2`, `rows:28`, `intact:true`, `head_seq:28`; the deep path also answers `503` on a broken chain, so the platform check fails on tamper | `curl.exe -s "https://rewind-ledger.fly.dev/health?deep=1"` |
| 5 | Live Origin probe is refused | `403` for `Origin: https://evil.example`; `/health` stays `200` for Fly's internal probe only | `curl.exe -X POST https://rewind-ledger.fly.dev/mcp -H "Origin: https://evil.example"` |
| 6 | `/proof` renders from the DB and `docs/proof.html` exists | live `/proof` → `200`, `28 rows`, `incident open`, A-1/A-2 at first bad seq; `docs/proof.html` → `32 rows`, `15 preserved`, `R-1-32`, reproducible except the render timestamp | `curl.exe -s https://rewind-ledger.fly.dev/proof`; `node scripts/build-proof.mjs` |
| 7 | Video exists, under 3:00, matches the transcript; submission filed | `demo.mp4`, 1280×720, **2:46** (166 s), seven slides that quote the live responses and the `npm run demo` transcript (receipt head from the run, not a constant). Submission: **not filed — the form URL is not in the repo; see below.** | `ffmpeg -i demo.mp4` |

## Demo contract, re-observed

- BillingBot at seq 10, confidence 1.0; A-2 at seq 11.
- Repair writes seq 29–32; `15 preserved / 3 recomputed / 1 repaired / 0 lost` over a 19-write window.
- Receipt `R-1-32`, 32 rows verified; tamper at seq 12 is reported broken at seq 12 (seam S2.1/S2.2).
- `INV-TAX-BASE` passes by construction; exactly two alerts on f1.

## Waves shipped in this session

| Commit | Task |
|---|---|
| `46cffd7` | W1.1 Origin + Host 403 |
| `4c563d4` | W1.1b exempt the platform `/health` probe from the Host guard |
| `9da60d9` | W1.2 live world mid-incident (`run_scenario f1`, unrepaired) |
| `1fab475` | W1.3 landing page at `/` |
| `177a31f` | W1.6 non-string entity/field → `isError` |
| `b418cb0`, `31c0ca4` | W1.4 `/proof` + reproducible `docs/proof.html` |
| `c16592b` | W1.5 documentation truth pass |
| `a26a8c1` | W1.7 `scripts/preflight.mjs` |
| `632aa7d`, `b4d4a62` | W2.1 `INV-ONE-PAYMENT` caller-independent |
| `8be4ac1` | W2.2 narrowed writable surface |
| `7e34936`, `ba3df64` | W2.3 `ALLOW_RESET` enforced in `resetWorld` |
| `c75c9c6` | W2.4 Fly deep health check |
| `6359219`, `5c21c6b` | W2.5 proof controls are five copyable commands |
| `38c3cda`, `b755895`, `49c1dd9` | W3.2 README/JUDGE alignment, Wave 4 limits |
| `98f672e` | T6 deep `/health` answers `503` when the chain is broken (closes the S5 residual: the platform keys on status) |
| `d8442cc` | T1 CI runs `scripts/preflight.mjs`; the image `HEALTHCHECK` probes `/health?deep=1` |
| `a23b267` | T3 landing labels the MCP endpoint `POST /mcp` |
| `ac474ac` | T4 preflight pins the test count (109); `s27`/`s29` assertions tightened |
| `2a6c0ad`, `20ca5b5` | T5/T5b session-4 why-log; `SESSION_DIR` points at it |
| `078ad59`, `2111258` | T2/T2b evidence links, `DEPLOY` truth pass, live-vs-completed proof separated |

## Polish round (post-release)

The release shipped with the deep health path present but a `200` on a broken chain, CI that never
ran `scripts/preflight.mjs`, and docs that conflated the live proof with the completed proof. This
round closed those three gaps and re-deployed.

- T6: `/health?deep=1` answers `503` when the chain is broken, so the platform check actually fails on tamper.
- T1: CI runs `scripts/preflight.mjs`; the image `HEALTHCHECK` probes `/health?deep=1`.
- T3: the landing page labels the MCP endpoint `POST /mcp`.
- T4: preflight pins the test count at 109; the `s27`/`s29` assertions are tightened.
- `docs/proof.html` was regenerated with the five copyable commands.

Tag: `v1.1.0-demo` is re-pointed to the final HEAD of this round so the release includes T6 — it read
`434451b` before the re-tag; verify with `git rev-list -n1 v1.1.0-demo`.

Deploy: one further `flyctl deploy --app rewind-ledger --ha=false --remote-only` after T6/T1/T3.
Live re-probed: `/` `200` with `POST /mcp`, `/proof` `200`, `/health?deep=1` `200` (`rows:28`,
`alerts.open:2`, `rules.failing:2`, `intact:true`), evil `Origin` `403`, Fly check `passing`.

Verification: `npm run verify:all` → 109/109 + smoke 4/4 + golden ok + seam 10/10;
`node scripts/preflight.mjs` → PASS 8/8 (twice); `node scripts/check-docs.mjs` → docs: ok.

## Video

- File: `demo.mp4` (repo root), 412 KB, 2:46, no audio, 1280×720, H.264.
- Beats: landing → deep health → health/attribution → evidence/repair/counterfactual → receipt/consequence → `/proof` → Origin 403 + preflight.
- **Public URL: not yet uploaded.** There is no upload credential or destination in the repo. To publish, upload `demo.mp4` and record the URL here; the file itself is the artifact that the submission needs.

## Submission

- **Status: PENDING — form URL required.** The submission form link is not present anywhere in the repo
  (`README.md`, `JUDGE.md`, `DEMO.md`, `docs/session-1/`, `session-3/` were searched). Filing is a
  two-minute manual step once the link is known; every field the form asks for is below.

### Checklist to file

1. Open the SEED Hackathon 2026 submission form (link from the organiser pack — not in this repo).
2. Paste the fields in the table below.
3. Attach or link `demo.mp4` (repo root, 2:46). If the form wants a public URL, upload the file and use
   that URL.
4. Submit, then paste the confirmation URL and the UTC timestamp into the line marked
   `submission:` below, commit, and re-tag `v1.1.0-demo` (`git tag -f`).

`submission: PENDING — form URL required — filed_at: <fill on submit>`

| Submission field | Value to paste |
|---|---|
| Project name | Rewind |
| One-liner | One MCP server, nine tools, SQLite. Deterministic detection and attribution (`first_bad_seq`, not the last writer), field-level repair as new ledger rows, a hash-chained ledger and a 32-row receipt. |
| Live demo | https://rewind-ledger.fly.dev/ |
| Proof page | https://rewind-ledger.fly.dev/proof |
| Deep health | https://rewind-ledger.fly.dev/health?deep=1 |
| Repo | https://github.com/nihalpurohit2211-maker/rewind-seed |
| Tag | `v1.1.0-demo` |
| Video | `demo.mp4` in the repo root, 2:46, 1280×720 |
| Track | SEED Hackathon 2026 — "The Age of Autonomy" — Kill Switch |
| Verified | `npm run verify:all` → 109/109 + 10/10 seam; `node scripts/preflight.mjs` → PASS 8/8 (twice); `node scripts/check-docs.mjs` → docs: ok |
| What it proves | The incident is live and unrepaired (28 rows, 2 open alerts, chain intact); attribution names BillingBot at seq 10; repair appends seq 29–32; `15 preserved / 3 recomputed / 1 repaired / 0 lost` over a 19-write window; receipt `R-1-32` verifies 32 rows; tamper at seq 12 is reported broken at seq 12. |