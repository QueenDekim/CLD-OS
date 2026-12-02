"""Installed web releases and short-lived handles to user-selected media."""

from contextlib import suppress
from dataclasses import dataclass
import fcntl
import json
import mimetypes
import os
from pathlib import Path
import secrets
import stat
import struct
import subprocess
import tempfile
import time


LIBRARY_LIMIT = 128 * 1024


def media_type(path):
    kind, _ = mimetypes.guess_type(Path(path).name)
    return kind if kind and kind.startswith(('audio/', 'video/')) else None


def library(home, action, data):
    directory = Path(home) / '.local/share/cld-os'
    path = directory / 'web-apps.json'
    if action == 'list' and not path.exists():
        return []
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / '.web-apps.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if path.exists():
            if path.stat().st_size > LIBRARY_LIMIT:
                raise ValueError('Каталог установленных приложений слишком большой')
            records = json.loads(path.read_text(encoding='utf-8'))
            if not isinstance(records, dict):
                raise ValueError('Некорректный каталог приложений')
        else:
            records = {}
        if action == 'list':
            return list(records.values())
        if action in ('install', 'upgrade'):
            app = data['app']
            if action == 'upgrade' and records.get(app['id'], {}).get('version') != data.get('from'):
                return list(records.values())
            if len(records) >= 100 and app['id'] not in records:
                raise ValueError('Установлено слишком много приложений')
            records[app['id']] = app
        elif action == 'remove':
            records.pop(data['id'], None)
        else:
            raise ValueError('Неизвестная операция магазина')
        encoded = json.dumps(records, ensure_ascii=False).encode('utf-8')
        if len(encoded) > LIBRARY_LIMIT:
            raise ValueError('Каталог установленных приложений слишком большой')
        descriptor, temporary = tempfile.mkstemp(prefix='.apps-', dir=directory)
        try:
            with os.fdopen(descriptor, 'wb') as target:
                target.write(encoded)
                target.flush()
                os.fsync(target.fileno())
            os.replace(temporary, path)
        finally:
            Path(temporary).unlink(missing_ok=True)
    return list(records.values())


def fragmented_mp4(handle, total):
    offset = 0
    for _ in range(64):
        header = os.pread(handle, 8, offset)
        if len(header) != 8:
            break
        size, kind = struct.unpack('>I4s', header)
        minimum = 8
        if size == 1:
            extended = os.pread(handle, 8, offset + 8)
            if len(extended) != 8:
                break
            size, = struct.unpack('>Q', extended)
            minimum = 16
        if not minimum <= size <= total - offset:
            break
        if kind == b'moof':
            return True
        offset += size
    return False


@dataclass
class MediaSource:
    handle: int
    kind: str
    size: int
    expires: float | None
    process: subprocess.Popen | None = None
    temporary: Path | None = None
    deadline: float = 0

    def clear_job(self):
        if self.process and self.process.poll() is None:
            self.process.kill()
            self.process.wait()
        if self.temporary:
            with suppress(OSError):
                self.temporary.unlink(missing_ok=True)
        self.process = self.temporary = None

    def close(self):
        self.clear_job()
        os.close(self.handle)

    def prepare(self, destination):
        try:
            self.process = subprocess.Popen([
                'ffmpeg', '-nostdin', '-loglevel', 'error', '-n', '-protocol_whitelist', 'file',
                '-f', 'mov', '-enable_drefs', '0', '-i', f'/proc/self/fd/{self.handle}',
                '-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', str(destination),
            ], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, pass_fds=(self.handle,))
        except OSError:
            return
        self.temporary = destination
        self.deadline = time.monotonic() + 60

    def pending(self, now):
        if not self.process:
            return False
        status = self.process.poll()
        if status is None and now < self.deadline:
            return True
        try:
            if status == 0:
                with suppress(OSError):
                    handle = os.open(self.temporary, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
                    try:
                        info = os.fstat(handle)
                        if stat.S_ISREG(info.st_mode) and info.st_size:
                            os.close(self.handle)
                            self.handle, self.size = handle, info.st_size
                            handle = None
                    finally:
                        if handle is not None:
                            os.close(handle)
        finally:
            self.clear_job()
        return False


class Media:
    def __init__(self, directory):
        self.directory = directory
        self.files = {}

    def close(self):
        for source in self.files.values():
            source.close()
        self.files.clear()

    def call(self, action, data):
        now = time.monotonic()
        for token, source in list(self.files.items()):
            if source.expires is not None and now >= source.expires:
                self.files.pop(token).close()
        if action == 'open':
            path = Path(data['path'])
            kind = media_type(path)
            if not path.is_absolute() or not kind:
                raise ValueError('Выберите аудио- или видеофайл')
            handle = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
            try:
                info = os.fstat(handle)
                if not stat.S_ISREG(info.st_mode) or not info.st_size:
                    raise ValueError('Выберите обычный непустой медиафайл')
                fragmented = kind in ('video/mp4', 'audio/mp4') and fragmented_mp4(handle, info.st_size)
            except (ValueError, OSError):
                os.close(handle)
                raise
            if len(self.files) >= 24:
                oldest = next((key for key, item in self.files.items() if item.expires is not None), None)
                if oldest is None:
                    os.close(handle)
                    raise ValueError('Открыто слишком много медиафайлов')
                self.files.pop(oldest).close()
            token = secrets.token_urlsafe(24)
            source = MediaSource(handle, kind, info.st_size, now + 7200)
            if fragmented and sum(item.pending(now) for item in self.files.values()) < 2:
                source.prepare(self.directory / f'media-{token}.mp4')
            self.files[token] = source
            return {'token': token, 'name': path.name, 'type': kind, 'preparing': source.process is not None}
        token = data['id']
        if action == 'release':
            if released := self.files.pop(token, None):
                released.close()
            return None
        source = self.files[token]
        if action == 'retain':
            source.expires = None
            return None
        if source.expires is not None:
            source.expires = now + 7200
        if source.pending(now):
            return {'pending': True}
        if action == 'info':
            return {'type': source.kind, 'size': source.size}
        if action == 'read':
            offset, length = int(data['offset']), int(data['length'])
            if not (0 <= offset <= source.size and 0 < length <= 262144):
                raise ValueError('Недопустимый диапазон медиафайла')
            return os.pread(source.handle, length, offset)
        raise ValueError('Неизвестная операция медиафайла')
