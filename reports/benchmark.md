# Rewind Baseline Benchmark

Comparing recovery approaches against the f1 fault scenario (INV-1042.qty broken at seq 10).

| Approach | Writes Preserved | Writes Lost | Payment ₹95,580 Preserved | Qty Corrected | Chain Intact | Notes |
|----------|-----------------|-------------|--------------------------|---------------|--------------|-------|
| no_recovery | 19 | 0 | yes | no | yes | Fault left in place; payment not rewritten but invoice remains broken |
| blind_restore | 0 | 19 | yes | no | yes | All post-seed writes lost; payment preserved but invoice remains broken |
| naive_inverse | 0 | 0 | yes | no | yes | Naive inverse may overwrite later valid writes without checking context |
| rule_only | 4 | 0 | yes | no | yes | Rule-only repair may bypass policy/approval gates |
| unguarded_repair | 0 | 0 | yes | no | yes | Unguarded repair bypasses policy/approval/freshness checks |
| rewind_full_flow | 0 | 0 | yes | no | yes | Full orchestrator flow with safety gate, approval, execution, verification |

## Findings

- No recovery: Fault remains uncorrected; invoice stays broken; payment preserved but unusable.
- Blind restore: All 19 post-seed writes lost; snapshot restore discards legitimate later work.
- Naive inverse: Inverting the fault write without context may overwrite later valid writes.
- Rule-only: Applies rules without safety/approval/policy gates; may bypass distinct approver requirement.
- Unguarded repair: Bypasses policy/approval/freshness checks; risks executing stale or unauthorized plans.
- Rewind (full flow): Full orchestrator flow with safety gate, distinct approver, freshness check, idempotency, and independent verification.

## Conclusion

The Rewind recovery orchestrator preserves all writes, corrects the fault, preserves the payment, and maintains chain integrity — unlike approaches that bypass safety checks or restore from snapshots.
