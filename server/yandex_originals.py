"""Read the public F_ckCensor v2 catalog without running its client patch."""

import asyncio
import json
import re
import time
from urllib.parse import urlencode, urlsplit

from aiohttp import ClientError, ClientSession, ClientTimeout


ROOT = 'https://raw.githubusercontent.com/fcensor-data/'
INDEX = ROOT + 'FkCensorData/refs/heads/main/list_v2.json'
CDN_PATH = re.compile(r'/fcensor-data/FkCensorData(?:_[0-9]{2})?/refs/heads/main/'
                      r'(?:tracks/[0-9]{1,20}|covers/[0-9]{1,20}\.(?:jpg|jpeg|png|webp))')
IDENTIFIER = re.compile(r'[0-9]{1,20}')
MAX_INDEX_BYTES = 4 * 1024 * 1024


def catalog_url(value, *, audio=False):
    if not isinstance(value, str) or len(value) > 400:
        return None
    address = value if '://' in value else 'https://' + value
    try:
        url = urlsplit(address)
    except ValueError:
        return None
    if (url.scheme != 'https' or url.netloc != 'raw.githubusercontent.com' or url.fragment
            or not CDN_PATH.fullmatch(url.path) or (('/tracks/' in url.path) != audio)
            or (url.query and not re.fullmatch(r'v=[A-Za-z0-9_.-]{1,40}', url.query))):
        return None
    return address


def row_id(value):
    identifier = str(value)
    return identifier if IDENTIFIER.fullmatch(identifier) else None


def artists(data):
    return [{'id': key, 'title': item['name']} for item in data or []
            if isinstance(item, dict) and (key := row_id(item.get('id')))
            and isinstance(item.get('name'), str) and item['name']]


class OriginalCatalog:
    def __init__(self, value):
        self.tracks = {}
        self.albums = {}
        self.album_tracks = {}
        self.album_by_track = {}
        self.artist_tracks = {}
        self.audio = {}
        self.durations = {}
        stores = []
        for source in value.get('sources', []):
            if source.get('supportedVersions') not in (None, '', '2.0.0', '>=2.0.0', ['2.0.0']):
                continue
            for kind, target in [('tracks', self.tracks), ('albums', self.albums)]:
                for key, row in source.get(kind, {}).items():
                    if row_id(key) and isinstance(row, dict):
                        target.setdefault(key, row)
            for key, row in source.get('artists', {}).items():
                popular = (row.get('__fckCensor') or {}).get('popular', [])
                if row_id(key) and popular:
                    self.artist_tracks.setdefault(key, []).extend(filter(None, map(row_id, popular)))
            for key, row in source.get('artistsInsertions', {}).items():
                if row_id(key):
                    self.artist_tracks.setdefault(key, []).extend(identifier for item in row.get('tracks', [])
                        if (identifier := row_id(item.get('releaseId'))))
            stores = source.get('tracksStorages', []) + stores
        for storage in stores:
            template = storage.get('urlTemplate')
            for key, entry in storage.get('tracks', {}).items():
                info = entry if isinstance(entry, dict) else {'url': entry}
                value = info.get('url')
                if template and row_id(value):
                    value = template.replace('%%', str(value))
                self.add_audio(key, value, info)
            if template:
                for entry in storage.get('trackIds', []):
                    info = entry if isinstance(entry, dict) else {'id': entry}
                    key = row_id(info.get('id'))
                    if key:
                        self.add_audio(key, template.replace('%%', key), info)
        for key, album in self.albums.items():
            identifiers = [identifier for volume in album.get('volumes', []) for track in volume
                           if (identifier := row_id(track.get('id')))]
            if identifiers:
                self.album_tracks[key] = identifiers
            for identifier in identifiers:
                self.album_by_track.setdefault(identifier, key)
        for identifier, track in self.tracks.items():
            if identifier in self.audio:
                for artist in artists(track.get('artists')):
                    if int(identifier) >= 600_000_000_000:
                        self.artist_tracks.setdefault(artist['id'], []).append(identifier)

    def add_audio(self, key, value, info):
        if not row_id(key) or key in self.audio:
            return
        version = str(info.get('v') or '')
        if isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9_.-]{1,40}', version):
            value += ('&' if '?' in value else '?') + urlencode({'v': version})
        if address := catalog_url(value, audio=True):
            self.audio[key] = address
            self.durations[key] = info.get('durationMs')

    def album(self, row):
        original = self.albums.get(row['id'])
        if not original:
            return row
        credits = artists(original.get('artists'))
        return {**row, 'title': original.get('title') or row.get('title', ''),
                'cover': catalog_url(original.get('coverUri')) or row.get('cover'),
                'artist': ', '.join(artist['title'] for artist in credits) or row.get('artist', '')}

    def track(self, row):
        key = row['id']
        original = self.tracks.get(key, {})
        if key not in self.audio and not original:
            return row
        credits = artists(original.get('artists')) or row.get('artists', [])
        album = row.get('album')
        if not album and (album_id := self.album_by_track.get(key)):
            album = {'id': album_id}
        album = self.album(album) if album else None
        duration = self.durations.get(key) or original.get('durationMs')
        return {**row, 'title': original.get('title') or row.get('title') or key,
                'artist': ', '.join(artist['title'] for artist in credits) or row.get('artist', ''),
                'artists': credits, 'album': album,
                'cover': catalog_url(original.get('coverUri')) or row.get('cover') or (album or {}).get('cover'),
                'duration': duration / 1000 if type(duration) is int and duration > 0 else row.get('duration', 0),
                'available': key in self.audio or row.get('available', False),
                'original': key in self.audio}


_catalog = None
_refresh_at = 0.0
_lock = asyncio.Lock()


async def load_catalog():
    global _catalog, _refresh_at
    async with _lock:
        if time.monotonic() < _refresh_at:
            return _catalog
        try:
            async with ClientSession(timeout=ClientTimeout(total=5)) as http:
                async with http.get(INDEX, allow_redirects=False) as response:
                    response.raise_for_status()
                    if response.status != 200:
                        return _catalog
                    body = bytearray()
                    async for chunk in response.content.iter_chunked(65536):
                        body.extend(chunk)
                        if len(body) > MAX_INDEX_BYTES:
                            raise ValueError('Replacement catalog is too large')
            candidate = OriginalCatalog(json.loads(body))
            if not candidate.audio:
                raise ValueError('Replacement catalog is empty')
        except (ClientError, TimeoutError, ValueError, TypeError, AttributeError):
            _refresh_at = time.monotonic() + 60
        else:
            _catalog = candidate
            _refresh_at = time.monotonic() + 600
        return _catalog


async def original_audio(catalog, identifier):
    address = catalog.audio.get(identifier.split(':', 1)[0]) if catalog else None
    if not address:
        return None
    try:
        async with ClientSession(timeout=ClientTimeout(total=4)) as http:
            async with http.get(address, headers={'Range': 'bytes=0-15'}, allow_redirects=False) as response:
                if response.status in (200, 206):
                    signature = await response.content.readexactly(3)
                    if signature == b'ID3' or (signature[0] == 255 and signature[1] & 224 == 224):
                        return address
    except (ClientError, TimeoutError, asyncio.IncompleteReadError):
        pass
    return None
