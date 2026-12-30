from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
import radio_stream as radio


class RadioTests(unittest.IsolatedAsyncioTestCase):
    def test_favourites(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            url = 'http://example.org:8000/radio'
            def favourites(action, uid=1):
                return radio.station_library(root, uid, 'user', {
                    'action': 'radio-' + action, 'collection': 'favourites', 'url': url})['urls']
            self.assertEqual(favourites('add'), [url])
            self.assertEqual(favourites('add'), [url])
            self.assertEqual(favourites('list', 2), [])
            self.assertEqual(favourites('list'), [url])
            self.assertEqual(favourites('remove'), [])
            radio.station_library(root, 1, 'user', dict(action='radio-add', url=url, name='Test'))
            favourites('add')
            radio.station_library(root, 1, 'user', dict(action='radio-remove', url=url))
            self.assertEqual(favourites('list'), [])

    def test_library_is_per_account(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            saved = {'name': 'First', 'url': 'http://example.org:8000/radio'}
            other = {'name': 'Second', 'url': 'https://example.org/live'}
            load = {'action': 'radio-list', 'legacy': [saved]}
            self.assertEqual(radio.station_library(root, 1, 'user', load), [saved])
            radio.station_library(root, 1, 'user', dict(action='radio-add', **other))
            self.assertEqual(radio.station_library(root, 1, 'user', load), [saved, other])
            for uid, name in [(2, 'another'), (1, 'renamed'), (3, 'user')]:
                self.assertEqual(radio.station_library(root, uid, name, {'action': 'radio-list'}), [])
            for station in (saved, other):
                radio.station_library(root, 1, 'user', dict(action='radio-remove', **station))
            self.assertEqual(radio.station_library(root, 1, 'user', load), [])

    def test_address(self):
        for value in (None, 'file:///etc/hosts', 'ftp://example.org', 'http://user:pw@example.org',
                      'http://', 'http://example.org:65536/', 'http://example.org/\n'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                radio.address(value)
        self.assertEqual(str(radio.address('http://radio.example:8050/live?q=1#name')),
                         'http://radio.example:8050/live?q=1')

    def test_public_addresses(self):
        for host in ('127.0.0.1', '10.0.0.1', '192.168.10.1', '100.64.0.1', '169.254.169.254',
                     '::1', '::ffff:127.0.0.1', 'fe80::1', 'fd00::1', '224.0.0.1', '64:ff9b::a00:1'):
            self.assertFalse(radio.public_ip(host), host)
        self.assertTrue(radio.public_ip('1.1.1.1'))

    def test_playlist_urls_and_expiration(self):
        streams = radio.RadioStreams()
        data = b'#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n../chunk.aac\n'
        lines = streams.playlist(radio.address('http://example.org/a/list.m3u8'), data).splitlines()
        for path, target in [(lines[1].split('"')[1], '/a/init.mp4'), (lines[2], '/chunk.aac')]:
            self.assertTrue(path.startswith(radio.PATH))
            key = path.removeprefix(radio.PATH)
            self.assertEqual(streams.lookup(key).path, target)
            with patch.object(radio.time, 'monotonic', return_value=10**14):
                self.assertIsNone(streams.lookup(key))

    async def test_relay(self):
        streams = radio.RadioStreams()
        seen = []

        async def sample(request):
            seen.append(request.headers)
            return web.Response(body=bytes(16), content_type='audio/aac')

        async def redirect(request):
            raise web.HTTPFound(location='/sample')

        async def relay(request):
            return await streams.relay(request, server.make_url('/redirect'), lambda: True)

        source = web.Application()
        source.add_routes([web.get('/sample', sample), web.get('/redirect', redirect)])
        app = web.Application()
        app.add_routes([web.get('/', relay)])
        async with TestServer(source) as server, TestClient(TestServer(app)) as client:
            self.assertEqual((await client.get('/')).status, 502)
            with patch.object(radio, 'public_ip', side_effect=[True, False]) as check:
                self.assertEqual((await client.get('/')).status, 502)
                self.assertEqual(check.call_count, 2)
            self.assertFalse(seen)
            with patch.object(radio, 'public_ip', return_value=True):
                response = await client.get('/', headers={'Cookie': 'session=private', 'Authorization': 'private'})
                self.assertEqual(response.status, 200)
                self.assertEqual(await response.read(), bytes(16))
                self.assertEqual(response.content_type, 'audio/aac')
                self.assertNotIn('Cookie', seen[0])
                self.assertNotIn('Authorization', seen[0])
