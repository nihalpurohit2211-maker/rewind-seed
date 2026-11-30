# Phase 4 Log — Safe recovery

## Status
- Phase: 4 | Current task: P4-01 | Next available: P4-01
- Branch: `program/v2` | Head: (merge of Phase 3 exit, recorded in STATE.md)
- Entry gate: Phase 3 exit green — `npm test` ≥109, golden v1, mcp-smoke, verify-control-chain, seam 07, trace-check, verify:all, secret-scan, `phases_done:[1,2,3]`

## Tasks
| ID | Size | Status | Gate | Depends |
|---|---|---|---|---|
| P4-01 | M | TODO | `npm test` · migrations 0001–0003 checksums unchanged | Phase 3 exit |
| P4-02 | M | TODO | `npm test` · table-driven pass/fail per check | P4-01 |
| P4-03 | M | TODO | self-approval refused at engine and MCP; mutated plan voids approval | P4-02 |
| P4-04 | L | TODO | f1 through new flow writes seq 29–32 with Legacy Contract values and 15/3/1/0 | P4-03 |
| P4-05 | M | TODO | payment row untouched in every flow | P4-04 |
| P4-06 | M | TODO | `npm test` · verify does not import execute | P4-05 |
| P4-07 | M | TODO | offline verify-receipt.mjs; golden v2; v1 untouched | P4-06 |
| P4-08 | M | TODO | forced-failure test: no loop, history intact | P4-07 |
| P4-09 | M | TODO | escalation package schema test | P4-08 |
| P4-10 | M | TODO | blocked write attempt refused | P4-09 |
| P4-11 | L | TODO | C-01..C-03 pass through same engine code; commerce pack includes `c_communications`/`c_shipments` pending-dispatch queue tables; B-05 kill switch is concrete and un-cuttable (pending refund/payout or queued email held in dispatch queue, stoppable before send) | P4-10 |
| P4-12 | L | TODO | one test per scenario id; B-05 kill switch test proves an irreversible dispatch can be stopped before dispatch | P4-11 |
| P4-13 | M | TODO | concurrent execute_plan → one effect; stale plan returns stale_plan | P4-12 |
| P4-14 | S | TODO | nine named safety tests; architecture rules 4 and 5 | P4-13 |

## Log
Append one line per completed task: `<id> <sha> <done>`.
