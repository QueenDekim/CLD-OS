import asyncio
import base64
from contextlib import AsyncExitStack
import os
from pathlib import Path
from statistics import median

from smoke import BASE, SSL, client_session


async def main():
    async with client_session() as client:
        async def post(url, data):
            async with client.post(BASE + '/api/' + url, json=data, ssl=SSL) as response:
                assert response.ok, await response.text()
                return await response.json()

        async def rpc(operation, **data):
            return await post('rpc', {'operation': operation, **data})

        identity = await post('login', {'username': os.environ['CLD_SMOKE_A'], 'password': os.environ['CLD_SMOKE_PASSWORD']})
        path = f"{identity['home']}/latency.py"
        fixture = Path(__file__).with_name('latency-fixture.py').read_bytes()
        await rpc('files', action='write', path=path, content=base64.b64encode(fixture).decode())
        background_count = int(os.environ.get('CLD_LATENCY_BACKGROUND', '0'))
        await rpc('run', command=f'/usr/bin/python3 {path} {background_count}')
        for _ in range(40):
            windows = await rpc('windows')
            if len(windows) == background_count + 1:
                break
            await asyncio.sleep(.15)
        else:
            raise AssertionError('native windows did not map')
        xid = next(window['id'] for window in windows if window['title'] == 'CLD Latency')

        async def receive_background(stream):
            received = 0
            async for message in stream:
                if isinstance(message.data, bytes):
                    received += 1
                    await stream.send_json({'action': 'ack', 'sequence': received})

        async with AsyncExitStack() as cleanup:
            tasks = []
            for window in windows:
                if window['id'] == xid:
                    continue
                background = await cleanup.enter_async_context(client.ws_connect(
                    BASE + f'/api/stream/frame/{window["id"]}?ack=1', ssl=SSL))
                tasks.append(asyncio.create_task(receive_background(background)))
            for task in tasks:
                cleanup.callback(task.cancel)
            stream = await cleanup.enter_async_context(client.ws_connect(BASE + f'/api/stream/frame/{xid}', ssl=SSL))
            await stream.send_json({'action': 'priority', 'active': True})
            await stream.receive_bytes(timeout=5)
            clock = asyncio.get_running_loop().time
            samples = []
            for _ in range(10):
                await asyncio.sleep(.46)
                started = clock()
                for down in (True, False):
                    await stream.send_json({'action': 'key', 'key': 'a', 'down': down})
                await stream.receive_bytes(timeout=3)
                samples.append((clock() - started) * 1000)
            print(f'Input → changed JPEG ({background_count} animated background windows): median {median(samples):.0f} ms, samples '
                  + ', '.join(f'{ms:.0f}' for ms in samples))


if __name__ == '__main__':
    asyncio.run(main())
