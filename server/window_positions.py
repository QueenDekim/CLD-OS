"""Store the last window positions in the authenticated Linux user's profile."""

import fcntl
import json
import os
from pathlib import Path
import tempfile


def window_positions(home, action, data):
    directory = Path(home) / '.local/share/cld-os'
    path = directory / 'window-positions.json'

    def read():
        try:
            with path.open(encoding='utf-8') as source:
                contents = source.read(1024 * 1024 + 1)
        except FileNotFoundError:
            return {}
        records = json.loads(contents) if len(contents) <= 1024 * 1024 else None
        if not isinstance(records, dict):
            raise ValueError('Некорректный файл положения окон')
        return records

    if action == 'list':
        return read()
    if action != 'save':
        raise ValueError('Неизвестное действие с положением окна')
    key, x, y = data.get('key'), data.get('x'), data.get('y')
    if (not isinstance(key, str) or not 0 < len(key) <= 640 or type(x) is not int or type(y) is not int
            or not (-65535 <= x <= 65535 and -65535 <= y <= 65535)):
        raise ValueError('Недопустимое положение окна')

    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / '.window-positions.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        records = read()
        records.pop(key, None)
        records[key] = {'x': x, 'y': y}
        recent = dict(list(records.items())[-256:])
        descriptor, temporary = tempfile.mkstemp(prefix='.window-positions-', dir=directory)
        try:
            with os.fdopen(descriptor, 'w', encoding='utf-8') as destination:
                json.dump(recent, destination, ensure_ascii=False)
                destination.flush()
                os.fsync(destination.fileno())
            os.replace(temporary, path)
        finally:
            Path(temporary).unlink(missing_ok=True)
