# Rewind build plan (orchestrator)

Source of truth: `OVERNIGHT-SPEC.md`. Protocol: `agent.md` + `AGENTS.md`.
One task per spec step. Each runs in its own worktree `.opencode/worktrees/sNN`
on branch `task/sNN`, is verified by `reviewer`, then fast-forward merged into
`main`, committed with exact subject `S<n>: <title>`, and tagged `gate-S<n>`.

| id | step | goal | files in scope | gate |
|---|---|---|---|---|
| T01 | S1 scaffold | package.json + db.js + schema.sql applied, 1 test | package.json, src/db.js, src/schema.sql, test/s01.test.js, .overnight/STATE.md(pitfalls) | `npm test` 1 pass, 10 tables |
| T02 | S2 schema and world | final schema, seed direct rows, 8 tests | src/schema.sql, src/seed.js, test/s02.test.js | `npm test` 8 pass, seed idempotent |
| T03 | S3 gateway | write(), ledger, hash chain, permissions | src/gateway.js, src/seed.js, test/s03.test.js | `npm test` gateway assertions |
| T04 | S4 rules and alerts | 7 rules + alert open/close | src/rules.js, src/alerts.js, test/s04.test.js | f1 two alerts, tax no fire; f2 two; f3 one |
| T05 | S5 scenarios | runScenario f1/f2/f3 | src/agents.js, test/s05.test.js | f1 19 writes seq 10-28, payable 95580 |
| T06 | S6 attribution | alert -> first_bad_seq -> agent+confidence | src/attribution.js, test/s06.test.js | BillingBot seq10 conf1.0; 0.8/0.5 cases |
| T07 | S7 repair | restore+replay+counterfactual | src/repair.js, test/s07.test.js | writes 29-32; preserved15/recomputed3/lost0 |
| T08 | S8 receipt | hash chain + verify | src/receipt.js, test/s08.test.js | verify(1,32).ok; tamper seq12 |
| T09 | S9 transcript | cli.js + golden-check + GOLDEN | src/cli.js, scripts/golden-check.js, GOLDEN/demo.txt, package.json, test/s09.test.js | `npm run demo` 8 sections; `npm run golden-check` |
| T10 | S10 MCP | tools.js + mcp.js + smoke | src/tools.js, src/mcp.js, scripts/mcp-smoke.js, test/s10.test.js | `npm run mcp-smoke` 4/4 |
| T11 | S11 tools over MCP | write tools over HTTP + README | src/tools.js, src/mcp.js, README.md, test/s11.test.js | tools/call run_scenario+rollback_agent reproduces §10 |

Acceptance for every step: its gate command from spec §12 passes AND full `npm test`
green. Tests/GOLDEN frozen after that step's gate.
