"""Download and install verified CLD/OS web application releases."""

import asyncio
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from zipfile import BadZipFile, ZipFile

from aiohttp import ClientError, ClientSession, ClientTimeout, web


STORE = 'https://cld-store.dekimdev.ru'
APP_ID = re.compile(r'[a-z0-9][a-z0-9-]{0,62}')
VERSION = re.compile(r'[0-9]{1,6}(?:\.[0-9]{1,6}){2}')
PNG_ICON = re.compile(r'data:image/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}')
ICON_NAME = re.compile(r'[A-Z][A-Za-z0-9]{0,63}')
ICON_PATH = re.compile(r'(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.png')
ICON_LIMIT = 128 * 1024
ICON_SIGNATURES = {'image/png': b'\x89PNG\r\n\x1a\n', 'image/svg+xml': b'<svg '}
RETIRED = {'host-administration', 'web-shortcuts', 'card-games'}
CATEGORIES = frozenset(('AudioVideo', 'Development', 'Education', 'Game', 'Graphics', 'HealthFitness',
                        'Network', 'Office', 'Science', 'Settings', 'System', 'Utility'))
MAX_ARCHIVE = 128 * 1024 * 1024
MAX_EXPANDED = 256 * 1024 * 1024
MAX_FILES = 4096
PACKAGES = Path(os.getenv('CLD_APP_PACKAGES', '/var/lib/cld-os/apps'))
INSTALL_SLOTS = asyncio.Semaphore(3)


class PackageMissing(web.HTTPNotFound):
    pass


def icon_asset(value):
    if isinstance(value, str) and len(value) <= 255:
        if ICON_NAME.fullmatch(value):
            return f'react95-icons/{value}.svg', 'image/svg+xml'
        if ICON_PATH.fullmatch(value):
            return value, 'image/png'
    raise ValueError('invalid app icon')


def validate_icon(data, content_type):
    if len(data) > ICON_LIMIT or not data.startswith(ICON_SIGNATURES[content_type]):
        raise ValueError('invalid icon asset')


def credit_profile(profile):
    if not isinstance(profile, dict):
        raise ValueError('invalid credit profile')
    label, url = profile.get('name'), profile.get('url')
    if (not isinstance(label, str) or not label.strip() or len(label) > 100 or any(ord(char) < 32 for char in label)
            or not isinstance(url, str) or not url.startswith('https://') or len(url) > 512
            or '\\' in url or any(char.isspace() or ord(char) < 32 for char in url)):
        raise ValueError('invalid credit profile')
    parsed = urlsplit(url)
    if (not parsed.hostname or parsed.username is not None or parsed.password is not None
            or parsed.path in ('', '/') or parsed.query or parsed.fragment or parsed.port == 0):
        raise ValueError('invalid credit profile')
    return {'name': label, 'url': url}


def metadata(raw):
    if not isinstance(raw, dict):
        raise ValueError('invalid app')
    identifier, version, name, description = (raw.get(key) for key in ('id', 'version', 'name', 'description'))
    if not (all(isinstance(value, str) for value in (identifier, version, name, description)) and
            APP_ID.fullmatch(identifier) and VERSION.fullmatch(version) and 0 < len(name) <= 100 and len(description) <= 500):
        raise ValueError('invalid app metadata')
    app = {'id': identifier, 'version': version, 'name': name, 'description': description}
    if 'categories' in raw:
        categories = raw['categories']
        if (not isinstance(categories, list) or not categories or len(categories) > len(CATEGORIES)
                or any(not isinstance(value, str) or value not in CATEGORIES for value in categories)
                or len(categories) != len(set(categories))):
            raise ValueError('invalid app categories')
        app['categories'] = categories
    if 'author' in raw:
        app['author'] = credit_profile(raw['author'])
    if 'coauthors' in raw:
        coauthors = raw['coauthors']
        if not isinstance(coauthors, list) or not 1 <= len(coauthors) <= 16:
            raise ValueError('invalid app coauthors')
        app['coauthors'] = [credit_profile(profile) for profile in coauthors]
    if 'permissions' in raw:
        if raw['permissions'] not in ([], ['documents']):
            raise ValueError('invalid app permissions')
        app['permissions'] = raw['permissions']
    if 'mediaHandler' in raw:
        if raw['mediaHandler'] is not True or 'documents' not in app.get('permissions', []):
            raise ValueError('media handler requires document permission')
        app['mediaHandler'] = True
    if 'icon' in raw:
        icon = raw['icon']
        # Already installed releases can still carry the previous inline icon format.
        if not (isinstance(icon, str) and len(icon) <= 16000 and PNG_ICON.fullmatch(icon)):
            icon_asset(icon)
        app['icon'] = icon
    if 'webUrl' in raw:
        url = raw['webUrl']
        if (not isinstance(url, str) or not url.startswith('https://') or len(url) > 512 or '\\' in url
                or any(char.isspace() or ord(char) < 32 for char in url) or app.get('permissions')):
            raise ValueError('invalid web shortcut')
        target = urlsplit(url)
        if not target.hostname or target.username is not None or target.password is not None or target.port == 0:
            raise ValueError('invalid web shortcut')
        app['webUrl'] = url
    return app


def release(raw):
    app = metadata(raw)
    digest, size = raw.get('sha256'), raw.get('bytes')
    if not (raw.get('runtime') == 2 and isinstance(digest, str) and re.fullmatch('[a-f0-9]{64}', digest)
            and type(size) is int and 0 < size <= MAX_ARCHIVE):
        raise ValueError('invalid package metadata')
    return app | {'sha256': digest, 'bytes': size, 'runtime': 2}


def version_key(app):
    return tuple(map(int, app['version'].split('.')))


async def read_limited(response, limit):
    chunks = bytearray()
    async for part in response.content.iter_chunked(32768):
        chunks.extend(part)
        if len(chunks) > limit:
            raise ValueError('store response exceeds limit')
    return bytes(chunks)


async def read_json(response, limit):
    return json.loads(await read_limited(response, limit))


async def catalog():
    try:
        async with ClientSession(timeout=ClientTimeout(total=7)) as client:
            async with client.get(f'{STORE}/v1/apps', params={'icons': 'assets'}, allow_redirects=False) as response:
                response.raise_for_status()
                if response.status != 200:
                    raise ValueError('unexpected catalog response')
                rows = (await read_json(response, 524288))['apps']
        if not isinstance(rows, list) or len(rows) > 1000:
            raise ValueError('invalid catalog')
        return [release(row) for row in rows if row.get('id') not in RETIRED and row.get('runtime') == 2]
    except (ClientError, TimeoutError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise web.HTTPBadGateway(text='Магазин приложений недоступен') from exc


async def migration(app):
    identifier, current = app['id'], app['version']
    endpoint = f'{STORE}/v1/apps/{identifier}/updates'
    try:
        async with ClientSession(timeout=ClientTimeout(total=7)) as client:
            async with client.get(endpoint, params={'version': current, 'icons': 'assets'}, allow_redirects=False) as response:
                if response.status == 404:
                    return None
                if response.status != 200:
                    raise ValueError('unexpected update response')
                raw = (await read_json(response, 16384))['update']
        if raw and raw.get('runtime') == 2:
            update = release(raw)
            if update['id'] == identifier and version_key(update) > version_key(app):
                return update
        return None
    except (ClientError, TimeoutError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise web.HTTPBadGateway(text='Магазин приложений недоступен') from exc


def extract(archive, destination, app):
    with ZipFile(archive) as source:
        entries = source.infolist()
        if len(entries) > MAX_FILES or sum(entry.file_size for entry in entries) > MAX_EXPANDED:
            raise ValueError('package exceeds limits')
        names = set()
        for entry in entries:
            relative = PurePosixPath(entry.filename)
            mode = stat.S_IFMT(entry.external_attr >> 16)
            if (relative.is_absolute() or not relative.parts or '..' in relative.parts or '\\' in entry.filename or
                    relative.as_posix() != entry.filename.rstrip('/') or relative in names or
                    relative.parts[0].startswith('.') or mode not in (0, stat.S_IFREG, stat.S_IFDIR)):
                raise ValueError('invalid package path')
            names.add(relative)
            path = destination.joinpath(*relative.parts)
            if entry.is_dir():
                path.mkdir(parents=True, exist_ok=True)
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                with source.open(entry) as file, path.open('xb') as output:
                    while chunk := file.read(65536):
                        output.write(chunk)
        manifest = destination / 'manifest.json'
        if (not (destination / 'index.html').is_file() or not manifest.is_file() or manifest.stat().st_size > 16384):
            raise ValueError('missing package entry')
        installed = json.loads(manifest.read_text(encoding='utf-8'))
        if metadata(installed) != metadata(app) or installed.get('runtime') != app['runtime']:
            raise ValueError('package manifest mismatch')
        if (icon := installed.get('icon')) and not icon.startswith('data:'):
            file, content_type = icon_asset(icon)
            with (destination / file).open('rb') as handle:
                validate_icon(handle.read(ICON_LIMIT + 1), content_type)
        (destination / '.sha256').write_text(app['sha256'], encoding='ascii')


def installed(app):
    path = PACKAGES / app['id'] / app['version']
    try:
        return (path / 'index.html').is_file() and (path / '.sha256').read_text(encoding='ascii') == app['sha256']
    except FileNotFoundError:
        return False


def read_manifest(identifier, version):
    if not APP_ID.fullmatch(identifier) or not VERSION.fullmatch(version):
        raise ValueError('invalid package identity')
    directory = PACKAGES / identifier / version
    with (directory / 'manifest.json').open('rb') as file:
        data = file.read(16385)
    if len(data) > 16384:
        raise ValueError('package manifest exceeds size limit')
    raw = json.loads(data)
    app = metadata(raw)
    if app['id'] != identifier or app['version'] != version or raw.get('runtime') != 2:
        raise ValueError('package manifest mismatch')
    return app


async def load_icon(identifier, version):
    directory = PACKAGES / identifier / version
    if (directory / '.sha256').is_file():
        manifest = read_manifest(identifier, version)
        file, content_type = icon_asset(manifest.get('icon'))
        with (directory / file).open('rb') as handle:
            data = handle.read(ICON_LIMIT + 1)
    else:
        url = f'{STORE}/v1/apps/{identifier}/versions/{version}/icon'
        async with ClientSession(timeout=ClientTimeout(total=7)) as client:
            async with client.get(url, allow_redirects=False) as response:
                if response.status == 404:
                    raise FileNotFoundError
                content_type = response.content_type
                if response.status != 200 or content_type not in ICON_SIGNATURES:
                    raise ValueError('unexpected icon response')
                data = await read_limited(response, ICON_LIMIT)
    validate_icon(data, content_type)
    return content_type, data


async def install(app):
    identifier, version = app['id'], app['version']
    try:
        async with INSTALL_SLOTS:
            if installed(app):
                return
            parent = PACKAGES / identifier
            parent.mkdir(parents=True, exist_ok=True)
            with TemporaryDirectory(prefix='.install-', dir=parent) as temporary:
                root = Path(temporary)
                archive = root / 'package.zip'
                endpoint = f'{STORE}/v1/apps/{identifier}/versions/{version}/download'
                digest = hashlib.sha256()
                total = 0
                async with ClientSession(timeout=ClientTimeout(total=120, sock_read=15)) as client:
                    async with client.get(endpoint, allow_redirects=False) as response:
                        if response.status == 404:
                            raise PackageMissing(text='Версия приложения удалена из магазина')
                        if response.status != 200 or response.content_length not in (None, app['bytes']):
                            raise ValueError('unexpected package response')
                        with archive.open('wb') as target:
                            async for part in response.content.iter_chunked(65536):
                                total += len(part)
                                if total > app['bytes']:
                                    raise ValueError('package exceeds advertised size')
                                digest.update(part)
                                target.write(part)
                if total != app['bytes'] or digest.hexdigest() != app['sha256']:
                    raise ValueError('package checksum mismatch')
                extracted = root / 'app'
                extraction = asyncio.create_task(asyncio.to_thread(extract, archive, extracted, app))
                try:
                    await asyncio.shield(extraction)
                except asyncio.CancelledError:
                    await extraction
                    raise
                try:
                    extracted.rename(parent / version)
                except OSError:
                    if not installed(app):
                        raise
    except (OSError, ClientError, TimeoutError, ValueError, BadZipFile, RuntimeError, NotImplementedError) as exc:
        raise web.HTTPBadGateway(text='Не удалось установить пакет приложения') from exc
