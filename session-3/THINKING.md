# session-3 — THINKING

- S3.0: the repo's own STATE is a claim set, not evidence. Started by re-running the gates before reading any doc claim, so the first fact was `89/89` rather than `PASS`.
- S3.1: the first local probe used a 14-char `ADMIN_TOKEN` and the server refused to boot. Root cause: `config.js:16` requires 16+. Fixed by `testadmintoken0000`; recorded, not hidden.
- S3.1: the 2026 path answered `-32602` on `server/discover`. Two hypotheses: (a) the endpoint is fake, (b) the SDK requires `_meta`. Read the SDK comment at `index.mjs:1054-1060`; hypothesis (b). Re-probed with the envelope: 200 + `supportedVersions`. The claim was wrong, the code was right.
- S3.1: Origin 200 was the only finding that survived both the local and the live probe unchanged. That is why it is fix #1.
- S3.2: `INV-ONE-PAYMENT` looked correct in `rules.js` until the key was traced: the check receives the ledger entity (`PAY-…`), not the invoice id. One line, whole rule dead.
- S3.2: attribution's "baseline" branch checks for a prior row, not a prior pass. `JUDGE.md` Q2's sentence is stronger than the code.
- S3.2: quarantine is a raw `UPDATE agents`; the ledger only sees `gateway.write`. The kill switch has no audit trail, which is the one thing the track rewards.
- S3.3: `repair()` uses wall-clock `at`, so the head hash is a function of run time. Two renders confirmed it; `golden-check` normalises 64-hex, so the drift is invisible to CI and visible to a human diff.
- S3.3: the dashboard must show the mid-incident state, not the repaired one, or the rare fault disappears into 32 green rows. Solved by rendering both snapshots from real code.
- S3.4: kept the report's claim rows to commands actually run; anything read-only is labelled VERIFIED only when a probe or a quoted line backs it.
- Budget: 16:49 start of report, 17:20 finish. No gate failed twice; no rollback used.
