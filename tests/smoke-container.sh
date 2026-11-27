#!/bin/sh
set -eu

image=${1:?Pass the CLD/OS image tag}
scratch=$(mktemp -d)
name="cld-smoke-$(basename "$scratch" | tr -cd 'a-zA-Z0-9' | tr 'A-Z' 'a-z')"
home="$name-home"
tls="$name-tls"

cleanup() {
    status=$?
    if [ "$status" -ne 0 ]; then docker logs "$name" >&2 || true; fi
    docker rm -f "$name" >/dev/null 2>&1 || true
    docker volume rm "$home" "$tls" >/dev/null 2>&1 || true
    rm -r -- "$scratch"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
umask 077
openssl rand -hex 24 > "$scratch/password"

start() {
    docker run -d --name "$name" \
        --mount "type=volume,source=$home,target=/home" \
        --mount "type=volume,source=$tls,target=/etc/cld-os/tls" \
        --mount "type=bind,source=$scratch/password,target=/run/secrets/cld-os-password,readonly" \
        "$image" >/dev/null
    attempts=0
    until docker exec "$name" /usr/bin/python3 -E /usr/local/lib/cld-os/healthcheck.py; do
        attempts=$((attempts + 1))
        if [ "$attempts" -ge 30 ]; then
            echo 'Container did not become healthy' >&2
            return 1
        fi
        sleep 1
    done
}

probe() {
    docker exec -i "$name" /usr/bin/python3 - "$1" <<'PY'
import asyncio
from pathlib import Path
import ssl
import sys

from aiohttp import ClientSession, ClientTimeout


async def probe(persisted):
    origin = 'https://localhost:18443'
    context = ssl.create_default_context(cafile='/etc/cld-os/tls/cert.pem')
    password = Path('/run/secrets/cld-os-password').read_text().strip()
    identity = {'username': 'desktop', 'password': password}
    async with ClientSession(headers={'Origin': origin}, timeout=ClientTimeout(total=8)) as client:
        async def post(path, body, expected=200):
            async with client.post(origin + '/api/' + path, json=body, ssl=context) as response:
                assert response.status == expected, (path, response.status, await response.text())
                return await response.json() if expected == 200 else None

        async def rpc(operation, **body):
            return await post('rpc', {'operation': operation, **body})

        await post('login', {**identity, 'password': 'incorrect'}, expected=401)
        user = await post('login', identity)
        path = user['home'] + '/container-smoke'
        try:
            if persisted:
                data = await rpc('files', action='read', path=path)
                assert data == 'Q0xEL09T'
            else:
                await rpc('files', action='write', path=path, content='Q0xEL09T')
                apps = await rpc('apps')
                assert {'cld-xclock.desktop', 'cld-xeyes.desktop', 'cld-xedit.desktop'} <= {app['id'] for app in apps}
                await rpc('run', command='/usr/bin/xterm -T "CLD Container Smoke" -e /usr/bin/sleep 60')
                for _ in range(60):
                    windows = await rpc('windows')
                    if window := next((item for item in windows if item['title'] == 'CLD Container Smoke'), None):
                        break
                    await asyncio.sleep(0.2)
                else:
                    raise AssertionError(('xterm window did not appear', [window['title'] for window in windows]))
                async with asyncio.timeout(8):
                    async with client.ws_connect(origin + f"/api/stream/frame/{window['id']}", ssl=context) as stream:
                        await stream.send_json({'action': 'priority', 'active': True})
                        assert await stream.receive_bytes()
        finally:
            await post('logout', {})


asyncio.run(probe(sys.argv[1] == 'persisted'))
PY
}

start
docker exec "$name" setpriv --reuid=desktop --regid=desktop --init-groups \
    sh -c 'test ! -r /run/secrets/cld-os-password'
probe initial
certificate=$(docker exec "$name" sha256sum /etc/cld-os/tls/cert.pem)
docker stop "$name" >/dev/null
docker rm "$name" >/dev/null
start
test "$certificate" = "$(docker exec "$name" sha256sum /etc/cld-os/tls/cert.pem)"
probe persisted
echo 'CLD/OS container passed HTTPS, PAM, headless X11 streaming, and volume persistence checks.'
