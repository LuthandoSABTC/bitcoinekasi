#!/usr/bin/env bash
# Takes the Painted Shacks apps off this server again and leaves every other program as it is.
#
# Usage (as root):  bash /opt/painted-shacks/deploy/remove-painted-shacks.sh
#
# It removes only what setup-server.sh added (listed in /etc/painted-shacks/installed-by-us). The data and backups STAY in
# /var/lib/painted-shacks and /var/backups/painted-shacks, so installing again brings everything back, except the
# Blink key, which is deleted and must be set again. Small tools such as git and rsync also stay.
set -euo pipefail
if [[ $EUID -ne 0 ]]; then echo "Please run as root (type: sudo -i, then run this again)."; exit 1; fi
STATE=/etc/painted-shacks/installed-by-us
ours() { grep -qx "$1" "$STATE" 2>/dev/null; }
read -rp "Remove the Painted Shacks apps from this server? The data and backups are kept. Type yes: " answer
[[ "$answer" == yes ]] || { echo "Nothing was changed."; exit 1; }

echo "==> Making a last backup"
if systemctl cat painted-shacks-backup.service >/dev/null 2>&1; then
  systemctl start painted-shacks-backup.service || { echo "The last backup failed, so nothing was removed. Send this output to Claude."; exit 1; }
fi

echo "==> Web address"
rm -f /etc/caddy/sites/painted-shacks
if ours caddy-import; then sed -i '\#^import sites/\*$#d' /etc/caddy/Caddyfile; fi
if ours caddy && [[ "$(grep -v '^[[:space:]]*$' /etc/caddy/Caddyfile)" == 'import sites/*' && -z "$(ls -A /etc/caddy/sites)" ]]; then
  systemctl disable --now caddy >/dev/null 2>&1 || true
  NEEDRESTART_SUSPEND=1 DEBIAN_FRONTEND=noninteractive apt-get remove -y -q caddy >/dev/null
  rm -f /etc/apt/sources.list.d/caddy-stable.list
elif systemctl is-active --quiet caddy; then
  systemctl reload caddy   # another site uses Caddy, so it stays
fi
for port in 80 443; do if ours "ufw-$port"; then ufw delete allow $port/tcp >/dev/null; fi; done

echo "==> Apps"
systemctl disable --now painted-shacks painted-shacks-backup.timer >/dev/null 2>&1 || true
rm -f /etc/systemd/system/painted-shacks.service /etc/systemd/system/painted-shacks-backup.service /etc/systemd/system/painted-shacks-backup.timer
systemctl daemon-reload
rm -rf /opt/painted-shacks-node /etc/painted-shacks
cd /
rm -rf /opt/painted-shacks /opt/painted-shacks.old

echo
echo "Done. The apps are off this server."
echo "Kept: /var/lib/painted-shacks (data) and /var/backups/painted-shacks (backups)."
