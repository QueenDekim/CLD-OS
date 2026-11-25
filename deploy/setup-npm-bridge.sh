#!/bin/sh
# Configure host-specific systemd overrides for a Docker NPM deployment.
set -eu
container=$1
network=$2
hostname=$3
case "$hostname" in ''|*[!a-z0-9.-]*) echo 'Expected a DNS name' >&2; exit 1 ;; esac
gateway=$(docker network inspect --format '{{range .IPAM.Config}}{{if .Gateway}}{{println .Gateway}}{{end}}{{end}}' "$network" | awk '/^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ {print; exit}')
test -n "$gateway"
docker inspect --format '{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}' "$container" | grep -Fxq "$network"
install -d /etc/systemd/system/cld-os.service.d /etc/systemd/system/cld-os-npm-bridge.socket.d
printf '[Service]\nEnvironment=CLD_ADDITIONAL_ORIGINS=https://%s\n' "$hostname" > /etc/systemd/system/cld-os.service.d/npm-origin.conf
printf '[Socket]\nListenStream=%s:18443\n' "$gateway" > /etc/systemd/system/cld-os-npm-bridge.socket.d/listen.conf
systemctl daemon-reload
systemctl restart cld-os.service
systemctl enable --now cld-os-npm-bridge.socket
docker exec "$container" curl --retry 5 --retry-connrefused -kfsS "https://$gateway:18443/health"
