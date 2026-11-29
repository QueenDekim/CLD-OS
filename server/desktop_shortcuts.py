"""Keep desktop shortcuts in the authenticated Linux user's profile."""

import fcntl
import json
import os
from pathlib import Path
import tempfile
from urllib.parse import urlsplit


TASKBAR_DEFAULTS = [
    {'kind': 'program', 'target': 'shell:files', 'label': 'Проводник'},
    {'kind': 'program', 'target': 'shell:apps', 'label': 'Программы'},
    {'kind': 'program', 'target': 'shell:terminal', 'label': 'Терминал'},
]


def shortcut_id(entry):
    return f"shortcut:{entry['kind']}:{entry['target']}"


def validate(entry):
    if not isinstance(entry, dict):
        raise ValueError('Некорректный ярлык')
    kind, target, label = entry.get('kind'), entry.get('target'), entry.get('label')
    if (kind not in ('program', 'file', 'folder', 'web') or not isinstance(target, str) or not 0 < len(target) <= 4096
            or '\0' in target or (kind in ('file', 'folder') and not target.startswith('/'))
            or not isinstance(label, str) or not 0 < len(label) <= 4096 or '\0' in label):
        raise ValueError('Некорректный ярлык')
    if kind == 'web':
        address = urlsplit(target)
        if address.scheme != 'https' or not address.hostname or address.username is not None or '\\' in target or any(c.isspace() for c in target):
            raise ValueError('Укажите HTTPS-адрес веб-приложения')
    return {'kind': kind, 'target': target, 'label': label}


def desktop_shortcuts(home, action, data, surface='desktop-shortcuts'):
    directory = Path(home) / '.local/share/cld-os'
    path = directory / f'{surface}.json'
    pinned = surface == 'taskbar-pins'

    def read():
        try:
            with path.open(encoding='utf-8') as source:
                entries = json.load(source)
        except FileNotFoundError:
            return {shortcut_id(entry): entry for entry in TASKBAR_DEFAULTS} if pinned else {}
        if not isinstance(entries, list):
            raise ValueError('Некорректный файл ярлыков')
        return {shortcut_id(entry): entry for entry in map(validate, entries)}

    if action == 'list':
        return list(read().values())
    if action == 'add' and isinstance(data.get('entries'), list):
        additions = [validate(entry) for entry in data['entries']]
        if pinned and any(entry['kind'] != 'program' for entry in additions):
            raise ValueError('На панели задач можно закреплять программы')
    elif action == 'remove':
        ids = data.get('ids', [data.get('id')])
        if not isinstance(ids, list) or len(ids) > 2048 or any(not isinstance(key, str) for key in ids):
            raise ValueError('Некорректные ярлыки')
    else:
        raise ValueError('Неизвестное действие с ярлыками')

    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / f'.{surface}.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        records = read()
        created = []
        if action == 'add':
            for entry in additions:
                key = shortcut_id(entry)
                if key not in records:
                    records[key] = entry
                    created.append(key)
        else:
            for key in ids:
                records.pop(key, None)
        items = list(records.values())
        descriptor, temporary = tempfile.mkstemp(prefix=f'.{surface}-', dir=directory)
        try:
            with os.fdopen(descriptor, 'w', encoding='utf-8') as destination:
                json.dump(items, destination, ensure_ascii=True)
                destination.flush()
                os.fsync(destination.fileno())
            os.replace(temporary, path)
        finally:
            Path(temporary).unlink(missing_ok=True)
    return {'items': items, 'created': created}
