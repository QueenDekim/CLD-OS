"""Exercise frame caps, encoder rates and adaptive feedback on a disposable native stream."""

import asyncio
import base64
import json
import os
from statistics import median

from aiohttp import WSMsgType

from smoke import BASE, SSL, client_session


FIXTURE = """import random
import time
from Xlib import X, display
connection = display.Display()
screen = connection.screen()
width, height = 480, 300
window = screen.root.create_window(0, 0, width, height, 0, screen.root_depth, X.InputOutput, X.CopyFromParent)
window.set_wm_name('CLD Quality Test')
window.map()
paint = window.create_gc()
random = random.Random(123)
frames = [random.randbytes(width * height * 4) for _ in range(31)]
index = 0
while True:
    data = frames[index % len(frames)]
    index += 1
    for row in range(0, height, 50):
        window.put_image(paint, 0, row, width, 50, X.ZPixmap, screen.root_depth, 0,
                         data[row * width * 4:(row + 50) * width * 4])
    connection.flush()
    time.sleep(.022)
"""


async def main():
    async with client_session() as client:
        async def post(endpoint, data):
            async with client.post(BASE + endpoint, json=data, ssl=SSL) as response:
                assert response.ok, (endpoint, response.status, await response.text())
                return await response.json()

        async def rpc(operation, **data):
            return await post('/api/rpc', {'operation': operation, **data})

        identity = await post('/api/login', {'username': os.environ['CLD_SMOKE_A'], 'password': os.environ['CLD_SMOKE_PASSWORD']})
        path = identity['home'] + '/stream-quality.py'
        await rpc('files', action='write', path=path, content=base64.b64encode(FIXTURE.encode()).decode())
        await rpc('run', command=f'/usr/bin/python3 {path}')
        async with asyncio.timeout(8):
            while True:
                windows = await rpc('windows')
                if window := next((item for item in windows if item['title'] == 'CLD Quality Test'), None):
                    break
                await asyncio.sleep(.1)

        loop = asyncio.get_running_loop()
        uri = BASE + f"/api/stream/frame/{window['id']}?ack=1&video=1"
        async with client.ws_connect(uri, ssl=SSL) as stream:
            await stream.send_json({'action': 'priority', 'active': True})
            await stream.send_json({'action': 'debug', 'enabled': True})
            sequence = 0

            async def configure(bitrate, depth=24, adaptive=False):
                await stream.send_json({'action': 'quality', 'fps': 12, 'depth': depth, 'bitrate': bitrate, 'adaptive': adaptive})

            async def collect(count, pending_limit=0):
                nonlocal sequence
                samples = []
                rates = []
                h264 = 0
                async with asyncio.timeout(16):
                    while len(samples) < count:
                        message = await stream.receive()
                        if message.type == WSMsgType.TEXT:
                            status = json.loads(message.data)
                            if 'bitrate' in status:
                                rates.append(status['bitrate'])
                            assert 'error' not in status, status
                            continue
                        assert message.type == WSMsgType.BINARY, message.type
                        sequence += 1
                        samples.append((loop.time(), len(message.data)))
                        h264 += message.data.startswith(b'CLV1')
                        if not pending_limit or len(samples) % pending_limit == 0:
                            if pending_limit:
                                await asyncio.sleep(.32)
                            await stream.send_json({'action': 'ack', 'sequence': sequence, 'painted': sequence})
                return samples, rates, h264

            await configure(6000)
            high, _, high_h264 = await collect(24)
            fps = (len(high) - 5) / (high[-1][0] - high[4][0])
            assert high_h264 >= 12 and 8 <= fps <= 12.4, (high_h264, fps)

            await configure(1000)
            low, _, low_h264 = await collect(20)
            assert low_h264 >= 12, low_h264
            ratio = median(size for _, size in low[4:]) / median(size for _, size in high[4:])
            assert ratio < .7, ratio
            await configure(1000, depth=8)
            _, _, low_depth_h264 = await collect(14)
            assert low_depth_h264 >= 8, low_depth_h264
            print(f'Configured 12 FPS delivered {fps:.2f} FPS, lower bitrate cut H.264 frame bytes to {ratio:.0%}, and 8-bit capture worked.', flush=True)

            await configure(6000, adaptive=True)
            _, pressured, _ = await collect(48, pending_limit=3)
            assert min(pressured) < 6000, pressured
            # The last congested sample can arrive while the backlog is draining.
            _, recovered, _ = await collect(72)
            floor = min(pressured + recovered)
            final_rate = recovered[-1]
            assert floor < final_rate <= 6000, (floor, recovered)
            print(f'Adaptive bitrate reacted to queued acknowledgements ({floor} kbps) and recovered to {final_rate} kbps.')


if __name__ == '__main__':
    asyncio.run(main())
