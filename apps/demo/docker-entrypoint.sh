#!/bin/sh
# Starts as root only to make the data directory writable (a mounted volume arrives owned by root), then runs the service
# as the unprivileged "node" user. If the platform already runs the container as another user, it just runs the service.
set -eu

DATA="${AA_DATA_DIR:-/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA"
  chown -R node:node "$DATA"
  chmod 0700 "$DATA"
  exec gosu node "$@"
fi

exec "$@"
