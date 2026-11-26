"""Find and edit package-managed or per-user configuration files."""

import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile


MAX_SIZE = 16384
FORMATS = {'.conf', '.cfg', '.ini', '.json', '.toml', '.yaml', '.yml', '.xml', '.properties', '.rc'}
IGNORED = {'cache', '.cache', 'caches', 'logs', 'tmp', 'temp', 'node_modules', '.git'}


def system_path(path):
    for parent in reversed(path.parents):
        info = parent.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid or info.st_mode & 0o022:
            raise ValueError('The system configuration directory is not writable safely')
    return path


def read(path, system):
    if system:
        system_path(path)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_SIZE or (system and info.st_uid):
            raise ValueError('Only regular UTF-8 configuration files up to 16 KiB can be edited')
        data = source.read(MAX_SIZE + 1)
    if len(data) > MAX_SIZE or b'\0' in data:
        raise ValueError('Only regular UTF-8 configuration files up to 16 KiB can be edited')
    return data.decode('utf-8'), info


def discover(paths, system=False):
    scanned = 0
    for base in paths:
        if base.is_file():
            yield base
            continue
        if base.is_symlink() or not base.is_dir():
            continue
        for folder, dirs, files in os.walk(base, followlinks=False):
            directory = Path(folder)
            dirs[:] = sorted(name for name in dirs if name.casefold() not in IGNORED
                             and not (directory / name).is_symlink()) if len(directory.relative_to(base).parts) < 4 else []
            if system:
                try:
                    system_path(directory / '.')
                    info = directory.lstat()
                    if not stat.S_ISDIR(info.st_mode) or info.st_uid or info.st_mode & 0o022:
                        dirs.clear()
                        continue
                except (OSError, ValueError):
                    dirs.clear()
                    continue
            for name in sorted(files):
                scanned += 1
                if scanned > 4096:
                    return
                path = directory / name
                if path.suffix.casefold() in FORMATS or name.endswith('rc') or name in {'config', 'settings', 'preferences'}:
                    yield path


def user_paths(source, package, home):
    if source.startswith('flatpak'):
        return [home / '.var' / 'app' / package / 'config']
    if source == 'snap':
        return snap_paths(home / 'snap' / package)
    name = package.split(':', 1)[0]
    return [home / '.config' / name, home / '.config' / (name + '.conf'), home / ('.' + name),
            home / ('.' + name + 'rc')]


def snap_paths(base):
    try:
        revision = os.readlink(base / 'current')
    except OSError:
        revision = ''
    return [base / 'common', *([base / revision] if re.fullmatch(r'x?[0-9]+', revision) else [])]


def operate(action, filename, body, candidates, system=False):
    if action == 'files':
        found = []
        for path in dict.fromkeys(candidates):
            try:
                read(path, system)
            except (OSError, ValueError):
                continue
            found.append(str(path))
        return sorted(found)
    path = Path(filename) if isinstance(filename, str) else None
    if path is None or path not in candidates:
        raise ValueError('Select a configuration file belonging to the selected application')
    text, info = read(path, system)
    if action == 'read':
        return {'config': text}
    if action != 'save' or not isinstance(body, str) or '\0' in body or len(body.encode()) > MAX_SIZE:
        raise ValueError('Use a UTF-8 configuration file up to 16 KiB')
    pending = None
    try:
        with tempfile.NamedTemporaryFile(mode='wb', dir=path.parent, delete=False) as output:
            pending = Path(output.name)
            output.write(body.encode())
            output.flush()
            if system:
                os.fchown(output.fileno(), info.st_uid, info.st_gid)
            os.fchmod(output.fileno(), stat.S_IMODE(info.st_mode))
            os.fsync(output.fileno())
        os.replace(pending, path)
    finally:
        if pending is not None:
            pending.unlink(missing_ok=True)
    return {'saved': True}


if __name__ == '__main__':
    action, source, package = sys.argv[1:4]
    request = json.load(sys.stdin)
    try:
        result = operate(action, request.get('file'), request.get('body'),
                         discover(user_paths(source, package, Path.home())))
        print(json.dumps(result))
    except (OSError, ValueError) as error:
        sys.exit(str(error))
