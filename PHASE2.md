# Phase 2 Log — Identity, accountability, ledgered control

## Status
- Phase: 2 | Current task: P2-12 | Next available: P2-12
- Branch: `program/v2` | Head: (merge of Phase 1 exit, recorded in STATE.md)
- Entry gate: Phase 1 exit green — `npm test` ≥109, `npm run test:seam` ≥10, `verify:all` green, secret-scan clean

## Tasks
| ID | Size | Status | Gate | Depends |
|---|---|---|---|---|
| P2-01 | S | DONE | `npm test` · `npm run mcp-smoke` | Phase 1 exit |
| P2-02 | M | DONE | `npm test` · `npm run mcp-smoke` | P2-01 |
| P2-03 | M | DONE | matrix test · `seam/04` green · `npm test` · `npm run golden-check` | P2-01 (WP2-A) |
| P2-04 | M | DONE | two principals act → distinct attribution | P2-03 (WP2-B) |
| P2-05 | M | DONE | `get_action_log` shows status change; `verify-chain` OK; golden v1 unchanged | P2-04 (WP2-E2 needs WP2-B + WP2-E1) |
| P2-06 | S | DONE | legacy call byte-identical | P2-03 |
| P2-07 | S | DONE | `npm test` · `npm run golden-check` · `npm run mcp-smoke` | P2-03 |
| P2-08 | S | DONE | `npm test` | P2-03 |
| P2-09 | M | DONE | `npm test` | P2-10 |
| P2-10 | S | DONE | `npm test` · `npm run golden-check` | P2-01 (parallel with P2-03) |
| P2-11 | S | DONE | `npm test` | (standalone) |
| P2-12 | M | IN_PROGRESS | `npm run test:seam` · `npm test` · trace report | P2-01…P2-11 |

## Log
Append one line per completed task: `<id> <sha> <done>`.
P2-01 84523c2 done
P2-02 5e9347d done
P2-03 59c0226 done
P2-04 2af1442 done
P2-09 bf595ad done
P2-10 a31f976 done
P2-05 b4e63c7 done
P2-06 a526d34 done
P2-07 cc9f097 done
P2-08 c4a885f done
P2-11 e00d75e done
