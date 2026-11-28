"""Persist desktop monitor instances in the Linux user's profile."""

import fcntl
import json
from pathlib import Path
import re

from mounts import resolve_disk_targets
from service_config import atomic


LIMIT = 32
FILE_LIMIT = 512 * 1024
KINDS = ('cpu', 'memory', 'disk', 'http', 'icmp')
SINGLETONS = ('cpu', 'memory')
INVALID = 'Некорректные настройки виджета'


def widget_id(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-f0-9]{32}', value):
        raise ValueError(INVALID)
    return value


def settings(kind, data):
    changes = {}
    if 'target' in data:
        target = data['target']
        if (kind in SINGLETONS or not isinstance(target, str) or len(target) > (4096 if kind == 'disk' else 511)
                or any(character in target for character in ('\0', '\r', '\n'))):
            raise ValueError(INVALID)
        changes['target'] = target
    if 'position' in data:
        position = data['position']
        if (not isinstance(position, dict)
                or any(type(position.get(axis)) is not int or not 0 <= position[axis] <= 65536
                       or position[axis] % 8 for axis in ('x', 'y'))):
            raise ValueError(INVALID)
        changes['position'] = {axis: position[axis] for axis in ('x', 'y')}
    return changes


def widget(data):
    if not isinstance(data, dict) or (kind := data.get('kind')) not in KINDS:
        raise ValueError(INVALID)
    return {'id': widget_id(data.get('id')), 'kind': kind, **settings(kind, data)}


def monitor_config(home, action, data):
    directory = Path(home) / '.local/share/cld-os'
    path = directory / 'monitor-widgets.json'

    def read():
        try:
            with path.open(encoding='utf-8') as source:
                contents = source.read(FILE_LIMIT + 1)
        except FileNotFoundError:
            return None
        records = json.loads(contents) if len(contents) <= FILE_LIMIT else None
        if not isinstance(records, list) or len(records) > LIMIT:
            raise ValueError(INVALID)
        return {record['id']: record for record in map(widget, records)}

    def save(result):
        contents = json.dumps(result, ensure_ascii=True)
        if len(contents) > FILE_LIMIT:
            raise ValueError(INVALID)
        atomic(path, contents, 0o600)
        return result

    if action == 'list' and not path.exists():
        return None
    if action not in ('list', 'import', 'add', 'update', 'remove'):
        raise ValueError(INVALID)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / '.monitor-widgets.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        records = read()
        if action == 'list' or (action == 'import' and records is not None):
            if records is None:
                return None
            result = list(records.values())
            return save(result) if resolve_disk_targets(result) else result
        records = records or {}
        if action in ('import', 'add'):
            additions = data.get('items') if action == 'import' else [data.get('item')]
            if not isinstance(additions, list) or len(additions) > LIMIT:
                raise ValueError(INVALID)
            for item in map(widget, additions):
                kind = item['kind']
                if kind in SINGLETONS and any(record['kind'] == kind for record in records.values()):
                    continue
                records.setdefault(item['id'], item)
        else:
            identifier = widget_id(data.get('id'))
            if action == 'remove':
                records.pop(identifier, None)
            elif identifier in records:
                records[identifier].update(settings(records[identifier]['kind'], data))
        if len(records) > LIMIT:
            raise ValueError('Достигнут предел числа виджетов')
        result = list(records.values())
        resolve_disk_targets(result)
        return save(result)
