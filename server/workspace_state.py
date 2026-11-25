"""Store opaque application snapshots for the lifetime of one workspace."""

import os
from pathlib import Path
import re
import secrets
import tempfile
import time


CHUNK = 256 * 1024
SNAPSHOT_LIMIT = 48 * 1024 * 1024
WORKSPACE_LIMIT = 192 * 1024 * 1024
INSTANCE = re.compile(r'[a-zA-Z0-9_-]{1,90}')
KEY = re.compile(r'[a-zA-Z0-9_-]{1,64}')


class WorkspaceState:
    def __init__(self, directory):
        self.directory = Path(directory) / 'application-state'
        self.files = {}
        self.writers = {}
        self.readers = {}

    def call(self, action, data):
        now = time.monotonic()
        for handles in (self.writers, self.readers):
            for identifier, (source, deadline, *_) in list(handles.items()):
                if deadline <= now:
                    handles.pop(identifier)
                    source.close()
        instance = data.get('instance')
        key = data.get('key')
        if action in ('open', 'start', 'drop'):
            if not isinstance(instance, str) or not INSTANCE.fullmatch(instance):
                raise ValueError('Некорректное окно приложения')
            if action == 'drop':
                for record in list(self.files):
                    if record[0] == instance:
                        self.files.pop(record)[1].close()
                for identifier, (source, _, record, _) in list(self.writers.items()):
                    if record[0] == instance:
                        self.writers.pop(identifier)
                        source.close()
                return None
            if not isinstance(key, str) or not KEY.fullmatch(key):
                raise ValueError('Некорректный ключ состояния приложения')
            address = (instance, key)
            identifier = secrets.token_hex(16)
            if action == 'open':
                if address not in self.files:
                    return None
                if len(self.readers) >= 32:
                    raise ValueError('Открыто слишком много снимков состояния')
                stamp, current, size = self.files[address]
                self.readers[identifier] = (os.fdopen(os.dup(current.fileno()), 'rb'), now + 30, size)
                return {'id': identifier, 'size': size, 'updated': stamp}
            if len(self.writers) >= 8:
                raise ValueError('Слишком много операций сохранения')
            self.directory.mkdir(mode=0o700, exist_ok=True)
            self.writers[identifier] = (tempfile.TemporaryFile(dir=self.directory), now + 90, address, time.monotonic_ns())
            return identifier
        identifier = data['id']
        if action == 'close':
            record = self.readers.pop(identifier, None)
            if record:
                record[0].close()
            return None
        if action == 'abort':
            record = self.writers.pop(identifier, None)
            if record:
                record[0].close()
            return None
        if action == 'read':
            source, _, size = self.readers[identifier]
            offset = data.get('offset')
            if type(offset) is not int or not 0 <= offset < size:
                raise ValueError('Недопустимая позиция снимка состояния')
            self.readers[identifier] = (source, now + 30, size)
            return os.pread(source.fileno(), CHUNK, offset)
        source, _, address, updated = self.writers[identifier]
        if action == 'append':
            content = data['content']
            if len(content) > CHUNK or source.tell() + len(content) > SNAPSHOT_LIMIT:
                raise ValueError('Снимок состояния слишком большой')
            source.write(content)
            self.writers[identifier] = (source, now + 90, address, updated)
            return None
        if action != 'commit':
            raise ValueError('Неизвестная операция со снимком состояния')
        del self.writers[identifier]
        previous = self.files.get(address)
        size = source.tell()
        if previous and previous[0] > updated:
            source.close()
            return None
        total = sum(item[2] for item in self.files.values()) - (previous[2] if previous else 0)
        if total + size > WORKSPACE_LIMIT or (not previous and len(self.files) >= 256):
            source.close()
            raise ValueError('Исчерпано место для состояния приложений')
        source.flush()
        self.files[address] = (updated, source, size)
        if previous:
            previous[1].close()
        return None

    def close(self):
        for _, source, _ in self.files.values():
            source.close()
        for handles in (self.readers, self.writers):
            for source, *_ in handles.values():
                source.close()
