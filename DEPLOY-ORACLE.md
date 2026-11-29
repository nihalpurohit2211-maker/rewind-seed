# Deploy Rewind on Oracle Cloud Always Free

A real always-on VM with a persistent disk, free forever within the Always Free
limits. Better than Render for judging because the ledger survives restarts;
more setup, and capacity is not guaranteed.

## What Always Free gives you (2026)

- 2 × `VM.Standard.E2.1.Micro` (AMD, 1/8 OCPU, 1 GB) **or** 1 × `VM.Standard.A1.Flex`
  at **2 OCPU / 12 GB** (Oracle halved the old 4/24 allowance in June 2026).
- 200 GB total block storage, 10 TB outbound/month.
- Always Free resources exist **only in your home region**, which you cannot change later.
- A credit card is required at signup (≈$1 temporary verification).

This app is tiny: **one AMD Micro (1 GB) is enough.** It is also the easiest
shape to get, so the runbook uses it. Use A1 only if you want headroom and can
get capacity.

## Gotchas

1. **Out of host capacity** — free shapes are scarce in busy regions. AMD Micro
   is usually available; A1 is not. If A1 fails, use AMD Micro.
2. **Idle reclamation** — Oracle may reclaim an instance if, over 7 days, CPU
   p95 < 20%, network < 20%, and (A1 only) memory < 20%. Keep the repo and the
   `npm run demo` path handy so a redeploy is minutes, not hours.
3. **Home region is permanent** — pick a region near you with capacity. For
   India, Mumbai/Hyderabad have single ADs and tight A1 capacity; AMD Micro is
   the safe pick.

## 1. Create the VM

Console → Compute → Instances → Create instance:

- **Image:** Canonical Ubuntu 24.04
- **Shape:** `VM.Standard.E2.1.Micro` (Always Free eligible)
- **Boot volume:** default 47 GB (within the 200 GB allowance)
- **Networking:** assign a public IPv4 address
- Save the SSH private key.

Then open the firewall in **both** places:

- **VCN security list:** add ingress rules for TCP 80 and 443 from `0.0.0.0/0`.
- **OS firewall:** handled by the setup script below.

Optionally reserve the public IP (Networking → Reserved public IPs) so it does
not change if the instance is stopped.

## 2. Point a free domain at it

Create a subdomain at https://www.duckdns.org (e.g. `rewind-demo.duckdns.org`)
and set its IP to the VM's public IPv4. Caddy will obtain a Let's Encrypt
certificate automatically once ports 80/443 are reachable.

## 3. Run the setup script on the VM

SSH in (`ssh -i key.pem ubuntu@<public-ip>`), then:

```bash
curl -fsSL https://raw.githubusercontent.com/nihalpurohit2211-maker/rewind-seed/main/deploy/oracle/setup.sh -o setup.sh
sudo bash setup.sh rewind-demo.duckdns.org
```

The script installs Node 24 and Caddy, clones the repo to `/opt/rewind/app`,
writes a production `.env` with generated secrets, installs a systemd unit,
configures Caddy for HTTPS, and opens ports 80/443 in the OS firewall.

## 4. Verify

```bash
curl -s https://rewind-demo.duckdns.org/health
```

Expect `{"status":"ok",...}`. Open `/`, `/proof`, and `/health?deep=1` in a
browser.

## 5. Connect OpenCode

Read-only:

```bash
opencode mcp add rewind --url https://rewind-demo.duckdns.org/mcp
```

With write tools (admin token is in `/opt/rewind/admin_token` on the VM):

```bash
opencode mcp add rewind --url https://rewind-demo.duckdns.org/mcp \
  --header "Authorization=Bearer $(ssh -i key.pem ubuntu@<public-ip> 'sudo cat /opt/rewind/admin_token')"
```

## Operations

```bash
sudo systemctl status rewind
sudo journalctl -u rewind -f
sudo systemctl restart rewind
```

The database lives at `/opt/rewind/data/world.db` and persists across restarts
and redeploys. Back it up with SQLite's `VACUUM INTO`:

```bash
sudo -u rewind node -e "const D=require('/opt/rewind/app/node_modules/better-sqlite3');const db=new D('/opt/rewind/data/world.db');db.exec(\"VACUUM INTO '/opt/rewind/data/backup.db'\");db.close()"
```

## If capacity is a problem

Fall back to Render (free, 5 minutes, sleeps + ephemeral disk) using
`render.yaml`, or keep the existing Fly deployment (paid, persistent).
