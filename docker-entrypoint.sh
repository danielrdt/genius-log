#!/bin/sh
# Bind-mounted ./data is usually owned by the host user/root, which the unprivileged
# "node" user cannot write to (packets would silently not be stored). Fix the ownership
# as root, then drop privileges.
set -e
if [ "$(id -u)" = "0" ]; then
  chown -R node:node "${DATA_DIR:-/data}" 2>/dev/null || echo "warn: could not chown ${DATA_DIR:-/data}" >&2
  exec su-exec node "$@"
fi
exec "$@"
