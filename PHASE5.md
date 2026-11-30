# Phase 5 Log — Prove, expose, ship

## Status
- Phase: 5 | Current task: P5-01 | Next available: P5-01
- Branch: `program/v2` | Head: (merge of Phase 4 exit, recorded in STATE.md)
- Entry gate: Phase 4 exit green — baseline floor, golden v1 and v2, mcp-smoke, seam suites, verify-receipt and both chain verifiers, trace-check, verify:all, secret-scan, release criteria 1–8, `phases_done:[1,2,3,4]`

## Tasks
| ID | Size | Status | Gate | Depends |
|---|---|---|---|---|
| P5-01 | M | TODO | tools/list snapshot regenerated; conflicts recorded | Phase 4 exit + H3 |
| P5-02 | M | TODO | seeded fuzz ends with both chains verifying and every error typed | P5-01 |
| P5-03 | L | TODO | hidden-variant recall ≥ 0.9; clean precision 1.0 | P5-02 |
| P5-04 | M | TODO | reports/benchmark.md generated | P5-03 |
| P5-05 | M | TODO | garbage/malicious plan fixtures rejected; architecture test | P5-04 (optional; P2 cut-line) |
| P5-06 | L | TODO | Console pages per DSH-02 include side-by-side clean-vs-faulted comparison view (render compare_runs MCP JSON diff visually); API contract tests; page smoke and schema tests | P5-05 |
| P5-07 | S | TODO | log schema test; three statuses shown in console | P5-06 |
| P5-08 | M | TODO | restore on temp DB passes both chain verifiers | P5-07 |
| P5-09 | M | TODO | CI green on branch; post-deploy verifier green on prod and demo | P5-08 + H4 |
| P5-10 | M | TODO | /proof extended with receipts and checkpoints; DEMO.md ten-item walkthrough includes explicit kill switch (B-05) demo: irreversible payment/email held in pending-dispatch queue, stopped before dispatch — demo does not revolve only around f1 (PAY-1042 already paid) | P5-09 |
| P5-11 | M | TODO | offline checkpoint verifier detects rewritten chain given prior checkpoint | P5-10 + H5 |
| P5-12 | S | TODO | docs finalised; decision register closed in STATE.md | P5-11 |
| P5-13 | S | TODO | npm run accept green; tag v2.0.0-slice | P5-12 |

## Log
Append one line per completed task: `<id> <sha> <done>`.
