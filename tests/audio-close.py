import asyncio
from array import array
import base64
import io
import math
import os
from pathlib import Path
from statistics import median
import wave

from aiohttp import WSMsgType

from smoke import BASE, SSL, client_session


def tone(frequency):
    # Repeat a second of PCM. Both frequencies are integral and phase-aligned at the join.
    block = array('h', (int(9000 * math.sin(sample * math.tau * frequency / 48000)) for sample in range(48000)))
    output = io.BytesIO()
    with wave.open(output, 'wb') as wav:
        wav.setparams((1, 2, 48000, 0, 'NONE', 'not compressed'))
        wav.writeframes(block.tobytes() * 20)
    return output.getvalue()


vectors = [[(math.cos(i * frequency * math.tau / 48000), math.sin(i * frequency * math.tau / 48000))
            for i in range(960)] for frequency in (440, 880)]


def levels(samples):
    left = array('h', samples)[::2]
    return [math.hypot(sum(value * cos for value, (cos, _) in zip(left, vector)),
                       sum(value * sin for value, (_, sin) in zip(left, vector))) * 2 / 960 for vector in vectors]


async def main():
    async with client_session() as client:
        async def post(path, data):
            async with client.post(f'{BASE}/api/{path}', json=data, ssl=SSL) as response:
                assert response.ok, await response.text()
                return await response.json()

        async def rpc(operation, **kwargs):
            return await post('rpc', {'operation': operation, **kwargs})

        user = await post('login', {'username': os.environ['CLD_SMOKE_A'], 'password': os.environ['CLD_SMOKE_PASSWORD']})
        home = user['home']
        for name, contents in [('audio.py', Path(__file__).with_name('audio-window-fixture.py').read_bytes()),
                               ('A.wav', tone(440)), ('B.wav', tone(880))]:
            await rpc('files', action='write', path=f'{home}/{name}', content=base64.b64encode(contents).decode())
        async with client.ws_connect(f'{BASE}/api/stream/audio/mix?version=2', ssl=SSL) as pcm:
            for name in ('A', 'B'):
                await rpc('run', command=f'/usr/bin/python3 {home}/audio.py {name} {home}/{name}.wav')
            async with asyncio.timeout(7):
                while len(windows := await rpc('windows')) < 2:
                    await asyncio.sleep(.06)
                # Let the mixer record both owners before hiding one window.
                for _ in range(5):
                    while min(levels(await pcm.receive_bytes())) < 1800:
                        pass
            await rpc('window', action='close', id=next(window['id'] for window in windows if window['title'].endswith(' A')))
            async with asyncio.timeout(2.5):
                while any(window['title'].endswith(' A') for window in await rpc('windows')):
                    await asyncio.sleep(.04)
                reset = False
                consecutive = 0
                while consecutive < 5:
                    message = await pcm.receive()
                    if message.type == WSMsgType.TEXT:
                        reset |= message.json().get('reset', False)
                        continue
                    a, b = levels(message.data)
                    consecutive = consecutive + 1 if a < 650 and b > 1800 else 0
                assert reset, 'the browser was not told to discard old mixed audio'
            assert base64.b64decode(await rpc('files', action='read', path=f'{home}/A-alive')) == b'True'
            print('Closing a tray-like window muted its still-running audio child, reset the browser buffer, and kept the other player audible', flush=True)
        await asyncio.sleep(.35)
        async with client.ws_connect(f'{BASE}/api/stream/audio/mix?codec=opus&version=2', ssl=SSL) as opus:
            sizes = [len(await opus.receive_bytes(timeout=3)) for _ in range(30)]
            assert max(sizes) < 1276 and median(sizes) > 20, sizes
            print(f'Opus packets while playing: median {median(sizes):.0f} bytes vs 3840 bytes in PCM', flush=True)


if __name__ == '__main__':
    asyncio.run(main())
