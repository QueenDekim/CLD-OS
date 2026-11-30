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
        --env "CLD_ALLOW_ROOT_LOGIN=$1" \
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
    docker exec "$name" sh -ec 'printf "root:%s\n" "$(cat /run/secrets/cld-os-password)" | chpasswd'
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
        await post('login', {'username': 'root', 'password': 'incorrect'}, expected=401)
        root = await post('login', {**identity, 'username': 'root'}, expected=200 if persisted else 401)
        if root:
            assert root['username'] == 'root' and root['home'] == '/root' and root['admin']
            await post('logout', {})
        user = await post('login', identity)
        assert not user['admin']
        path = user['home'] + '/container-smoke'
        try:
            if persisted:
                data = await rpc('files', action='read', path=path)
                assert data == 'Q0xEL09T'
            else:
                await rpc('profile', action='save', displayName=user['displayName'])
                for _ in range(150):
                    rows = await rpc('system', action='users')
                    peer = next(row for row in rows if row['username'] == 'profile-peer')
                    avatar = await rpc('system', action='avatar', uid=peer['uid'], username=peer['username'])
                    if peer['displayName'] == 'Private profile' and avatar:
                        assert avatar.startswith('data:image/png;base64,')
                        break
                    await asyncio.sleep(0.25)
                else:
                    raise AssertionError('Private profile was not visible to a non-administrator')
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

start 0
docker exec -i "$name" sh -ec '
    useradd --create-home --shell /bin/bash profile-peer
    chmod 0700 /home/profile-peer
    runuser -u profile-peer -- /usr/bin/python3 -
' <<'PY'
from pathlib import Path

from PIL import Image

home = Path('/home/profile-peer')
profile = home / '.local/share/cld-os/profile.json'
profile.parent.mkdir(parents=True)
profile.write_text('{"displayName": "Private profile"}')
Image.new('RGB', (16, 16), 'navy').save(home / '.face', 'PNG')
PY
docker exec "$name" setpriv --reuid=desktop --regid=desktop --init-groups \
    sh -c 'test ! -r /run/secrets/cld-os-password'
docker exec "$name" setpriv --reuid=desktop --regid=desktop --init-groups \
    sh -c 'test ! -r /home/profile-peer/.face && test ! -r /var/lib/cld-os-profiles/directory.json'
probe initial
certificate=$(docker exec "$name" sha256sum /etc/cld-os/tls/cert.pem)
docker stop "$name" >/dev/null
docker rm "$name" >/dev/null
start 1
test "$certificate" = "$(docker exec "$name" sha256sum /etc/cld-os/tls/cert.pem)"
probe persisted
echo 'CLD/OS container passed HTTPS, PAM, root opt-in, private profile visibility, headless X11 streaming, and volume persistence checks.'
