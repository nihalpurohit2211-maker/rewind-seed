# Phase 1 Log — Secure, freeze, align

## Status
- Phase: 1 | Current task: P1-06 | Next available: P1-06
- Branch: `program/v2` | Head: `c46f3d8`
- Baseline verified: `npm test` 112/112/0, `npm run test:seam` 10/10 (clean env)

## Tasks
| ID | Status | Gate | Notes |
|---|---|---|---|
| P1-01 | BLOCKED / HUMAN-PENDING | Old bearer returns 401 on Render + Fly | Requires host access; skip, continue |
| P1-02 | DONE | bearer redacted → `<REDACTED>`, HISTORICAL banner prepended, stays untracked; secret-scan clean | Remove bearer literal, add HISTORICAL banner, keep untracked |
| P1-03 | DONE | secret-scan.mjs written; planted fixture caught all 4 patterns; HEAD passes clean | `scripts/secret-scan.mjs` wired into `verify:all` + CI |
| P1-04 | DONE | `test/s20`, `s29` + new config test green; full suite 112/112/0 | `fly.toml:13` `ALLOW_RESET=false`; `/health` warns when reset on; local reset path documented |
| P1-05 | DONE | baseline.json committed; baseline-floor.mjs green; preflight floor 109 | baseline floor recorded, floor script green |
| P1-06 | TODO | `test/s31-legacy-contract.test.js` green | Name every Legacy Contract assertion |
| P1-07 | TODO | f3 test added; code not bent to document | Assert `15/1/1/0` over window 17 |
| P1-08 | TODO | f1 receipt hash unchanged; `test/s16` green | Receipt edge holes fixed |
| P1-09 | PARTIAL | Docs check green | v1 archived; HISTORICAL banner + README authority order owed |
| P1-10 | TODO | `test/s22` green; new tests | Health status block `{service, business, evidence}` |
| P1-11 | DONE | Every D1–D19 has a line | Written as `ASSUMED` in `STATE.md` |
| P1-12 | HUMAN-PENDING | JC-1 filled or `ASSUMED` logged | Judging contract not supplied; skip, continue |
| P1-13 | TODO | `trace-check` self-test green | `scripts/trace-check.mjs` |

## Log
Append one line per completed task: `<id> <sha> <done>`.
P1-02 cf5913e done
P1-03 06e06f3 done
P1-04 726f427 done
P1-05 c46f3d8 done
