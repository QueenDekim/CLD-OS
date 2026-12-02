#!/bin/sh
set -eu

directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

if [ "${1:-}" = --help ]; then
    printf '%s\n' 'Usage: sh deploy/container/start.sh [-f OVERRIDE.yaml ...]' \
        'Use compose.wayland.yaml for Wayland and compose.npm.yaml for Nginx Proxy Manager.'
    exit 0
fi

CLD_SECCOMP_PROFILE=${CLD_SECCOMP_PROFILE:-"$directory/.seccomp.json"}
case "$CLD_SECCOMP_PROFILE" in
    /*) ;;
    *) CLD_SECCOMP_PROFILE="$PWD/$CLD_SECCOMP_PROFILE" ;;
esac
export CLD_SECCOMP_PROFILE
python3 "$directory/prepare-seccomp.py" "$CLD_SECCOMP_PROFILE"
exec docker compose -f "$directory/compose.yaml" "$@" up -d --wait
