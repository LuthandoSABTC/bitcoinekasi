#!/usr/bin/env bash
# Keeps a copy of the Painted Shacks backups on YOUR laptop, so losing the server never loses the data again.
#
# Run once on the laptop (not on the server):   bash pull-backup.sh root@SERVER-ADDRESS
# It copies everything now, then again every hour the laptop is on. Files deleted on the server stay on the laptop.
# The copy holds names, phone numbers and Lightning addresses: keep the laptop locked and don't share the folder.
set -euo pipefail
SERVER="${1:-}"; DEST="${2:-$HOME/painted-shacks-backups}"
if [[ ! "$SERVER" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$ ]]; then echo "Usage: bash pull-backup.sh root@SERVER-ADDRESS"; exit 1; fi
command -v rsync >/dev/null || { echo "Please install rsync first:  sudo apt install rsync"; exit 1; }
mkdir -p "$DEST"; chmod 700 "$DEST"
KEY="$HOME/.ssh/painted_shacks_backup"
if [[ "${3:-}" != "--quiet" && ! -f "$KEY" ]]; then
  mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"
  ssh-keygen -q -t ed25519 -N "" -C "painted-shacks-backup" -f "$KEY"
  echo "Type the server password once, so the laptop can copy by itself from now on."
  # This key can only read the backup folder (rrsync), nothing else on the server.
  ssh "$SERVER" "command -v rsync >/dev/null || { apt-get update -q >/dev/null; NEEDRESTART_SUSPEND=1 DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-upgrade rsync >/dev/null; }; command -v rrsync >/dev/null || { echo 'rrsync is missing on the server. Send this to Claude.'; exit 1; }; mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo 'command=\"rrsync -ro /var/backups/painted-shacks\",restrict $(cat "$KEY.pub")' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && systemctl start painted-shacks-backup.service"
fi
rsync -rt -e "ssh -i $KEY -o IdentitiesOnly=yes -o BatchMode=yes" "$SERVER:" "$DEST/"
newest="$(ls -1 "$DEST"/painted-shacks-*.db 2>/dev/null | tail -1 || true)"
[[ -n "$newest" ]] || { echo "No backup arrived."; exit 1; }
if [[ "${3:-}" != "--quiet" ]]; then
  cp "$0" "$DEST/pull-backup.sh"
  ( crontab -l 2>/dev/null | grep -v 'painted-shacks-backups\|pull-backup.sh' || true; echo "17 * * * * bash '$DEST/pull-backup.sh' '$SERVER' '$DEST' --quiet >> '$DEST/log.txt' 2>&1" ) | crontab -
  echo "Done. Newest backup on this laptop: $newest"
  echo "It copies again every hour while the laptop is on."
fi
