# Session 4 — working notes
Append only. The ◆ tasks' numbered plans and the root cause of failed gates. Bullets, not prose. 20 lines per task maximum; anything longer is a decision.

## W1.1 — the deploy took the machine unhealthy
- Symptom: after the W1.1 deploy the machine went unhealthy and the public URL returned 502/503 until the exemption deployed.
- Root cause: the Origin/Host allowlist ran for every path; Fly's internal health probe presents the machine's internal Host, which was not on the list, so the probe got 403.
- The allowlist was right for public traffic; applying it to the platform's own probe was the mistake.
- Fix: W1.1b exempts `GET /health` from the Host (and Origin) check; the probe now gets 200.
- Kept: every other path still refuses a foreign Origin/Host; `POST /mcp` still 403s on `evil.example`.
- Verified: s23 pass 4, verify:all fail 0, live `/health` 200 and Origin evil 403.
- Lesson: a guard that cannot tell the platform from an attacker must exempt the platform's liveness route.

## W1.4 — reviewer FAIL on build determinism
- Symptom: two `node scripts/build-proof.mjs` runs produced different artifacts; the reviewer failed the task on determinism.
- Root cause: repair writes stamped the wall clock, so the receipt head and row hashes moved between builds.
- The render path was already DB-driven; only the write timestamps were nondeterministic.
- Fix: `repair()` gained an optional `options.at`; `build-proof` passes a fixed timestamp (D-062).
- Kept: the runtime default is still now; `tools.js` and every live path are unchanged.
- Verified: two builds differ only in the renderline; s25 pass 3.
- Lesson: a "generated" artifact is only reproducible if every write into it has a fixed clock.

## T6 — deep health must fail on the status, not just the body
- S5 left a residual gap: Fly's HTTP health check reads the status code, and deep `/health` answered 200 even when `intact` was false.
- A tampered volume therefore passed the platform probe forever.
- T6 makes `GET /health?deep=1` answer 503 when `intact === false`; shallow `GET /health` stays 200.
- This closes S5: the machine now reports unhealthy (the platform health check fails) when the chain is broken.
- Counter-argument recorded in D-063: a restart does not repair the chain, so the machine stays unhealthy until an operator acts — intended.
- Verified: `test/s30-health-status.test.js` pass 1.
