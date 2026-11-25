#!/bin/sh
# Run as root on a host running both CLD/OS services. Uses two disposable Linux users.
set -eu
work=$(mktemp -d /var/tmp/cld-smoke.XXXXXXXX)
tag=$(openssl rand -hex 4)
first="cldtesta$tag"
second="cldtestb$tag"
created_first=
created_second=
cleanup() {
    failed=0
    for user in "$first" "$second"; do
        if [ "$user" = "$first" ] && [ -z "$created_first" ]; then continue; fi
        if [ "$user" = "$second" ] && [ -z "$created_second" ]; then continue; fi
        for attempt in 1 2 3 4 5 6 7 8 9 10; do
            if userdel "$user" 2>/dev/null; then break; fi
            sleep 1
        done
        if getent passwd "$user" >/dev/null; then
            echo "Temporary account still running: $user" >&2
            failed=1
        fi
    done
    case "$work" in /var/tmp/cld-smoke.*) rm -r -- "$work" ;; esac
    if [ "$failed" = 1 ]; then exit 1; fi
}
trap cleanup EXIT
chmod 0755 "$work"
useradd -M -d "$work/a" -s /bin/bash -G cld-os-login "$first"
created_first=1
useradd -M -d "$work/b" -s /bin/bash -G cld-os-login "$second"
created_second=1
install -d -m 0700 -o "$first" "$work/a"
install -d -m 0700 -o "$second" "$work/b"
CLD_SMOKE_PASSWORD=$(openssl rand -hex 24)
printf '%s:%s\n' "$first" "$CLD_SMOKE_PASSWORD" "$second" "$CLD_SMOKE_PASSWORD" | chpasswd
export CLD_SMOKE_PASSWORD
CLD_SMOKE_A=$first CLD_SMOKE_B=$second /usr/bin/python3 "$(dirname "$0")/${1:-smoke.py}"
