# session-3 — DECISIONS

## D-101 — audit only, no product edits
- context: the prompt forbids implementation; the addendum asks for a dashboard.
- options: (a) fix defects, (b) audit + artifact, (c) audit only.
- chose: (b). Report + a generated artifact under `session-3/`; zero edits to `src/`, `test/`, `GOLDEN/`, docs.
- because: a fix without a gate is churn; the report is the deliverable. Counter-argument: 2h41 is enough for one fix (Origin) and a fixed hole is worth more than a written one.
- gave up: the Origin fix ships tonight only if session 4 runs.
- reversible: yes, the report names the exact patch site.

## D-102 — dashboard rendered from two real snapshots, not mock data
- context: the reference images show a live console; a static file cannot be live.
- options: (a) mock data matching the images, (b) one DB snapshot, (c) mid-incident + post-repair snapshots from real code.
- chose: (c), via `resetWorld` + `runScenario('f1')` + `repair()`, two temp DBs.
- because: no invented numbers; the tax row correctly shows PASS; the head hash is read, never typed. Counter-argument: two snapshots is more code than one.
- gave up: a real live route; the page says "rendered <timestamp> from <db>" in the header and footer.
- reversible: yes, `render-proof.mjs` is standalone.

## D-103 — keep the page inside session-3
- context: `AGENTS.md` forbids a UI; `6.3` asks for `/proof` plus `docs/proof.html`.
- options: (a) write `docs/proof.html` now, (b) keep it under `session-3/` and let session 4 copy it.
- chose: (b). The audit's hard rule is "write only inside session-3/".
- because: moving one file in session 4 is trivial; breaking the audit boundary is not. Counter-argument: the artifact is less discoverable.
- gave up: a README link tonight.
- reversible: yes.

## D-104 — `npm ci` proved in a temp dir, not in the repo
- context: claim 2 needs a clean install; running it in place would wipe `node_modules` mid-audit.
- options: (a) `npm ci` in place, (b) temp dir with `package.json` + lock.
- chose: (b). Exit 0, `better-sqlite3` loads.
- because: same inputs, no risk to the working tree. Counter-argument: a temp dir does not prove the repo's `node_modules` state.
- gave up: nothing material.
- reversible: n/a.

## D-105 — "FALSE" reserved for executed contradictions
- context: `JUDGE.md` Q2 and README "never a throw" are contradicted by code, not by a command in every case.
- options: (a) label doc-vs-code mismatches FALSE, (b) label them OPINION.
- chose: (a) where a probe or a quoted line contradicts the sentence; otherwise GAP.
- because: the contract wants FALSE to be the valuable output, and a doc that says "never throws" while a TypeError escapes is a contradiction, not a taste.
- gave up: a stricter "ran it" bar for two of the four FALSE rows.
- reversible: yes, downgrade to PARTIAL if challenged.
