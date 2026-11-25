"""Exercise frame backpressure and reconnect against an isolated CLD/OS session."""

import asyncio
import base64
from io import BytesIO
import os
from pathlib import Path
import ssl

from aiohttp import ClientSession, WSCloseCode, WSMsgType
from PIL import Image


BASE = os.environ.get('CLD_SMOKE_URL', 'https://localhost:18443')
TLS = ssl.create_default_context(cafile=os.environ.get('CLD_SMOKE_CA', '/etc/cld-os/tls/cert.pem'))


async def frame(stream):
    async with asyncio.timeout(10):
        while True:
            message = await stream.receive()
            if message.type == WSMsgType.BINARY:
                with Image.open(BytesIO(message.data)) as bitmap:
                    return bitmap.getpixel((100, 100))
            if message.type != WSMsgType.TEXT:
                raise AssertionError(message)


async def main():
    async with ClientSession(headers={'Origin': BASE}) as client:
        async def post(path, data):
            async with client.post(BASE + path, json=data, ssl=TLS) as reply:
                assert reply.ok, (path, reply.status, await reply.text())
                return await reply.json()

        async def rpc(operation, **data):
            return await post('/api/rpc', {'operation': operation, **data})

        user = await post('/api/login', {'username': os.environ['CLD_SMOKE_A'], 'password': os.environ['CLD_SMOKE_PASSWORD']})
        try:
            path = f"{user['home']}/stream-recovery-{os.getpid()}.py"
            fixture = Path(__file__).with_name('latency-fixture.py').read_bytes()
            await rpc('files', action='write', path=path, content=base64.b64encode(fixture).decode())
            await rpc('run', command=f'/usr/bin/python3 {path}')
            async with asyncio.timeout(10):
                while True:
                    windows = await rpc('windows')
                    if window := next((item for item in windows if item['title'] == 'CLD Latency'), None):
                        break
                    await asyncio.sleep(.1)
            endpoint = f"{BASE}/api/stream/frame/{window['id']}?ack=1"
            async with client.ws_connect(endpoint, ssl=TLS) as stream:
                initial = await frame(stream)
                async with asyncio.timeout(12):
                    while True:
                        message = await stream.receive()
                        if message.type == WSMsgType.CLOSE:
                            assert message.data == WSCloseCode.TRY_AGAIN_LATER
                            break
                        assert message.type == WSMsgType.TEXT, message

            async with client.ws_connect(endpoint, ssl=TLS) as stream:
                assert await frame(stream) == initial
                await stream.send_json({'action': 'ack', 'sequence': 1})
                for down in (True, False):
                    await stream.send_json({'action': 'key', 'key': 'a', 'code': 'KeyA', 'down': down})
                assert await frame(stream) != initial
            print('Unacknowledged frame expired and the same window streamed changes after reconnect.')
        finally:
            await post('/api/logout', {})


if __name__ == '__main__':
    asyncio.run(main())
