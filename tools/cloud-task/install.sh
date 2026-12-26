#!/usr/bin/env bash
# Sets up the cloud worker on the owner's own server (Ubuntu, x86_64 or arm64). docs/design/cloud-worker.md.
#   sudo bash /opt/gcli-worker/tools/cloud-task/install.sh
# Safe to run again: it updates Node and the units and keeps /etc/gcli-worker.env. Opens no port.
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "Run with sudo." >&2; exit 1; }
CODE=/opt/gcli-worker
ENV_FILE=/etc/gcli-worker.env
[ -f "$CODE/tools/cloud-task/worker.mjs" ] || { echo "Clone the repository to $CODE first." >&2; exit 1; }

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q --no-install-recommends ca-certificates curl git xz-utils

# 1 GB machines (E2.1.Micro) get swap.
if [ "$(awk '/MemTotal/{print $2}' /proc/meminfo)" -lt 2000000 ] && ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# Node 22 from nodejs.org, checked against its published checksum (Ubuntu's own package is too old).
case "$(uname -m)" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) echo "Unsupported CPU." >&2; exit 1 ;; esac
dist=https://nodejs.org/dist/latest-v22.x
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL "$dist/SHASUMS256.txt" -o "$tmp/sums"
file=$(awk -v a="linux-$arch.tar.xz" 'index($2, a) {print $2}' "$tmp/sums")
curl -fsSL "$dist/$file" -o "$tmp/$file"
(cd "$tmp" && grep " $file\$" sums | sha256sum -c -)
rm -rf /opt/node && mkdir /opt/node
tar -xJf "$tmp/$file" -C /opt/node --strip-components=1

id gcli >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin gcli

# The secrets: typed here, kept only in a root-only file on this server.
if [ ! -f "$ENV_FILE" ]; then
  read -rp "Repository (owner/name): " repo
  read -rsp "GitHub token (hidden): " token; echo
  read -rsp "GhostCLI key (hidden): " key; echo
  read -rp "Did GhostCLI allow this use in writing? (yes/no): " allowed
  (
    umask 077
    printf 'GITHUB_REPO=%s\nGITHUB_TOKEN=%s\nGHOSTCLI_API_KEY=%s\nGHOSTCLI_ALLOWED=%s\n' "$repo" "$token" "$key" "$allowed" > "$ENV_FILE"
  )
fi
chown root:root "$ENV_FILE" && chmod 600 "$ENV_FILE"

cat > /etc/systemd/system/gcli-worker.service <<UNIT
[Unit]
Description=GhostCLI cloud worker (one task)
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
User=gcli
EnvironmentFile=$ENV_FILE
Environment=HOME=/var/lib/gcli-worker
StateDirectory=gcli-worker
WorkingDirectory=$CODE
ExecStart=/opt/node/bin/node $CODE/tools/cloud-task/worker.mjs
TimeoutStartSec=2h
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
MemoryMax=700M
UNIT

cat > /etc/systemd/system/gcli-worker.timer <<'UNIT'
[Unit]
Description=Look for a GhostCLI task every two minutes

[Timer]
OnBootSec=1min
OnUnitInactiveSec=2min

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now gcli-worker.timer
echo "Ready. This server's public address (approve it in the GhostCLI dashboard):"
curl -fsS https://api.ipify.org || echo "(see the instance page in the Oracle console)"
echo
echo "Log: journalctl -u gcli-worker -n 30"
