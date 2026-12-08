# UptimeRobot & Keep-Alive Setup (Render Free Tier)

Rewind's live demo deployment runs on Render's free web service tier at `https://rewind-py50.onrender.com`. Because Render free instances spin down after 15 minutes of inactivity and use an ephemeral filesystem (no persistent disk on the free tier), an external keep-alive monitor serves two purposes:

1. **Prevent 15-minute idle sleep & ~50s cold starts**: Keeping traffic arriving every 5–10 minutes prevents Render from spinning down the container during judging or live demos.
2. **Prevent `/data` wipe & continuously verify hash-chain integrity**: Whenever a free-tier Render instance restarts from sleep, its ephemeral `/data` directory is wiped and re-seeded on boot. Polling `/health?deep=1` keeps the active SQLite world alive in `/data` and runs a full SHA-256 hash-chain verification (`"intact":true`) on every check.

> Note: Even if an instance restarts, Rewind boots cleanly and re-seeds the demo world automatically, and `GET /health?deep=1` is exempt from `Origin`/`Host` restrictions so external monitors can probe it directly.

---

## Option A: UptimeRobot (Recommended — 5-minute interval)

1. Sign in to [UptimeRobot](https://uptimerobot.com/) and click **+ Add New Monitor**.
2. Set **Monitor Type** to **HTTP(s) — Keyword** (or **HTTP(s)** if you only want status-code monitoring, though Keyword is preferred because it asserts hash-chain integrity).
3. Configure the monitor fields:
   - **Friendly Name**: `Rewind MCP — Deep Health`
   - **URL (or IP)**: `https://rewind-py50.onrender.com/health?deep=1`
   - **Monitoring Interval**: `5 minutes` (minimum on UptimeRobot free tier; well inside Render's 15-minute idle window)
   - **Request Timeout**: `30 seconds` (allows headroom if the first request ever hits a cold start)
   - **Keyword Type**: `Keyword Exists`
   - **Keyword Value**: `"intact":true` (case-insensitive off, or exact match)
   - **HTTP Method**: `GET`
4. Select your alert contacts (email / Slack / webhook) so you are notified immediately if the endpoint returns non-200 or `"intact":false`.
5. Click **Create Monitor**.

### What `"intact":true` verifies

`GET /health?deep=1` returns HTTP `200` with JSON containing:
- `status`: `"ok"` (or `"degraded"` if `chain.intact` is false or `ALLOW_RESET=true` warning is present)
- `chain.intact`: `true` when every row in the SQLite `ledger` table verifies against its SHA-256 `prev_hash` and `hash`, or `false` if any row was tampered with
- `chain.rows`: current ledger row count
- `chain.head_hash`: current SHA-256 chain head

If someone tampers with the SQLite file directly, `GET /health?deep=1` reports `"intact":false` and UptimeRobot's keyword check immediately trips an alert.

---

## Option B: cron-job.org (Alternative — 10-minute interval)

If you prefer a cron-based pinger or want a secondary monitor:

1. Sign in to [cron-job.org](https://cron-job.org/) and click **Create cronjob**.
2. Configure:
   - **Title**: `Rewind Keep-Alive`
   - **URL**: `https://rewind-py50.onrender.com/health?deep=1`
   - **Execution schedule**: Every `10 minutes` (`*/10 * * * *`)
   - **Request method**: `GET`
   - **Timeout**: `30` seconds
3. Under **Advanced** -> **Assertions** (optional), check for HTTP `200` and response body containing `"intact":true`.
4. Save and enable the cronjob.

---

## Quick Verification

Test the exact URL locally from a terminal before or after setting up the monitor:

```bash
curl -sS https://rewind-py50.onrender.com/health?deep=1
```

Expected response shape:

```json
{
  "ok": true,
  "status": "ok",
  "chain": {
    "intact": true,
    "rows": 32,
    "head_hash": "<64-hex>"
  }
}
```
