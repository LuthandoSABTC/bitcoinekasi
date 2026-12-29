#!/usr/bin/env bash
# Takes the Painted Shacks apps off a BTCPay server again (installed with setup-btcpay.sh). BTCPay is not touched.
#
# Usage (as root):  bash /opt/painted-shacks/deploy/remove-btcpay.sh
#
# The data and backups STAY in /var/lib/painted-shacks and /var/backups/painted-shacks, so installing again brings
# everything back, except the Blink key, which is deleted and must be set again.
set -euo pipefail
if [[ $EUID -ne 0 ]]; then echo "Please run as root (type: sudo -i, then run this again)."; exit 1; fi
read -rp "Remove the Painted Shacks apps from this server? The data and backups are kept. Type yes: " answer
[[ "$answer" == yes ]] || { echo "Nothing was changed."; exit 1; }
if [[ "$(docker inspect -f '{{.State.Running}}' painted-shacks-app 2>/dev/null)" == true ]]; then
  echo "==> Making a last backup"
  systemctl start painted-shacks-backup.service || { echo "The last backup failed, so nothing was removed. Send this output to Claude."; exit 1; }
fi
echo "==> Removing"
systemctl disable --now painted-shacks-backup.timer >/dev/null 2>&1 || true
rm -f /etc/systemd/system/painted-shacks-backup.service /etc/systemd/system/painted-shacks-backup.timer
systemctl daemon-reload
docker rm -f painted-shacks-web painted-shacks-app >/dev/null 2>&1 || true
docker network rm painted-shacks >/dev/null 2>&1 || true
docker rmi painted-shacks-app:current >/dev/null 2>&1 || true
cd /
rm -rf /etc/painted-shacks /opt/painted-shacks /opt/painted-shacks.old
echo "Done. The apps are off this server."
echo "Kept: /var/lib/painted-shacks (data) and /var/backups/painted-shacks (backups)."
