#!/usr/bin/env bash
# Rewind — one-shot setup for a fresh Ubuntu 24.04 Oracle Always Free VM.
#
#   sudo bash setup.sh <domain> [repo-url]
#
# <domain> is the public hostname (e.g. rewind-demo.duckdns.org); Caddy obtains
# a Let's Encrypt certificate for it. Run as root on a clean VM.
set -euo pipefail

DOMAIN="${1:?usage: bash setup.sh <domain> [repo-url]}"
REPO="${2:-https://github.com/nihalpurohit2211-maker/rewind-seed.git}"
APP_DIR=/opt/rewind/app
DATA_DIR=/opt/rewind/data

export DEBIAN_FRONTEND=noninteractive

echo "==> installing base packages"
apt-get update
apt-get install -y git curl ca-certificates build-essential python3 \
  debian-keyring debian-archive-keyring apt-transport-https openssl

echo "==> installing Node 24"
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt-get install -y nodejs

echo "==> installing Caddy"
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  > /etc/apt/sources.list.d/caddy-stable.list
apt-get update
apt-get install -y caddy

echo "==> creating the app user and checkout"
id rewind >/dev/null 2>&1 || \
  useradd --system --create-home --home-dir /opt/rewind --shell /usr/sbin/nologin rewind
if [ ! -d "$APP_DIR/.git" ]; then
  git clone "$REPO" "$APP_DIR"
else
  git -C "$APP_DIR" pull --ff-only
fi
mkdir -p "$DATA_DIR"
chown -R rewind:rewind /opt/rewind

echo "==> installing dependencies"
cd "$APP_DIR"
sudo -u rewind npm ci --omit=dev

echo "==> writing .env"
TOKEN_SECRET="$(openssl rand -hex 32)"
ADMIN_TOKEN="$(openssl rand -hex 24)"
cat > "$APP_DIR/.env" <<EOF
REWIND_ENV=production
HOST=127.0.0.1
PORT=8790
DB_PATH=$DATA_DIR/world.db
LOG_LEVEL=info
MCP_WRITES=bearer
ALLOW_RESET=true
TOKEN_SECRET=$TOKEN_SECRET
ADMIN_TOKEN=$ADMIN_TOKEN
ALLOWED_HOSTS=$DOMAIN
ALLOWED_ORIGINS=$DOMAIN
EOF
chown rewind:rewind "$APP_DIR/.env"
printf '%s' "$ADMIN_TOKEN" > /opt/rewind/admin_token
chown rewind:rewind /opt/rewind/admin_token
chmod 600 /opt/rewind/admin_token

echo "==> installing the systemd unit"
cat > /etc/systemd/system/rewind.service <<'EOF'
[Unit]
Description=Rewind MCP server
After=network.target

[Service]
Type=simple
User=rewind
WorkingDirectory=/opt/rewind/app
EnvironmentFile=/opt/rewind/app/.env
ExecStart=/usr/bin/node src/server.js
Restart=always
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=15

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now rewind

echo "==> configuring Caddy"
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
    reverse_proxy 127.0.0.1:8790
    encode gzip
}
EOF
systemctl restart caddy

echo "==> opening ports 80/443 in the OS firewall"
apt-get install -y iptables-persistent
iptables -I INPUT -p tcp --dport 80 -j ACCEPT
iptables -I INPUT -p tcp --dport 443 -j ACCEPT
netfilter-persistent save

echo
echo "Rewind is starting at https://$DOMAIN"
echo "Admin token: sudo cat /opt/rewind/admin_token"
echo "Logs:        sudo journalctl -u rewind -f"
