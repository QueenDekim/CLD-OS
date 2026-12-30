"""Short-lived, session-bound playback URLs for user-added HTTP radio streams."""

import asyncio
from collections import OrderedDict
from contextlib import closing
from ipaddress import ip_address, ip_network
import re
import secrets
import sqlite3
import time

from aiohttp import ClientError, ClientSession, ClientTimeout, DummyCookieJar, TCPConnector, web
from yarl import URL


PATH = '/api/store/radio/'
PLAYLISTS = {'application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl'}
MEDIA = {'application/ogg', 'application/octet-stream', 'video/mp2t', 'video/mp4'}
HEADERS = {'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
           'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff'}
TRANSLATION = (ip_network('64:ff9b::/96'), ip_network('64:ff9b:1::/48'), ip_network('2002::/16'))


def public_ip(host):
    ip = ip_address(host)
    if getattr(ip, 'ipv4_mapped', None):
        ip = ip.ipv4_mapped
    return (ip.is_global and not ip.is_multicast and not ip.is_reserved
            and not any(ip in prefix for prefix in TRANSLATION))


class PublicConnector(TCPConnector):
    async def _resolve_host(self, *args, **kwargs):
        # Inspect the exact addresses aiohttp will connect to, including numeric hosts.
        addresses = await super()._resolve_host(*args, **kwargs)
        if not addresses or any(not public_ip(item['host']) for item in addresses):
            raise ValueError('Not a public radio address')
        return addresses


def address(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 4096 or any(ord(c) < 32 for c in value):
        raise ValueError
    url = URL(value)
    if (url.scheme not in ('http', 'https') or not url.raw_host or url.raw_user is not None
            or url.raw_password is not None or not url.port or '%' in url.raw_host):
        raise ValueError
    return url.with_fragment(None)


def station_library(root, uid, username, data):
    """Keep the station list across desktop sessions, including an explicit empty list."""
    directory = root / '.radio'
    directory.mkdir(mode=0o700, exist_ok=True)
    owner = (uid, username)
    action = data['action']
    with closing(sqlite3.connect(directory / 'stations.sqlite3', timeout=3)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        db.execute('CREATE TABLE IF NOT EXISTS profiles (uid INTEGER, login TEXT, PRIMARY KEY(uid, login))')
        db.execute('CREATE TABLE IF NOT EXISTS stations (uid INTEGER, login TEXT, name TEXT, url TEXT, '
                   'PRIMARY KEY(uid, login, url))')
        db.execute('CREATE TABLE IF NOT EXISTS favourites (uid INTEGER, login TEXT, url TEXT, '
                   'PRIMARY KEY(uid, login, url))')
        if data.get('collection') == 'favourites':
            if action in ('radio-add', 'radio-remove'):
                url = data['url']
                address(url)
                if action == 'radio-add':
                    if db.execute('SELECT count(*) FROM favourites WHERE uid=? AND login=?', owner).fetchone()[0] >= 1000:
                        raise ValueError
                    db.execute('INSERT OR IGNORE INTO favourites VALUES(?,?,?)', (*owner, url))
                else:
                    db.execute('DELETE FROM favourites WHERE uid=? AND login=? AND url=?', (*owner, url))
            elif action != 'radio-list':
                raise ValueError
            return {'urls': [row[0] for row in db.execute(
                'SELECT url FROM favourites WHERE uid=? AND login=? ORDER BY rowid', owner)]}

        def add(station):
            name = station['name']
            url = station['url']
            address(url)
            if not isinstance(name, str) or not name.strip() or len(name) > 1024 or len(url) > 1024:
                raise ValueError
            db.execute('INSERT OR IGNORE INTO stations VALUES(?,?,?,?)', (*owner, name.strip(), url))

        new = db.execute('INSERT OR IGNORE INTO profiles VALUES(?,?)', owner).rowcount
        if action == 'radio-list':
            legacy = data.get('legacy', [])
            if new and isinstance(legacy, list):
                for station in legacy[:1000]:
                    add(station)
        elif action == 'radio-add':
            if db.execute('SELECT count(*) FROM stations WHERE uid=? AND login=?', owner).fetchone()[0] >= 1000:
                raise ValueError
            add(data)
        elif action == 'radio-remove':
            if not isinstance(data['url'], str):
                raise ValueError
            if db.execute('DELETE FROM stations WHERE uid=? AND login=? AND url=?', (*owner, data['url'])).rowcount:
                db.execute('DELETE FROM favourites WHERE uid=? AND login=? AND url=?', (*owner, data['url']))
        else:
            raise ValueError
        return [{'name': name, 'url': url} for name, url in db.execute(
            'SELECT name, url FROM stations WHERE uid=? AND login=? ORDER BY rowid', owner)]


class RadioStreams:
    def __init__(self):
        self.urls = OrderedDict()
        self.slots = asyncio.Semaphore(6)

    def grant(self, url):
        key = secrets.token_urlsafe(24)
        self.urls[key] = (url, time.monotonic() + 180)
        if len(self.urls) > 1024:
            self.urls.popitem(last=False)
        return PATH + key

    def lookup(self, key):
        item = self.urls.get(key)
        if item and item[1] > time.monotonic():
            self.urls[key] = (item[0], time.monotonic() + 180)
            self.urls.move_to_end(key)
            return item[0]
        self.urls.pop(key, None)

    def playlist(self, base, data):
        lines = data.decode('utf-8-sig').splitlines()
        if not lines or lines[0].strip() != '#EXTM3U':
            raise ValueError

        def link(value):
            return self.grant(address(str(base.join(URL(value)))))

        for i, line in enumerate(lines):
            if line.startswith('#'):
                lines[i] = re.sub(r'\bURI="([^"]+)"', lambda m: 'URI="' + link(m[1]) + '"', line)
            elif line.strip():
                lines[i] = link(line.strip())
        return '\n'.join(lines) + '\n'

    async def relay(self, request, url, active):
        if self.slots.locked():
            raise web.HTTPTooManyRequests()
        timeout = ClientTimeout(total=None, connect=8, sock_read=15)
        headers = {'Accept-Encoding': 'identity', 'Icy-MetaData': '0'}
        requested = request.headers.get('Range', '')
        if re.fullmatch(r'bytes=\d{1,18}-\d{0,18}', requested):
            headers['Range'] = requested
        async with self.slots, ClientSession(connector=PublicConnector(force_close=True), timeout=timeout,
                                             cookie_jar=DummyCookieJar(), auto_decompress=False) as http:
            try:
                for _ in range(6):
                    if not active():
                        raise web.HTTPNotFound()
                    async with http.get(url, headers=headers, allow_redirects=False) as upstream:
                        if upstream.status in (301, 302, 303, 307, 308):
                            url = address(str(url.join(URL(upstream.headers['Location']))))
                            continue
                        if upstream.status not in (200, 206) or not active():
                            raise ValueError
                        mime = upstream.content_type.lower()
                        if mime in PLAYLISTS or url.path.lower().endswith('.m3u8'):
                            data = bytearray()
                            async for chunk in upstream.content.iter_chunked(16384):
                                if len(data) + len(chunk) > 256 * 1024 or not active():
                                    raise ValueError
                                data.extend(chunk)
                            return web.Response(text=self.playlist(url, data), headers=HEADERS,
                                                content_type='application/vnd.apple.mpegurl')
                        if not mime.startswith('audio/') and mime not in MEDIA:
                            raise ValueError
                        response = web.StreamResponse(status=upstream.status, headers=HEADERS)
                        response.content_type = mime
                        for name in ('Content-Length', 'Content-Range', 'Accept-Ranges'):
                            if name in upstream.headers:
                                response.headers[name] = upstream.headers[name]
                        await response.prepare(request)
                        try:
                            async for chunk in upstream.content.iter_chunked(16384):
                                if not active():
                                    break
                                await response.write(chunk)
                        except (ClientError, OSError, TimeoutError):
                            response.force_close()
                        return response
            except (ClientError, OSError, TimeoutError, ValueError, KeyError):
                pass
        raise web.HTTPBadGateway(text='Radio stream unavailable')
