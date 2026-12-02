# Rewind

[![verify](https://github.com/nihalpurohit2211-maker/rewind-seed/actions/workflows/verify.yml/badge.svg)](https://github.com/nihalpurohit2211-maker/rewind-seed/actions/workflows/verify.yml)

**Live:** https://rewind-ledger.fly.dev/ (prod) · https://rewind-q6zr.onrender.com/ (demo) · **Repo:** https://github.com/nihalpurohit2211-maker/rewind-seed

The write path proves **who** broke **what**, at **which write**, and repairs that one field while preserving the other fifteen writes in the window.

## Authority order

passing code and tests → PRD.md → everything else is historical. `docs/transfer.md`, `REWIND-PROJECT-DETAILS.md`, `docs/archive/*` and `session-*/` describe the finished v1 prototype; they are reference only, never spec.

## Run

```bash
npm ci
npm run demo
npm start
```

`npm ci` installs the pinned dependencies (`better-sqlite3`, `@modelcontextprotocol/server`, `zod`) on Node 24. `npm run demo` rebuilds `data/world.db` and prints the eight-section transcript. `npm start` starts the MCP server (`node --env-file-if-exists=.env src/server.js`); `npm run mcp` runs the same server directly, on `127.0.0.1:8790` by default.

## Connect to OpenCode

Add the live server to OpenCode with full access (all nine tools, including writes):

```bash
opencode mcp add rewind --url https://rewind-q6zr.onrender.com/mcp --header "Authorization=Bearer <ADMIN_TOKEN>"
```

Replace `<ADMIN_TOKEN>` with your admin token (16+ chars of `[A-Za-z0-9_-]`). Read-only tools (`list_agents`, `get_system_health`, `get_alerts`, `get_action_log`) work without it; the five write tools (`run_scenario`, `quarantine_agent`, `rollback_agent`, `release_agent`, `reset_demo_data`) require it.

Or edit `opencode.json`:

```json
{
  "mcp": {
    "servers": {
      "rewind": {
        "type": "remote",
        "url": "https://rewind-q6zr.onrender.com/mcp",
        "oauth": false,
        "headers": {
          "Authorization": "Bearer <ADMIN_TOKEN>"
        }
      }
    }
  }
}
```

Then run `opencode mcp list` (or `/mcps` inside OpenCode) to confirm it's connected, and ask OpenCode in plain English:

> "List all agents in rewind"
> "Check the system health"
> "Run scenario f1"
> "Rollback the A-1 alert"

## Tools

The nine MCP tools, defined once in `src/tools.js` (spec §15):

| Tool | What it does |
|---|---|
| `list_agents` | List every agent with its id, name, role, status and permissions; never the token. |
| `get_system_health` | Evaluate the seven invoice invariants and report PASS/FAIL with the first bad seq, plus whether the ledger chain is intact. |
| `get_alerts` | List every alert with its rule, entity, field, first bad seq and status. |
| `get_action_log` | Read the ledger, optionally filtered by `entity`, `agent_id`, `field` and `limit`. |
| `run_scenario` | Reset the demo world, then run scenario `f1`, `f2` or `f3` deterministically. |
| `quarantine_agent` | Set an agent status to quarantined so its writes are rejected. |
| `rollback_agent` | Repair the field named by an open alert and return the counterfactual and receipt. |
| `release_agent` | Set an agent status back to active. |
| `reset_demo_data` | Rebuild and seed the demo world from scratch. |

Reads carry `readOnlyHint: true`; `destructiveHint: true` is set only on `quarantine_agent`, `release_agent` and `reset_demo_data`. Bad input returns `isError: true` plus a sentence; a stack trace is a bug.

Writes may target only the columns in `src/gateway.js`: `invoices.po_id`, `purchase_orders.discount_rate` and `purchase_orders.tax_rate` are rejected as not writable, while `approved_total` remains writable because f1 seq 16 and the seed need it (see Limits). `run_scenario` and `reset_demo_data` are refused with `reset disabled (ALLOW_RESET=false)` unless `ALLOW_RESET=true`.

## HTTP surface

`GET /` serves a landing page rendered from the same deep health snapshot the operator sees. `GET /proof` is a read-only exhibit with no inputs, no controls and no write path. A disallowed `Origin` or `Host` header is refused with `403` before any routing, so a hostile page or a DNS-rebinding request cannot reach the server (the platform probe `GET /health` is exempt so Fly's internal health check can reach it; every other path refuses). `GET /health` returns a shallow snapshot; `GET /health?deep=1` walks the whole hash chain.

## The demo

`npm run demo` deletes `data/world.db`, applies the schema, seeds the world through the gateway (ledger seq 1–9), replays scenario `f1` (seq 10–28), attributes alert A-1, repairs `INV-1042` (seq 29–32), mints a receipt over seq 1–32, and prints eight sections to stdout:

1. **HEALTH** — the seven invariants before repair, with PASS/FAIL and the first bad seq.
2. **ATTRIBUTION** — the alert, agent, seq and confidence, plus the `why` sentence.
3. **EVIDENCE** — the three ledger rows for `INV-1042.qty` (seq 6, 10, 29).
4. **REPAIR** — the four repair writes and `Recomputed 3. Preserved 15. Lost 0. Repaired 1.`
5. **COUNTERFACTUAL** — a snapshot restore would have lost 15 writes.
6. **HEALTH AFTER** — all seven rules PASS.
7. **RECEIPT** — the sha256 head, 32 rows, verified true.
8. **CONSEQUENCE** — the payment that must be re-issued.

### The payment limitation

The payment is never rewritten. **`PAY-1042` stays at ₹95,580.** Money that left an account is not silently restated; the receipt names it as a downstream consequence requiring re-issue. Repair restores `INV-1042` only, and the transcript's CONSEQUENCE section states this limitation explicitly.

### A deliberate trap

On scenario `f1`, exactly **two** alerts fire: A-1 `INV-QTY-MATCH` at seq 10 and A-2 `INV-NET-BASE` at seq 11. `INV-TAX-BASE` correctly passes, because the tax was derived from the already-broken net (18% of ₹81,000 really is ₹14,580). A rule cannot catch an error derived consistently from another error. Do not "fix" this by inventing a third alert; the repair still rewrites the tax because replay recomputes it from the repaired net.

`INV-ONE-PAYMENT` resolves a `PAY-` entity to the invoice it pays, so a direct payment check counts the same rows that health and attribution do.

## Verify

```bash
npm run verify:all
npm run test:seam:container
```

`npm run verify:all` is `npm test` (109 in-process tests — 89 original plus 20 Wave-1/2 regression tests), `npm run mcp-smoke` (4/4), `npm run golden-check` (the transcript matches `GOLDEN/demo.txt`), then `npm run test:seam` — the S1–S5 acceptance tests against a real server process.

Local: `npm run verify:all` runs 109 in-process tests (89 original plus 20 Wave-1/2 regression tests) plus 10 process seam tests. Container: `npm run test:seam:container` runs 10/10 in CI (GitHub Actions), because this dev host has no Docker. `.github/workflows/verify.yml` runs `verify:all` and the container seam on GitHub's runners.

## Evidence

- `demo.mp4` — the 2:46 walkthrough (landing → deep health → attribution → repair → receipt → `/proof` → Origin 403 + preflight).
- `docs/proof.html` — the static proof exhibit for the completed run (32 rows, 15/3/1/0, receipt `R-1-32`); regenerate with `node scripts/build-proof.mjs`.
- `DONE.md` — the seven-binary done record with observed values, the commit list and the submission table.
- https://rewind-ledger.fly.dev/proof — the live render of the current world (28 rows, incident open); `docs/proof.html` is the completed run.

## Deploy

`DEPLOY.md` is the Fly.io runbook (one machine, one volume, `fly.toml`). For a **free** public endpoint with no credit card, the repo also ships `render.yaml` — a Render Blueprint. Connect your GitHub repo at https://dashboard.render.com/blueprint, select `nihalpurohit2211-maker/rewind-seed`, and set `ADMIN_TOKEN` when prompted. The service sleeps after ~15 min idle on the free tier and re-seeds a clean world on restart (no persistent disk), which is fine for judging/demo.

Live Fly URL: https://rewind-ledger.fly.dev (app `rewind-ledger`, org `personal`, region `sin`, one machine, 1 GB volume; the Fly health check probes `GET /health?deep=1` → `intact: true`, and after `run_scenario f1` → `rows: 28`, `alerts.open: 2`).
Live Render URL: https://rewind-q6zr.onrender.com (`GET /health` → `status: ok`, all 7 rules PASS).

## Configuration

Every variable and its default is in `.env.example` — database path, host and port, log level, `TOKEN_SECRET`, `ADMIN_TOKEN`, `MCP_WRITES`, `ALLOW_RESET`, `BUSY_TIMEOUT_MS` and `SHUTDOWN_GRACE_MS`. Copy it to `.env` locally; `.env` is never committed.

## Limits

1. The payment is never rewritten. It is flagged, named as a downstream consequence, and left for a human to re-issue.
2. Seven rules, all about invoices. A rule cannot catch an error derived consistently from another error (`INV-TAX-BASE` passes on f1 by construction).
3. Attribution names the first write that broke a rule, not intent. Confidence 0.5 means no baseline; 0.8 means same entity and same timestamp, not a true batch.
4. The ledger is tamper-evident, not tamper-proof. Triggers block edits through SQL and the hash chain detects edits to the file, but someone with file access can rewrite the whole chain consistently. Record `head_hash` from `/health` somewhere you trust to anchor it; this is not automated.
5. One process, one SQLite file on one volume; every write is serialised by one immediate transaction, so concurrent writers take turns and both rows survive with last-writer-wins on the value. No high availability, no horizontal scale; backups are provider volume snapshots plus `VACUUM INTO`.
6. Auth is one admin secret for the five write tools; reads, `initialize` and `tools/list` are deliberately unauthenticated, and the alternative capability URL puts that secret in a path (logged as `/mcp/[redacted]`). Scripted agents use demo fixture tokens that are never reachable from the network. No per-user identity, no rate limiting. Rotating `TOKEN_SECRET` invalidates every token; rotate each agent afterwards.
7. Money is integer rupees; rates are data on the purchase order; rounding is `Math.round`.
8. Reset archives the old world and starts a new one; it is disabled unless `ALLOW_RESET=true`. Scripted agents only; no LLM decides anything.
9. A `purchase_orders` write can move the reference truth — `approved_total` stays writable because f1 seq 16 and the seed need it; removing it would break the golden transcript.
10. A drip (fifty invoices each 1% off) is invisible — all seven rules are exact identities on one entity.
11. Reads are not audited — the write audit is the thesis; read exfiltration is monitoring scope.
12. An alert reopen moves `first_bad_seq`; the onset is not recoverable from the ledger alone because the ledger stores no rule outcome.
13. Quarantine and release are not ledger rows; they are recorded only in the `mcp.call` log line.
14. The receipt is unsigned; verification is recomputation, and anchoring `head_hash` is manual by design.

`/proof` is a read-only exhibit with no controls. The receipt head is run-dependent because the chain includes write timestamps; `golden-check` normalises 64-hex values before comparing against `GOLDEN/demo.txt`.
