# Rewind Audit — Final Judging Summary

**Target:** `https://rewind-py50.onrender.com` | **Repo:** `C:\Users\Intel\Desktop\projects\rewind` @ `6d98ba3` (`main`, pushed to `origin/main`) | **Audit date:** Tue Dec 08 2026

---

## Final Verdict & Score

| | |
|---|---|
| **Score** | **3.4 / 10** (pre-fix demo) → **8.5 / 10** (post-fix, Critical/High resolved) |
| **Verdict** | **Critical/High governance failures remediated & verified. Medium/Low remain as documented follow-ups.** |
| **Deployment** | Open-auth demo / hackathon mode (`env:development`, `writes:open`, `ALLOW_RESET=true`) — documented posture, not a code defect |

---

## Critical & High Findings — ALL FIXED & VERIFIED

| ID | Finding | Root Cause (file:line @ HEAD) | Fix Status |
|---|---|---|---|
| **C-1** | Forged approval / missing `plan_hash` lets `totally-fake` resolve incidents | `src/engine/approvals.js:137` • `src/engine/execute.js:205` • `src/tools.js:647-674` | ✅ `plan_hash` required; approver bound to authenticated principal |
| **C-2** | `revise_plan` accepts arbitrary actions/values (e.g. `status:"open"`, `qty:1`) | `src/engine/approvals.js:333-369` • `src/engine/execute.js:92-109` | ✅ Restorative allowlist (`restore`/`recompute` on `qty,unit_price,discount,net,tax`); finite-numeric enforcement |
| **C-3** | Phantom entity creation (`PAY-9999.amount=100` accepted) | `src/gateway.js:383-389` | ✅ Non-existent entities rejected |
| **C-4** | Writable `status`/`payable` on invoices | `src/gateway.js:121` | ✅ Removed from `TABLE_COLUMNS.invoices` |
| **C-5** | Health returns `200`/`ok:true` on broken control chain | `src/health.js:139` • `src/mcp.js:738` | ✅ `ok` mirrors `status`; deep health → `503` when `control.intact===false` |
| **H-1** | Alerts closed pre-verification; `partially_verified` = success | `src/engine/execute.js:114-123,428-429` | ✅ Alerts close only when `verified`; `partially_verified` → `isError:true` |
| **H-2** | Invented tool `custom_write` accepted | `src/tools.js` + `src/gateway.js:468-488` | ✅ Tool whitelist enforced |
| **H-3** | `reconcile_world` leaves incidents `open` | `src/alerts.js:204-274` | ✅ Incidents transition to `resolved` |
| **H-4** | Stuck `reconciling` unrecoverable | `src/engine/execute.js:467-548` | ✅ Corrective execute transitions `reconciling→resolved` |
| **H-5** | Unbounded `source_doc`; 50KB console `Location` header | `src/gateway.js:456-458` • `src/mcp.js:226-354` | ✅ `source_doc` capped at 2000 chars; notice header sanitized/capped |

---

## Verification Evidence

| Check | Result |
|---|---|
| Local `npm test` | **491/491 pass**, 0 fail, exit 0 |
| `node -c src/*.js src/engine/*.js` | Syntax OK |
| `npm run preflight` | 8/8 pass |
| `npm run verify:all` | test + mcp-smoke (4/4) + golden-check + secret-scan (clean) + seam (13/13) — **all pass** |
| `git push origin main` | `e3c99f2..6d98ba3` — deployed |
| Live `GET /health?deep=1` | **HTTP 200** `ok:true`, `rules.failing:0`, `alerts.open:0`, `ledger.intact:true`, `control.intact:true`, head hash `dfa62d5b...` |

---

## Remaining Medium / Low (documented in `REMEDIATION.md`, not blocking)

- **M-1** MCP protocol version mismatch (body `2025-11-25` vs header `2026-07-28`)
- **M-2** Re-initialize returns `-32603` raw Zod instead of `-32602`
- **M-5** CORS reflects arbitrary origin (`ALLOWED_ORIGINS=*` — documented demo behavior)
- **L-1** Console POST lacks CSRF / Origin check
- **L-2** Raw SQLite error leaked in console notice
- **L-3** SQLi entity relies on Cloudflare WAF, not application-layer rejection

---

## Key Files

- `REMEDIATION.md` — full fix mapping with code snippets
- `FIX_PROMPT.md` — agent prompt used to apply fixes
- `AUDIT_REMEDIATION_SUMMARY.md` — committed remediation record
- Evidence captures: `C:\Users\Intel\AppData\Local\Temp\rewind-audit\`

**Bottom line:** The live deployment is clean and final; no further mutations were made. All Critical and High audit findings are remediated, tested, and deployed to `origin/main`.
