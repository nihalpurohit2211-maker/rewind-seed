# Phase 3 Log — Incident spine (no business writes)

## Status
- Phase: 3 | Current task: P3-05 | Next available: P3-05
- Branch: `program/v2` | Head: (merge of Phase 2 exit, recorded in STATE.md)
- Entry gate: Phase 2 exit green — `npm test` ≥109, `npm run test:seam` ≥10, golden-check v1, `verify:all`, secret-scan, `phases_done:[1,2]`

## Tasks
| ID | Size | Status | Gate | Depends |
|---|---|---|---|---|
| P3-01 | S | DONE | Characterisation finding recorded in STATE.md | Phase 2 exit |
| P3-02 | M | DONE | `npm test` · migrations 0001–0003 checksums unchanged | P3-01 |
| P3-03 | M | DONE | `scripts/verify-control-chain.mjs`; tamper at event N reported at N; seam 07 | P3-02 |
| P3-04 | M | DONE | exhaustive state × event matrix; f1 ledger rows unchanged (seq 10–28) | P3-03 |
| P3-05 | M | IN_PROGRESS | ledgerToEnvelope round-trip; idempotent ingest on (source_system, source_event_id) | P3-02 |
| P3-06 | M | TODO | test/s04, s06, s07 unchanged; rules versioned id@v | P3-05 |
| P3-07 | M | TODO | `reconcile_world` runs all rules; business status unknown until scan | P3-06 |
| P3-08 | M | TODO | investigation validator; no fact without evidence id | P3-07 |
| P3-09 | M | TODO | f1 scope includes PAY-1042 as external effect | P3-08 |
| P3-10 | M | TODO | f1 plan equals four known writes in order; plan_hash determinism | P3-09 |
| P3-11 | S | TODO | ledger head and hash unchanged before/after simulate_plan | P3-10 |
| P3-12 | L | TODO | 50 seeded clean runs → 0 alerts; ground truth separate file | P3-11 |
| P3-13 | M | TODO | tools/list snapshot (nine frozen plus new); envelope shape | P3-12 |
| P3-14 | M | TODO | tagged tests s39… and seams; architecture rules 2 and 3 | P3-13 |

## Log
Append one line per completed task: `<id> <sha> <done>`.
P3-01 eeed23c done
P3-02 2ff83e1 done
P3-03 9740095 done
P3-04 53f997f done
