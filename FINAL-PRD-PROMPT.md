# PROMPT — generate the final `PRD.md`

Paste everything between the fences into a fresh session, in the repo root. It writes one file,
`PRD.md`, and changes nothing else. If `PRD.md` already exists, it revises it in place rather than
starting over.

```
You are writing the final execution PRD for Rewind, a hackathon project at
C:\Users\Intel\Desktop\projects\rewind. You are planning, not implementing. Your only output is
PRD.md at the repo root. Do not edit src/, test/, seam/, scripts/, migrations/, GOLDEN/, README.md,
AGENTS.md, STATE.md, package.json, fly.toml.

READ FIRST, in this order:
1. GOAL.md — the standing objective and the seven-binary definition of done.
2. session-3/REPORT.md — sections 2, 5, 6, 7, 9, 11. This is the audit; treat it as evidence.
3. src/rules.js, src/gateway.js (lines 60-160 and 260-430), src/mcp.js (lines 240-440), src/tools.js.
4. README.md, JUDGE.md, DEMO.md, fly.toml.
5. If PRD.md exists, read it and revise; do not discard a task that is already satisfied.

GROUNDING FACTS. Verify each against source before you use it; if a fact is wrong, correct it and
say so in a "Corrections" section at the end of the PRD. Do not carry a fact you did not check.
- @modelcontextprotocol/server@2.4.0 exports originValidationResponse and hostHeaderValidationResponse
  (dist/index.mjs:1352,1441). Both return a 403 Response or undefined.
- src/mcp.js forwardHeaders() strips `host` (HOP_HEADERS), so a Request built from it has no host.
  Host validation must read req.headers.host directly or build the Request with the real authority.
- The 2026-07-28 path requires a per-request _meta envelope with
  io.modelcontextprotocol/protocolVersion and io.modelcontextprotocol/clientCapabilities.
  A bare server/discover POST returns 400 -32602 by SDK design, not a bug.
- INV-ONE-PAYMENT counts payments WHERE invoice_id = <ledger entity>, and the entity is PAY-…,
  so it always counts 0 and has never fired.
- f1 writes PO-1017.approved_total = 9000 at seq 16 (src/agents.js:66) as a legitimate write, and
  seed.js:59 writes PO-1042.approved_total. Neither may be made non-writable: doing so breaks the
  golden transcript. invoices.po_id is written by no test, seam or script.
- discount_rate and tax_rate are inserted directly by seed.js:86, not through the gateway.
- golden-check normalises every 64-hex string to <HASH> (scripts/golden-check.js:21), so the pinned
  head in GOLDEN/demo.txt is never enforced and never matches a run.
- The live deployment sits at 9 rows, 0 alerts; GET / returns 404; Origin https://evil.example
  returns 200 locally and live.

WRITE PRD.md WITH THESE SECTIONS, in this order:
0. How to use this document — the atomic-task contract and the exact commit subject format.
1. Verified starting state — a table of facts with the command that produced each.
2. What must not change — the frozen invariants (GOLDEN bytes, demo contract A-1@10/A-2@11/32 rows/
   15-3-1-0, the 89 tests, the f1 write list) and the check that protects each.
3. Wave 1 — demo-critical: Origin/Host 403, live world mid-incident, landing at /, /proof plus
   docs/proof.html, documentation truth pass, non-string entity returns isError, scripts/preflight.mjs.
4. Wave 2 — credibility: INV-ONE-PAYMENT fix, narrowing writable columns, ALLOW_RESET inside
   reset.js, deep health check in fly.toml, dashboard controls restricted to the five existing tools.
5. Wave 3 — delivery: video under 3:00, README/JUDGE alignment, submission, tag v1.1.0-demo and DONE.md.
6. Wave 4 — documented limits, no code: circular truth via PO writes, drip, unaudited reads, alert
   onset loss, unledgered quarantine, unsigned receipt.
7. Session mapping — which tasks belong to session 4, 5, 6, 7, and the 60-minute floor.
8. Risk register — trigger and response for each way a task breaks the golden transcript.

EVERY TASK MUST HAVE: id, goal in one sentence, files in scope, why it scores, minutes (cap 45),
acceptance criteria as a numbered list, a gate as an exact command with its expected output, a
rollback command, and its dependencies. No task may say "improve" or "clean up". No task may add a
dependency, a rule, a scenario, a UI framework, OAuth, rate limiting, tracing, or TypeScript.

TWO JUDGEMENTS TO MAKE EXPLICIT IN THE PRD:
a) Which Wave-2 task, if any, cannot be done without changing GOLDEN/demo.txt or an existing
   assertion. Name it and move it to Wave 4 as a documented limit.
b) Whether /proof should be a route or only a generated static file. State the choice and the
   AGENTS.md deviation it requires, with the smallest defensible version.

OUTPUT RULES: tables over paragraphs. Every gate is a copy-pasteable command with the exact expected
string. No invented numbers — if you did not run it, write "not verified" and the command that would
settle it. Length 1,800-3,000 words. End with a "Session 4 first three tasks" list of exactly three
task ids in order.

Do not ask questions. Where the audit is silent, choose the smallest change that keeps
npm run golden-check green and record the choice in the PRD.
```

## Why this prompt is shaped this way

| Choice | Reason |
|---|---|
| Names the four grounding facts that are easy to get wrong | A PRD that says "make `po_id` non-writable" without checking would be right; one that says "make `approved_total` non-writable" breaks the demo. The prompt encodes the difference. |
| Forbids implementation | A planning session that starts editing is the churn this project is trying to avoid. |
| Requires a gate per task | A task without a command is an opinion. |
| Caps tasks at 45 minutes | Anything longer will not finish before the wall. |
| Demands the two judgements | The two places a planner is most likely to quietly break the golden file. |
| Allows revision of an existing `PRD.md` | The repo already has one; regenerating from scratch would lose verified detail. |
