# The backend's container: Node.js and the tool that reads the SateNet voucher PDF. The code itself is mounted, read only.
FROM node:22-slim AS node
FROM ubuntu:24.04
RUN apt-get update -q && apt-get install -y -q --no-install-recommends ca-certificates poppler-utils && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
# The Blink key is read from its file, not passed as a container setting, so it never shows in "docker inspect".
CMD ["sh", "-c", "set -a; [ -f /etc/painted-shacks/blink.env ] && . /etc/painted-shacks/blink.env; set +a; exec node --disable-warning=ExperimentalWarning server.js"]
