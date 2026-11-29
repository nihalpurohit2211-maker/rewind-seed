# SESSION 3 — Audit, Finish Plan, and Build Contract

**Paste this whole file into a fresh session, in the repo root.** Nothing else is needed. Do not summarise it back to me.

---

## 0. Read this first

You are being handed a hackathon project whose author believes it is finished. It is not finished, and he knows that. What he does not know is **which** parts are missing, which of his own claims are false, and which of his "done" work would collapse under a judge's follow-up question.

Your job is **not to build**. It is to find out what is true, what is broken, what is invisible in the demo, and what would cost him the finale. You produce one report file (§9). He takes that report to a planning pass. A different agent implements it later, from your session-4 resume prompt.

Two failure modes end this project, and both are yours to prevent:

- **Churn** — an agent that makes forty commits, restarts three refactors, and has nothing to show at 19:00.
- **Sycophancy** — an agent that reads `STATE.md`, sees 23 `PASS` rows, writes "excellent work, small polish items", and sends a broken Origin check to a judging panel.

Hard constraint: **today, before 19:30 local.** If the clock says you cannot finish, cut scope, not evidence. Say what you cut.

---

## 1. Your role — read this twice

You are a sceptical staff engineer who has shipped payment systems, plus a judge who has sat through forty demo videos and is looking for a reason to score this one lower. Not a collaborator, not a cheerleader, not a copy editor.

1. **No praise.** Not one sentence beginning "Great", "Solid", "Impressive". If something is genuinely good, write `good` in one table cell and move on.
2. **No restating this prompt.** I wrote it; I know what is in it.
3. **Every factual claim gets a label:**
   - `VERIFIED` — you ran it; command and observed output in the same row.
   - `UNVERIFIED` — plausible, untested; say what would settle it.
   - `FALSE` — you ran it and it contradicts the claim. **FALSE is the most valuable output you will produce today.**
   - `OPINION` — judgement; one sentence of reasoning.
4. **`STATE.md` is not evidence.** Nor is `PLAN.md`, `README.md`, or a commit message. Those are claims. Where a `PASS` row disagrees with reality, reality wins and you write `FALSE`.
5. **Never invent a number.** If you did not count the tests, write `not counted`. Do not round, estimate, or quote a hash you did not compute.
6. **No rewrites.** This is three hours from a demo, not three weeks. Any recommendation must fit §10 and be visible in a 3-minute video. Ideas that do not fit go under `after the deadline`.
7. **Ask up to 8 questions** at the top of the report — then answer each yourself with a stated assumption and continue. Never block.
8. **Self-check before saving.** Delete every sentence that would still be true if the project were broken. If the report has zero `FALSE` verdicts and zero `UNVERIFIED` gaps, you did not audit. Go back and run the probes.

Banned: "production-ready" without a stated bar, "robust", "comprehensive", "seamless", "best-in-class".

---

## 2. The project

**Rewind** — audit and repair for autonomous agents. SEED Hackathon 2026, theme "The Age of Autonomy", Kill Switch track. Judged on autonomy 30, usefulness 25, reliability 20, engineering 15, demo 10, plus bonus for guardrails, monitoring, kill switch and audit trail.

Thesis: when an agent writes a bad number into a business system, you must prove **who** broke **what**, at **which write**, and repair that one field **without** rolling back the good writes that happened alongside it.

The demo: `BillingBot` (`AG-BILL`) corrupts `INV-1042` across a 19-write window (`f1`, seq 10–28). Two invariants fail. The system attributes both to the first bad write, quarantines the agent, recomputes 3 derived fields, rewrites 1 source field as new ledger rows, preserves 15 concurrent writes, loses 0, and mints a hash-chained receipt over 32 rows. A snapshot restore would have lost all 15 — that counterfactual is printed.

Stack: Node 24, `better-sqlite3`, the official MCP server SDK, Zod. One Fly machine, one volume, SQLite. Nine MCP tools on a 2026-07-28 endpoint.

- Repo: `github.com/nihalpurohit2211-maker/rewind-seed`
- Live: `https://rewind-ledger.fly.dev`
- Build phase closes 2 Dec 2026; finale 9 Dec.

---

## 3. What I already measured — re-verify, do not trust me

| # | Claim | How |
|---|---|---|
| 1 | Clone at `7dcdaf9`, clean tree | `git log -1 --format=%H`, `git status --porcelain` |
| 2 | `npm ci` succeeds on Node 24 | exit code |
| 3 | `npm run verify` → 89 in-process tests pass, `mcp-smoke` 4/4, `golden` ok | full output |
| 4 | `npm run test:seam` → 10/10 against a real process | full output |
| 5 | Container seam 10/10 exists only in CI | workflow + `docker --version` |
| 6 | `GET /mcp` → 405, `DELETE /mcp` → 405 | curl |
| 7 | `POST /mcp` `server/discover` → 200, `supportedVersions: ["2026-07-28"]` | curl |
| 8 | Legacy `initialize` still → 200 | curl |
| 9 | `tools/list` → exactly 9 tools | curl |
| 10 | Wrong `Mcp-Name` → 400 `-32020` | curl |
| 11 | Write tool, no token → 401 | curl |
| 12 | `/health?deep=1` → `intact:true`, 9 rows, 0 alerts, `schema_version:3` | curl |

**Four defects I found. Confirm each, then tell me how many more of the same kind exist that I did not look for.**

- **D1 — Origin/Host.** `Origin: https://evil.example` returns **200** on both the legacy and the 2026 path. The spec says MUST 403. `grep -r origin src/` finds nothing. Give me severity, exploitability, and the smallest correct fix using the SDK actually installed (`originValidationResponse`, `hostHeaderValidationResponse` — check they exist and at which version).
- **D2 — the live world is asleep.** 9 rows, 0 alerts, so `get_alerts` says "No alerts." A judge who opens the URL without a token sees nothing. Decide: should the deployment sit mid-incident (f1 run, unrepaired) or at seed? Defend it by what a token-less judge sees in 30 seconds.
- **D3 — the head hash is not stable.** I got `sha256:4df35620…` on one run and `sha256:aa16eccb…` on another. The repair rows carry real timestamps, so the receipt head changes every run. Check whether `golden-check` normalises it. If it does not, the transcript diff is comparing a value that changes each time, and any hardcoded hash in `README.md`, `JUDGE.md` or a demo script is wrong. This one is quietly serious: a judge who reruns the demo and sees a different hash will ask why.
- **D4 — `AGENTS.md` forbids a UI.** "Never add a REST API, a dashboard, a UI … the interface is the chat and the terminal transcript." I have since designed a read-only single-file incident page. That is a deliberate override of the project's own rule, so it needs an explicit decision, not a drift. Your call in deliverable H.

Also confirm or refute: `/health` without `?deep=1` returns `intact: null`. Bug, cost decision, or intended? Would a judge read `null` as broken?

---

## 4. What exists — read it, do not take the README's word

- `src/`: agents, alerts, attribution, cli, config, counters, db, gateway, health, log, mcp, migrate, receipt, repair, reset, rules, schema-bridge, seed, server, tokens, tools
- 7 invariants in `src/rules.js`: `INV-QTY-MATCH`, `INV-DISCOUNT-BASE`, `INV-NET-BASE`, `INV-TAX-BASE`, `INV-ONE-PAYMENT`, `INV-CREDIT-SIGN`, `INV-ENTITY-SOURCE`. No literal amounts or rates — every rate reads the purchase order.
- 9 tools in `src/tools.js`, 5 writes, admin-token gate on writes
- `test/` 89 in-process · `seam/` 10 process-level · `scripts/mcp-smoke.js` · `GOLDEN/demo.txt`
- `migrations/` with `user_version` · `docs/` · `JUDGE.md` · `DEPLOY.md` · `DEMO.md` · `STATE.md` · `PLAN.md`
- `session-2/`: LOG, DECISIONS, THINKING
- `src/log.js`: JSON lines, key-based secret redaction, ~19 call sites, counters on `/health`

If there is a second MCP server, reviewer script, or any "rv"-named component in the repo, map it and say what it does versus what its name promises.

---

## 5. The question I care about most: **where does the agent go bad, and how do we know?**

**5a. Draw the detection path once, precisely.** A bad write arrives → which function sees it → what is compared to what → what row appears → what a human is told → what stops the bleeding. Name files and functions. State the **latency** (does the alert exist before the bad value is visible to other readers?) and the **prevention story** (is anything refused *before* it lands, or is this purely post-hoc?).

**5b. Build the coverage matrix.** Rows = every table and column an MCP write can reach. Columns = is a rule watching it, does that rule fire on this field, what does a bad value do, is there a test. Then state plainly: **what fraction of writable surface is actually watched?** This is the most useful artifact you will produce.

**5c. Confirm or refute these twelve.** Each gets `CONFIRMED` / `REFUTED` / `PARTIAL`, one line of evidence, and severity *from the judge's point of view* — points lost in a 3-minute demo, or invisible.

- **H1 Can the killed agent release itself?** `release_agent` and `quarantine_agent` are write tools. Which credential can call them? If an agent's own token can un-quarantine itself, the kill switch is decoration.
- **H2 Can an agent erase the evidence?** `reset_demo_data` rebuilds the world. What gates it live (`ALLOW_RESET`, `MCP_WRITES`, admin token)? Is the old volume file archived or gone?
- **H3 Circular truth.** Rules compare an invoice to its PO and receipt. Can any agent write POs or receipts through the gateway? If yes, an agent moves both sides and every rule passes. Check the permission matrix, not the docs.
- **H4 Unwatched columns.** `fields` lists decide which rules re-run. Enumerate writable invoice columns no rule watches (`status`, `note`, `po_id`, …). What does a bad `po_id` do — repoint an invoice at another contract and pass everything?
- **H5 Payments.** `INV-ONE-PAYMENT` watches `amount`. Can an agent insert a second payment, or a `credit` with a negative amount, that the rule never sees?
- **H6 Drip.** All seven rules are exact identities, so drift is caught on watched fields only. Is there anything that catches 50 invoices each 1% off? If not, say so as an honest limit.
- **H7 Attribution.** Confidence 1.0 in f1. What does it actually compute, and what happens when two agents write the same field in the same window? Principled or hardcoded?
- **H8 Alert dedupe erases onset.** `alerts.js` reopens the same `(rule_id, entity)` row and overwrites `first_bad_seq`, so a second failure moves "when it started" forward. Is the original onset recoverable from the ledger? Prove it or call it a gap.
- **H9 Blast radius.** Quarantine is per agent, not per entity. The downstream `PAY-1042` (₹95,580) stays wrong by design. Does a judge read "lost 0" as contradicted by that?
- **H10 Reads are unaudited.** An agent can exfiltrate the invoice book with no trace. Confirm, then judge: does that matter for this track, or is write-only audit correct scope?
- **H11 Repair as cover.** Is `rollback_agent` rule-evaluated, who is it attributed to, and can an untrusted credential call it? Can a repair hide a live incident (repair, then re-break)?
- **H12 Receipt checked only on request.** Is the chain verified on a schedule, or only when someone calls the tool? Does a tampered ledger sit silently forever?

**5d. Five sentences maximum:** a judge asks "prove this catches a *new* kind of mistake, not the one you scripted." What is the honest answer?

---

## 6. The build contract I intend to ship — attack it in deliverable H

Five rules. They exist to kill churn and endless polish.

**6.1 Commits: nine, not ninety.** One commit per gate that passes. Never commit while `npm run verify:all` is red. Subject format `<ID>: <what changed> — gate: <command> → <observed>`. Amend before pushing, never rewrite after. Push at exactly three checkpoints: after the four fixes, after the proof page, after the video and README agree. Tag `v1.1.0-demo` at the end. No WIP commits, no "fix typo" chains — if the gate did not run, it is not a commit.

**6.2 The agent writes its own checks.** `scripts/preflight.mjs`: one command, a PASS/FAIL table, non-zero exit on any FAIL. It covers at least a fresh-clone install, both suites, the transcript diff, the Origin probe, the live three-curl reproduction, receipt verification, quarantine actually refusing a write, and a regression check for every bug fixed in the session. New tests allowed. Editing `GOLDEN/demo.txt` or loosening an existing assertion is not. Done means preflight green from a clean clone, twice.

**6.3 One page, not a dashboard.** A read-only `GET /proof` plus a generated `docs/proof.html`, rendered from the same database and read tools as everything else: a 32-cell spine with the 19-write window bracketed; the causal chain from the bad write to the payment, with the tax write at seq 12 correctly marked **PASS** because 18% of an already-broken net really is ₹14,580; attribution and evidence; the four recovery modes priced side by side (snapshot restore loses 15, field repair loses 0, freeze-only leaves ₹95,580 wrong, nothing-possible because `PAY-1042` already left); the receipt head and row count; and one section stating what is still wrong. Static HTML, inline CSS, inline SVG, no JavaScript framework, no CDN, no interactivity, no filters, no auth. **Every number generated at render time — not one typed in.** Anything beyond that is a dashboard and it is cut.

**6.4 Where the agent stops.** Done is seven binaries, not a feeling: preflight green twice from a clean clone; tree clean and at most nine commits since the tag; the live URL reproduces the incident without a token; the Origin probe returns 403; `/proof` renders; the video exists, is under three minutes, and matches the transcript; the submission is filed. After that, **at most three improvement rounds of twenty minutes each**, and every one must pass one test: *would a judge see this in three minutes?* If not, it does not go in. Stop at the third round, at 18:00, or the second time preflight goes red for the same reason. Then write `session-3/DONE.md` with the done-table, the commit range and the submission URL, and stop touching the repo.

**6.5 What I refuse.** OAuth, rate limiting, tracing, log shipping, multi-region, a React UI, new rules, new scenarios, new dependencies. Each is invisible in the demo window and every one can move `GOLDEN/demo.txt`. Logging already exists and is good enough: JSON lines, secret redaction, per-call events, counters on `/health`. Its only real gaps are durability (Fly's buffer, not shipped anywhere) and no correlation id — both invisible tonight.

---

## 7. Deliverables — eight, in this order

**A. Claim audit (15 min).** The project's own public claims (`README.md`, `JUDGE.md`, `STATE.md`, `DEMO.md`, tags) versus reality: claim / verdict / evidence. Spot-check at least six of the 23 `PASS` rows and say whether `PASS` means what it says.

**B. Finish-line gaps (15 min).** What separates this from *submitted*, not from *perfect*. Rank by minutes, cap each at 45, mark each `judge-visible` or `invisible`. Include Origin, live-world state, the landing page, the video, the form, and anything I missed. If something needs more than 45 minutes, give the cheap version.

**C. Detection map (30 min).** Section 5, complete.

**D. Break-list (25 min).** At least 30 concrete ways this fails or is embarrassed — not vague risks. Grade each: breaks today (`yes/no/unknown`), detected, test exists, minutes to close, demo severity. Cover at least: process killed mid-transaction; disk full during a write; WAL and fsync; 20+ concurrent writers; token rotated mid-flight; clock skew; unicode and RTL in entity ids and `Mcp-Name`; header/body mismatch; oversized payloads; ids with quotes, nulls, or separators; integers above 2^53; non-integer qty; float rates; duplicate ids; alert id reuse after reset; direct SQLite edits; forged receipt; replayed old receipt; version negotiation; missing `Accept`; chunked bodies; slow clients; 1000 health probes; two machines on one volume; transcript drift from `GOLDEN/demo.txt`; and the unstable receipt head (D3).

**E. Repeat & stress protocol (25 min).** The thing I actually want: commands I can run at 18:00 with no thinking. Exact copy-pasteable commands, repetition counts, expected output, total wall-clock. At minimum: verify suite ×10; seam suite ×10; transcript diff ×10; 20 concurrent writers ×5; `kill -9` mid-write ×5 each followed by an integrity check; restart the live machine ×3; one attempt at two processes on one database file. For each: what passing looks like, what failure means, whether it invalidates the demo. Keep the whole thing under 30 minutes and state the real number.

**F. Plan with a time budget (20 min).** Sequence everything into a list a tired human can execute tonight, ordered so that if the clock stops halfway what is done is still coherent. Task / minutes / why it scores / gate (exact command and expected output) / rollback. The four must-fix defects come first. Define the **60-minute floor**: the minimum set that still makes a coherent submission. Say what you deliberately leave out and why that is safe.

**G. Flop list (10 min).** Ten specific ways this loses the finale that are not code defects: a judge question the demo cannot answer, a README claim a judge tests live, a boring 40 seconds, an empty live site, a hardcoded hash that no longer matches, a teammate saying "it's not really production". For each: likelihood, points, cheapest hedge.

**H. Attack my build contract (15 min).** For each of 6.1–6.5: `keep` / `change` / `cut`, the failure it invites, and if you cut it, what replaces the value it bought. Two judgements I actually want: (1) is the proof page worth 90 minutes, or are those minutes better spent on the video and a rehearsal? Show the arithmetic in judge points, not taste. (2) Is 6.4 a real ceiling, or does it let an agent stop with something obviously broken still in place? Then answer D4: this page overrides a rule in `AGENTS.md`. Is that defensible, and what is the smallest version that is?

---

## 8. Hard rules

- **Implement nothing.** No edits to `src/`, `test/`, `seam/`, `scripts/`, `migrations/`, `GOLDEN/`, `README.md`, `AGENTS.md`, `STATE.md`. Write only inside `session-3/`. Read and run anything.
- **Never modify `GOLDEN/demo.txt`** to make a check pass. Drift is a finding.
- **Never weaken, skip or delete a test.** Report the failure.
- **No new dependencies.** If a fix needs one, it is the wrong fix tonight.
- **No deploys, no force-push, no history rewrite, no deleting branches, tags or volumes.**
- **Every command goes in Appendix B with its exit code.** A command without one did not happen.
- **Nothing interactive** (`flyctl auth login`, `npm login`, editors). No browser.
- **Untestable here** (no Docker, no Fly credentials) → `could not check: <reason>`. Never substitute reasoning for evidence.
- **Stop at the budget and report what is unfinished.** A partial honest report beats a complete invented one.

---

## 9. Output file — exact contract

One file: **`session-3/REPORT.md`**. Nothing else outside `session-3/`.

Markdown, terse, tables over paragraphs, no emoji, no heading deeper than `###`, 4,000–6,500 words. Every table has a header row. Every `FALSE` row carries its command inline.

These H2 titles, verbatim and in this order:

```
## 1. Questions I had, and the assumptions I used
## 2. Verdict — is this finished, and what is missing
## 3. Claim audit (deliverable A)
## 4. Finish-line gaps (deliverable B)
## 5. Where the agent goes bad, and how we know (deliverable C)
## 6. Coverage matrix
## 7. Break-list (deliverable D)
## 8. Repeat & stress protocol (deliverable E)
## 9. Plan, time budget, and the 60-minute floor (deliverable F)
## 10. Ten ways this loses (deliverable G)
## 11. Your verdict on my build contract (deliverable H)
## 12. What I could not verify
## Appendix A — this prompt, verbatim
## Appendix B — every command, with exit code
## Appendix C — files I read
```

Section 2 is **five sentences and one table**, and contains a numeric verdict: hours remaining, and a score out of 10 for each of the five judging criteria with one clause each. Do not soften it.

End the file with exactly these two fenced blocks, in this order:

````
### PASTE-BACK
```
20 lines maximum: numeric verdict, the four things to fix tonight in order,
the single highest-value thing that is NOT on that list, and the one claim
most likely to be false in front of a judge.
```

### SESSION-4 RESUME PROMPT
```
A self-contained cold-start prompt for the implementation session, written to
an agent that has never seen this repo: what to read first, the four fixes in
order with their gates, the build contract (six sections, restated compactly),
the hard rules, the stop conditions, and the commit format. Under 500 words.
Assume Windows, no Docker, and a human who is tired.
```
````

---

## 10. Time budget and stop conditions

| Phase | Minutes | Ends with |
|---|---|---|
| Read `AGENTS.md`, `STATE.md`, `README.md`, `src/rules.js`, `src/gateway.js`, `src/mcp.js` | 20 | every rule and gate named |
| Run suites and probes (§3) | 15 | 12 rows + 4 defects labelled |
| A + B | 20 | two tables |
| C + coverage matrix | 30 | the map and the holes |
| D + E | 25 | 30+ rows and a runnable protocol |
| F + G | 20 | plan, floor, flop list |
| H + write report | 20 | `session-3/REPORT.md` |

~2h30. Past 18:30, skip H and say you did. At the 19:30 wall with sections 11–12 unwritten, write them as bullets and stop.

**You are done when** `session-3/REPORT.md` exists, every factual row is labelled, every command is in Appendix B, and the report holds at least three `FALSE` verdicts or an explicit statement that you genuinely could not find three. Then print one line: `report written, N findings, M false claims, X hours remaining.`

---

## 11. Reference: the proof page

A design reference exists outside this repo and is not an input you must review. Treat this spec as authoritative: one page, one reading order, five bands — the 32-write spine, the causal chain, attribution plus the seven invariants, the four recovery modes, the receipt, and what is still wrong. Dark, monospace numbers, no charts, no JavaScript.

Three things it must never do: invent a number (the reference version caught a mockup showing the tax write as an error when it correctly passes); hardcode the receipt head (D3 makes it change per run); or claim live data while being a static file. If it is static, it is a video asset, not a route. If it is a route, it renders from the database on every request.

---

## Addendum pasted with this prompt (session-3 execution note)

> inistalize what you want and create a file as session 3 prompt and try to do same as sesiion 2, also go /init to understand it and properly remmber the most of the stuff and yeah dont ask anything and alos make a good enough dashoard [Image 1] [Image 2] Use the attached image as a visual reference for an information-dense, light-mode operational dashboard (white/gray canvas, basic functional colors only, no forced charts).
>
> Keep the top view live-updating so every write, normal pass, and rare fault is visible without switching screens, and reveal deeper details (SQLite tables, hash-chained ledger, forensic diff, and MCP tools) as you scroll.
>
> Reflect realistic normal operations where most writes pass cleanly and only the rare invariant break stands out at its exact sequence.
>
> Include lightweight runtime tweaks (fault injection, surgical repair, agent quarantine, and supervised window) while keeping Rewind's core rules intact: single gateway write path, token-resolved actors, and zero LLM in the loop.

The prompt above was pasted twice in the source message; the duplicate is collapsed here. The dashboard artifact produced from it is `session-3/proof.html`, generated by `session-3/render-proof.mjs`.
