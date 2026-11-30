# Deploy Rewind to Fly.io

Single machine, one SQLite file on one volume, deep HTTP health check, graceful
`SIGTERM`, and a live restart proof. `fly.toml` is the manifest; this file is the
runbook.

## Status

- Deployed: yes — https://rewind-ledger.fly.dev
- App: rewind-ledger · Org: personal · Region: sin (bom retired) · Machine: 1 (shared-cpu-1x:256MB) · Volume: rewind_data 1 GB
- Last post-deploy proof: post-deploy: ok head=32 intact=true restarted=true
- Current live state (unrepaired): /health?deep=1 → rows=28 alerts.open=2 rules.failing=2 intact=true · Fly check passing

The Fly health check probes `GET /health?deep=1`, which verifies the whole hash chain rather than the shallow `GET /health`. `flyctl checks list -a rewind-ledger` shows the check passing.

The HTTP guard refuses a disallowed `Origin` or `Host` header with `403` on every path except `GET /health` (Fly's internal probe is exempt). The allowlist is `rewind-ledger.fly.dev`, `localhost`, `127.0.0.1` and `[::1]`.

`fly launch` is never used: it prompts and `--copy-config` copies another app's
config. The commands below create the app explicitly.

Set these once in the shell; the examples assume the repo root.

```bash
# bash / zsh
APP=rewind-ledger-$(openssl rand -hex 2)
```

```powershell
# PowerShell 5.1
$APP = "rewind-ledger-$(node -e "process.stdout.write(require('node:crypto').randomBytes(2).toString('hex'))")"
```

## 1. Create the app and point `fly.toml` at it

```bash
fly apps create "$APP"
sed -i.bak "s/^app = .*/app = \"$APP\"/" fly.toml
```

```powershell
fly apps create $APP
(Get-Content fly.toml) -replace '^app = .*', "app = `"$APP`"" | Set-Content fly.toml
```

`fly.toml` ships with `app = "rewind-ledger"`; the replace above makes the app
name unique per deployment. Keep the `.bak` only if you want to diff it.

## 2. Create the persistent volume

The volume must exist before the first deploy, in the same region as
`primary_region = "sin"`.

```bash
fly volumes create rewind_data --region sin --size 1 --app "$APP" --yes
```

```powershell
fly volumes create rewind_data --region sin --size 1 --app $APP --yes
```

## 3. Generate secrets and import them

`TOKEN_SECRET` is 32 random bytes (64 hex chars); `ADMIN_TOKEN` is 24 random
bytes (48 hex chars). The admin token is written to `.secrets/admin_token`
(gitignored) and is never printed, logged, or committed.

```bash
mkdir -p .secrets
TS=$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")
AT=$(node -e "process.stdout.write(require('node:crypto').randomBytes(24).toString('hex'))")
printf '%s' "$AT" > .secrets/admin_token
chmod 600 .secrets/admin_token
fly secrets import --app "$APP" < <(printf 'TOKEN_SECRET=%s\nADMIN_TOKEN=%s\n' "$TS" "$AT")
```

```powershell
New-Item -ItemType Directory -Force -Path .secrets | Out-Null
$TS = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
$AT = node -e "process.stdout.write(require('node:crypto').randomBytes(24).toString('hex'))"
[IO.File]::WriteAllText("$PWD\.secrets\admin_token", $AT)
"TOKEN_SECRET=$TS`nADMIN_TOKEN=$AT" | fly secrets import --app $APP
```

Process substitution (`< <(...)`) is bash-only; the PowerShell line pipes the
same two lines on stdin. Neither form writes the secret to a tracked file.

## 4. Deploy exactly one machine

```bash
fly deploy --app "$APP" --ha=false --remote-only
fly scale count 1 --app "$APP" --yes
fly status --app "$APP"
```

`fly status` must show exactly **one** machine. `--ha=false` keeps the first
deploy to a single machine; `fly scale count 1` enforces it afterwards.

Record the deployment in `STATE.md`:

```text
DEPLOY_APP=$APP
DEPLOY_URL=https://$APP.fly.dev
```

## 5. Prove the restart over HTTPS

Run the post-deploy proof against the live URL. It runs `f1` + the `A-1` repair,
restarts the machine, and asserts the ledger head and alerts survived:

```bash
APP=$(grep '^DEPLOY_APP=' STATE.md | cut -d= -f2)
BASE_URL="https://$APP.fly.dev" \
ADMIN_TOKEN="$(cat .secrets/admin_token)" \
RESTART_CMD="fly apps restart $APP" \
node seam/post-deploy.mjs
```

```powershell
$APP = (Select-String -Path STATE.md -Pattern '^DEPLOY_APP=(.+)$').Matches.Groups[1].Value
$env:BASE_URL = "https://$APP.fly.dev"
$env:ADMIN_TOKEN = (Get-Content .secrets/admin_token -Raw).Trim()
$env:RESTART_CMD = "fly apps restart $APP"
node seam/post-deploy.mjs
```

Expected last line:

```text
post-deploy: ok head=32 intact=true restarted=true
```

The script requires `BASE_URL` to be `https://`, sends `ADMIN_TOKEN` only in the
`Authorization` header, and exits 1 with a specific message on any failed
assertion.

## 6. Back up before a risky deploy

Take a consistent copy on the volume with SQLite's own `VACUUM INTO`:

```bash
fly ssh console --app "$APP" -C "node -e \"const D=require('better-sqlite3'); const db=new D('/data/world.db'); db.exec(\\\"VACUUM INTO '/data/pre-deploy.db'\\\"); db.close()\""
```

```powershell
fly ssh console --app $APP -C "node -e `"const D=require('better-sqlite3'); const db=new D('/data/world.db'); db.exec(\`"VACUUM INTO '/data/pre-deploy.db'\`"); db.close()`""
```

This writes `/data/pre-deploy.db` next to the live database on the same volume.
The volume is never destroyed.

## 7. Roll back a bad deploy

```bash
fly releases --app "$APP"
fly deploy --image <previous-image-ref> --app "$APP"
```

If the failed release shipped a migration, the old image cannot read the new
schema. Restore the pre-deploy copy on the volume:

```bash
fly machine list --app "$APP"
fly machine stop <machine-id> --app "$APP"
fly ssh console --app "$APP" -C "cp /data/pre-deploy.db /data/world.db"
fly machine start <machine-id> --app "$APP"
```

Restoring replaces the database file; the hash-chained ledger returns to the
backed-up head, which is the point of the backup. Never destroy the volume.

## 8. Rotate credentials

Rotate a single agent token (the script prints the new token once; capture it
from the console output and hand it to the agent out of band):

```bash
fly ssh console --app "$APP" -C "node scripts/rotate-token.js AG-PAY"
```

Rotate `TOKEN_SECRET`:

```bash
NEW_TS=$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")
fly secrets set TOKEN_SECRET="$NEW_TS" --app "$APP"
```

```powershell
$NEW_TS = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
fly secrets set TOKEN_SECRET=$NEW_TS --app $APP
```

Rotating `TOKEN_SECRET` invalidates **every** stored token hash, so rotate each
agent afterwards (`node scripts/rotate-token.js <AGENT_ID>`) and re-issue the
admin token if the caller keeps it in `.secrets/admin_token`.

## 9. Local reset (throwaway DB)

Resets are disabled on prod (`ALLOW_RESET=false` in `fly.toml`) and enabled
only on ephemeral demo or local instances. Never reset `data/world.db` or a
live instance; rebuild a throwaway copy under the OS temp directory instead:

```bash
# bash / zsh — run from the repo root; never against data/world.db or a live instance
node --input-type=module -e '
import { open } from "./src/db.js";
import { seed } from "./src/seed.js";
import { resetWorld } from "./src/reset.js";
import { tmpdir } from "node:os";
import { join } from "node:path";

const db = open(join(tmpdir(), "rewind-local-reset.db"));
await seed(db);
const result = resetWorld(db, {
  archiveDir: join(tmpdir(), "rewind-local-reset-archive"),
  allow: true,
});
console.log("local reset:", result);
db.close();
'
```

```powershell
# PowerShell — run from the repo root; never against data/world.db or a live instance
node --input-type=module -e @'
import { open } from "./src/db.js";
import { seed } from "./src/seed.js";
import { resetWorld } from "./src/reset.js";
import { tmpdir } from "node:os";
import { join } from "node:path";

const db = open(join(tmpdir(), "rewind-local-reset.db"));
await seed(db);
const result = resetWorld(db, {
  archiveDir: join(tmpdir(), "rewind-local-reset-archive"),
  allow: true,
});
console.log("local reset:", result);
db.close();
'@
```

While resets are enabled, `GET /health` reports `warnings: ["reset_enabled"]`;
the warning disappears once `ALLOW_RESET=false`.

## Notes

- One machine, one writer, one SQLite file on `/data`. No high availability and
  no horizontal scale; backups are provider volume snapshots plus `VACUUM INTO`.
- `ALLOW_RESET=false` is set in `fly.toml`; resets are disabled on prod and
  enabled only on ephemeral demo or local instances. `GET /health` reports
  `warnings: ["reset_enabled"]` while resets are enabled. Reset archives the
  old world rather than deleting it.
- `kill_timeout = 15` gives the server time to drain and close the database on
  `SIGTERM`.
