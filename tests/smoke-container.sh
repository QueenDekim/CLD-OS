#!/bin/sh
set -eu

image=${1:?Pass the CLD/OS image tag}
scratch=$(mktemp -d)
name="cld-smoke-$(basename "$scratch" | tr -cd 'a-zA-Z0-9' | tr 'A-Z' 'a-z')"
home="$name-home"
tls="$name-tls"
config="$name-config"
account=cldtester

cleanup() {
    status=$?
    if [ "$status" -ne 0 ]; then docker logs "$name" >&2 || true; fi
    docker rm -f "$name" >/dev/null 2>&1 || true
    docker volume rm "$home" "$tls" "$config" >/dev/null 2>&1 || true
    rm -r -- "$scratch"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
umask 077
openssl rand -hex 24 > "$scratch/password"

start() {
    root_login=$1
    admin=$2
    source=$3
    set -- --env "CLD_ROOT_ACCESS=$root_login" --env "CLD_USER=$account"
    if [ "$admin" != default ]; then
        set -- "$@" --env "CLD_USER_SUDO=$admin"
    fi
    if [ "$source" = env ]; then
        set -- "$@" --env CLD_PASSWORD --env CLD_ADMIN_PASSWORD --env PUBLIC=true --env PUBLIC_IP=0.0.0.0
    else
        set -- "$@" --env CLD_ADMIN_USER=cldoperator --mount "type=bind,source=$scratch/password,target=/run/secrets/cld-os-password,readonly"
    fi
    CLD_PASSWORD=$(cat "$scratch/password") CLD_ADMIN_PASSWORD=$(cat "$scratch/password") docker run -d --name "$name" \
        --mount "type=volume,source=$home,target=/home" \
        --mount "type=volume,source=$tls,target=/etc/cld-os/tls" \
        --mount "type=volume,source=$config,target=/var/lib/cld-os-config" \
        "$@" "$image" >/dev/null
    attempts=0
    until docker exec "$name" /usr/bin/python3 -E /usr/local/lib/cld-os/healthcheck.py; do
        attempts=$((attempts + 1))
        if [ "$attempts" -ge 30 ]; then
            echo 'Container did not become healthy' >&2
            return 1
        fi
        sleep 1
    done
    docker exec "$name" sh -ec 'wine --version; command -v Xvfb; dpkg-query -W wine32:i386' >/dev/null
}

probe() {
    docker exec -i "$name" /usr/bin/python3 - "$1" <<'PY'
import asyncio
import base64
import io
import os
from pathlib import Path
import ssl
import subprocess
import sys

from aiohttp import ClientSession, ClientTimeout
from PIL import Image


WAYLAND_FIXTURE = """
import gi
import os
from pathlib import Path
gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
from gi.repository import Gdk, GdkPixbuf, Gtk
assert Gdk.Display.get_default().__gtype__.name == 'GdkWaylandDisplay'
Path.home().joinpath('wayland-x-display').write_text(os.environ['DISPLAY'])
window = Gtk.Window(title='CLD Wayland Smoke')
window.set_default_size(360, 240)
cursor_area = Gtk.EventBox()
cursor_area.set_size_request(-1, 80)
cursor_area.add_events(Gdk.EventMask.ENTER_NOTIFY_MASK)
def set_cursor(widget, event):
    pixels = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, True, 8, 24, 24)
    pixels.fill(0xff00ffff)
    surface = widget.get_window()
    surface.set_cursor(Gdk.Cursor.new_from_pixbuf(surface.get_display(), pixels, 0, 0))
    widget.override_background_color(Gtk.StateFlags.NORMAL, Gdk.RGBA(0, .35, .85, 1))
cursor_area.connect('enter-notify-event', set_cursor)
entry = Gtk.Entry()
entry.connect('changed', lambda entry: Path.home().joinpath('wayland-text').write_text(entry.get_text()))
entry.connect('button-press-event', lambda *_: Path.home().joinpath('wayland-clicked').touch() and False)
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
box.pack_start(cursor_area, False, False, 0)
box.pack_start(entry, True, True, 0)
window.add(box)
window.show_all()
entry.grab_focus()
window.connect('destroy', Gtk.main_quit)
Gtk.main()
"""

COMPATIBILITY_FIXTURE = """
import os
import time
if os.environ.get('WAYLAND_DISPLAY'):
    time.sleep(60)
    raise SystemExit
assert os.environ['XDG_SESSION_TYPE'] == 'x11'
import gi
gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
from gi.repository import Gdk, Gtk
assert Gdk.Display.get_default().__gtype__.name == 'GdkX11Display'
window = Gtk.Window(title='CLD XWayland Retry')
window.connect('destroy', Gtk.main_quit)
window.show_all()
Gtk.main()
"""


async def probe(persisted):
    origin = 'https://localhost:18443'
    context = ssl.create_default_context(cafile='/etc/cld-os/tls/cert.pem')
    password = os.environ.get('CLD_PASSWORD') or Path('/run/secrets/cld-os-password').read_text().strip()
    identity = {'username': os.environ['CLD_USER'], 'password': password}
    async with ClientSession(headers={'Origin': origin}, timeout=ClientTimeout(total=20)) as client:
        async def post(path, body, expected=200):
            async with client.post(origin + '/api/' + path, json=body, ssl=context) as response:
                assert response.status == expected, (path, response.status, await response.text())
                return await response.json() if expected == 200 else None

        async def rpc(operation, **body):
            return await post('rpc', {'operation': operation, **body})

        async def window_named(title):
            for _ in range(60):
                windows = await rpc('windows')
                if window := next((item for item in windows if item['title'] == title), None):
                    return window
                await asyncio.sleep(.2)
            raise AssertionError(('window did not appear', title, [item['title'] for item in windows]))

        await post('login', {**identity, 'password': 'incorrect'}, expected=401)
        await post('login', {'username': 'root', 'password': 'incorrect'}, expected=401)
        root = await post('login', {**identity, 'username': 'root'}, expected=200 if persisted else 401)
        if root:
            assert root['username'] == 'root' and root['home'] == '/root' and root['admin']
            await post('logout', {})
        else:
            generated_password = Path('/var/lib/cld-os-config/admin-password')
            assert generated_password.stat().st_mode & 0o777 == 0o600
            operator = await post('login', {'username': 'cldoperator', 'password': generated_password.read_text().strip()})
            assert operator['admin']
            status = await rpc('service-config', action='get')
            assert status['active']['bind'] == '127.0.0.1' and status['services']['admin socket'] == 'active'
            await post('logout', {})
        user = await post('login', identity)
        assert user['username'] == identity['username']
        assert user['admin'] is persisted
        sudo = subprocess.run(
            ['/usr/sbin/runuser', '-u', user['username'], '--', '/usr/bin/sudo', '-Sk', '-p', '', '--', '/usr/bin/id', '-u'],
            input=(password + '\n').encode(), capture_output=True, timeout=10)
        if persisted:
            assert sudo.returncode == 0 and sudo.stdout.strip() == b'0', sudo.stderr
            status = await rpc('service-config', action='get')
            assert status['active']['bind'] == '0.0.0.0' and status['services']['gateway'] == 'active'
        else:
            assert sudo.returncode != 0 and not sudo.stdout, sudo.stderr
            await post('rpc', {'operation': 'service-config', 'action': 'get'}, expected=400)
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
                window = await window_named('CLD Container Smoke')
                async with asyncio.timeout(8):
                    async with client.ws_connect(origin + f"/api/stream/frame/{window['id']}", ssl=context) as stream:
                        await stream.send_json({'action': 'priority', 'active': True})
                        assert await stream.receive_bytes()
                if Path('/usr/lib/cld-os/cld-wayland-keyboard').is_file():
                    assert window['backend'] == 'xwayland'
                    script = user['home'] + '/wayland-fixture.py'
                    await rpc('files', action='write', path=script, content=base64.b64encode(WAYLAND_FIXTURE.encode()).decode())
                    await rpc('run', command=f'/usr/bin/python3 {script}')
                    native = await window_named('CLD Wayland Smoke')
                    assert native['backend'] == 'xdg_shell' and native['id'] != window['id']
                    assert (await window_named('CLD Container Smoke'))['id'] == window['id']
                    display = Path(user['home'], 'wayland-x-display').read_text()
                    rejected = subprocess.run(
                        ['/usr/sbin/runuser', '-u', 'profile-peer', '--', '/usr/bin/env', 'XAUTHORITY=/dev/null',
                         f'DISPLAY={display}', '/usr/bin/python3', '-c', 'from Xlib.display import Display; Display()'],
                        capture_output=True, timeout=4)
                    assert rejected.returncode and b'DisplayConnectionError' in rejected.stderr, rejected.stderr
                    await rpc('window', action='resize', id=native['id'], width=400, height=260)
                    for _ in range(60):
                        native = await window_named('CLD Wayland Smoke')
                        if (native['width'], native['height']) == (400, 260):
                            break
                        await asyncio.sleep(.1)
                    else:
                        raise AssertionError(('Wayland window was not resized', native))
                    async with asyncio.timeout(8):
                        async with client.ws_connect(origin + f"/api/stream/frame/{native['id']}", ssl=context) as stream:
                            await stream.send_json({'action': 'priority', 'active': True})
                            with Image.open(io.BytesIO(await stream.receive_bytes())) as image:
                                assert image.size == (400, 260)
                            await stream.send_json({'action': 'pointer', 'x': 40, 'y': 35, 'viewWidth': 400, 'viewHeight': 260})
                            while True:
                                with Image.open(io.BytesIO(await stream.receive_bytes())) as image:
                                    red, green, blue = image.convert('RGB').getpixel((8, 8))
                                    if red < 25 and 55 < green < 120 and blue > 180:
                                        region = image.convert('RGB').crop((35, 30, 72, 65))
                                        assert not any(r > 220 and g < 50 and b > 220 for r, g, b in region.getdata()), \
                                            'The compositor cursor is visible in the streamed frame'
                                        break
                            for down in (True, False):
                                await stream.send_json({'action': 'pointer', 'x': 40, 'y': 130, 'button': 1, 'down': down,
                                                        'viewWidth': 400, 'viewHeight': 260})
                            for key, code in [('a', 'KeyA'), ('б', 'Comma')]:
                                for down in (True, False):
                                    await stream.send_json({'action': 'key', 'key': key, 'code': code, 'down': down})
                            await stream.send_json({'action': 'paste', 'text': ' paste'})
                            for _ in range(60):
                                try:
                                    data = await rpc('files', action='read', path=user['home'] + '/wayland-text')
                                except AssertionError:
                                    data = ''
                                if base64.b64decode(data).decode() == 'aб paste':
                                    break
                                await asyncio.sleep(.1)
                            else:
                                raise AssertionError(('Wayland keyboard/clipboard input failed', base64.b64decode(data)))
                            assert Path(user['home'], 'wayland-clicked').exists(), 'The Wayland client did not receive the click'
                    print('Native Wayland and XWayland windows streamed independently. Resize, keyboard and clipboard passed.')
                    retry_script = user['home'] + '/xwayland-retry.py'
                    await rpc('files', action='write', path=retry_script,
                              content=base64.b64encode(COMPATIBILITY_FIXTURE.encode()).decode())
                    apps_directory = Path(user['home'], '.local/share/applications')
                    subprocess.run(['/usr/sbin/runuser', '-u', user['username'], '--', '/usr/bin/mkdir',
                                    '-p', str(apps_directory)], check=True)
                    desktop = '[Desktop Entry]\nType=Application\nName=CLD Retry Fixture\nExec=/usr/bin/python3 ' + retry_script + '\n'
                    await rpc('files', action='write', path=str(apps_directory/'cld-retry-fixture.desktop'),
                              content=base64.b64encode(desktop.encode()).decode())
                    launch_id = 'e' * 32
                    await rpc('launch', id='cld-retry-fixture.desktop', launchId=launch_id)
                    async with asyncio.timeout(12):
                        while not any(item['id'] == launch_id and item['retryXWayland']
                                      for item in (await rpc('desktop'))['launches']):
                            await asyncio.sleep(.2)
                    await rpc('launch-retry-xwayland', id=launch_id)
                    retried = await window_named('CLD XWayland Retry')
                    assert retried['backend'] == 'xwayland'
                    assert any(item['id'] == launch_id and item.get('window') == retried['id'] and not item['retryXWayland']
                               for item in (await rpc('desktop'))['launches'])
                    print('A Wayland launch without a window retried through XWayland.')
        finally:
            await post('logout', {})


asyncio.run(probe(sys.argv[1] == 'persisted'))
PY
}

start 0 0 file
docker exec -i -w /usr/lib/cld-os "$name" python3 -B - < tests/frame-recovery.py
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
docker exec "$name" setpriv --reuid="$account" --regid="$account" --init-groups \
    sh -c 'test ! -r /run/secrets/cld-os-password'
docker exec "$name" setpriv --reuid="$account" --regid="$account" --init-groups \
    sh -c 'test ! -r /home/profile-peer/.face && test ! -r /var/lib/cld-os-profiles/directory.json'
probe initial
certificate=$(docker exec "$name" sha256sum /etc/cld-os/tls/cert.pem)
docker stop "$name" >/dev/null
docker rm "$name" >/dev/null
start 1 default env
test "$certificate" = "$(docker exec "$name" sha256sum /etc/cld-os/tls/cert.pem)"
probe persisted
docker exec "$name" cld-os config set --additional-origins https://cld-smoke.example.org
docker exec "$name" cld-os apply
active_origin() {
    docker exec "$name" python3 -c 'import json; print(json.load(open("/run/cld-os/container.json"))["additional_origins"])'
}
tries=0
until [ "$(active_origin)" = https://cld-smoke.example.org ] && \
      docker exec "$name" python3 /usr/local/lib/cld-os/healthcheck.py; do
    tries=$((tries + 1))
    [ "$tries" -lt 20 ] || exit 1
    sleep 1
done
docker exec "$name" cld-os config show | python3 -c '
import json, sys
snapshot = json.load(sys.stdin)
assert snapshot["pending"] is None and not snapshot["applyError"], snapshot
'
echo 'CLD/OS container passed HTTPS, configurable login and sudo, root opt-in, private profiles, streaming, and volume persistence checks.'
