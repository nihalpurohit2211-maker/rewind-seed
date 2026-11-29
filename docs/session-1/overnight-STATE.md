# Rewind — overnight state log

## Ten ways this build goes wrong (re-read every step)
1. Using `float` for money. Everything is integer rupees.
2. Letting the caller pass `agentId`. The token is the only way in.
3. Recomputing the fault from the broken row (`qty 180 -> net 81,000` looks "consistent"). Values come from the PO.
4. Re-evaluating every rule on every write. Only the touched entity's rules.
5. Opening a new alert per write instead of one per (rule, entity).
6. Blaming the last writer. `first_bad_seq`, not `MAX(seq)`.
7. "Repairing" the payment. You do not restate money that left an account.
8. Making the golden file match your output by editing the golden file. Assert the numbers in tests.
9. Adding a dependency because something felt awkward. `better-sqlite3` and the standard library.
10. Rewriting the scenario to make a test pass. The seq numbers are the contract.

## Step log (S<n> | status | sha | minutes | note)

S1 | pass | 22fb3b0 | 4 | scaffold; applied gap#1 (schema at S1); table count uses `name NOT LIKE 'sqlite_%'` because ledger AUTOINCREMENT adds sqlite_sequence
S2 | pass | ec2295b | 5 | schema final (verbatim §2), direct-row seed (6 agents + 8 world rows); db.js open() idempotent; CLI prints `seed: ok (8 rows)` at this step (9-row ledger form lands S3)
S3 | pass | 52401fe | 9 | gateway write() token-only identity, hash chain §9, permissions; applied gap#3 (mark_paid→invoices.status for AG-PAY) and gap#4 (row-create defaults); seed now 9 ledger rows, `seed: ok (9 rows)`; ledger.old NULL on first write per (entity,field)
S4 | pass | 490d704 | 8 | rules.js (7 invariants, rates from PO) + alerts.js; only touched-field rules evaluated; f1=A-1 qty@10 + A-2 net@11 (no tax), f2=discount@10+net@11, f3=tax@10; applied gap#2 (no closed_at, status only); reopen same alert row per (rule,entity)
S5 | pass | aee8056 | 6 | agents.js runScenario f1/f2/f3; f1 = 19 writes seq 10-28 exact; payable 95580, PAY-1042 amount 95580, status paid; f3 is 17 writes (spec f3 counterfactual 17/1/0 is internally inconsistent with a 17-write window; not gated)
S6 | pass | 2df8e34 | 6 | attribution.js; f1 → BillingBot seq 10 conf 1.0, why uses `→`; 0.8 defined as same-entity same-`at` batch (ledger.seq is unique PK); 0.5 = no prior entity write; scenario `at` made deterministic so seq10 stays 1.0
S7 | pass | 677b3bd | 12 | repair.js; authoritative from PO (not broken row); writes seq29 qty40, 30 net16200, 31 tax2916, 32 payable19116 as AG-REPAIR/rollback_agent; preserved15/recomputed3/lost0; alerts closed; PAY-1042 untouched; incident receipt left '' for S8
S8 | pass | ca08d6f | 6 | receipt.js mint/verify with §9 hash (reuses computeRowHash); repair mints 1..32 and stores incident.receipt R-1-32; verify(1,32) ok rows32; tamper seq12 → ok false first_bad_seq 12, mint throws exact chain-broken message
S9 | pass | 21f42f1 | 8 | cli.js demo matches §10 byte-for-byte (all 8 sections, Unicode —·→₹); golden-check normalizes 64-hex/ISO; GOLDEN/demo.txt generated once UTF-8 then frozen; added golden-check script (gap#5)
S10 | pass | d3a13ae | 10 | tools.js 9 tools (readOnly on 4 reads, destructive only quarantine/release/reset); mcp.js loopback JSON-RPC (initialize, notifications/initialized 202, stateless tools/list, tools/call, ping, -32601); mcp-smoke 4/4; REWIND_DB override for test isolation
S11 | pass | 41f473c | 8 | README with demo script + §8 payment limitation; get_action_log field filter; over HTTP run_scenario f1 → rollback_agent A-1 reproduces §10 (29-32, preserved15/recomputed3/lost0, PAY-1042 95580, receipt 32 verified); 49 tests, mcp-smoke 4/4, golden ok
