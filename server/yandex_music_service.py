"""Per-workspace access to Yandex Music and short-lived audio URLs."""

import asyncio
import json
import os
import re
import secrets
import sys
import time
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit

from aiohttp import ClientError, ClientSession, ClientTimeout, web
from yandex_device_login import DeviceLogin, refresh_tokens
from yandex_originals import load_catalog, original_audio

VENDOR = Path(__file__).with_name('vendor')
if VENDOR.is_dir():
    sys.path.insert(0, str(VENDOR))

from yandex_music import ClientAsync
from yandex_music.exceptions import BadRequestError, NotFoundError, UnauthorizedError, YandexMusicError
from yandex_music.track.track import Track


PAGE_SIZE = 30
AUDIO_PATH = '/api/store/yandex-music/audio/'
SETTINGS_URL = 'https://api.music.yandex.net/account/settings'
AI_REDUCTION = 'aiContentReductionEnabled'
CAPABILITY = re.compile(r'[A-Za-z0-9_-]{32}')
TRACK_ID = re.compile(r'[0-9]{1,20}(?::[0-9]{1,20})?')
NUMBER = re.compile(r'[0-9]{1,20}')
AVATAR_ID = re.compile(r'[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*')
EDITORIAL_PATH = re.compile(r'/landing/block/non-music/editorial/compilation/[A-Za-z0-9_-]+')
DISCOVERY_TABS = {
    'books': ('non_music', 'audiobooks'),
    'kids': ('kids', 'kids'),
    'podcasts': ('non_music', 'podcasts'),
}
RANGE = re.compile(r'bytes=(?:[0-9]{1,12}-[0-9]{0,12}|-[0-9]{1,12})')


def value_id(value, pattern=NUMBER):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise web.HTTPBadRequest(text='Invalid Yandex Music ID')
    return value


def cover(value):
    if not isinstance(value, str):
        return None
    address = value if value.startswith('https://') else 'https://' + value
    parsed = urlsplit(address)
    if parsed.netloc not in ('avatars.yandex.net', 'avatars.mds.yandex.net', 'music-avatars.music.yandex.net'):
        return None
    return address.replace('%%', '400x400')


def cdn_url(value):
    if not isinstance(value, str) or not value.startswith('https://'):
        return False
    url = urlsplit(value)
    return (url.username is None and url.password is None and url.port in (None, 443)
            and bool(url.hostname and url.hostname.endswith('.strm.yandex.net')))


def album_row(album):
    return {'id': str(album.id), 'title': album.title or '', 'cover': cover(album.cover_uri),
            'artist': ', '.join(artist.name for artist in album.artists or [] if artist.name)}


def playlist_row(playlist):
    return {'id': str(playlist.kind), 'title': playlist.title or '',
            'cover': cover(getattr(playlist.cover, 'uri', None))}


def artist_row(artist):
    return {'id': str(artist.id), 'title': artist.name or '',
            'cover': cover(getattr(artist.cover, 'uri', None)) or cover(artist.og_image)}


def track_row(track, favorite_ids):
    album = next(iter(track.albums or []), None)
    identifier = str(track.id)
    return {'id': identifier, 'title': track.title or '', 'duration': (track.duration_ms or 0) / 1000,
            'artist': ', '.join(artist.name for artist in track.artists or [] if artist.name),
            'artists': [artist_row(artist) for artist in track.artists or [] if artist.id and artist.name],
            'album': album_row(album) if album else None,
            'cover': cover(track.cover_uri) or (cover(album.cover_uri) if album else None),
            'available': track.available is not False, 'liked': identifier in favorite_ids}


def page(rows, offset):
    return rows[offset:offset + PAGE_SIZE], offset + PAGE_SIZE < len(rows)


async def account_avatar(token):
    try:
        async with ClientSession(timeout=ClientTimeout(total=3)) as http:
            async with http.get('https://login.yandex.ru/info', params={'format': 'json'},
                                headers={'Authorization': f'OAuth {token}'}, allow_redirects=False) as response:
                if response.status != 200:
                    return None
                data = await response.json()
    except (ClientError, TimeoutError, ValueError):
        return None
    avatar = data.get('default_avatar_id') if isinstance(data, dict) else None
    if isinstance(avatar, str) and len(avatar) <= 128 and AVATAR_ID.fullmatch(avatar) and not data.get('is_avatar_empty'):
        return f'https://avatars.yandex.net/get-yapic/{avatar}/islands-68'
    return None


class MusicSession:
    def __init__(self, path=None):
        self.path = path
        self.login = None
        self.secrets = None
        self.client = None
        self.profile = ''
        self.avatar = None
        self.likes = None
        self.discovery = {}
        self.waves = {}
        self.streams = {}
        self.lock = asyncio.Lock()
        self.audio_slots = asyncio.Semaphore(4)

    def clear(self):
        self.login = None
        self.secrets = None
        self.client = None
        self.profile = ''
        self.avatar = None
        self.likes = None
        self.discovery.clear()
        self.waves.clear()
        self.streams.clear()

    def account_view(self):
        return {'connected': self.client is not None, 'profile': self.profile, 'avatar': self.avatar}

    def forget(self):
        if self.path:
            self.path.unlink(missing_ok=True)
        self.clear()

    def save(self, data):
        if not self.path:
            return
        self.path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
        with NamedTemporaryFile(mode='w', encoding='utf-8', dir=self.path.parent, delete=False) as file:
            temporary = Path(file.name)
            try:
                json.dump(data, file)
                file.flush()
                os.fsync(file.fileno())
                file.close()
                temporary.replace(self.path)
            finally:
                temporary.unlink(missing_ok=True)

    async def set_account(self, data, *, save):
        client = await ClientAsync(data['token'], on_schema_mismatch=lambda _: None).init()
        account = client.me.account if client.me else None
        if not account or not client.account_uid:
            raise web.HTTPBadRequest(text='Yandex Music returned no account')
        if getattr(client.me.plus, 'has_plus', False) is not True:
            self.forget()
            raise web.HTTPForbidden(text='Yandex Plus required')
        if save:
            self.save(data)
        self.clear()
        self.secrets = data
        self.client = client
        self.profile = account.display_name or account.login or ''
        self.avatar = await account_avatar(data['token'])
        return self.account_view()

    async def restore(self):
        if self.secrets is None and self.path:
            try:
                self.secrets = json.loads(self.path.read_text(encoding='utf-8'))
            except FileNotFoundError:
                return
        data = self.secrets
        if data and data.get('refresh') and data.get('expires') and data['expires'] <= time.time() + 60:
            renewed = await refresh_tokens(data['refresh'])
            if not renewed:
                self.forget()
                return
            return await self.set_account(renewed, save=True)
        if data and self.client is None:
            return await self.set_account(data, save=False)

    async def command(self, data):
        async with self.lock:
            action = data.get('action')
            try:
                return await self._command(action, data)
            except UnauthorizedError:
                if action in ('connect', 'login-poll'):
                    raise web.HTTPBadRequest(text='Yandex Music rejected the OAuth token') from None
                if action in ('play', 'wave', 'wave-feedback'):
                    raise web.HTTPBadRequest(text='Yandex Music did not authorize playback') from None
                self.forget()
                if action == 'status':
                    return self.account_view()
                raise web.HTTPBadRequest(text='Reconnect your Yandex Music account') from None
            except (YandexMusicError, ClientError, TimeoutError):
                raise web.HTTPBadGateway(text='Yandex Music is unavailable or refused the request') from None

    async def _command(self, action, data):
        if action == 'disconnect':
            self.forget()
            return None
        if action == 'login-start':
            if self.login and time.monotonic() < self.login.expires:
                return self.login.public()
            self.login = await DeviceLogin.start()
            return self.login.public()
        if action == 'login-cancel':
            self.login = None
            return None
        if action == 'login-poll':
            if not self.login:
                await self.restore()
                if self.client:
                    return self.account_view()
                raise web.HTTPBadRequest(text='Start a new Yandex sign-in')
            try:
                data = await self.login.poll()
            except web.HTTPBadRequest:
                self.login = None
                raise
            if data is None:
                return self.login.public()
            self.login = None
            return await self.set_account(data, save=True)
        if action == 'connect':
            token = data.get('token')
            if not isinstance(token, str) or not re.fullmatch(r'[A-Za-z0-9._~+/-]{12,2048}={0,2}', token):
                raise web.HTTPBadRequest(text='Enter a Yandex Music OAuth token')
            return await self.set_account({'token': token}, save=True)
        await self.restore()
        if action == 'status':
            return self.account_view()
        client = self.client
        if client is None:
            raise web.HTTPBadRequest(text='Connect your Yandex Music account')
        offset = data.get('offset', 0)
        if type(offset) is not int or not 0 <= offset < 1_000_000:
            raise web.HTTPBadRequest(text='Invalid page')
        originals = None
        if (data.get('originals') is True
                and action in ('play', 'liked', 'playlist', 'album', 'search', 'trends', 'artist', 'home', 'wave', 'albums')):
            originals = await load_catalog()
        if action == 'play':
            return await self.play(client, value_id(data.get('track'), TRACK_ID), originals)
        if action in ('recommendations-settings', 'recommendations-settings-set'):
            if action == 'recommendations-settings':
                settings = await client.request.get(SETTINGS_URL, timeout=8, allow_redirects=False)
            else:
                enabled = data.get('lessAI')
                if type(enabled) is not bool:
                    raise web.HTTPBadRequest(text='Invalid AI reduction setting')
                settings = await client.request.post(SETTINGS_URL, {AI_REDUCTION: str(enabled).lower()},
                                                     timeout=8, allow_redirects=False)
            confirmed = settings.get(AI_REDUCTION) if isinstance(settings, dict) else None
            if type(confirmed) is not bool or (action.endswith('-set') and confirmed != enabled):
                raise web.HTTPBadGateway(text='Yandex Music did not confirm the AI reduction setting')
            return {'lessAI': confirmed}
        if action == 'playlists':
            items, more = page(await client.users_playlists_list(timeout=10) or [], offset)
            return {'items': [playlist_row(item) for item in items], 'more': more, 'next': offset + PAGE_SIZE}
        if action == 'albums':
            items, more = page(await client.users_likes_albums(timeout=10) or [], offset)
            rows = [album_row(item.album) for item in items if item.album]
            return {'items': [originals.album(row) for row in rows] if originals else rows,
                    'more': more, 'next': offset + PAGE_SIZE}
        if action in DISCOVERY_TABS:
            items, more = page(await self.discovery_albums(client, action), offset)
            return {'items': items, 'more': more, 'next': offset + PAGE_SIZE}
        if action in ('liked', 'like', 'playlist', 'album', 'search', 'trends', 'artist', 'home', 'wave', 'wave-feedback'):
            if self.likes is None or (action == 'liked' and offset == 0):
                rows = await client.users_likes_tracks(timeout=10)
                self.likes = list(dict.fromkeys(str(row.id) for row in (rows or [])))
            if action == 'like':
                track = value_id(data.get('track'), TRACK_ID).split(':', 1)[0]
                liked = data.get('liked')
                if type(liked) is not bool:
                    raise web.HTTPBadRequest(text='Invalid favorite status')
                update = client.users_likes_tracks_add if liked else client.users_likes_tracks_remove
                if not await update(track, timeout=10):
                    raise web.HTTPBadGateway(text='Yandex Music could not update Liked Songs')
                if liked and track not in self.likes:
                    self.likes.insert(0, track)
                elif not liked and track in self.likes:
                    self.likes.remove(track)
                return {'liked': liked}
            if action == 'home':
                result = await self.home(client)
                if originals:
                    for shelf in ('recent', 'recommended'):
                        result[shelf] = [originals.track(row) for row in result[shelf]]
                    result['releases'] = [originals.album(row) for row in result['releases']]
                return result
            if action == 'wave':
                result = await self.wave(client, data)
                if originals:
                    result['items'] = [originals.track(row) for row in result['items']]
                return result
            if action == 'wave-feedback':
                return await self.wave_feedback(client, data)
            return await self.tracks(client, action, data, offset, originals)
        raise web.HTTPBadRequest(text='Unknown Yandex Music action')

    async def discovery_albums(self, client, action):
        cached = self.discovery.get(action)
        if cached and cached[0] > time.monotonic():
            return cached[1]

        async def fetch(path):
            return await client.request.get('https://api.music.yandex.net' + path,
                                            timeout=6, allow_redirects=False) or {}

        landing, tab_id = DISCOVERY_TABS[action]
        skeleton = await fetch('/landing/skeleton/' + landing)
        tabs = [tab for block in skeleton.get('blocks', []) for tab in block.get('data', {}).get('tabs', [])]
        tab = next((tab for tab in tabs if tab.get('id') == tab_id), {})
        paths = []
        for block in tab.get('blocks', []):
            path = block.get('data', {}).get('source', {}).get('uri', '')
            if EDITORIAL_PATH.fullmatch(path):
                paths.append(path)
        shelves = await asyncio.gather(*(fetch(path) for path in dict.fromkeys(paths[:12])), return_exceptions=True)
        rows = {}
        for shelf in shelves:
            if isinstance(shelf, BaseException):
                continue
            for entry in shelf.get('items', []):
                if entry.get('type') != 'non_music_album_item':
                    continue
                data = entry.get('data') or {}
                album = data.get('album') or {}
                identifier = str(album.get('id', ''))
                if NUMBER.fullmatch(identifier) and album.get('title'):
                    artists = data.get('artists') or album.get('artists') or []
                    rows.setdefault(identifier, {'id': identifier, 'title': album['title'],
                        'cover': cover((album.get('cover') or {}).get('uri')) or cover(album.get('coverUri')),
                        'artist': ', '.join(artist['name'] for artist in artists if artist.get('name'))})
        if not rows and shelves and all(isinstance(shelf, BaseException) for shelf in shelves):
            raise web.HTTPBadGateway(text='Yandex Music could not load this section')
        items = list(rows.values())
        self.discovery[action] = (time.monotonic() + 300, items)
        return items

    async def home(self, client):
        history, feed, releases = await asyncio.gather(
            client.music_history(full_models_count=12, timeout=7),
            client.feed(timeout=7),
            client.new_releases(timeout=7),
            return_exceptions=True,
        )
        favorites = set(self.likes)
        recent = {}
        for tab in getattr(history, 'history_tabs', None) or []:
            for group in tab.items or []:
                for entry in group.tracks or []:
                    track = entry.data.full_model if entry.data else None
                    if isinstance(track, Track):
                        recent.setdefault(track.id, track)
        recommendations = next(iter(getattr(feed, 'days', None) or []), None)
        identifiers = (getattr(releases, 'new_releases', None) or [])[:12]
        try:
            albums = await client.albums(identifiers, timeout=7) if identifiers else []
        except YandexMusicError:
            albums = []
        suggested = recommendations.tracks_to_play if recommendations else []
        return {'recent': [track_row(track, favorites) for track in list(recent.values())[:12]],
                'recommended': [track_row(track, favorites) for track in (suggested or [])[:12] if track],
                'releases': [album_row(album) for album in albums if album]}

    async def wave(self, client, data):
        key = data.get('wave')
        if key is not None:
            key = value_id(key, CAPABILITY)
            state = self.waves.get(key)
            if not state:
                raise web.HTTPNotFound(text='Start a new Yandex Music wave')
            radio_id, history = state
            result = await client.rotor_session_tracks(radio_id, queue=list(history)[-50:], timeout=10)
        else:
            track = data.get('track')
            seed = 'user:onyourwave' if track is None else 'track:' + value_id(track, TRACK_ID).split(':', 1)[0]
            result = await client.rotor_session_new(seed, timeout=10)
            if not result or not result.radio_session_id:
                raise web.HTTPBadGateway(text='Yandex Music could not start a wave')
            key, radio_id, history = secrets.token_urlsafe(24), result.radio_session_id, {}
        if not result or getattr(result, 'unknown_session', False) or result.terminated:
            self.waves.pop(key, None)
            raise web.HTTPNotFound(text='The Yandex Music wave has ended')
        items = []
        favorites = set(self.likes)
        for entry in result.sequence or []:
            track = entry.track
            if track and track.id is not None and track.available is not False and str(track.id) not in history:
                history[str(track.id)] = result.batch_id
                items.append(track_row(track, favorites))
        if not items:
            raise web.HTTPBadGateway(text='Yandex Music returned no new tracks for this wave')
        if key not in self.waves and len(self.waves) >= 16:
            del self.waves[next(iter(self.waves))]
        self.waves[key] = (radio_id, history)
        while len(history) > 250:
            del history[next(iter(history))]
        return {'wave': key, 'items': items}

    async def wave_feedback(self, client, data):
        key = value_id(data.get('wave'), CAPABILITY)
        track = value_id(data.get('track'))
        state = self.waves.get(key)
        if not state or not state[1].get(track):
            return None
        radio_id, batches = state
        event = data.get('event')
        if event == 'started':
            await client.rotor_session_feedback_track_started(radio_id, track, batch_id=batches[track], timeout=3)
        elif event in ('finished', 'skipped'):
            duration = data.get('seconds')
            if type(duration) is not int or not 0 <= duration <= 86_400:
                raise web.HTTPBadRequest(text='Invalid playback duration')
            feedback = (client.rotor_session_feedback_track_finished if event == 'finished'
                        else client.rotor_session_feedback_skip)
            await feedback(radio_id, track, duration, batch_id=batches[track], timeout=3)
        return None

    async def restored_tracks(self, client, identifiers, offset, originals, album=None):
        batch, more = page(identifiers, offset)
        provider_ids = [identifier for identifier in batch if int(identifier) < 600_000_000_000]
        try:
            items = await client.tracks(provider_ids, timeout=10) if provider_ids else []
        except (BadRequestError, NotFoundError):
            items = []
        favorites = set(self.likes)
        by_id = {str(item.id): track_row(item, favorites) for item in items if item}
        rows = []
        for key in batch:
            row = by_id.get(key)
            if row or key in originals.audio:
                row = row or {'id': key, 'liked': key in favorites}
                if album:
                    row['album'] = album
                rows.append(originals.track(row))
        return {'items': rows, 'total': len(identifiers), 'more': more, 'next': offset + PAGE_SIZE}

    async def tracks(self, client, action, data, offset, originals=None):
        extra = {}
        if action == 'search':
            query = data.get('query')
            if not isinstance(query, str) or not 1 <= len(query.strip()) <= 180:
                raise web.HTTPBadRequest(text='Enter a track search query')
            result = await client.search(query.strip(), type_='all', page=offset, timeout=10)
            tracks = result.tracks if result else None
            items = (tracks.results or []) if tracks else []
            total = tracks.total if tracks else 0
            more = bool(tracks and items and (offset + 1) * tracks.per_page < total)
            next_page = offset + 1
            if offset == 0 and result:
                artists = (result.artists.results or []) if result.artists else []
                extra['artists'] = [artist_row(artist) for artist in artists[:8]]
                extra['artistFirst'] = bool((result.best and result.best.type == 'artist') or
                    (artists and artists[0].name.casefold().replace('ё', 'е') == query.strip().casefold().replace('ё', 'е')))
        elif action == 'artist':
            artist = value_id(data.get('artist'))
            if originals and (recovered := originals.artist_tracks.get(artist)):
                try:
                    official = await client.artists_track_ids(artist, page_size=500, timeout=10) or []
                except NotFoundError:
                    official = []
                identifiers = list(dict.fromkeys([*recovered, *(track.split(':', 1)[0] for track in official
                    if TRACK_ID.fullmatch(track))]))
                return await self.restored_tracks(client, identifiers, offset, originals)
            result = await client.artists_tracks(artist, offset, PAGE_SIZE, timeout=10)
            items = (result.tracks or []) if result else []
            total = result.pager.total if result and result.pager else len(items)
            more = bool(items and (offset + 1) * PAGE_SIZE < total)
            next_page = offset + 1
        elif action == 'liked':
            identifiers, more = page(self.likes, offset)
            total = len(self.likes)
            items = await client.tracks(identifiers, timeout=10) if identifiers else []
            next_page = offset + PAGE_SIZE
        elif action in ('playlist', 'trends'):
            if action == 'trends':
                chart = await client.chart(timeout=10)
                playlist = chart.chart if chart else None
            else:
                playlist = await client.users_playlists(value_id(data.get('playlist')), timeout=10)
            if not playlist:
                raise web.HTTPNotFound(text='Playlist is unavailable')
            rows, more = page(playlist.tracks or [], offset)
            total = playlist.track_count if playlist.track_count is not None else len(playlist.tracks or [])
            missing = [str(row.id) for row in rows if row.track is None]
            restored = {str(track.id): track for track in (await client.tracks(missing, timeout=10) if missing else [])}
            items = [row.track or restored.get(str(row.id)) for row in rows]
            next_page = offset + PAGE_SIZE
        else:
            identifier = value_id(data.get('album'))
            if originals and (recovered := originals.album_tracks.get(identifier)):
                album = originals.album({'id': identifier})
                return await self.restored_tracks(client, recovered, offset, originals, album)
            album = await client.albums_with_tracks(identifier, timeout=10)
            if not album:
                raise web.HTTPNotFound(text='Album is unavailable')
            rows = [track for volume in album.volumes or [] for track in volume]
            total = album.track_count if album.track_count is not None else len(rows)
            items, more = page(rows, offset)
            next_page = offset + PAGE_SIZE
        favorites = set(self.likes)
        rows = [track_row(item, favorites) for item in items if item]
        return {'items': [originals.track(row) for row in rows] if originals else rows,
                'more': more, 'next': next_page, 'total': total, **extra}

    async def play(self, client, identifier, originals=None):
        alternate = await original_audio(originals, identifier)
        if alternate:
            return self.audio_capability(alternate)
        result = await client.tracks_file_info(identifier, quality='nq', codecs=['mp3'], transport='raw', timeout=10)
        info = result.download_info if result else None
        if not info or info.codec != 'mp3' or info.transport != 'raw':
            raise web.HTTPBadRequest(text='Yandex Music did not provide an MP3 stream')
        url = next((candidate for candidate in [info.url, *(info.urls or [])] if cdn_url(candidate)), None)
        if not url:
            raise web.HTTPBadGateway(text='Yandex Music returned an unsupported audio address')
        return self.audio_capability(url)

    def audio_capability(self, url):
        now = time.monotonic()
        self.streams = {key: value for key, value in self.streams.items() if value[1] > now}
        while len(self.streams) >= 12:
            self.streams.pop(next(iter(self.streams)))
        key = secrets.token_urlsafe(24)
        self.streams[key] = (url, now + 30 * 60)
        return {'url': AUDIO_PATH + key}

    def audio_url(self, key):
        entry = self.streams.get(key)
        if entry and entry[1] > time.monotonic():
            return entry[0]


async def relay_audio(request, url, slots, still_allowed):
    requested = request.headers.get('Range')
    if requested and not RANGE.fullmatch(requested):
        raise web.HTTPRequestRangeNotSatisfiable()
    if slots.locked():
        raise web.HTTPTooManyRequests(text='Too many audio requests')
    async with slots, ClientSession(timeout=ClientTimeout(total=90, connect=8, sock_read=15), auto_decompress=False) as http:
        try:
            upstream = await http.get(url, headers={'Range': requested} if requested else {}, allow_redirects=False)
        except (ClientError, TimeoutError):
            raise web.HTTPBadGateway(text='Yandex Music audio is unavailable') from None
        async with upstream:
            if upstream.status == 416:
                return web.Response(status=416, headers={'Content-Range': upstream.headers.get('Content-Range', 'bytes */*')})
            if upstream.status not in (200, 206) or not still_allowed():
                raise web.HTTPBadGateway(text='Yandex Music audio is unavailable')
            headers = {'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*'}
            for name in ('Content-Length', 'Content-Range', 'Accept-Ranges'):
                if name in upstream.headers:
                    headers[name] = upstream.headers[name]
            response = web.StreamResponse(status=upstream.status, headers=headers)
            await response.prepare(request)
            try:
                async for chunk in upstream.content.iter_chunked(64 * 1024):
                    if not still_allowed():
                        response.force_close()
                        break
                    await response.write(chunk)
            except (ClientError, ConnectionError, TimeoutError):
                response.force_close()
            return response
