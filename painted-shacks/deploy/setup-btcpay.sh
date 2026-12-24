#!/usr/bin/env bash
# Installs or updates the Painted Shacks apps on a server that already runs BTCPay Server in Docker.
#
# Usage (as root):   BRANCH=painted-shacks-dashboard bash setup-btcpay.sh shacks.bitcoinekasi.com
# More than one address: name them all, e.g.  bash setup-btcpay.sh 89-125-10-59.sslip.io shacks.bitcoinekasi.com
#   All serve the same apps and data, each with its own certificate. Always name every address, or the missing one stops.
# Run it again any time to update. The data is never touched by an update.
#
# BTCPay's own web proxy (container "nginx") holds ports 80 and 443. It sends visitors to any container that names a
# web address in VIRTUAL_HOST and VIRTUAL_HOST_NAME, and gets the HTTPS certificate for LETSENCRYPT_HOST.
# So nothing of BTCPay is edited and its updates don't undo this. What this script adds:
#   painted-shacks-web   small web server, on BTCPay's network so the proxy can reach it, and on ours
#   painted-shacks-app   the apps' backend, ONLY on our own network: it can't reach BTCPay's database or Bitcoin node
#   /opt/painted-shacks (code), /etc/painted-shacks (Blink key), /var/lib/painted-shacks (data),
#   /var/backups/painted-shacks and a nightly backup timer
# It installs no packages, opens no ports, changes no firewall rule and restarts nothing that was already here.
# If BTCPay's helper "nginx-gen" is stopped, it is started, because the proxy learns new addresses from it.
# After each step BTCPay's own address must answer as before; if not, that step is taken back.
# To take it out again:  bash /opt/painted-shacks/deploy/remove-btcpay.sh
set -euo pipefail
DOMAIN="${1:-}"; NAMES="$*"; HOSTS="${NAMES// /,}"; BRANCH="${BRANCH:-main}"
REPO_ZIP="https://codeload.github.com/LuthandoSABTC/bitcoinekasi/tar.gz/refs/heads/$BRANCH"
APP=/opt/painted-shacks; DATA=/var/lib/painted-shacks; BACKUPS=/var/backups/painted-shacks; CONF=/etc/painted-shacks
PROXY_NET="${PROXY_NET:-generated_default}"; OWN_NET=painted-shacks; RUN_AS=3417:3417
stop() { echo "$1"; echo "Nothing was changed. Send this output to Claude."; exit 1; }

if [[ ! "$NAMES" =~ ^[a-z0-9.-]+(\ [a-z0-9.-]+)*$ ]]; then echo "Usage: bash setup-btcpay.sh your-domain [another-domain]"; exit 1; fi
if [[ $EUID -ne 0 ]]; then echo "Please run as root (type: sudo -i, then run this again)."; exit 1; fi

echo "==> 1/5 Checks"
command -v docker >/dev/null || stop "Docker is not on this server."
docker inspect nginx-gen >/dev/null 2>&1 || stop "BTCPay's \"nginx-gen\" container does not exist, and our web address needs it."
for c in nginx letsencrypt-nginx-proxy-companion; do
  [[ "$(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null)" == true ]] || stop "BTCPay's \"$c\" container is not running, and our web address needs it."
done
docker network inspect "$PROXY_NET" >/dev/null 2>&1 || stop "BTCPay's Docker network \"$PROXY_NET\" was not found."
[[ "$(docker inspect -f "{{if index .NetworkSettings.Networks \"$PROXY_NET\"}}yes{{end}}" nginx)" == yes ]] || stop "BTCPay's proxy is not on the network \"$PROXY_NET\"."
if [[ ! -d $APP ]]; then
  for n in $NAMES; do
    if docker exec nginx sh -c 'cat /etc/nginx/conf.d/*.conf' | grep -qE "server_name[^;]*[[:space:]]$n[[:space:];]"; then stop "$n is already used by another container."; fi
  done
fi
free_mb="$(df -Pm /var/lib | awk 'NR==2 {print $4}')"
(( free_mb > 12000 )) || stop "Only $free_mb MB of disk is free. The apps need room for 9 GB at most, and the Bitcoin node must keep some."
if [[ "${SKIP_DNS_CHECK:-}" != 1 ]]; then
  mine=" $( { hostname -I; curl -4 -fsS --max-time 10 https://api.ipify.org || true; } 2>/dev/null | tr '\n' ' ') "
  for n in $NAMES; do
    points_to="$( (getent ahostsv4 "$n" || true) | awk '{print $1}' | sort -u)"
    [[ "$mine" == *" ${points_to:-none} "* ]] || stop "$n does not point to this server yet (it points to: ${points_to:-nothing}). Wait until the DNS record has spread, then run this again."
  done
fi

# What BTCPay's own addresses answer now (asked on this server itself). They must answer the same after every step.
OURS="$(tr ' ' '\n' <<<"$NAMES"; docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' painted-shacks-web 2>/dev/null | sed -n 's/^VIRTUAL_HOST=//p' | tr ',' '\n' || true)"
conf_hosts() { docker exec nginx sh -c 'cat /etc/nginx/conf.d/*.conf' | sed -nE 's/^[[:space:]]*server_name[[:space:]]+([a-z0-9.-]+\.[a-z]+)[[:space:]]*;.*/\1/p' | sort -u | grep -vxF "$OURS" || true; }
answers() { for h in $BTCPAY_SITES; do echo "$h $(curl -s -o /dev/null --max-time 15 --resolve "$h:443:127.0.0.1" -w '%{http_code} %{ssl_verify_result}' "https://$h/" || true)"; done; }
BTCPAY_SITES="$(conf_hosts)"; before="$(answers)"
[[ -n "$BTCPAY_SITES" ]] || stop "No BTCPay web address was found in its proxy."
if grep -qE ' (000|5[0-9][0-9]) ' <<<"$before"; then echo "$before"; stop "BTCPay itself does not answer properly right now."; fi
echo "    BTCPay answers: $(paste -sd, <<<"$before")"
same() { for _ in 1 2 3 4 5 6; do [[ "$(answers)" == "$before" ]] && return 0; sleep 5; done; return 1; }

if [[ "$(docker inspect -f '{{.State.Running}}' nginx-gen)" != true ]]; then
  echo "    BTCPay's helper nginx-gen is stopped. Starting it (its proxy needs it to learn new addresses)."
  saved="/root/btcpay-proxy-before-painted-shacks.conf"
  docker exec nginx cat /etc/nginx/conf.d/default.conf > "$saved"
  docker start nginx-gen >/dev/null || stop "nginx-gen would not start."
  sleep "${GEN_WAIT:-12}"
  if [[ "$(docker inspect -f '{{.State.Running}}' nginx-gen)" != true ]] || ! docker exec nginx nginx -t >/dev/null 2>&1 || ! same; then
    docker logs --tail 8 nginx-gen 2>&1 | cut -c1-200
    docker stop nginx-gen >/dev/null || true
    docker cp "$saved" nginx:/etc/nginx/conf.d/default.conf >/dev/null
    docker exec nginx nginx -s reload >/dev/null 2>&1 || true
    echo "Starting nginx-gen did not go well, so it was stopped and BTCPay's proxy settings were put back."; answers
    echo "Our apps were not installed. Send this output to Claude."; exit 1
  fi
  echo "    nginx-gen runs, and BTCPay answers as before."
fi

echo "==> 2/5 App files"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
curl -fsSL "$REPO_ZIP" | tar -xz -C "$tmp" --strip-components=1 --no-same-owner
[[ -f "$tmp/painted-shacks/server/server.js" ]] || stop "The download was not complete."
docker build -q -t painted-shacks-app:new "$tmp/painted-shacks/deploy/container" >/dev/null
docker pull -q caddy:2-alpine >/dev/null
rm -rf "$APP.new" "$APP.old"; cp -r "$tmp/painted-shacks" "$APP.new"
chown -R root:root "$APP.new"; chmod -R a+rX "$APP.new"
[[ -d "$APP" ]] && mv "$APP" "$APP.old"
mv "$APP.new" "$APP"
docker tag painted-shacks-app:new painted-shacks-app:current; docker rmi painted-shacks-app:new >/dev/null
install -d -o ${RUN_AS%:*} -g ${RUN_AS#*:} -m 700 "$DATA" "$BACKUPS"
chown -R $RUN_AS "$DATA" "$BACKUPS"   # also when a backup was copied back by hand
install -d -o root -g ${RUN_AS#*:} -m 750 "$CONF"   # holds the Blink key

echo "==> 3/5 Containers"
docker network inspect $OWN_NET >/dev/null 2>&1 || docker network create $OWN_NET >/dev/null
docker rm -f painted-shacks-web painted-shacks-app >/dev/null 2>&1 || true
limits=(--restart unless-stopped --security-opt no-new-privileges --cap-drop ALL --read-only --tmpfs /tmp --pids-limit 200
  --cpu-shares 256 --log-driver local --log-opt max-size=5m --log-opt max-file=2)
docker run -d --name painted-shacks-app "${limits[@]}" --network $OWN_NET --user $RUN_AS --memory 400m --cpus 1 \
  -e HOST=0.0.0.0 -e PORT=3417 -e NODE_ENV=production -e TRUST_PROXY=1 -e MAX_MEDIA_MB=4000 -e MIN_FREE_MB=8000 \
  -v "$APP:$APP:ro" -v "$CONF:$CONF:ro" -v "$DATA:$DATA" -v "$BACKUPS:$BACKUPS" \
  -w "$APP/server" painted-shacks-app:current >/dev/null
for i in $(seq 1 20); do docker exec painted-shacks-app node -e 'fetch("http://127.0.0.1:3417/api/health").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' 2>/dev/null && ok=1 && break; sleep 1; done
[[ "${ok:-}" == 1 ]] || { echo "The app did not start. Log:"; docker logs --tail 30 painted-shacks-app; docker rm -f painted-shacks-app >/dev/null; echo "Its container was removed again. Send this output to Claude."; exit 1; }
# Port 8080 inside the container; nothing is opened on the server itself.
docker create --name painted-shacks-web "${limits[@]}" --network $OWN_NET --user $RUN_AS --memory 200m --cpus 1 \
  --tmpfs /data --tmpfs /config -e PS_UPSTREAM=painted-shacks-app:3417 \
  -e VIRTUAL_HOST="$HOSTS" -e VIRTUAL_HOST_NAME=painted-shacks -e VIRTUAL_PORT=8080 -e LETSENCRYPT_HOST="$HOSTS" -e LETSENCRYPT_SINGLE_DOMAIN_CERTS=true \
  -v "$APP:$APP:ro" caddy:2-alpine caddy run --config "$APP/deploy/container/Caddyfile" --adapter caddyfile >/dev/null
docker network connect "$PROXY_NET" painted-shacks-web
docker start painted-shacks-web >/dev/null
sleep "${GEN_WAIT:-12}"   # BTCPay's proxy picks the address up within a few seconds
if ! same; then
  docker rm -f painted-shacks-web >/dev/null
  echo "BTCPay's address stopped answering as before, so our web address was taken away again. BTCPay now answers:"; sleep 12; answers
  echo "Send this output to Claude."; exit 1
fi
echo "    BTCPay answers as before."

echo "==> 4/5 Nightly backup"
cat > /etc/systemd/system/painted-shacks-backup.service <<EOF
[Unit]
Description=Painted Shacks nightly database backup
[Service]
Type=oneshot
ExecStart=$(command -v docker) exec painted-shacks-app node --disable-warning=ExperimentalWarning $APP/server/backup.js
EOF
cp "$APP/deploy/painted-shacks-backup.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now painted-shacks-backup.timer >/dev/null 2>&1

echo "==> 5/5 HTTPS (can take a few minutes the first time)"
for i in $(seq 1 "${HTTPS_TRIES:-48}"); do
  curl -fsS -o /dev/null --max-time 5 "https://$DOMAIN/api/health" 2>/dev/null && live=1 && break; sleep 5
done
echo
if [[ "${live:-}" == 1 ]]; then echo "All done. The apps are live:"; else echo "The apps run, but https://$DOMAIN doesn't answer yet. Send this output to Claude. BTCPay still answers as before."; docker logs --tail 15 letsencrypt-nginx-proxy-companion 2>&1 | cut -c1-200; fi
for n in $NAMES; do [[ $n == "$DOMAIN" ]] || echo "  (the same apps also answer at https://$n)"; done
echo "  Admin       https://$DOMAIN"
echo "  Inspector   https://$DOMAIN/inspect"
echo "  Owners      https://$DOMAIN/learn"
echo "  Dashboard   https://$DOMAIN/dashboard"
ps_node="docker exec -it painted-shacks-app node --disable-warning=ExperimentalWarning"
if [[ -z "$(${ps_node/-it /} admin-user.js list)" ]]; then
  echo; echo "No admin account yet. Create yours with:"; echo "  $ps_node admin-user.js add you@example.com \"Your Name\""
fi
[[ -s $CONF/blink.env ]] || { echo; echo "Payments: no Blink wallet key yet. When you're ready to pay owners, run:"; echo "  bash $APP/deploy/set-blink-key.sh"; }
