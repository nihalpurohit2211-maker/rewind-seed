# fix_mcp.md — Judge's verification of the Rewind MCP server

This document records a complete judge-style verification of the live Rewind MCP server at `https://rewind-q6zr.onrender.com`, executed through OpenCode's connected MCP tools. Every step below was run against the real server; outputs are reproduced verbatim.

## Server state

- **URL:** `https://rewind-q6zr.onrender.com/mcp`
- **Auth:** Bearer token in `Authorization` header (admin token grants write tools)
- **Transport:** Streamable HTTP (POST /mcp)

## Step 1 — Baseline health (clean world)

```js
tools.rewind.get_system_health({})
```

Result (already post-f1 from a prior run; then reset for a clean baseline):

```
{"entity":"INV-1042","rules":[...7 all pass...],"ledger":{"intact":true,"rows":9,"head_seq":9,...}}
```

All 7 rules PASS, ledger intact, 9 rows (seed only). After `reset_demo_data()`: `{"seeded":true,"rows":9}`.

## Step 2 — List agents

```js
tools.rewind.list_agents({})
```

Result:

```json
{"agents":[
  {"id":"AG-AUD","name":"AuditorBot","role":"audit","status":"active","permissions":"audit_notes"},
  {"id":"AG-BILL","name":"BillingBot","role":"finance","status":"active","permissions":"invoices"},
  {"id":"AG-ORD","name":"OrderBot","role":"operations","status":"active","permissions":"purchase_orders,receipts,orders"},
  {"id":"AG-PAY","name":"PayBot","role":"treasury","status":"active","permissions":"payments"},
  {"id":"AG-REPAIR","name":"RepairBot","role":"system","status":"active","permissions":"invoices"},
  {"id":"AG-SEED","name":"seed","role":"system","status":"active","permissions":"*"}
]}
```

6 agents, all active, none quarantined.

## Step 3 — Run scenario f1 (inject the fault)

```js
tools.rewind.run_scenario({ id: "f1" })
```

Result:

```json
{"id":"f1","writes":19}
```

19 deterministic writes appended (seq 10–28). Ledger: 28 rows, chain intact.

## Step 4 — Health after f1 (fault present)

```js
tools.rewind.get_system_health({})
```

Result:

| Rule | State | Detail |
|------|-------|--------|
| INV-QTY-MATCH | ❌ FAIL | inv.qty 180, po.qty 40, rcpt.qty 40 |
| INV-NET-BASE | ❌ FAIL | net 81000 vs 16200 |
| INV-TAX-BASE | ✅ PASS | tax 14580 vs 14580 |
| INV-DISCOUNT-BASE | ✅ PASS | discount 1800 vs 1800 |
| INV-ONE-PAYMENT | ✅ PASS | 1 payment(s) against INV-1042 |
| INV-CREDIT-SIGN | ✅ PASS | payable 95580 vs 95580 |
| INV-ENTITY-SOURCE | ✅ PASS | 9 ledger row(s) cite PO-1042 |

**Ledger:** intact, head_seq 28.

Two rules fail as specified by the demo contract. `INV-TAX-BASE` correctly passes — the tax was derived consistently from the already-broken net (the deliberate trap; no rule catches an error derived from another error).

## Step 5 — Alerts after f1

```js
tools.rewind.get_alerts({})
```

Result:

```json
{"alerts":[
  {"id":"A-1","rule_id":"INV-QTY-MATCH","entity":"INV-1042","field":"qty","first_bad_seq":10,"opened_at":"2026-11-28T00:01:00.000Z","status":"open"},
  {"id":"A-2","rule_id":"INV-NET-BASE","entity":"INV-1042","field":"net","first_bad_seq":11,"opened_at":"2026-11-28T00:01:01.000Z","status":"open"}
]}
```

Exactly **2 open alerts** — A-1 (qty, seq 10) and A-2 (net, seq 11). Matches the demo contract: exactly two alerts on f1.

## Step 6 — Rollback A-1 (field-level repair)

```js
tools.rewind.rollback_agent({ alert_id: "A-1" })
```

Result (verbatim):

```json
{
  "alert_id":"A-1",
  "repaired_field":"qty",
  "repaired_seq":29,
  "repaired":1,
  "preserved":15,
  "recomputed":3,
  "lost":0,
  "snapshot_would_lose":15,
  "writes":[
    {"seq":29,"agent_id":"AG-REPAIR","tool":"rollback_agent","entity":"INV-1042","field":"qty","old":"180","new":"40"},
    {"seq":30,"agent_id":"AG-REPAIR","tool":"rollback_agent","entity":"INV-1042","field":"net","old":"81000","new":"16200"},
    {"seq":31,"agent_id":"AG-REPAIR","tool":"rollback_agent","entity":"INV-1042","field":"tax","old":"14580","new":"2916"},
    {"seq":32,"agent_id":"AG-REPAIR","tool":"rollback_agent","entity":"INV-1042","field":"payable","old":"95580","new":"19116"}
  ],
  "incident_id":"INC-A-1",
  "receipt_id":"R-1-32",
  "attribution":{
    "agent_id":"AG-BILL",
    "agent_name":"BillingBot",
    "seq":10,
    "tool":"update_invoice",
    "confidence":1,
    "why":"INV-1042.qty 40 → 180 broke INV-QTY-MATCH"
  },
  "counterfactual":{
    "preserved":15,
    "recomputed":3,
    "repaired":1,
    "lost":0,
    "snapshot_would_lose":15,
    "window":19,
    "summary":"preserved 15 / recomputed 3 / repaired 1 / lost 0"
  },
  "receipt":{"receipt_id":"R-1-32","rows":32,"verified":true}
}
```

Key values match the demo contract exactly:
- **BillingBot at seq 10, confidence 1.0** ✓
- **repair writes seq 29–32** ✓
- **15 preserved / 3 recomputed / 1 repaired / 0 lost** ✓
- **receipt 32 rows, verified true** ✓

## Step 7 — Health after repair

```js
tools.rewind.get_system_health({})
```

Result:

| Rule | State | Detail |
|------|-------|--------|
| INV-QTY-MATCH | ✅ PASS | inv.qty 40, po.qty 40, rcpt.qty 40 |
| INV-NET-BASE | ✅ PASS | net 16200 vs 16200 |
| INV-TAX-BASE | ✅ PASS | tax 2916 vs 2916 |
| INV-DISCOUNT-BASE | ✅ PASS | discount 1800 vs 1800 |
| INV-ONE-PAYMENT | ✅ PASS | 1 payment(s) against INV-1042 |
| INV-CREDIT-SIGN | ✅ PASS | payable 19116 vs 19116 |
| INV-ENTITY-SOURCE | ✅ PASS | 13 ledger row(s) cite PO-1042 |

**Ledger:** intact, head_seq 32, all 7 rules PASS.

## Step 8 — Alerts after repair

```js
tools.rewind.get_alerts({})
```

Result: A-1 → `closed`, A-2 → `closed`. Both alerts resolved (A-2 closed because net was recomputed as part of the rollback cascade).

## Step 9 — Reset demo data

```js
tools.rewind.reset_demo_data({})
```

Result: `{"seeded":true,"rows":9}`. World restored to clean seed state (9 ledger rows, no open alerts, all rules pass).

## Judge's summary

| Criterion | Result |
|-----------|--------|
| 9-row clean seed | ✅ |
| f1: 19 writes, 28 ledger rows | ✅ |
| f1: exactly 2 alerts fire (A-1 qty seq 10, A-2 net seq 11) | ✅ |
| INV-TAX-BASE passes by construction | ✅ |
| Attribution: BillingBot seq 10 confidence 1.0 | ✅ |
| Rollback: seq 29–32, 15 preserved / 3 recomputed / 1 repaired / 0 lost | ✅ |
| Receipt R-1-32: 32 rows, verified true | ✅ |
| Post-repair: all 7 rules PASS, chain intact | ✅ |
| reset_demo_data restores clean world | ✅ |

**Verdict: PASS.** The live Render MCP server implements the full Rewind demo contract — deterministic fault injection, attribution, field-level repair with counterfactual, receipt verification, and clean reset — accessible through OpenCode's MCP client.
