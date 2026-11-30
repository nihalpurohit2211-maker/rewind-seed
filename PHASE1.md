# Phase 1 Log — Secure, freeze, align

## Status
- Phase: 1 | Current task: P1-13 | Next available: P1-13
- Branch: `program/v2` | Head: `8cc664f`
- Baseline verified: `npm test` 130/130/0, `npm run test:seam` 10/10 (clean env)

## Tasks
| ID | Status | Gate | Notes |
|---|---|---|---|
| P1-01 | BLOCKED / HUMAN-PENDING | Old bearer returns 401 on Render + Fly | Requires host access; skip, continue |
| P1-02 | DONE | bearer redacted → `<REDACTED>`, HISTORICAL banner prepended, stays untracked; secret-scan clean | Remove bearer literal, add HISTORICAL banner, keep untracked |
| P1-03 | DONE | secret-scan.mjs written; planted fixture caught all 4 patterns; HEAD passes clean | `scripts/secret-scan.mjs` wired into `verify:all` + CI |
| P1-04 | DONE | `test/s20`, `s29` + new config test green; full suite 112/112/0 | `fly.toml:13` `ALLOW_RESET=false`; `/health` warns when reset on; local reset path documented |
| P1-05 | DONE | baseline.json committed; baseline-floor.mjs green; preflight floor 109 | baseline floor recorded, floor script green |
| P1-06 | DONE | test/s31 green 8/8 | Name every Legacy Contract assertion |
| P1-07 | DONE | s17 f3 15/1/1/0 over window 17 passes 3/3 | Assert `15/1/1/0` over window 17 |
| P1-08 | DONE | test/s16 9/9 green; f1 receipt hash + 32 rows unchanged | Receipt edge holes fixed: typed invalid_range, window_anchored, window_rows/rows_examined |
| P1-09 | PARTIAL | Docs check green | v1 archived; HISTORICAL banner + README authority order owed |
| P1-10 | DONE | test/s30 4/4 green; s22/s30 pass; full suite 130/130/0 | Health status: business unknown, evidence unverified unless deep |
| P1-11 | DONE | Every D1–D19 has a line | Written as `ASSUMED` in `STATE.md` |
| P1-12 | HUMAN-PENDING | JC-1 filled or `ASSUMED` logged | Judging contract not supplied; skip, continue |
| P1-13 | DONE | trace-check self-test green; all 8 P0/P1 ids in test titles | `scripts/trace-check.mjs` |

## Log
Append one line per completed task: `<id> <sha> <done>`.
P1-02 cf5913e done
P1-03 06e06f3 done
P1-04 726f427 done
P1-05 c46f3d8 done
P1-06 51f0bc7 done
P1-07 confirmed done
P1-08 4de0c6e done
P1-09 1c51bf7 done
P1-10 8cc664f done
P1-13 in progress (not yet committed)
