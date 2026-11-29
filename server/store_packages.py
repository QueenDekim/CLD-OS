"""Download and install verified CLD/OS web application releases."""

import asyncio
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

from aiohttp import ClientError, ClientSession, ClientTimeout, web


STORE = 'https://cld-store.dekimdev.ru'
APP_ID = re.compile(r'[a-z0-9][a-z0-9-]{0,62}')
VERSION = re.compile(r'[0-9]{1,6}(?:\.[0-9]{1,6}){2}')
RETIRED = {'host-administration', 'web-shortcuts', 'card-games'}
MAX_ARCHIVE = 128 * 1024 * 1024
MAX_EXPANDED = 256 * 1024 * 1024
MAX_FILES = 4096
PACKAGES = Path(os.getenv('CLD_APP_PACKAGES', '/var/lib/cld-os/apps'))
INSTALL_SLOTS = asyncio.Semaphore(3)


def metadata(raw):
    if not isinstance(raw, dict):
        raise ValueError('invalid app')
    identifier, version, name, description = (raw.get(key) for key in ('id', 'version', 'name', 'description'))
    if not (all(isinstance(value, str) for value in (identifier, version, name, description)) and
            APP_ID.fullmatch(identifier) and VERSION.fullmatch(version) and 0 < len(name) <= 100 and len(description) <= 500):
        raise ValueError('invalid app metadata')
    return {'id': identifier, 'version': version, 'name': name, 'description': description}


def release(raw):
    app = metadata(raw)
    digest, size = raw.get('sha256'), raw.get('bytes')
    if not (raw.get('runtime') == 2 and isinstance(digest, str) and re.fullmatch('[a-f0-9]{64}', digest)
            and type(size) is int and 0 < size <= MAX_ARCHIVE):
        raise ValueError('invalid package metadata')
    return app | {'sha256': digest, 'bytes': size, 'runtime': 2}


def version_key(app):
    return tuple(map(int, app['version'].split('.')))


async def catalog():
    try:
        async with ClientSession(timeout=ClientTimeout(total=7)) as client:
            async with client.get(f'{STORE}/v1/apps', allow_redirects=False) as response:
                response.raise_for_status()
                if response.status != 200:
                    raise ValueError('unexpected catalog response')
                chunks = bytearray()
                async for part in response.content.iter_chunked(32768):
                    chunks.extend(part)
                    if len(chunks) > 524288:
                        raise ValueError('catalog exceeds limit')
        rows = json.loads(chunks)['apps']
        if not isinstance(rows, list) or len(rows) > 1000:
            raise ValueError('invalid catalog')
        return [release(row) for row in rows if row.get('id') not in RETIRED and row.get('runtime') == 2]
    except (ClientError, TimeoutError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise web.HTTPBadGateway(text='Магазин приложений недоступен') from exc


async def migration(app):
    identifier, current = app['id'], app['version']
    endpoint = f'{STORE}/v1/apps/{identifier}/updates?version={current}'
    try:
        async with ClientSession(timeout=ClientTimeout(total=7)) as client:
            async with client.get(endpoint, allow_redirects=False) as response:
                if response.status == 404:
                    return None
                if response.status != 200:
                    raise ValueError('unexpected update response')
                raw = json.loads(await response.content.readexactly(response.content_length))['update'] if (
                    response.content_length and response.content_length <= 16384) else {}
        if raw and raw.get('runtime') == 2:
            update = release(raw)
            if update['id'] == identifier and version_key(update) > version_key(app):
                return update
        return None
    except (ClientError, TimeoutError, ValueError, asyncio.IncompleteReadError, KeyError, TypeError, AttributeError) as exc:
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
        (destination / '.sha256').write_text(app['sha256'], encoding='ascii')


def installed(app):
    path = PACKAGES / app['id'] / app['version']
    try:
        return (path / 'index.html').is_file() and (path / '.sha256').read_text(encoding='ascii') == app['sha256']
    except FileNotFoundError:
        return False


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
