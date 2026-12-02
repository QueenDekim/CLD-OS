#!/bin/sh
set -eu

directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

if [ "${1:-}" = --help ]; then
    printf '%s\n' 'Usage: sh deploy/container/start.sh [-f OVERRIDE.yaml ...]' \
        'Use compose.wayland.yaml for Wayland and compose.npm.yaml for Nginx Proxy Manager.'
    exit 0
fi

case "${PUBLIC:-false}" in
    true|1) CLD_PUBLISH_IP=${PUBLIC_IP:-0.0.0.0} ;;
    false|0) CLD_PUBLISH_IP=127.0.0.1 ;;
    *) echo 'PUBLIC must be true or false' >&2; exit 2 ;;
esac
case "$CLD_PUBLISH_IP" in *:*) CLD_PUBLISH_IP="[$CLD_PUBLISH_IP]";; esac
export CLD_PUBLISH_IP
exec docker compose -f "$directory/compose.yaml" "$@" up -d --wait
