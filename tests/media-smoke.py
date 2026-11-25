import asyncio
import base64
import io
import math
import os
from statistics import median
from array import array
from pathlib import Path
import wave

from smoke import BASE, SSL, client_session


async def main():
    async with client_session() as client:
        async def post(url, data):
            async with client.post(BASE + '/api/' + url, json=data, ssl=SSL) as response:
                assert response.ok, (response.status, await response.text())
                return await response.json()

        async def rpc(operation, **data):
            return await post('rpc', {'operation': operation, **data})

        identity = await post('login', {'username': os.environ['CLD_SMOKE_A'], 'password': os.environ['CLD_SMOKE_PASSWORD']})
        home = identity['home']

        async def write(name, content):
            await rpc('files', action='write', path=f'{home}/{name}', content=base64.b64encode(content).decode())

        fonts = await rpc('fonts', action='list')
        assert len(fonts) > 10, fonts
        mono = next(font for font in fonts if font['mono'])
        async with client.get(BASE + '/api/font/' + mono['id'], ssl=SSL) as response:
            assert response.status == 200, await response.text() if response.status != 200 else ''
            assert (await response.read())[:4] in (b'OTTO', b'\x00\x01\x00\x00', b'wOFF', b'wOF2')
        print(f'{len(fonts)} host faces listed, retrieved {mono["family"]}', flush=True)

        wave_bytes = io.BytesIO()
        with wave.open(wave_bytes, 'wb') as wav:
            wav.setparams((1, 2, 48000, 0, 'NONE', 'not compressed'))
            pcm = array('h', (int(12000 * math.sin(index * 2 * math.pi * 440 / 48000)) for index in range(2 * 48000)))
            wav.writeframes(pcm.tobytes())
        await write('tone.wav', wave_bytes.getvalue())
        await write('graphic.py', Path(__file__).with_name('geometry-fixture.py').read_bytes())
        await rpc('run', command=f'/usr/bin/python3 {home}/graphic.py animate')
        for _ in range(40):
            if native := await rpc('windows'):
                break
            await asyncio.sleep(.1)
        else:
            raise AssertionError('No animated X11 window')

        async def video():
            async with client.ws_connect(BASE + f'/api/stream/frame/{native[0]["id"]}?patch=1', ssl=SSL) as stream:
                await stream.send_json({'action': 'priority', 'active': True})
                full = await stream.receive_bytes(timeout=5)
                assert full.startswith(b'\xff\xd8')
                chunks = [await stream.receive_bytes(timeout=3) for _ in range(45)]
                changed = [len(chunk) for chunk in chunks if chunk.startswith(b'CLD1')]
                assert len(changed) > 40 and median(changed) < len(full), (len(changed), len(full))
                await stream.send_json({'action': 'keyframe'})
                async with asyncio.timeout(3):
                    while not (await stream.receive_bytes()).startswith(b'\xff\xd8'):
                        pass
                print(f'Animated X11 window: full {len(full)} bytes, median changed region {median(changed):.0f} bytes', flush=True)

        async def audio():
            async with client.ws_connect(BASE + '/api/stream/audio/mix', ssl=SSL) as stream:
                assert len(await stream.receive_bytes(timeout=5)) == 3840
                await rpc('run', command=f'cvlc --play-and-exit --no-video {home}/tone.wav')
                timestamps = []
                clock = asyncio.get_running_loop().time
                async with asyncio.timeout(7):
                    while len(timestamps) < 40:
                        buffer = await stream.receive_bytes()
                        assert len(buffer) == 3840
                        if max(map(abs, array('h', buffer)), default=0) > 3000:
                            timestamps.append(clock())
                gaps = [(later - earlier) * 1000 for earlier, later in zip(timestamps, timestamps[1:])]
                print(f'VLC stereo audio during X11 animation: 20 ms packets, median arrival gap {median(gaps):.0f} ms, max {max(gaps):.0f} ms', flush=True)

        await asyncio.gather(video(), audio())

        for directory in ('.local', '.local/share', '.local/share/applications', '.config'):
            try:
                await rpc('files', action='mkdir', path=f'{home}/{directory}')
            except AssertionError as exc:
                if 'File exists' not in str(exc):
                    raise
        handler = "from pathlib import Path\nimport sys\nPath.home().joinpath('association-opened').write_text(sys.argv[1])\n"
        await write('open-test.py', handler.encode())
        await write('.local/share/applications/cld-assoc.desktop', (
            '[Desktop Entry]\nType=Application\nName=CLD association test\nMimeType=audio/mpeg;\n'
            f'Exec=/usr/bin/python3 {home}/open-test.py %f\n').encode())
        await write('.config/mimeapps.list', b'[Default Applications]\naudio/mpeg=cld-assoc.desktop;\n')
        await rpc('run', command=f'ffmpeg -hide_banner -loglevel error -i {home}/tone.wav {home}/tone.mp3')
        for _ in range(40):
            if any(entry['name'] == 'tone.mp3' and entry['size'] > 100 for entry in await rpc('files', action='list', path=home)):
                break
            await asyncio.sleep(.1)
        else:
            raise AssertionError('ffmpeg did not create test MP3')
        await rpc('launch', path=f'{home}/tone.mp3')
        for _ in range(40):
            if any(entry['name'] == 'association-opened' for entry in await rpc('files', action='list', path=home)):
                break
            await asyncio.sleep(.1)
        else:
            raise AssertionError('the default MP3 association was not invoked')
        actual = await rpc('files', action='read', path=f'{home}/association-opened')
        assert base64.b64decode(actual).decode() == f'{home}/tone.mp3'
        print('MP3 opened with the account’s registered MIME handler', flush=True)


if __name__ == '__main__':
    asyncio.run(main())
