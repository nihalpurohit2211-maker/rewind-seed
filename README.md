# Rewind

Rewind is a write path that records field-level history, attributes a fault to the exact write that broke a rule, and repairs one field without discarding anything else.

Everything is local: one Node process, SQLite, and a terminal transcript. There is no build step and no network call.

## Setup

```bash
npm install
```

The only dependency is [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3). Node 24 or newer.

## Commands

| Command | What it does |
|---|---|
| `npm test` | Runs every `test/sNN.test.js` with `node:test`. |
| `npm run demo` | Rebuilds `data/world.db`, seeds it, runs scenario `f1`, and prints the 8-section transcript. |
| `npm run mcp` (or `node src/mcp.js`) | Starts the local MCP endpoint. |
| `npm run mcp-smoke` | Spawns the server and asserts four checks; prints `mcp-smoke: 4/4`. |
| `npm run golden-check` | Normalises hashes/timestamps and diffs `npm run demo` against `GOLDEN/demo.txt`. |
| `node src/seed.js` | Seeds the world idempotently (`seed: ok (9 rows)`). |

## The demo

`npm run demo` deletes `data/world.db`, applies `src/schema.sql`, seeds the world through the gateway (ledger seq 1–9), replays scenario `f1` (seq 10–28), attributes alert A-1, repairs `INV-1042` (seq 29–32), mints a receipt over seq 1–32, and prints eight sections to stdout:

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

## MCP endpoint

`src/mcp.js` is a hand-rolled, loopback-only stand-in for the MCP transport (no SDK). It listens on `127.0.0.1:${MCP_PORT:-8790}` and accepts a single JSON-RPC 2.0 object per request:

- `POST /mcp` — `initialize`, `notifications/initialized`, `tools/list`, `tools/call`, `ping`; anything else returns JSON-RPC error `-32601`.
- `GET /health` — `{ "ok": true }`.

The endpoint is loopback only; nothing in the build makes a network call. The nine tools are defined once in `src/tools.js`:

`list_agents`, `get_system_health`, `get_alerts`, `get_action_log`, `run_scenario`, `quarantine_agent`, `rollback_agent`, `release_agent`, `reset_demo_data`.

Reads (`list_agents`, `get_system_health`, `get_alerts`, `get_action_log`) are marked `readOnlyHint: true`. The write tools call the same domain functions as the rest of the app: `run_scenario` resets and seeds then replays the scenario, `rollback_agent` calls `repair`, `quarantine_agent` / `release_agent` update the agents table, and `reset_demo_data` rebuilds and seeds the world. `get_action_log` accepts `{ entity?, agent_id?, field?, limit? }`.

`scripts/mcp-smoke.js` proves the transport without dependencies: initialize, `tools/list` without a prior initialize (the stateless flow), a `tools/call`, and a bogus method.
