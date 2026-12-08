# Rewind — the three-minute demo

Six beats, 180 seconds. The primary interface is MCP and the terminal transcript, alongside the `/` landing page, the `/console` zero-JS interactive walkthrough, and `/proof` (a read-only exhibit with no inputs and no write path). Every number below is the demo contract, not an estimate.

The proof page's "controls" are five copyable commands, not interactive buttons: the demo transcript, the live deep health probe, the live page itself, an admin `run_scenario f1` call, and the eight-check preflight. `/proof` stays read-only — no inputs, no buttons, no write path — so a screenshot can never be mistaken for a fault-injection dashboard.

### Beat 1 (0:00–0:25) — The problem

Tool call:

```json
tools/call get_action_log {"entity":"INV-1042","field":"payable"}
```

Say: "The invoice should be ₹19,116. The payment that left the account is ₹95,580. Nineteen writes sit between the truth and now."

### Beat 2 (0:25–0:55) — Who, and which write

Tool call:

```json
tools/call get_system_health {}
```

Say: "Two alerts fire. BillingBot, seq 10, confidence 1.0 — not PayBot, who touched the same invoice later."

### Beat 3 (0:55–1:30) — Repair one field, not the world

Tool call:

```json
tools/call rollback_agent {"alert_id":"A-1"}
```

Say: "Four repair writes, seq 29 to 32: preserved 15 / recomputed 3 / repaired 1 / lost 0. A snapshot restore would have lost 15 good writes."

### Beat 4 (1:30–2:05) — The receipt, and the payment

Tool call:

```json
tools/call get_action_log {"entity":"INV-1042"}
```

Say: "The repair's receipt covers 32 rows and verifies. The ledger is intact, no write touches PAY-1042, and the ₹95,580 payment is left for a human to re-issue."

The receipt head is run-dependent because the hash chain includes write timestamps; `scripts/golden-check.js` normalises 64-hex values before comparing against `GOLDEN/demo.txt`.

### Beat 5 (2:05–2:40) — Tamper, and restore

Tool calls:

```text
node scripts/tamper-demo.mjs 12
tools/call get_system_health {}
node scripts/dump-ledger.mjs > rows.json
node scripts/verify-chain.mjs rows.json
tools/call reset_demo_data {}
```

Say: "Editing seq 12 in the file is reported BROKEN at seq 12 by health and by the offline verifier. `reset_demo_data` archives the broken world and restores the demo."

### Beat 6 (2:40–3:00) — The limits, and the surface

Tool call:

```json
tools/list {}
```

Say: "Three limits to remember: the payment is never rewritten; attribution names the first bad write, not intent; the ledger is tamper-evident, not tamper-proof. 26 tools, one URL."
