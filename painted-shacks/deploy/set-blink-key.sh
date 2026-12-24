#!/usr/bin/env bash
# Connects the Painted Shacks admin app to Bitcoin Ekasi's Blink payout wallet.
#
# Usage (as root):  bash /opt/painted-shacks/deploy/set-blink-key.sh
#
# The key is typed in hidden, saved to /etc/painted-shacks/blink.env (readable only by root and the app), and loaded by
# the app's service at start. It is never put in the database, the backups, the browser or GitHub.
# Tip: use a separate Blink account just for payouts, holding about one month of payouts.
set -euo pipefail
if [[ $EUID -ne 0 ]]; then echo "Please run as root (type: sudo -i, then run this again)."; exit 1; fi
FILE=/etc/painted-shacks/blink.env
APP=/opt/painted-shacks
# On a BTCPay server the app runs in a container (setup-btcpay.sh); otherwise as a normal service (setup-server.sh).
if command -v docker >/dev/null && docker inspect painted-shacks-app >/dev/null 2>&1; then
  GROUP=3417; restart_app() { docker restart painted-shacks-app >/dev/null; }
  run_node() { docker exec painted-shacks-app sh -c 'set -a; . /etc/painted-shacks/blink.env; exec node -e "$1"' sh "$1"; }
else
  GROUP=root; restart_app() { systemctl restart painted-shacks; }
  run_node() { ( set -a; . "$FILE"; set +a; cd "$APP/server" && /opt/painted-shacks-node/bin/node -e "$1" ); }
fi

echo "Create the key in the Blink dashboard (https://dashboard.blink.sv > API Keys)."
echo "  For testing, give it Read only. To send payouts it needs Read and Write."
echo
read -rsp "Paste the Blink API key (it won't show): " KEY; echo
KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
if [[ -z "$KEY" ]]; then echo "No key given. Nothing changed."; exit 1; fi
if [[ ! "$KEY" =~ ^[A-Za-z0-9_\-]{20,200}$ ]]; then echo "That doesn't look like a Blink API key. Nothing changed."; exit 1; fi
read -rp "Blink BTC wallet id (press Enter to use the account's Bitcoin wallet): " WALLET
WALLET="$(printf '%s' "$WALLET" | tr -d '[:space:]')"
if [[ -n "$WALLET" && ! "$WALLET" =~ ^[A-Za-z0-9-]{8,64}$ ]]; then echo "That wallet id doesn't look right. Nothing changed."; exit 1; fi

if [[ $GROUP == root ]]; then install -d -o root -g root -m 700 /etc/painted-shacks; else install -d -o root -g $GROUP -m 750 /etc/painted-shacks; fi
umask 077
tmp="$(mktemp /etc/painted-shacks/.blink.XXXXXX)"
{ echo "BLINK_API_KEY=$KEY"; if [[ -n "$WALLET" ]]; then echo "BLINK_WALLET_ID=$WALLET"; fi; } > "$tmp"
chown root:$GROUP "$tmp"; if [[ $GROUP == root ]]; then chmod 600 "$tmp"; else chmod 640 "$tmp"; fi; mv "$tmp" "$FILE"
unset KEY

echo "Testing the connection to Blink..."
if run_node '
  require("./blink").wallet().then(w => {
    console.log(`Connected. Payout wallet balance: ${w.balance_sats.toLocaleString("en-ZA")} sats.`);
    console.log(w.scopes.includes("WRITE") ? "This key CAN send payouts (after an admin approves them in the app)." : "This key can only READ. Sending stays off until you use a key with Write.");
  }).catch(e => { console.error("Blink test failed: " + e.message); process.exit(1); })'; then
  restart_app
  echo "Saved and the app restarted."
else
  echo "The key was saved, but the test failed (see above). Fix it by running this script again."
  restart_app
  exit 1
fi
