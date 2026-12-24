#!/usr/bin/env bash
# Installs or updates the Painted Shacks admin, inspector and owner learning apps and the public dashboard on an Ubuntu server (22.04 or 24.04, 1 GB RAM is enough).
# Safe on a server that already runs other things: it stops before changing anything if the web ports are taken, uses its own
# copy of Node.js, keeps existing Caddy sites and never switches a firewall on.
#
# Usage (as root):   bash setup-server.sh shacks.bitcoinekasi.com
#   The first name is the main address. Any names after it are older addresses that keep working
#   exactly as before (same apps, same data), so old links, bookmarks and signed-in phones don't break.
# Run the same command again any time to update to the latest version. Your data is never touched by an update.
#
# What it sets up:
#   * Its own Node.js 22 in /opt/painted-shacks-node (runs the app; the database is SQLite, built in, no extra database server)
#   * Caddy (web server; gets the HTTPS certificate automatically)
#   * The app in /opt/painted-shacks, data in /var/lib/painted-shacks, nightly backups in /var/backups/painted-shacks
#   * 1 GB swap if the server has none
set -euo pipefail

DOMAIN="${1:-}"
OLD_NAMES="${*:2}"
REPO="https://github.com/LuthandoSABTC/bitcoinekasi"
BRANCH="${BRANCH:-main}"
APP=/opt/painted-shacks

if [[ -z "$DOMAIN" ]]; then echo "Usage: bash setup-server.sh your-domain"; exit 1; fi
if [[ $EUID -ne 0 ]]; then echo "Please run as root (type: sudo -i, then run this again)."; exit 1; fi
export DEBIAN_FRONTEND=noninteractive

# The main name must already point at this server, or the HTTPS certificate can't be issued
# (and too many failed tries make Let's Encrypt block the name for an hour).
if [[ "$DOMAIN" != *.sslip.io && "${SKIP_DNS_CHECK:-}" != 1 ]]; then
  points_to="$( (getent ahostsv4 "$DOMAIN" || true) | awk '{print $1}' | sort -u | tr '\n' ' ')"
  this_server="$(curl -4 -fsS --max-time 10 https://api.ipify.org 2>/dev/null || true) $(hostname -I 2>/dev/null || true)"
  ok=0; for ip in $points_to; do [[ " $this_server " == *" $ip "* ]] && ok=1; done
  if [[ $ok != 1 ]]; then
    echo "$DOMAIN does not point to this server yet (it points to: ${points_to:-nothing})."
    echo "This server is: $this_server"
    echo "Wait until the DNS record has spread (usually 5-30 minutes), then run this again."
    exit 1
  fi
  echo "==> $DOMAIN points to this server. Good."
fi

# Other programs may already live on this server. Check for clashes before changing anything.
command -v ss >/dev/null || { apt-get update -y -q; apt-get install -y -q iproute2; }
if ss -Hltnp | grep -E ':(80|443)\s' | grep -vq '"caddy"'; then
  echo "Another program already answers web visitors on this server (port 80 or 443):"; ss -Hltnp | grep -E ':(80|443)\s'
  echo "Nothing was changed. Send this output to Claude."; exit 1
fi
if ss -Hltn | grep -q ':3417\s' && ! systemctl is-active --quiet painted-shacks; then
  echo "Port 3417 is already used by another program. Nothing was changed. Send this output to Claude."; ss -Hltnp | grep ':3417'; exit 1
fi
free_mb="$(df -Pm / | awk 'NR==2 {print $4}')"
if (( free_mb < 3000 )); then echo "Only $free_mb MB of disk is free; the apps need at least 3000 MB. Nothing was changed."; exit 1; fi

echo "==> 1/7 Packages"
apt-get update -y -q
apt-get install -y -q ca-certificates curl git gnupg debian-keyring debian-archive-keyring apt-transport-https poppler-utils rsync sudo xz-utils

echo "==> 2/7 Node.js 22 (the apps' own copy; any other Node.js on this server is left alone)"
NODE_DIR=/opt/painted-shacks-node
if ! "$NODE_DIR/bin/node" -e "require('node:sqlite')" 2>/dev/null; then
  case "$(uname -m)" in x86_64) arch=x64;; aarch64) arch=arm64;; *) echo "This kind of processor is not supported: $(uname -m)"; exit 1;; esac
  ntmp="$(mktemp -d)"
  curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt -o "$ntmp/sums"
  tarball="$(awk '{print $2}' "$ntmp/sums" | grep -E "^node-v22\.[0-9.]+-linux-$arch\.tar\.xz$")"
  curl -fsSL "https://nodejs.org/dist/latest-v22.x/$tarball" -o "$ntmp/$tarball"
  (cd "$ntmp" && grep " $tarball\$" sums | sha256sum -c --quiet)
  install -d -m 755 "$NODE_DIR"
  tar -xJf "$ntmp/$tarball" -C "$NODE_DIR" --strip-components=1 --no-same-owner
  rm -r "$ntmp"
fi
NODE="$NODE_DIR/bin/node"
"$NODE" -e "require('node:sqlite')" 2>/dev/null || { echo "This Node.js has no built-in SQLite. Please send this output to Claude."; exit 1; }

echo "==> 3/7 Caddy web server"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y -q && apt-get install -y -q caddy
  FRESH_CADDY=1
fi

echo "==> 4/7 Swap and firewall"
if ! swapon --show | grep -q .; then
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
# Only opens the web ports when the ufw firewall is already on. Never switches a firewall on or changes other rules.
if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; fi

echo "==> 5/7 App files"
id painted-shacks >/dev/null 2>&1 || useradd --system --home /var/lib/painted-shacks --shell /usr/sbin/nologin painted-shacks
install -d -o painted-shacks -g painted-shacks -m 700 /var/lib/painted-shacks /var/backups/painted-shacks
install -d -o root -g root -m 700 /etc/painted-shacks   # holds the Blink key (root only)
tmp="$(mktemp -d)"
git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$tmp/repo"
rm -rf "$APP.new" && cp -r "$tmp/repo/painted-shacks" "$APP.new"
rm -rf "$APP.old"; [[ -d "$APP" ]] && mv "$APP" "$APP.old"
mv "$APP.new" "$APP"
rm -rf "$tmp"
chown -R root:root "$APP" && chmod -R a+rX "$APP"

echo "==> 6/7 Services"
cp "$APP/deploy/painted-shacks.service" "$APP/deploy/painted-shacks-backup.service" "$APP/deploy/painted-shacks-backup.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now painted-shacks-backup.timer >/dev/null
systemctl enable painted-shacks >/dev/null
systemctl restart painted-shacks
for i in $(seq 1 15); do curl -fsS http://127.0.0.1:3417/api/health >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://127.0.0.1:3417/api/health >/dev/null || { echo "The app did not start. Log:"; journalctl -u painted-shacks -n 30 --no-pager; exit 1; }

echo "==> 7/7 HTTPS"
mkdir -p /etc/caddy/sites
# If Caddy was here before us, keep every site it already serves and only add ours.
if ! grep -q 'import sites/\*' /etc/caddy/Caddyfile 2>/dev/null; then
  [[ -s /etc/caddy/Caddyfile ]] && cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.before-painted-shacks"
  if [[ "${FRESH_CADDY:-}" == 1 ]]; then echo 'import sites/*' > /etc/caddy/Caddyfile; else printf '\nimport sites/*\n' >> /etc/caddy/Caddyfile; fi
fi
[[ -f /etc/caddy/sites/painted-shacks ]] && cp /etc/caddy/sites/painted-shacks /root/painted-shacks-caddy.previous
SITE_NAMES="$DOMAIN"; for n in $OLD_NAMES; do SITE_NAMES="$SITE_NAMES, $n"; done
cat > /etc/caddy/sites/painted-shacks <<EOF
$SITE_NAMES {
  encode gzip
  handle /api/* {
    reverse_proxy 127.0.0.1:3417
  }
  redir /inspect /inspect/
  handle_path /inspect/* {
    root * $APP/inspector
    file_server
  }
  redir /learn /learn/
  handle_path /learn/* {
    root * $APP/learn
    file_server
  }
  # Public dashboard: anyone can open it. It only reads /api/public/dashboard (totals, no private details).
  redir /dashboard /dashboard/
  redir /dashboard/accountability /dashboard/accountability/
  redir /dashboard/partners /dashboard/partners/
  redir /dashboard/agreement /dashboard/agreement/
  handle_path /dashboard/* {
    root * $APP/dashboard
    file_server
  }
  # Each paid partner's private page, e.g. /painted-shacks-paid-partner-aqua (password needed; see server/partner.js).
  @plink path_regexp ^/(?i)painted-shacks-paid-partner-[a-z0-9-]{2,40}/?$
  handle @plink {
    root * $APP/dashboard/partners
    rewrite * /index.html
    file_server
  }
  handle {
    root * $APP/admin
    file_server
  }
  header {
    Strict-Transport-Security "max-age=31536000"
    X-Content-Type-Options nosniff
    Referrer-Policy no-referrer
    -Server
  }
  # Only the inspector app may use the camera and microphone (it records the inspection video inside the app).
  @camera path /inspect /inspect/*
  header @camera Permissions-Policy "camera=(self), microphone=(self), geolocation=()"
  @nocamera not path /inspect /inspect/*
  header @nocamera Permissions-Policy "camera=(), microphone=(), geolocation=()"
  # The apps can never be shown inside another website. The public dashboard can, on bitcoinekasi.com only.
  @apps {
    not path /dashboard /dashboard/*
    not path_regexp ^/(?i)painted-shacks-paid-partner-
  }
  header @apps {
    X-Frame-Options DENY
    Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"
  }
  @dash {
    path /dashboard /dashboard/*
    not path /dashboard/partners /dashboard/partners/*
  }
  header @dash {
    # Browsers check for a newer copy on every visit, so updates show without a hard refresh.
    Cache-Control "no-cache"
    Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://server.arcgisonline.com; connect-src 'self'; frame-ancestors 'self' https://bitcoinekasi.com https://*.bitcoinekasi.com https://*.wordpress.com; form-action 'self'; base-uri 'none'"
  }
  # Partner pages are never shown inside another website.
  @partners path /dashboard/partners /dashboard/partners/*
  header @partners {
    Cache-Control "no-cache"
    X-Frame-Options DENY
    Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"
  }
  @plinkh path_regexp ^/(?i)painted-shacks-paid-partner-
  header @plinkh {
    Cache-Control "no-cache"
    X-Frame-Options DENY
    Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"
  }
}
EOF
if ! caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/tmp/painted-shacks-caddy.log 2>&1; then
  tail -5 /tmp/painted-shacks-caddy.log
  # Take our part out again, so the sites that were here keep working after a restart.
  if [[ -f /root/painted-shacks-caddy.previous ]]; then cp /root/painted-shacks-caddy.previous /etc/caddy/sites/painted-shacks; else mv /etc/caddy/sites/painted-shacks /root/painted-shacks-caddy.failed; fi
  echo "The web server settings did not pass the check, so they were not used. Send this output to Claude."; exit 1
fi
systemctl enable --now caddy >/dev/null; systemctl reload caddy || systemctl restart caddy

echo
echo "All done. Admin app:     https://$DOMAIN"
echo "          Inspector app: https://$DOMAIN/inspect"
echo "          Owner app:     https://$DOMAIN/learn"
echo "          Public dashboard: https://$DOMAIN/dashboard"
echo "          Paid partners:    https://$DOMAIN/painted-shacks-paid-partner-<name> (make each link on the sponsor's page)"
for n in $OLD_NAMES; do echo "          Old address still working: https://$n"; done
if [[ ! -s /etc/painted-shacks/blink.env ]]; then
  echo
  echo "Payments: no Blink wallet key yet. When you're ready to pay owners, run:"
  echo "  bash $APP/deploy/set-blink-key.sh"
fi
if [[ -z "$(cd "$APP/server" && sudo -u painted-shacks DB_PATH=/var/lib/painted-shacks/painted-shacks.db $NODE --disable-warning=ExperimentalWarning admin-user.js list)" ]]; then
  echo
  echo "No admin account yet. Create yours with:"
  echo "  cd $APP/server && sudo -u painted-shacks DB_PATH=/var/lib/painted-shacks/painted-shacks.db $NODE --disable-warning=ExperimentalWarning admin-user.js add you@example.com \"Your Name\""
fi
