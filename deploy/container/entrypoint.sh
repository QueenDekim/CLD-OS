#!/bin/sh
set -eu

install -d -m 0755 /run/cld-os
install -d -m 0750 -o cld-os -g cld-os /var/lib/cld-os/apps
install -d -m 1777 -o root -g root /tmp/.X11-unix
exec /usr/bin/python3 -E /usr/local/lib/cld-os/container-runtime.py
