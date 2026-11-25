import asyncio
import base64
from contextlib import asynccontextmanager
import os
from pathlib import Path
import ssl

from aiohttp import ClientSession, WSMsgType


BASE = os.environ.get('CLD_SMOKE_URL', 'https://localhost:18443')
SSL = ssl.create_default_context(cafile='/etc/cld-os/tls/cert.pem' if BASE == 'https://localhost:18443' else None)


@asynccontextmanager
async def client_session():
    async with ClientSession(headers={'Origin': BASE}) as client:
        try:
            yield client
        finally:
            async with client.post(BASE + '/api/logout', json={}, ssl=SSL):
                pass


async def main():
    async with (client_session() as a, client_session() as b):
        async def post(client, path, data, expected=200):
            async with client.post(BASE + '/api/' + path, json=data, ssl=SSL) as response:
                assert response.status == expected, (path, response.status, await response.text())
                return await response.json() if expected == 200 else None

        async def rpc(operation, client=a, expected=200, **args):
            return await post(client, 'rpc', {'operation': operation, **args}, expected)

        async def window_with(title):
            for _ in range(60):
                windows = await rpc('windows')
                if match := next((win for win in windows if title.casefold() in win['title'].casefold()), None):
                    return match
                await asyncio.sleep(0.2)
            raise AssertionError((title, windows))

        credentials = {'username': os.environ['CLD_SMOKE_A'], 'password': os.environ['CLD_SMOKE_PASSWORD']}
        await post(a, 'login', {**credentials, 'password': 'incorrect'}, 401)
        user = await post(a, 'login', credentials)
        await post(b, 'login', {**credentials, 'username': os.environ['CLD_SMOKE_B']})
        async with a.post(BASE + '/api/rpc', headers={'Origin': 'https://invalid.example'}, ssl=SSL,
                          json={'operation': 'windows'}) as denied:
            assert denied.status == 403
        assert user['username'] == credentials['username']
        info = await rpc('system', action='info')
        print(f"PAM and system info: {info['os']} ({info['host']})", flush=True)
        assert await rpc('windows') == []
        home = user['home']
        await rpc('files', action='mkdir', path=f'{home}/folder')
        content = base64.b64encode(b'cld smoke').decode()
        await rpc('files', action='write', path=f'{home}/folder/note', content=content)
        await rpc('files', action='copy', path=f'{home}/folder/note', destination=f'{home}/folder/copy')
        assert await rpc('files', action='read', path=f'{home}/folder/copy') == content
        await rpc('files', action='rename', path=f'{home}/folder/note', destination=f'{home}/folder/note2')
        assert await rpc('files', action='read', path=f'{home}/folder/note2') == content
        await rpc('files', client=b, expected=400, action='read', path=f'{home}/folder/note2')
        await rpc('files', action='delete', path=f'{home}/folder/note2')
        await rpc('files', action='delete', path=f'{home}/folder/copy')
        await rpc('files', action='delete', path=f'{home}/folder')
        print('Filesystem operations and UID isolation: OK', flush=True)

        fixture = Path(__file__).with_name('geometry-fixture.py').read_bytes()
        await rpc('files', action='write', path=f'{home}/geometry.py', content=base64.b64encode(fixture).decode())
        for kind, title in [('fixed', 'CLD Fixed Geometry'), ('resizable', 'CLD Resizable Geometry')]:
            await rpc('run', command=f'/usr/bin/python3 {home}/geometry.py {kind}')
            window = await window_with(title)
            assert (window['width'], window['height']) == (320, 190), window
            assert window['resizable'] == (kind == 'resizable'), window
            await rpc('window', action='resize', id=window['id'], width=440, height=240,
                      expected=400 if kind == 'fixed' else 200)
            for _ in range(20):
                updated = await window_with(title)
                if (updated['width'], updated['height']) == ((320, 190) if kind == 'fixed' else (440, 240)):
                    break
                await asyncio.sleep(.1)
            else:
                raise AssertionError(updated)
        print('Initial fullscreen/maximize blocked; fixed and resizable geometry verified: OK', flush=True)
        for filename in ('surface-fixture.py', 'status-fixture.py'):
            source = Path(__file__).with_name(filename).read_bytes()
            await rpc('files', action='write', path=f'{home}/{filename}', content=base64.b64encode(source).decode())
            await rpc('run', command=f'/usr/bin/python3 {home}/{filename}')
        surface = await window_with('CLD Surface Fixture')
        xid = surface['id']
        async with a.ws_connect(BASE + f'/api/stream/frame/{xid}', ssl=SSL) as ws:
            await ws.send_json({'action': 'priority', 'active': True})
            await ws.receive_bytes()
            for down in (True, False):
                await ws.send_json({'action': 'pointer', 'button': 1, 'down': down, 'x': 75, 'y': 55,
                                    'viewWidth': surface['width'] // 2, 'viewHeight': surface['height'] // 2})
            await window_with('CLD Click 150 110')
            for down in (True, False):
                await ws.send_json({'action': 'pointer', 'button': 3, 'down': down, 'x': 80, 'y': 120})
            async with asyncio.timeout(5):
                while True:
                    msg = await ws.receive()
                    if msg.type == WSMsgType.TEXT and (popups := msg.json().get('popups')):
                        break
            popup = popups[0]
            assert popup['icon'].startswith('data:image/png;base64,'), popup['id']
            for down in (True, False):
                await ws.send_json({'action': 'pointer', 'button': 1, 'down': down, 'x': 8, 'y': 8, 'popup': popup['id']})
            await window_with('CLD Popup Picked')
            await ws.send_json({'action': 'key', 'key': 'm', 'down': True})
            await ws.send_json({'action': 'key', 'key': 'm', 'down': False})
            for _ in range(25):
                minimized = await window_with('CLD Popup Picked')
                if minimized['minimizeSerial'] == 1 and minimized['minimized']:
                    break
                await asyncio.sleep(.08)
            else:
                raise AssertionError('Host minimize was not intercepted')
            await rpc('window', action='restore', id=xid)
            assert not (await window_with('CLD Popup Picked'))['minimized']
        for _ in range(30):
            tray = await rpc('tray', action='list')
            icons = {item['title']: item for item in tray['icons']}
            if {'CLD XEmbed Fixture', 'CLD Indicator Fixture'} <= icons.keys():
                break
            await asyncio.sleep(.1)
        else:
            raise AssertionError(f'Only these tray icons were reported: {list(icons)}')
        assert all(item['icon'].startswith('data:image/png;base64,') for item in icons.values())
        await rpc('tray', action='pointer', id=icons['CLD XEmbed Fixture']['id'], button=3)
        for _ in range(30):
            if popups := (await rpc('tray', action='list'))['popups']:
                break
            await asyncio.sleep(.08)
        else:
            raise AssertionError('Tray popup was not captured')
        for down in (True, False):
            await rpc('tray', action='pointer', popup=popups[0]['id'], x=8, y=8, button=1, down=down)
        await window_with('CLD Tray Picked')
        indicator = icons['CLD Indicator Fixture']['id']
        menu = await rpc('tray', action='pointer', id=indicator, button=3)
        assert menu['menu'][0]['label'] == 'Indicator command', menu
        await rpc('tray', action='item', id=indicator, item=1)
        assert await rpc('files', action='read', path=f'{home}/sni-clicked') == 'MQ=='
        print('X11 popup input, host minimize and XEmbed/StatusNotifier tray menus: OK', flush=True)
        await rpc('run', command=f'/usr/bin/python3 {home}/geometry.py animate')
        animation = await window_with('CLD Animated Geometry')
        async with a.ws_connect(BASE + f"/api/stream/frame/{animation['id']}", ssl=SSL) as ws:
            await ws.send_json({'action': 'priority', 'active': True})
            await ws.receive_bytes()
            started = asyncio.get_running_loop().time()
            async with asyncio.timeout(5):
                for _ in range(30):
                    await ws.receive_bytes()
            fps = 30 / (asyncio.get_running_loop().time() - started)
            assert fps >= 18, fps
            print(f'Animated native stream: {fps:.1f} frames/s', flush=True)

        terminal = await rpc('terminal', action='open')
        await rpc('terminal', client=b, expected=400, action='read', id=terminal)
        async with a.ws_connect(BASE + f'/api/stream/terminal/{terminal}', ssl=SSL) as ws:
            await ws.send_json({'action': 'resize', 'rows': 30, 'cols': 95})
            await ws.send_json({'action': 'write', 'data': base64.b64encode(b'id -un; stty size\n').decode()})
            buffer = b''
            async with asyncio.timeout(8):
                while b'30 95' not in buffer:
                    buffer += await ws.receive_bytes()
            assert credentials['username'].encode() in buffer
        await rpc('terminal', action='close', id=terminal)
        print('PTY websocket and resize: OK', flush=True)

        application_list = {app['id']: app for app in await rpc('apps')}
        apps = application_list.keys()
        if 'filezilla.desktop' in apps:
            assert application_list['filezilla.desktop']['icon'].startswith('data:image/png;base64,')
        assert 'cld-smoke.desktop' not in apps
        for subdirectory in ('.local', '.local/share', '.local/share/applications'):
            await rpc('files', action='mkdir', path=f'{home}/{subdirectory}')
        desktop_file = b'[Desktop Entry]\nType=Application\nName=CLD smoke\nExec=xterm -T CLD-SMOKE\n'
        await rpc('files', action='write', path=f'{home}/.local/share/applications/cld-smoke.desktop',
                  content=base64.b64encode(desktop_file).decode())
        assert 'cld-smoke.desktop' in {app['id'] for app in await rpc('apps')}
        await rpc('launch', id='cld-smoke.desktop')
        dynamic = await window_with('CLD-SMOKE')
        await rpc('window', action='close', id=dynamic['id'])
        print('New desktop entry discovered and launched automatically: OK', flush=True)
        for desktop, title in [('org.xfce.mousepad.desktop', 'Mousepad'), ('org.kde.kcalc.desktop', 'KCalc')]:
            assert desktop in apps, desktop
            await rpc('launch', id=desktop)
            window = await window_with(title)
            xid = window['id']
            assert not await rpc('windows', client=b)
            await rpc('frame', client=b, expected=400, id=xid)
            async with a.ws_connect(BASE + f'/api/stream/frame/{xid}', ssl=SSL) as ws:
                message = await ws.receive(timeout=5)
                assert message.type == WSMsgType.BINARY and message.data.startswith(b'\xff\xd8'), message
                await ws.send_json({'action': 'resize', 'width': 680, 'height': 385})
                if title == 'Mousepad':
                    for _ in range(15):
                        if (await window_with(title))['width'] == 680:
                            break
                        await asyncio.sleep(.1)
                    else:
                        raise AssertionError('Mousepad did not resize to 680 pixels')
                    await ws.send_json({'action': 'key', 'key': 'a', 'code': 'KeyA', 'down': True})
                    await ws.send_json({'action': 'key', 'key': 'a', 'code': 'KeyA', 'down': False})
                    for letter, keycode in [('п', 'KeyG'), ('р', 'KeyH'), ('и', 'KeyB'), ('в', 'KeyD'), ('е', 'KeyT'), ('т', 'KeyN')]:
                        await ws.send_json({'action': 'key', 'key': letter, 'code': keycode, 'down': True})
                        await ws.send_json({'action': 'key', 'key': letter, 'code': keycode, 'down': False})
                    await asyncio.sleep(.3)
                    await ws.send_json({'action': 'paste', 'text': 'Облако'})
                    await asyncio.sleep(.3)
                    for key, down in [('Control', True), ('a', True), ('a', False), ('c', True), ('c', False), ('Control', False)]:
                        await ws.send_json({'action': 'key', 'key': key, 'down': down})
                    await asyncio.sleep(.3)
                    copied = await rpc('window', action='copy', id=xid, capture=True)
                    assert copied == 'aприветОблако', copied
                    # Discard the test edit so closing does not leave a confirmation dialog.
                    for key, down in [('Control', True), ('z', True), ('z', False), ('z', True), ('z', False), ('Control', False)]:
                        await ws.send_json({'action': 'key', 'key': key, 'down': down})
                    await asyncio.sleep(.2)
            async with a.ws_connect(BASE + f'/api/stream/frame/{xid}', ssl=SSL) as ws:
                assert (await ws.receive(timeout=5)).type == WSMsgType.BINARY
            await rpc('window', action='close', id=xid)
            print(f'{title}: discovered, rendered per window and reconnected', flush=True)

        assert (await rpc('window-positions', action='list'))['saved'] == {}
        async with client_session() as a_again:
            await post(a_again, 'login', credentials)
            await asyncio.gather(rpc('window-positions', action='save', key='explorer', x=103, y=67),
                                 rpc('window-positions', client=a_again, action='save', key='terminal', x=125, y=84))
            assert (await rpc('window-positions', client=a_again, action='list'))['saved'] == {
                'explorer': {'x': 103, 'y': 67}, 'terminal': {'x': 125, 'y': 84},
            }
        assert (await rpc('window-positions', client=b, action='list'))['saved'] == {}
        print('Window positions persist for the same account and remain isolated between Linux users', flush=True)

        await post(a, 'logout', {})
        await post(b, 'logout', {})
        await rpc('windows', expected=401)


if __name__ == '__main__':
    asyncio.run(main())
