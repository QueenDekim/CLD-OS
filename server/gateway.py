"""Unprivileged HTTP gateway for the desktop and per-login Unix workers."""

import asyncio
import base64
from collections import deque
import contextlib
from dataclasses import dataclass, field
import hashlib
import json
import os
from pathlib import Path
from pwd import getpwnam
import re
import sqlite3
import ssl
import time
from urllib.parse import urlsplit

from aiohttp import ClientError, ClientSession, ClientTimeout, WSCloseCode, WSMsgType, web
import store_packages as packages
import studio
import radio_stream
from web_library import media_type
from stream_quality import AdaptiveBitrate, StreamQuality
from uploads import UPLOAD_CHUNK, UPLOAD_ID
from workspace_state import CHUNK, INSTANCE, KEY, SNAPSHOT_LIMIT
from yandex_music_service import AUDIO_PATH, CAPABILITY, MusicSession, relay_audio


LIMIT = 8 * 1024 * 1024
COOKIE = 'cld_session'
ORIGIN = os.getenv('CLD_ORIGIN', 'https://localhost:8443').rstrip('/')
ORIGINS = frozenset([ORIGIN, *(value.rstrip('/') for value in os.getenv('CLD_ADDITIONAL_ORIGINS', '').split())])
SOCKET = os.getenv('CLD_SOCKET', '/run/cld-os/broker.sock')
DIST = Path(os.getenv('CLD_DIST', '/usr/share/cld-os/web')).resolve()
WEB_APPS = Path(os.getenv('CLD_WEB_APPS', '/etc/cld-os/web-apps.json'))
if any(urlsplit(packages.STORE).netloc == urlsplit(origin).netloc for origin in ORIGINS):
    raise ValueError('The app store must use a separate HTTPS origin')
COOKIE_AGE = 400 * 24 * 60 * 60
SESSION_TOKEN = re.compile(r'[A-Za-z0-9_-]{43}')


class SessionLocked(web.HTTPClientError):
    status_code = 423


@dataclass
class Session:
    reader: asyncio.StreamReader
    writer: asyncio.StreamWriter
    user: dict
    locked: bool = False
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    streams: dict = field(default_factory=dict)
    subscriptions: int = 0
    media_handles: set = field(default_factory=set)
    radio: radio_stream.RadioStreams = field(default_factory=radio_stream.RadioStreams)
    music: MusicSession = field(default_factory=MusicSession)
    probes: dict = field(default_factory=dict)
    probe_slots: dict = field(default_factory=lambda: {kind: asyncio.Semaphore(4) for kind in ('http', 'icmp')})

    async def call(self, data, *, cleanup=False):
        async with self.lock:
            if self.locked and not cleanup:
                raise SessionLocked(text='Сеанс заблокирован')
            try:
                async with asyncio.timeout(20):
                    if data.get('operation') == 'lock-session':
                        # Serialize revocation with open/read so no handle crosses the lock boundary.
                        for token in self.media_handles:
                            await send(self.reader, self.writer, {'operation': 'media', 'action': 'release', 'id': token})
                        self.media_handles.clear()
                    response = await send(self.reader, self.writer, data)
                    if data.get('operation') == 'media' and 'ok' in response:
                        if data.get('action') == 'open':
                            self.media_handles.add(response['ok']['token'])
                        elif data.get('action') == 'release':
                            self.media_handles.discard(data['id'])
            except (TimeoutError, OSError, ValueError):
                self.writer.close()
                raise web.HTTPServiceUnavailable(text='Системный сеанс недоступен')
            if response.get('locked'):
                self.locked = True
                raise SessionLocked(text='Сеанс заблокирован')
            if data.get('operation') == 'lock-session' and 'ok' in response:
                self.locked = True
        if 'error' in response:
            raise web.HTTPBadRequest(text=response['error'])
        return response['ok']


async def send(reader, writer, data):
    payload = json.dumps(data, ensure_ascii=False).encode() + b'\n'
    if len(payload) > LIMIT:
        raise web.HTTPRequestEntityTooLarge(max_size=LIMIT, actual_size=len(payload))
    writer.write(payload)
    await writer.drain()
    return json.loads(await reader.readline())


SESSIONS = {}
GLOBAL_ATTEMPTS = deque()
ACCOUNT_ATTEMPTS = {}
LOGIN_SLOTS = asyncio.Semaphore(4)
ATTACH_LOCK = asyncio.Lock()


@web.middleware
async def security(request, handler):
    try:
        if (request.method not in ('GET', 'HEAD') or request.headers.get('Upgrade', '').lower() == 'websocket'):
            if request.headers.get('Origin') not in ORIGINS:
                raise web.HTTPForbidden(text='Недоверенный источник запроса')
        return await handler(request)
    except web.HTTPException as exc:
        # Failing before a websocket is upgraded still produces an ordinary HTTP error.
        if exc.status < 400:
            raise
        return web.Response(status=exc.status, text=exc.text)


def app_origin(request):
    return next((value for value in ORIGINS if urlsplit(value).netloc == request.host), ORIGIN)


async def headers(request, response):
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['Referrer-Policy'] = 'no-referrer'
    if request.path.startswith('/store-apps/_studio/'):
        policy = "; media-src blob:; connect-src blob:" if request.query.get('documents') == '1' else ''
        response.headers['Content-Security-Policy'] = (
            "sandbox allow-scripts; default-src 'none'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; "
            "font-src data:; img-src data: blob:; base-uri 'none'; frame-ancestors 'self'" + policy)
        response.headers['Access-Control-Allow-Origin'] = '*'
        response.headers['Cache-Control'] = 'no-store'
        return
    if request.path.startswith('/store-apps/'):
        app_headers(request, response)
        return
    if 'Content-Security-Policy' in response.headers:
        return
    response.headers['Content-Security-Policy'] = (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data: blob:; connect-src 'self' " + ' '.join(
            origin.replace('https:', 'wss:').replace('http:', 'ws:') for origin in sorted(ORIGINS)) +
        "; font-src 'self' data:; frame-src 'self' https:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    )
    if request.path.startswith('/api/') or request.path == '/':
        response.headers['Cache-Control'] = 'no-store'


async def login(request):
    try:
        data = await request.json()
        name, password = data['username'], data['password']
        if not isinstance(name, str) or not isinstance(password, str) or not 0 < len(name) <= 128:
            raise ValueError
        if not 0 < len(password.encode()) <= 1024 or '\0' in password:
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise web.HTTPBadRequest(text='Укажите имя пользователя и пароль')
    now = time.monotonic()
    while GLOBAL_ATTEMPTS and GLOBAL_ATTEMPTS[0] <= now - 60:
        GLOBAL_ATTEMPTS.popleft()
    for account, attempts in list(ACCOUNT_ATTEMPTS.items()):
        while attempts and attempts[0] <= now - 60:
            attempts.popleft()
        if not attempts:
            del ACCOUNT_ATTEMPTS[account]
    if len(GLOBAL_ATTEMPTS) >= 40:
        raise web.HTTPTooManyRequests(text='Слишком много попыток входа')
    attempts = ACCOUNT_ATTEMPTS.setdefault(name, deque())
    if len(attempts) >= 5:
        raise web.HTTPTooManyRequests(text='Повторите вход через минуту')
    attempts.append(now)
    GLOBAL_ATTEMPTS.append(now)

    async with LOGIN_SLOTS:
        token, session = await attach({'username': name, 'password': password, 'token': request.cookies.get(COOKIE)})
    profile = await asyncio.shield(session.call({'operation': 'profile', 'action': 'get'}))
    response = web.json_response({**session.user, **profile})
    set_session_cookie(response, token)
    return response


def set_session_cookie(response, token):
    response.set_cookie(COOKIE, token, httponly=True, secure=ORIGIN.startswith('https:'),
                        samesite='Strict', max_age=COOKIE_AGE, path='/')


async def attach(data):
    writer = None
    try:
        async with asyncio.timeout(18):
            reader, writer = await asyncio.open_unix_connection(SOCKET, limit=LIMIT + 1)
            result = await send(reader, writer, data)
        if 'error' in result:
            raise web.HTTPUnauthorized(text=result['error'])
        if 'unavailable' in result:
            raise web.HTTPServiceUnavailable(text=result['unavailable'])
        token = result['token']
        if result.get('attached'):
            current = SESSIONS.get(token)
            if current and not current.writer.is_closing():
                current.locked = result.get('locked', False)
                return token, current
            raise web.HTTPServiceUnavailable(text='Сеанс переподключается')
        user = result['ok']
        account = getpwnam(user['username'])
        name = hashlib.sha256(account.pw_name.encode()).hexdigest()[:20]
        credentials = packages.PACKAGES / '.yandex-music' / f'{account.pw_uid}-{name}.json'
        current = SESSIONS[token] = Session(reader, writer, user, locked=result.get('locked', False),
                                            music=MusicSession(credentials))
        writer = None
        return token, current
    except (TimeoutError, OSError, ValueError, KeyError):
        raise web.HTTPServiceUnavailable(text='Служба входа недоступна')
    finally:
        if writer:
            writer.close()


def require_session_access(session, allow_locked):
    if session.locked and not allow_locked:
        raise SessionLocked(text='Сеанс заблокирован')
    return session


async def session_for(request, *, allow_locked=False):
    token = request.cookies.get(COOKIE, '')
    if not SESSION_TOKEN.fullmatch(token):
        raise web.HTTPUnauthorized(text='Войдите в систему')
    session = SESSIONS.get(token)
    if session and not session.writer.is_closing() and not session.reader.at_eof():
        return require_session_access(session, allow_locked)
    async with ATTACH_LOCK:
        session = SESSIONS.get(token)
        if session and not session.writer.is_closing() and not session.reader.at_eof():
            return require_session_access(session, allow_locked)
        if session:
            SESSIONS.pop(token, None)
            session.writer.close()
        _, session = await attach({'action': 'resume', 'token': token})
        return require_session_access(session, allow_locked)


async def me(request):
    session = await session_for(request, allow_locked=True)
    if session.locked:
        return web.json_response({key: session.user[key] for key in ('username', 'host', 'workspace')} | {'locked': True})
    profile = await asyncio.shield(session.call({'operation': 'profile', 'action': 'get'}))
    response = web.json_response({**session.user, **profile})
    set_session_cookie(response, request.cookies[COOKIE])
    return response


async def lock_session(request):
    session = await session_for(request, allow_locked=True)
    if not session.locked:
        async def lock():
            await session.call({'operation': 'lock-session'}, cleanup=True)
            session.radio.urls.clear()
            async def close_stream(socket):
                with contextlib.suppress(TimeoutError, ConnectionError, RuntimeError):
                    async with asyncio.timeout(2):
                        await socket.close(code=WSCloseCode.POLICY_VIOLATION, message=b'Session locked')
            await asyncio.gather(*(close_stream(socket) for socket in list(session.streams.values())))
        await asyncio.shield(lock())
    return web.json_response(None)


async def logout(request):
    token = request.cookies.get(COOKIE)
    try:
        session = await session_for(request)
    except web.HTTPUnauthorized:
        pass
    else:
        await asyncio.shield(session.call({'operation': 'exit-session'}))
        SESSIONS.pop(token, None)
        session.writer.close()
    response = web.json_response(None)
    response.del_cookie(COOKIE, path='/')
    return response


async def rpc(request):
    session = await session_for(request)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            raise ValueError
    except ValueError:
        raise web.HTTPBadRequest(text='Некорректный запрос')
    if data.get('operation') == 'wallpapers' and data.get('action') == 'read':
        raise web.HTTPBadRequest(text='Недопустимая операция с обоями')
    if data.get('operation') == 'network-probe':
        return web.json_response(await network_probe(session, data))
    if data.get('operation') == 'app-state' and data.get('action') != 'drop':
        raise web.HTTPBadRequest(text='Недопустимая операция со снимком состояния')
    if data.get('operation') == 'media' and data.get('action') == 'default':
        return web.json_response(await default_media(session, data.get('path')))
    if data.get('operation') in ('audio', 'library', 'exit-session', 'lock-session', 'icmp-probe', 'journal') or (data.get('operation') == 'media' and data.get('action') not in ('open', 'release', 'retain')):
        raise web.HTTPBadRequest(text='Недопустимая операция')
    if data.get('operation') == 'upload' and data.get('action') not in ('start', 'finish', 'cancel'):
        raise web.HTTPBadRequest(text='Недопустимая операция загрузки')
    result = await applications(session) if data.get('operation') == 'apps' else await asyncio.shield(session.call(data))
    return web.json_response(result)


async def network_probe(session, data):
    action = data.get('action')
    target = data.get('target')
    if (action not in ('http', 'icmp') or not isinstance(target, str) or not 0 < len(target) < 512
            or any(c.isspace() or ord(c) < 32 for c in target)):
        raise web.HTTPBadRequest(text='Некорректный адрес проверки')
    try:
        if action == 'http':
            address = urlsplit(target)
            if address.scheme not in ('http', 'https') or not address.hostname or address.username is not None:
                raise ValueError
        elif not re.fullmatch(r'[A-Za-z0-9:][A-Za-z0-9.:-]{0,252}', target):
            raise ValueError
    except ValueError:
        raise web.HTTPBadRequest(text='Некорректный адрес проверки') from None

    now = time.monotonic()
    session.probes = {key: (stamp, task) for key, (stamp, task) in session.probes.items()
                      if not task.done() or now - stamp < 4}
    key = action, target
    if key not in session.probes:
        if sum(kind == action for kind, _ in session.probes) >= 32:
            raise web.HTTPTooManyRequests(text='Подождите перед следующей проверкой')
        session.probes[key] = now, asyncio.create_task(run_probe(session, action, target))
    return await asyncio.shield(session.probes[key][1])


async def run_probe(session, action, target):
    async with session.probe_slots[action]:
        try:
            return await check_probe(session, action, target)
        except (ClientError, TimeoutError):
            return {'ok': False}
        except ValueError:
            raise web.HTTPBadRequest(text='Некорректный адрес проверки') from None


async def check_probe(session, action, target):
    if action == 'http':
        started = time.monotonic()
        async with ClientSession(timeout=ClientTimeout(total=3)) as client:
            async with client.get(target, allow_redirects=False) as response:
                return {'ok': 200 <= response.status < 400, 'status': response.status,
                        'milliseconds': round((time.monotonic() - started) * 1000)}
    operation = {'operation': 'icmp-probe'}
    probe = await session.call({**operation, 'action': 'start', 'target': target})
    if 'missing' in probe:
        return probe
    operation['id'] = probe['id']
    try:
        async with asyncio.timeout(3):
            while True:
                result = await asyncio.shield(session.call({**operation, 'action': 'get'}))
                if result is not None:
                    return result
                await asyncio.sleep(.12)
    finally:
        with contextlib.suppress(web.HTTPException):
            await asyncio.shield(session.call({**operation, 'action': 'close'}))


async def project_action(session, data):
    name = hashlib.sha256(session.user['username'].encode()).hexdigest()
    folder = packages.PACKAGES / '.studio' / name
    try:
        return await asyncio.to_thread(studio.execute, folder, data)
    except (OSError, sqlite3.Error):
        if data.get('action') == 'apps':
            return []
        raise web.HTTPServiceUnavailable(text='Studio storage is unavailable') from None
    except (ValueError, RecursionError) as error:
        raise web.HTTPBadRequest(text=str(error)) from None


async def studio_api(request):
    session = await session_for(request)
    if request.method == 'GET':
        data = {'action': 'run', 'id': request.match_info['id']}
    else:
        data = await request.json()
        if not isinstance(data, dict):
            raise web.HTTPBadRequest()
    return web.json_response(await project_action(session, data))


async def applications(session):
    result = await asyncio.shield(session.call({'operation': 'apps'}))
    result.extend(web_applications())
    shortcuts = await asyncio.shield(session.call({'operation': 'desktop-shortcuts', 'action': 'list'}))
    for shortcut in shortcuts:
        if shortcut['kind'] == 'web':
            url = shortcut['target']
            identifier = hashlib.sha256(url.encode()).hexdigest()[:24]
            try:
                result.append(web_application(shortcut['label'], url, f'web:personal:{identifier}'))
            except ValueError:
                continue
    result.extend(await installed_apps(session))
    result.extend(await project_action(session, {'action': 'apps'}))
    return sorted(result, key=lambda app: app['name'].casefold())


async def upload_chunk(request):
    session = await session_for(request)
    identifier = request.match_info['identifier']
    offset = request.headers.get('X-Upload-Offset', '')
    if not UPLOAD_ID.fullmatch(identifier) or not offset.isascii() or not offset.isdecimal() or len(offset) > 20:
        raise web.HTTPBadRequest(text='Некорректная часть загружаемого файла')
    if request.content_length and request.content_length > UPLOAD_CHUNK:
        raise web.HTTPRequestEntityTooLarge(max_size=UPLOAD_CHUNK, actual_size=request.content_length)
    data = await request.read()
    if len(data) > UPLOAD_CHUNK:
        raise web.HTTPRequestEntityTooLarge(max_size=UPLOAD_CHUNK, actual_size=len(data))
    result = await asyncio.shield(session.call({'operation': 'upload', 'action': 'chunk', 'id': identifier,
                                               'offset': int(offset), 'content': base64.b64encode(data).decode('ascii')}))
    return web.json_response(result)


async def library_records(session):
    records = await asyncio.shield(session.call({'operation': 'library', 'action': 'list'}))
    valid = {}
    for raw in records:
        with contextlib.suppress(ValueError):
            app = packages.release(raw) if isinstance(raw, dict) and raw.get('runtime') == 2 else packages.metadata(raw)
            valid[app['id']] = app
    return valid


async def installed_apps(session):
    return [store_app_entry(packages.metadata(app)) for identifier, app in (await library_records(session)).items()
            if identifier not in packages.RETIRED]


def store_app_entry(manifest):
    identifier = manifest['id']
    return {**store_display_metadata(manifest), 'id': f'store:{identifier}', 'terminal': False, 'store': True,
            'url': f'/api/store/run/{identifier}'}


def store_display_metadata(manifest):
    if manifest.get('icon') and not manifest['icon'].startswith('data:'):
        return {**manifest, 'icon': f"/api/store/icon/{manifest['id']}/{manifest['version']}"}
    return manifest


async def store_icon(request):
    await session_for(request)
    identifier, version = request.match_info['id'], request.match_info['version']
    if (not packages.APP_ID.fullmatch(identifier) or identifier in packages.RETIRED
            or not packages.VERSION.fullmatch(version)):
        raise web.HTTPNotFound()
    try:
        content_type, data = await packages.load_icon(identifier, version)
    except (FileNotFoundError, ValueError):
        raise web.HTTPNotFound() from None
    except (ClientError, TimeoutError, OSError):
        raise web.HTTPBadGateway() from None
    return web.Response(body=data, content_type=content_type, headers={
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Content-Security-Policy': "sandbox; default-src 'none'; frame-ancestors 'none'",
    })


def needs_file_permission_update(app):
    # First releases of the bundled apps to declare the file access they use.
    first = {'media-player': (1, 2, 11), 'binary-editor': (1, 2, 3), 'doom': (1, 2, 3),
             'markdown-editor': (1, 1, 3), 'model-viewer': (1, 0, 4), 'notepad': (1, 0, 7), 'paint': (1, 0, 7)}
    minimum = first.get(app['id'])
    return minimum is not None and packages.version_key(app) < minimum


async def default_media(session, path):
    if not isinstance(path, str) or not path.startswith('/') or not media_type(path):
        return None
    records = await library_records(session)
    for app in records.values():
        if app['id'] in packages.RETIRED:
            continue
        # A local manifest can also come from an installation made by an older CLD/OS version.
        with contextlib.suppress(OSError, ValueError, web.HTTPException):
            if app.get('mediaHandler') or (app['id'] == 'media-player' and needs_file_permission_update(app)):
                manifest = await prepare_store_app(session, app)
            elif app.get('runtime') == 2 and packages.installed(app):
                manifest = packages.read_manifest(app['id'], app['version'])
            else:
                continue
            if not manifest.get('mediaHandler'):
                continue
            file = await asyncio.shield(session.call({'operation': 'media', 'action': 'open', 'path': path}))
            return {'app': store_app_entry(manifest), 'file': file}
    return None


async def store(request):
    session = await session_for(request)
    if request.method == 'POST':
        try:
            data = await request.json()
            identifier = data['id']
            if not isinstance(identifier, str) or not packages.APP_ID.fullmatch(identifier):
                raise ValueError
            if data['action'] == 'remove':
                await asyncio.shield(session.call({'operation': 'library', 'action': 'remove', 'id': identifier}))
            elif data['action'] == 'install':
                catalog = await packages.catalog()
                app = next((app for app in catalog if app['id'] == identifier and app['version'] == data.get('version')), None)
                if app is None:
                    raise web.HTTPConflict(text='Доступна другая версия. Обновите каталог.')
                await packages.install(app)
                await asyncio.shield(session.call({'operation': 'library', 'action': 'install', 'app': app}))
            else:
                raise ValueError
        except (ValueError, TypeError, KeyError):
            raise web.HTTPBadRequest(text='Некорректная операция магазина')
        return web.json_response(await installed_apps(session))
    try:
        available = [store_display_metadata(packages.metadata(app)) for app in await packages.catalog()]
        unavailable = False
    except web.HTTPBadGateway:
        available = []
        unavailable = True
    return web.json_response({'available': available, 'installed': await installed_apps(session), 'unavailable': unavailable})


async def prepare_store_app(session, app):
    identifier = app['id']
    needs_update = app.get('runtime') != 2 or needs_file_permission_update(app)
    if not needs_update and not packages.installed(app):
        try:
            await packages.install(app)
        except packages.PackageMissing:
            needs_update = True
    if needs_update:
        candidate = await packages.migration(app)
        if not candidate:
            raise web.HTTPConflict(text='Для этого приложения пока нет установочного пакета')
        await packages.install(candidate)
        await asyncio.shield(session.call({'operation': 'library', 'action': 'upgrade',
                                           'from': app['version'], 'app': candidate}))
        app = (await library_records(session)).get(identifier)
        if not app or app.get('runtime') != 2 or needs_file_permission_update(app):
            raise web.HTTPConflict(text='Список установленных приложений изменился')
        if not packages.installed(app):
            await packages.install(app)
    try:
        return packages.read_manifest(identifier, app['version'])
    except (OSError, ValueError) as error:
        raise web.HTTPBadGateway(text='Не удалось прочитать манифест приложения') from error


async def run_store_app(request):
    session = await session_for(request)
    identifier = request.match_info['id']
    if not packages.APP_ID.fullmatch(identifier) or identifier in packages.RETIRED:
        raise web.HTTPNotFound(text='Приложение не установлено')
    app = (await library_records(session)).get(identifier)
    if not app:
        raise web.HTTPNotFound(text='Приложение не установлено')
    manifest = await prepare_store_app(session, app)
    if target := manifest.get('webUrl'):
        try:
            web_application(manifest['name'], target, identifier)
        except ValueError as error:
            raise web.HTTPBadGateway(text='Некорректный адрес веб-приложения') from error
    return web.json_response({'entry': f"/store-apps/{identifier}/{manifest['version']}/index.html",
                              'permissions': manifest.get('permissions', []),
                              **({'webUrl': target} if target else {})})


async def yandex_music_command(request):
    session = await session_for(request)
    try:
        data = await request.json()
    except ValueError:
        raise web.HTTPBadRequest(text='Invalid Yandex Music request') from None
    if not isinstance(data, dict):
        raise web.HTTPBadRequest(text='Invalid Yandex Music request')
    try:
        async with asyncio.timeout(25):
            return web.json_response(await session.music.command(data))
    except TimeoutError:
        raise web.HTTPGatewayTimeout(text='Yandex Music did not respond in time') from None


async def yandex_music_audio(request):
    key = request.match_info['key']
    if not CAPABILITY.fullmatch(key):
        raise web.HTTPNotFound()
    for session in SESSIONS.values():
        if session.locked or session.writer.is_closing():
            continue
        if url := session.music.audio_url(key):
            return await relay_audio(request, url, session.music.audio_slots,
                                     lambda: not session.locked and not session.writer.is_closing()
                                     and session.music.audio_url(key) == url)
    raise web.HTTPNotFound()


async def radio_open(request):
    session = await session_for(request)
    try:
        data = await request.json()
        if data['action'] != 'radio-stream':
            account = getpwnam(session.user['username'])
            stations = await asyncio.to_thread(radio_stream.station_library, packages.PACKAGES,
                                               account.pw_uid, account.pw_name, data)
            return web.json_response(stations)
        url = radio_stream.address(data['url'])
        if url.scheme != 'http':
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise web.HTTPBadRequest(text='Invalid radio request') from None
    return web.json_response({'path': session.radio.grant(url)})


async def radio_audio(request):
    key = request.match_info['key']
    if not re.fullmatch(r'[A-Za-z0-9_-]{32}', key):
        raise web.HTTPNotFound()
    for session in SESSIONS.values():
        if session.locked or session.writer.is_closing():
            continue
        if url := session.radio.lookup(key):
            return await session.radio.relay(request, url, lambda: not session.locked
                                             and not session.writer.is_closing() and key in session.radio.urls)
    raise web.HTTPNotFound()


def app_headers(request, response):
    origin = app_origin(request)
    identifier = request.match_info.get('id')
    version = request.match_info.get('version')
    scope = f"{origin}/store-apps/{identifier}/{version}/" if (identifier and version and
            packages.APP_ID.fullmatch(identifier) and packages.VERSION.fullmatch(version)) else "'none'"
    extra = {
        'doom': f"; connect-src {scope}; frame-src {scope}; worker-src {scope} blob:",
        'internet-radio': f"; connect-src {scope} https:; worker-src {scope} blob:",
        'irc-client': f"; connect-src {scope} wss:",
        'model-viewer': f"; connect-src {scope} data: blob:",
        'klondike': f"; connect-src {packages.STORE}/v1/scores/",
        'freecell': f"; connect-src {packages.STORE}/v1/scores/",
        'three-four-go': f"; connect-src {packages.STORE}/v1/three-four-go/ "
                         f"{packages.STORE.replace('https://', 'wss://', 1)}/v1/three-four-go/",
    }.get(identifier, f"; connect-src {scope}")
    executable = " 'wasm-unsafe-eval'" if identifier == 'doom' else ''
    media = 'https: blob:' if identifier == 'internet-radio' else "'none'"
    if 'documents' in request.get('store_manifest', {}).get('permissions', []):
        if media == "'none'":
            media = 'blob:'
        extra = extra.replace('; connect-src ', '; connect-src blob: ', 1)
    # The nested game document has an opaque ancestor, so its URL cannot be listed in frame-ancestors.
    ancestors = '' if identifier == 'doom' and request.match_info.get('filename') == 'game.html' else f'; frame-ancestors {origin}'
    artwork = ''
    if identifier == 'yandex-music-95':
        artwork = (' https://avatars.yandex.net https://avatars.mds.yandex.net https://music-avatars.music.yandex.net'
                   ' https://raw.githubusercontent.com/fcensor-data/')
        media = origin + AUDIO_PATH
    popup = ' allow-popups allow-popups-to-escape-sandbox' if identifier == 'yandex-music-95' else ''
    response.headers['Access-Control-Allow-Origin'] = '*'
    response.headers['Content-Security-Policy'] = (
        f"sandbox allow-scripts allow-downloads allow-forms allow-pointer-lock{popup}; default-src 'none'; "
        f"script-src {scope}{executable}; style-src {scope} 'unsafe-inline'; "
        f"img-src {scope} data: blob:{artwork}; font-src {scope} data: blob:; media-src {media}{extra}; "
        f"object-src 'none'; base-uri 'none'; form-action 'none'{ancestors}")
    response.headers['Cache-Control'] = 'public, max-age=31536000, immutable' if response.status < 400 and not request.path.endswith('.html') else 'no-store'


async def store_asset(request):
    identifier, version, filename = (request.match_info[key] for key in ('id', 'version', 'filename'))
    if (not packages.APP_ID.fullmatch(identifier) or identifier in packages.RETIRED or not packages.VERSION.fullmatch(version)
            or any(not part or part.startswith('.') or '\\' in part for part in filename.split('/'))):
        raise web.HTTPNotFound()
    directory = packages.PACKAGES / identifier / version
    path = directory / filename
    if not (directory / '.sha256').is_file() or not path.is_file():
        raise web.HTTPNotFound()
    if filename.endswith('.html'):
        try:
            request['store_manifest'] = packages.read_manifest(identifier, version)
        except (OSError, ValueError) as error:
            raise web.HTTPNotFound() from error
    return web.FileResponse(path)


async def media(request):
    identifier = request.match_info['identifier']
    if not re.fullmatch(r'[A-Za-z0-9_-]{32}', identifier):
        raise web.HTTPNotFound()
    session = await session_for(request)
    try:
        async with asyncio.timeout(65):
            while True:
                if request.transport is None or request.transport.is_closing():
                    return web.Response(status=499)
                info = await asyncio.shield(session.call({'operation': 'media', 'action': 'info', 'id': identifier}))
                if not info.get('pending'):
                    break
                await asyncio.sleep(.15)
    except web.HTTPBadRequest:
        raise web.HTTPNotFound()
    except TimeoutError:
        raise web.HTTPServiceUnavailable(text='Не удалось подготовить медиафайл')
    size = info['size']
    start, stop, status = 0, size, 200
    if 'Range' in request.headers:
        try:
            requested = request.http_range
            if requested.start is not None:
                start = max(0, size + requested.start) if requested.start < 0 else requested.start
            if requested.stop is not None:
                stop = min(size, requested.stop)
            if not 0 <= start < stop <= size:
                raise ValueError
        except (ValueError, OverflowError):
            raise web.HTTPRequestRangeNotSatisfiable(headers={'Content-Range': f'bytes */{size}'})
        status = 206
    response = web.StreamResponse(status=status, headers={'Accept-Ranges': 'bytes', 'Content-Type': info['type'],
        'Content-Length': str(stop - start), 'Cross-Origin-Resource-Policy': 'same-origin'})
    if status == 206:
        response.headers['Content-Range'] = f'bytes {start}-{stop - 1}/{size}'
    await response.prepare(request)
    if request.method == 'GET':
        while start < stop and not session.writer.is_closing():
            try:
                block = await asyncio.shield(session.call({'operation': 'media', 'action': 'read', 'id': identifier,
                                                           'offset': start, 'length': min(stop - start, 262144)}))
                contents = base64.b64decode(block)
                if not contents:
                    break
                await response.write(contents)
                start += len(contents)
            except (OSError, web.HTTPException):
                break
        if start != stop:
            response.force_close()
    return response


def web_applications():
    try:
        with WEB_APPS.open(encoding='utf-8') as stream:
            records = json.load(stream)
    except FileNotFoundError:
        return []
    except (OSError, ValueError):
        raise web.HTTPBadRequest(text='Не удалось прочитать каталог веб-приложений')
    if not isinstance(records, list):
        raise web.HTTPBadRequest(text='Каталог веб-приложений должен содержать список')
    result = []
    for index, record in enumerate(records):
        try:
            result.append(web_application(record['name'], record['url'], f'web:{index}'))
        except (KeyError, TypeError, ValueError, AttributeError):
            raise web.HTTPBadRequest(text=f'Некорректное веб-приложение в позиции {index + 1}')
    return result


def web_application(name, url, identifier):
    address = urlsplit(url)
    shells = [urlsplit(origin) for origin in ORIGINS]
    same_origin = any(address.hostname == shell.hostname and (address.port or 443) == (shell.port or 443) for shell in shells)
    if (address.scheme != 'https' or not address.hostname or address.username is not None or same_origin
            or '\\' in url or any(c.isspace() for c in url) or not isinstance(name, str) or not name.strip()):
        raise ValueError
    return {'id': identifier, 'name': name, 'description': address.hostname, 'terminal': False, 'url': address.geturl()}


async def stream(request):
    session = await session_for(request)
    operation = request.match_info['kind']
    identifier = request.match_info['identifier']
    slot = (operation, identifier)
    if (operation not in ('frame', 'terminal', 'audio') or len(identifier) > 32 or not identifier.isascii()
            or (operation == 'audio' and identifier != 'mix')):
        raise web.HTTPBadRequest(text='Некорректный поток')
    if slot in session.streams or len(session.streams) >= 16:
        raise web.HTTPConflict(text='Поток уже открыт или превышен лимит')
    ws = web.WebSocketResponse(heartbeat=20, max_msg_size=300000, compress=operation == 'terminal')
    session.streams[slot] = ws
    wake = asyncio.Event()
    priority = False
    debug = False
    quality = AdaptiveBitrate()
    patches = operation == 'frame' and request.query.get('patch') == '1'
    video_requested = operation == 'frame' and request.query.get('video') == '1'
    video = video_requested
    acknowledgements = operation == 'frame' and request.query.get('ack') == '1'
    keep_stream_alive = operation == 'frame' and request.query.get('heartbeat') == '1'
    idle_updates = operation == 'frame' and request.query.get('idle') == '1'
    in_flight = deque()
    bytes_in_flight = 0
    frame_timeout = 7
    close_code = WSCloseCode.OK
    sent = 0
    painted = 0
    controls = asyncio.Queue(maxsize=64)
    pending_motion = None
    pointer_actions = ('pointer', 'relative-pointer', 'desktop-pointer')
    keyframe = False
    sound_reader = sound_writer = None
    audio_codec = 'opus' if request.query.get('codec') == 'opus' else 'pcm'
    terminal_offset = request.query.get('offset', '0')
    terminal_offset = int(terminal_offset) if terminal_offset.isdecimal() and len(terminal_offset) < 16 else 0
    terminal_history = request.query.get('history') == '1'

    async def output():
        nonlocal keyframe, sent, bytes_in_flight, terminal_offset, close_code
        version = None
        popups = []
        loop = asyncio.get_running_loop()
        last_frame = -float('inf')
        cursor_sample = -float('inf')
        debug_sample = None
        debug_sent = -float('inf')
        heartbeat = loop.time()
        capture_start = None
        while not ws.closed and not session.writer.is_closing():
            if sound_reader is not None:
                try:
                    async with asyncio.timeout(5):
                        length = int.from_bytes(await sound_reader.readexactly(2), 'big')
                        if length > 3840:
                            raise ValueError('Invalid audio block')
                        if length:
                            await ws.send_bytes(await sound_reader.readexactly(length))
                        elif request.query.get('version') == '2':
                            await ws.send_json({'reset': True})
                except (asyncio.IncompleteReadError, TimeoutError):
                    await ws.send_json({'error': 'Поток звука отключён'})
                    break
                continue
            frame_start = loop.time()
            wake.clear()
            if operation == 'frame':
                fps = quality.quality.fps
                age = frame_start - in_flight[0][2] if in_flight else 0
                if quality.adjust(frame_start, fps, len(in_flight), age):
                    keyframe = True
            if in_flight and frame_start - in_flight[0][2] >= frame_timeout:
                close_code = WSCloseCode.TRY_AGAIN_LATER
                break
            if keep_stream_alive and frame_start - heartbeat >= 4:
                async with asyncio.timeout(frame_timeout):
                    await ws.send_json({'alive': True})
                heartbeat = frame_start
            if acknowledgements and (bytes_in_flight >= 384 * 1024 or len(in_flight) >= 12):
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(wake.wait(), .25)
                continue
            if keyframe:
                version = None
                keyframe = False
                capture_start = None
            if operation == 'frame' and capture_start is None:
                capture_start = frame_start
            sample = {'operation': operation, 'action': 'read', 'id': identifier, 'known': version, 'patches': patches,
                      'video': video, 'foreground': priority}
            if operation == 'terminal':
                sample['offset'] = terminal_offset
            else:
                sample['quality'] = {'fps': fps, 'depth': quality.quality.depth, 'bitrate': quality.bitrate,
                                     'adaptive': quality.quality.adaptive}
            if debug and frame_start - cursor_sample >= .1:
                cursor_sample = frame_start
                sample['debugPointer'] = True
            data = await asyncio.shield(session.call(sample))
            if sample.pop('debugPointer', False) and debug:
                current_debug = {'cursor': data.get('cursor'), 'bitrate': quality.bitrate}
                if current_debug != debug_sample or frame_start - debug_sent >= 2:
                    debug_sample = current_debug
                    debug_sent = frame_start
                    async with asyncio.timeout(frame_timeout):
                        await ws.send_json(current_debug)
            if operation == 'frame':
                # A frame that takes longer than one short poll can still be sent in this interval.
                deadline = frame_start + 1 / fps
                while data.get('pending') and loop.time() < deadline and not keyframe:
                    await asyncio.sleep(.003 if priority else .006)
                    data = await asyncio.shield(session.call(sample))
            if operation == 'terminal':
                if data['data']:
                    terminal_offset = data.get('offset', terminal_offset)
                    if terminal_history:
                        await ws.send_json({'offset': terminal_offset})
                    await ws.send_bytes(base64.b64decode(data['data']))
                if data['closed']:
                    await ws.send_json({'closed': True})
                    break
                await asyncio.sleep(0.05)
            else:
                if data['popups'] != popups:
                    popups = data['popups']
                    async with asyncio.timeout(frame_timeout):
                        await ws.send_json({'popups': popups})
                version = data['version']
                if keyframe:
                    continue
                if data.get('pending'):
                    # Keep polling a slow capture without starting a new frame interval.
                    await asyncio.sleep(.003 if priority else .006)
                    continue
                idle = idle_updates and version is not None and not data['data']
                if data['data'] or idle:
                    delay = last_frame + 1 / fps - loop.time()
                    if delay > 0:
                        await asyncio.sleep(delay)
                    last_frame = loop.time()
                if data['data']:
                    frame = base64.b64decode(data['data'])
                    if acknowledgements:
                        sent += 1
                        bytes_in_flight += len(frame)
                        in_flight.append((sent, len(frame), loop.time()))
                    quality.sent += 1
                    async with asyncio.timeout(frame_timeout):
                        await ws.send_bytes(frame)
                elif idle:
                    quality.idle = True
                    heartbeat = last_frame
                    async with asyncio.timeout(frame_timeout):
                        await ws.send_json({'idle': True})
                next_frame = capture_start + 1 / quality.quality.fps
                capture_start = None
                while True:
                    remaining = next_frame - loop.time()
                    if remaining <= 0 or keyframe:
                        break
                    with contextlib.suppress(TimeoutError):
                        await asyncio.wait_for(wake.wait(), remaining)
                    wake.clear()

    async def inputs():
        nonlocal priority, keyframe, bytes_in_flight, pending_motion, debug, painted, video
        async for message in ws:
            if message.type == WSMsgType.TEXT and operation != 'audio':
                try:
                    payload = json.loads(message.data)
                    action = payload['action']
                    if acknowledgements and action == 'ack':
                        sequence = payload.get('sequence')
                        if type(sequence) is int and 0 < sequence <= sent:
                            waiting = bytes_in_flight >= 384 * 1024 or len(in_flight) >= 12
                            acknowledged = 0
                            while in_flight and in_flight[0][0] <= sequence:
                                _, size, transmitted = in_flight.popleft()
                                bytes_in_flight -= size
                                acknowledged += 1
                            if acknowledged:
                                progress = payload.get('painted')
                                newly_painted = acknowledged
                                if type(progress) is int and painted <= progress <= sequence:
                                    newly_painted = min(acknowledged, progress - painted)
                                    painted = progress
                                quality.acknowledge(acknowledged, newly_painted, asyncio.get_running_loop().time() - transmitted)
                            if waiting:
                                wake.set()
                        continue
                    if patches and action == 'keyframe':
                        keyframe = True
                        wake.set()
                        continue
                    if video and action == 'video-fallback':
                        video = False
                        keyframe = True
                        quality.reset_sample(asyncio.get_running_loop().time())
                        wake.set()
                        continue
                    if operation == 'frame' and action == 'priority':
                        priority = payload.get('active') is True
                        wake.set()
                        continue
                    if operation == 'frame' and action == 'debug':
                        debug = payload.get('enabled') is True
                        continue
                    if operation == 'frame' and action == 'quality':
                        settings = StreamQuality.read(payload)
                        if settings != quality.quality:
                            quality.configure(settings, asyncio.get_running_loop().time())
                            keyframe = True
                            wake.set()
                        continue
                    allowed = ('write', 'resize') if operation == 'terminal' else (
                        *pointer_actions, 'touch', 'place', 'capture-end', 'key', 'text', 'text-focus', 'focus', 'blur',
                        'resize', 'paste', 'dismiss')
                    if action not in allowed:
                        continue
                    if action == 'text-focus' and (type(payload.get('sequence')) is not int or not 1 <= payload['sequence'] <= 2**31 - 1):
                        continue
                    motion = action in pointer_actions and not payload.get('button')
                    if action == 'relative-pointer' and any(type(payload.get(axis, 0)) is not int or abs(payload.get(axis, 0)) > 32767
                                                            for axis in ('dx', 'dy')):
                        continue
                    if motion and pending_motion is not None:
                        if action == pending_motion['action']:
                            if action == 'relative-pointer':
                                for axis in ('dx', 'dy'):
                                    pending_motion[axis] = max(-32767, min(32767, pending_motion.get(axis, 0) + payload.get(axis, 0)))
                            else:
                                pending_motion.update(payload)
                            continue
                    if motion and controls.full():
                        continue
                    if pending_motion is not None and not motion:
                        pending_motion['_discard'] = True
                    pending_motion = None
                    await controls.put(payload)
                    if motion:
                        pending_motion = payload
                except (ValueError, KeyError, TypeError):
                    continue

    async def apply_input():
        nonlocal pending_motion
        while True:
            payload = await controls.get()
            if pending_motion is payload:
                pending_motion = None
            if payload.pop('_discard', False):
                continue
            with contextlib.suppress(web.HTTPBadRequest):
                result = await asyncio.shield(session.call({**payload, 'operation': 'window' if operation == 'frame' else operation,
                                                            'id': identifier}))
                if payload['action'] == 'text-focus':
                    async with asyncio.timeout(frame_timeout):
                        await ws.send_json({'textFocus': payload['sequence'], 'editable': result is True})
                if operation == 'frame' and (payload['action'] not in (*pointer_actions, 'place') or payload.get('button')):
                    wake.set()

    tasks = []
    audio_open = False
    try:
        await ws.prepare(request)
        if session.locked:
            await ws.close(code=WSCloseCode.POLICY_VIOLATION, message=b'Session locked')
            return ws
        if operation == 'audio':
            try:
                address = await asyncio.shield(session.call({'operation': 'audio', 'action': 'open', 'codec': audio_codec}))
                audio_open = True
                if not isinstance(address, str) or not address.startswith('cld-audio-') or len(address) != 50:
                    raise ValueError('Invalid audio endpoint')
                sound_reader, sound_writer = await asyncio.open_unix_connection('\0' + address, limit=8192)
            except (web.HTTPException, OSError, ValueError) as exc:
                await ws.send_json({'error': getattr(exc, 'text', 'Поток звука отключён')})
                return ws
        tasks = [asyncio.create_task(output()), asyncio.create_task(inputs())]
        if operation != 'audio':
            tasks.append(asyncio.create_task(apply_input()))
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            if failure := task.exception():
                with contextlib.suppress(ConnectionError, TimeoutError):
                    async with asyncio.timeout(2):
                        await ws.send_json({'error': getattr(failure, 'text', 'Поток недоступен')})
        return ws
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if sound_writer:
            sound_writer.close()
        if audio_open and not session.writer.is_closing():
            with contextlib.suppress(web.HTTPException):
                await asyncio.shield(session.call({'operation': 'audio', 'action': 'close'}, cleanup=True))
        if operation == 'frame' and not session.writer.is_closing():
            with contextlib.suppress(web.HTTPException):
                await asyncio.shield(session.call({'operation': 'window', 'action': 'blur', 'id': identifier}, cleanup=True))
                if video_requested:
                    await asyncio.shield(session.call({'operation': 'frame', 'action': 'release', 'id': identifier}, cleanup=True))
        session.streams.pop(slot, None)
        try:
            async with asyncio.timeout(2):
                await ws.close(code=close_code)
        except TimeoutError:
            if request.transport:
                request.transport.close()


async def events(request):
    session = await session_for(request)
    feed = request.match_info['feed']
    if feed == 'logs':
        return await journal_events(request, session)
    feeds = {'desktop': ({'operation': 'desktop'}, .35),
             'mounts': ({'operation': 'mounts'}, 4),
             'apps': ({'operation': 'apps'}, 5)}
    if feed not in feeds:
        raise web.HTTPNotFound()
    if session.subscriptions >= 12:
        raise web.HTTPTooManyRequests()
    query, interval = feeds[feed]
    response = web.StreamResponse(headers={'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no'})
    session.subscriptions += 1
    try:
        await response.prepare(request)
        previous = None
        heartbeat = 0
        while not session.writer.is_closing() and request.transport and not request.transport.is_closing():
            value = await applications(session) if feed == 'apps' else await asyncio.shield(session.call(query))
            if value != previous:
                await response.write(('data: ' + json.dumps(value) + '\n\n').encode())
                previous = value
                heartbeat = time.monotonic()
            elif time.monotonic() - heartbeat > 10:
                await response.write(b': heartbeat\n\n')
                heartbeat = time.monotonic()
            await asyncio.sleep(interval)
    except ConnectionError:
        pass
    except web.HTTPException as exc:
        with contextlib.suppress(ConnectionError):
            kind = 'session-locked' if exc.status == 423 else 'problem'
            await response.write((f'event: {kind}\ndata: ' + json.dumps(exc.text) + '\n\n').encode())
    finally:
        session.subscriptions -= 1
    return response


async def journal_events(request, session):
    if session.subscriptions >= 12:
        raise web.HTTPTooManyRequests()
    session.subscriptions += 1
    identifier = None
    response = web.StreamResponse(headers={'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no'})
    try:
        identifier = await asyncio.shield(session.call({'operation': 'journal', 'action': 'open',
                                                        'unit': request.query.get('unit')}))
        await response.prepare(request)
        heartbeat = 0
        while not session.writer.is_closing() and request.transport and not request.transport.is_closing():
            rows = await asyncio.shield(session.call({'operation': 'journal', 'action': 'read', 'id': identifier}))
            if rows or not heartbeat:
                await response.write(('data: ' + json.dumps(rows, ensure_ascii=False) + '\n\n').encode())
                heartbeat = time.monotonic()
            elif time.monotonic() - heartbeat > 10:
                await response.write(b': heartbeat\n\n')
                heartbeat = time.monotonic()
            await asyncio.sleep(.35)
    except ConnectionError:
        pass
    except web.HTTPException as exc:
        if not response.prepared:
            raise
        with contextlib.suppress(ConnectionError):
            kind = 'session-locked' if exc.status == 423 else 'problem'
            await response.write((f'event: {kind}\ndata: ' + json.dumps(exc.text) + '\n\n').encode())
    finally:
        session.subscriptions -= 1
        if identifier and not session.writer.is_closing():
            with contextlib.suppress(web.HTTPException):
                await asyncio.shield(session.call({'operation': 'journal', 'action': 'close', 'id': identifier}, cleanup=True))
    return response


async def wallpaper(request):
    session = await session_for(request)
    identifier = request.match_info['identifier']
    if not re.fullmatch(r'[a-f0-9]{32}', identifier):
        raise web.HTTPNotFound()
    try:
        contents = await asyncio.shield(session.call({'operation': 'wallpapers', 'action': 'read',
            'id': identifier, 'preview': request.query.get('preview') == '1'}))
    except web.HTTPBadRequest:
        raise web.HTTPNotFound()
    image = base64.b64decode(contents)
    return web.Response(body=image, content_type='image/gif' if image.startswith((b'GIF87a', b'GIF89a')) else 'image/webp')


async def application_state(request):
    session = await session_for(request)
    instance = request.match_info['instance']
    key = request.match_info['key']
    if not INSTANCE.fullmatch(instance) or not KEY.fullmatch(key):
        raise web.HTTPNotFound()
    scope = {'operation': 'app-state', 'instance': instance, 'key': key}
    if request.method == 'PUT':
        if request.content_length and request.content_length > SNAPSHOT_LIMIT:
            raise web.HTTPRequestEntityTooLarge(max_size=SNAPSHOT_LIMIT, actual_size=request.content_length)
        identifier = await asyncio.shield(session.call({**scope, 'action': 'start'}))
        operation = {**scope, 'id': identifier}
        try:
            async for chunk in request.content.iter_chunked(CHUNK):
                await asyncio.shield(session.call({**operation, 'action': 'append',
                    'content': base64.b64encode(chunk).decode('ascii')}))
            await asyncio.shield(session.call({**operation, 'action': 'commit'}))
        finally:
            with contextlib.suppress(web.HTTPException):
                await asyncio.shield(session.call({**operation, 'action': 'abort'}))
        return web.Response(status=204)
    record = await asyncio.shield(session.call({**scope, 'action': 'open'}))
    if not record:
        return web.Response(status=204)
    operation = {**scope, 'id': record['id']}
    response = web.StreamResponse(headers={'Content-Type': 'application/octet-stream',
                                           'Content-Length': str(record['size'])})
    try:
        await response.prepare(request)
        for offset in range(0, record['size'], CHUNK):
            contents = await asyncio.shield(session.call({**operation, 'action': 'read', 'offset': offset}))
            await response.write(base64.b64decode(contents))
    finally:
        with contextlib.suppress(web.HTTPException):
            await asyncio.shield(session.call({**operation, 'action': 'close'}))
    return response


async def health(request):
    return web.json_response({'gateway': 'ok', 'broker_socket': Path(SOCKET).is_socket()})


async def font(request):
    session = await session_for(request)
    identifier = request.match_info['identifier']
    if len(identifier) != 24 or any(ch not in '0123456789abcdef' for ch in identifier):
        raise web.HTTPNotFound()
    info = await asyncio.shield(session.call({'operation': 'fonts', 'action': 'info', 'id': identifier}))
    response = web.StreamResponse(headers={'Content-Type': info['type'], 'Content-Length': str(info['size'])})
    await response.prepare(request)
    offset = 0
    try:
        while offset < info['size']:
            contents = base64.b64decode(await asyncio.shield(session.call(
                {'operation': 'fonts', 'action': 'read', 'id': identifier, 'offset': offset})))
            if not contents:
                response.force_close()
                break
            await response.write(contents)
            offset += len(contents)
    except (ConnectionError, web.HTTPException):
        response.force_close()
    return response


async def index(request):
    return web.FileResponse(DIST / 'index.html')


async def cleanup(app):
    yield
    for session in SESSIONS.values():
        session.writer.close()


if __name__ == '__main__':
    bind = os.getenv('CLD_BIND', '127.0.0.1')
    origin = urlsplit(ORIGIN)
    if os.getuid() == 0 or origin.path or not origin.netloc or origin.username:
        raise SystemExit('Configure an unprivileged gateway and a valid CLD_ORIGIN')
    if origin.scheme != 'https' and not (os.getenv('CLD_TEST_HTTP') == '1' and origin.scheme == 'http'
                                         and origin.hostname in ('localhost', '127.0.0.1')):
        raise SystemExit('CLD_ORIGIN must use HTTPS')
    for extra in ORIGINS - {ORIGIN}:
        address = urlsplit(extra)
        if address.scheme != 'https' or not address.hostname or address.username or address.password or any(
                (address.path, address.query, address.fragment)):
            raise SystemExit('CLD_ADDITIONAL_ORIGINS must contain HTTPS origins')
    context = None
    if cert := os.getenv('CLD_TLS_CERT'):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(cert, os.environ['CLD_TLS_KEY'])
    if context is None and bind not in ('127.0.0.1', '::1') and os.getenv('CLD_TEST_HTTP') != '1':
        raise SystemExit('A non-loopback listener requires a TLS certificate')
    app = web.Application(middlewares=[security], client_max_size=LIMIT)
    app.on_response_prepare.append(headers)
    app.cleanup_ctx.append(cleanup)
    app.add_routes([web.get('/', index), web.get('/health', health), web.get('/api/me', me),
                    web.post('/api/login', login), web.post('/api/logout', logout), web.post('/api/lock', lock_session), web.post('/api/rpc', rpc),
                    web.get('/api/events/{feed}', events), web.get('/api/wallpapers/{identifier}', wallpaper),
                    web.get('/api/app-state/{instance}/{key}', application_state),
                    web.put('/api/app-state/{instance}/{key}', application_state),
                    web.post('/api/upload/{identifier}', upload_chunk),
                    web.get('/api/font/{identifier}', font), web.get('/api/media/{identifier}', media),
                    web.get('/api/store', store), web.post('/api/store', store),
                    web.post('/api/studio', studio_api), web.get('/api/studio/run/{id}', studio_api),
                    web.static('/store-apps/_studio/', DIST / 'studio', follow_symlinks=False),
                    web.get('/api/store/icon/{id}/{version}', store_icon),
                    web.get('/api/store/run/{id}', run_store_app),
                    web.post('/api/store/radio', radio_open),
                    web.get(radio_stream.PATH + '{key}', radio_audio, allow_head=False),
                    web.post('/api/store/yandex-music', yandex_music_command),
                    web.get(AUDIO_PATH + '{key}', yandex_music_audio, allow_head=False),
                    web.get('/store-apps/{id}/{version}/{filename:.+}', store_asset),
                    web.get('/api/stream/{kind}/{identifier}', stream), web.static('/assets', DIST / 'assets')])
    web.run_app(app, host=bind, port=int(os.getenv('CLD_PORT', '8080')), ssl_context=context, access_log=None)
