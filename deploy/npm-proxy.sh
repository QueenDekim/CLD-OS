#!/bin/sh
set -eu
host=${CLD_BIND:-127.0.0.1}
case "$host" in
    0.0.0.0) host=127.0.0.1 ;;
    ::) host='[::1]' ;;
    *:*) host="[$host]" ;;
esac
exec /usr/lib/systemd/systemd-socket-proxyd "${host}:${CLD_PORT:-18443}"
