"""Stages bounded upload chunks and publishes complete files without overwriting."""

import base64
from contextlib import suppress
import ctypes
from dataclasses import dataclass, field
import errno
import os
import re
import secrets
import time
from typing import BinaryIO

UPLOAD_CHUNK = 1024 * 1024
UPLOAD_ID = re.compile(r'[a-f0-9]{32}')


def rename_noreplace(source, destination, directory=-100):
    libc = ctypes.CDLL('libc.so.6', use_errno=True)
    if libc.renameat2(directory, os.fsencode(source), directory, os.fsencode(destination), 1):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), destination)


@dataclass
class Upload:
    directory: int
    stream: BinaryIO
    name: str
    size: int
    temporary: str | None
    written: int = 0
    updated: float = field(default_factory=time.monotonic)

    def close(self):
        with suppress(OSError):
            self.stream.close()
        if self.temporary:
            with suppress(OSError):
                os.unlink(self.temporary, dir_fd=self.directory)
        os.close(self.directory)


class Uploads:
    def __init__(self):
        self.active = {}

    def start(self, identifier, path, size):
        if identifier in self.active or not path.name or path.name == '..' or type(size) is not int or size < 0:
            raise ValueError('Некорректная загрузка файла')
        if len(self.active) >= 8:
            raise ValueError('Слишком много активных загрузок')
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
        try:
            try:
                os.stat(path.name, dir_fd=directory, follow_symlinks=False)
            except FileNotFoundError:
                pass
            else:
                raise FileExistsError(errno.EEXIST, os.strerror(errno.EEXIST), path.name)
            temporary = None
            try:
                descriptor = os.open('.', os.O_TMPFILE | os.O_RDWR | os.O_CLOEXEC, 0o600, dir_fd=directory)
            except OSError as exc:
                if exc.errno not in (errno.EOPNOTSUPP, errno.EINVAL, errno.EISDIR, errno.ENOSYS):
                    raise
                temporary = f'.cld-upload-{secrets.token_hex(16)}'
                descriptor = os.open(temporary, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_CLOEXEC, 0o600, dir_fd=directory)
            self.active[identifier] = Upload(directory, os.fdopen(descriptor, 'w+b'), path.name, size, temporary)
        except BaseException:
            os.close(directory)
            raise

    def cancel(self, identifier):
        if upload := self.active.pop(identifier, None):
            upload.close()

    def prune(self):
        now = time.monotonic()
        for identifier, upload in list(self.active.items()):
            if now - upload.updated > 1800:
                self.cancel(identifier)

    def close(self):
        for identifier in list(self.active):
            self.cancel(identifier)

    def write(self, identifier, offset, encoded):
        upload = self.active.get(identifier)
        data = base64.b64decode(encoded, validate=True)
        if (upload is None or type(offset) is not int or offset != upload.written
                or not 0 < len(data) <= UPLOAD_CHUNK or offset + len(data) > upload.size):
            raise ValueError('Некорректная часть загружаемого файла')
        upload.stream.write(data)
        upload.written += len(data)
        upload.updated = time.monotonic()

    def finish(self, identifier):
        upload = self.active.get(identifier)
        if upload is None or upload.written != upload.size:
            raise ValueError('Загрузка файла не завершена')
        try:
            upload.stream.flush()
            if upload.temporary:
                rename_noreplace(upload.temporary, upload.name, upload.directory)
            else:
                os.link(f'/proc/self/fd/{upload.stream.fileno()}', upload.name, dst_dir_fd=upload.directory, follow_symlinks=True)
        finally:
            self.cancel(identifier)
