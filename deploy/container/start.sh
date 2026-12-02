#!/bin/sh
set -eu

directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

if [ "${1:-}" = --help ]; then
    printf '%s\n' 'Usage: sh deploy/container/start.sh [-f OVERRIDE.yaml ...]' \
        'Use compose.wayland.yaml for Wayland and compose.npm.yaml for Nginx Proxy Manager.'
    exit 0
fi

exec docker compose -f "$directory/compose.yaml" "$@" up -d --wait
