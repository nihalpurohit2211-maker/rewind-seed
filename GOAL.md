# GOAL — Rewind, to the finale

This file is the standing goal for every session from here to 9 Dec. If a session's context is lost,
read this file and `PRD.md`; they are the two sources of truth for *what is left*.

## The end state, stated once

A judge opens `https://rewind-ledger.fly.dev`, sees a page that explains the incident in one screen,
clicks one link and sees the ledger mid-incident with the bad write in red at seq 10, watches a
three-minute video that ends with a verified 32-row receipt, and cannot find a claim in the repo
that a single command falsifies.

Nothing else. No new features, no new rules, no new scenarios, no new dependencies, no rewrite.

## Definition of done — seven binaries

| # | Binary | Proof |
|---|---|---|
| 1 | `npm run verify:all` green from a clean clone, twice | 89 tests, smoke 4/4, golden ok, seam 10/10 |
| 2 | `npm run preflight` green from a clean clone, twice | one PASS/FAIL table, exit 0 |
| 3 | Live `/` returns 200 and explains the incident | `curl -s -o NUL -w "%{http_code}" https://rewind-ledger.fly.dev/` → `200` |
| 4 | Live `/health?deep=1` shows the incident unrepaired | `alerts.open:2`, `rules.failing:2`, `intact:true` |
| 5 | Live Origin probe is refused | `Origin: https://evil.example` → `403` |
| 6 | `/proof` renders from the DB and `docs/proof.html` exists | both show 32 rows, 15/3/1/0, receipt head |
| 7 | Video exists, under 3:00, matches the transcript; submission filed | file + submission URL in `DONE.md` |

## Wave order — do not reorder

| Wave | Theme | Why this order | Session |
|---|---|---|---|
| 1 | Demo-critical: Origin, live world, landing, proof, docs truth, preflight | These are the things a judge can falsify in one click | 4, 5 |
| 2 | Credibility: `INV-ONE-PAYMENT`, writable-column narrowing, reset gate | Follow-up-question surface, not demo surface | 6 |
| 3 | Delivery: video, README/JUDGE alignment, submission, tag | Worthless if filed late | 6, 7 |
| 4 | Documented limits, no code | Closes the "you didn't tell us" objection | 7 |

## Hard rules that survive every session

- `GOLDEN/demo.txt` is never edited. Drift is a finding.
- No existing test is weakened, skipped or deleted. New tests are allowed.
- No new dependencies. No new rules. No new scenarios. No TypeScript. No build step.
- The demo contract is frozen: `A-1@10`, `A-2@11`, 32 ledger rows, `15/3/1/0`, 19-write window.
- Money stays integer rupees. Rates stay data on the purchase order. No literal rate in a rule.
- Identity comes from the token. Attribution names `first_bad_seq`. The payment is never rewritten.
- `.secrets/` never enters a repo, a log line, a commit or chat.

## Stop conditions

Stop at 18:00 local, at the second same-cause red preflight, or when all seven binaries are true —
whichever comes first. Then write `DONE.md` and stop touching the repo.

## What this goal is not

It is not "make the code better". Every task below either makes a judge-visible claim true or
removes a claim a judge can falsify. If a task does neither, it is not in the PRD and does not ship.
