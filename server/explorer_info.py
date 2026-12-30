"""Explorer operations executed with the session user's credentials."""
import configparser
import grp
import json
import os
import pwd
import re
import shlex
import shutil
import socket
import stat
import subprocess
import time
from pathlib import Path

from gi.repository import Gio

ICON = 'user.cld.icon'
ICONS = ('folder', 'image', 'audio', 'video', 'text', 'archive', 'script', 'apps', 'web')


def folder_icon(path):
    try:
        icon = os.getxattr(path, ICON, follow_symlinks=False).decode('ascii')
        return icon if icon in ICONS else 'folder'
    except (OSError, UnicodeError):
        return 'folder'


def command(*args):
    result = subprocess.run(args, capture_output=True, timeout=6, text=True, errors='replace')
    if result.returncode:
        raise ValueError((result.stderr or result.stdout or args[0])[:512])
    return result.stdout


def shares():
    config = configparser.RawConfigParser(strict=False)
    config.read_string(command('net', 'usershare', 'info'))
    return {name: config[name].get('path') for name in config.sections()}


def share(path, data):
    if not path.is_dir() or path.is_symlink() or path.stat().st_uid != os.getuid():
        raise ValueError('Выберите собственную папку')
    name = data.get('name')
    if not isinstance(name, str) or not re.fullmatch(r'[\w][\w .-]{0,62}', name):
        raise ValueError('Недопустимое имя')
    existing = shares()
    if data['action'] == 'unshare':
        if existing.get(name) != str(path):
            raise ValueError('Обновите свойства папки')
        command('net', 'usershare', 'delete', name)
    else:
        if name.casefold() in {key.casefold() for key in existing}:
            raise ValueError('Имя уже используется')
        command('net', 'usershare', 'add', name, str(path), '', 'Everyone:R', 'guest_ok=n')


def properties(path):
    info = path.lstat()
    directory = stat.S_ISDIR(info.st_mode)
    mime = Gio.File.new_for_path(str(path)).query_info(
        'standard::content-type,time::created', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, None)
    kind = mime.get_content_type()
    result = dict(owner=info.st_uid, group=info.st_gid, mode=stat.S_IMODE(info.st_mode),
                  permissions=stat.filemode(info.st_mode), modified=info.st_mtime, accessed=info.st_atime,
                  created=mime.get_attribute_uint64('time::created'), host=socket.gethostname(),
                  editable=info.st_uid == os.getuid() and not path.is_symlink(),
                  mime=kind, description=Gio.content_type_get_description(kind) if kind else '',
                  size=info.st_size, disk=info.st_blocks * 512, inode=info.st_ino, links=info.st_nlink)
    try:
        result['owner'] = pwd.getpwuid(info.st_uid).pw_name
    except KeyError:
        pass
    try:
        result['group'] = grp.getgrgid(info.st_gid).gr_name
    except KeyError:
        pass
    if stat.S_ISREG(info.st_mode):
        suffix = path.suffix.lower()
        if suffix == '.jar' and shutil.which('jarsigner'):
            result['verifier'] = 'jarsigner'
        elif suffix in ('.exe', '.dll', '.msi') and shutil.which('osslsigncode'):
            result['verifier'] = 'osslsigncode'
    if path.is_symlink():
        result['link'] = os.readlink(path)
    if directory:
        result['icon'] = folder_icon(path)
        if shutil.which('net'):
            try:
                result['shares'] = [key for key, value in shares().items() if value == str(path)]
            except (ValueError, subprocess.TimeoutExpired):
                pass
    return result


def verify(path):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError('Invalid file')
    if path.suffix.lower() == '.jar':
        args = ('jarsigner', '-verify', '-strict', '-certs', '-verbose:summary', str(path))
    elif path.suffix.lower() in ('.exe', '.dll', '.msi'):
        args = ('osslsigncode', 'verify', '-in', str(path))
    else:
        raise ValueError('Unsupported file type')
    result = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
                            timeout=10, text=True, errors='replace')
    return (result.stdout + result.stderr)[-12000:]


def totals(path):
    size = disk = files = folders = 0
    deadline = time.monotonic() + 2
    stack, partial = [path], False
    device = path.lstat().st_dev
    if path.is_symlink():
        raise ValueError('Symbolic link')
    while stack:
        try:
            with os.scandir(stack.pop()) as items:
                for item in items:
                    if time.monotonic() > deadline:
                        return dict(size=size, disk=disk, files=files, folders=folders, partial=True)
                    info = item.stat(follow_symlinks=False)
                    if stat.S_ISDIR(info.st_mode):
                        folders += 1
                        if info.st_dev == device:
                            stack.append(item.path)
                        else:
                            partial = True
                    else:
                        files += 1
                        size += info.st_size
                        disk += info.st_blocks * 512
        except OSError:
            partial = True
    return dict(size=size, disk=disk, files=files, folders=folders, partial=partial)


def package_for(app):
    filename = app.get_filename()
    if not filename:
        raise ValueError('Источник установки не определён')
    for base, source in ((Path.home() / '.local/share/flatpak', 'flatpak-user'),
                         (Path('/var/lib/flatpak'), 'flatpak')):
        if Path(filename).is_relative_to(base):
            name = app.get_string('X-Flatpak') or Path(filename).stem
            if (base / 'app' / name).is_dir():
                return dict(source=source, target=name)
    if filename.startswith('/var/lib/snapd/desktop/applications/'):
        return dict(source='snap', target=app.get_string('X-SnapInstanceName') or Path(filename).stem.split('_')[0])
    try:
        args = shlex.split(app.get_commandline() or '')
    except ValueError:
        args = []
    if args and Path(args[0]).name == 'env':
        args.pop(0)
        while args and re.match(r'^[A-Za-z_][A-Za-z0-9_]*=', args[0]):
            args.pop(0)
    binary = shutil.which(args[0]) if args and not args[0].startswith('-') else None
    local = Path.home() / '.local/share/applications'
    personal = Path(filename).is_relative_to(local)
    if personal and binary:
        program = Path(binary).name
        if program == 'steam' and len(args) == 2 and re.fullmatch(r'steam://rungameid/[0-9]+', args[1]):
            return dict(source='steam', target=args[1].split('/')[-1])
        if program in ('wine', 'wine64') and Path(filename).is_relative_to(local / 'wine'):
            return dict(source='wine', target='uninstaller')
        if shutil.which('pipx'):
            installed = json.loads(command('pipx', 'list', '--json')).get('venvs', {})
            for identifier, venv in installed.items():
                paths = venv.get('metadata', {}).get('main_package', {}).get('app_paths', [])
                if any(isinstance(item, dict) and item.get('__Path__') and
                       Path(item['__Path__']).resolve() == Path(binary).resolve() for item in paths):
                    return dict(source='pipx', target=identifier)
    paths = [filename]
    if binary and Path(binary).is_absolute():
        program = Path(binary).name
        # A wrapper belongs to its runtime, not the application it starts.
        if not re.fullmatch(r'(?:python[.0-9]*|java|node|electron[0-9]*|[a-z]*sh|perl|ruby|mono|env|'
                            r'xdg-open|gio|flatpak|snap|wine64?|wine|steam|gtk-launch|pkexec|sudo|'
                            r'xterm|gnome-terminal|konsole|exo-open|xfce4-terminal|gjs|wish|tclsh)', program):
            if not any(arg.startswith(('--app=', '--app-id=', '--class=')) for arg in args[1:]):
                paths.extend([binary, str(Path(binary).resolve())])
    for candidate in dict.fromkeys(paths):
        if any(ch in candidate for ch in '*?[]') or not shutil.which('dpkg-query'):
            continue
        result = subprocess.run(['dpkg-query', '-S', '--', candidate], capture_output=True, text=True, timeout=8)
        owners = [line.split(': ', 1)[0] for line in result.stdout.splitlines() if line.endswith(': ' + candidate)]
        if len(owners) == 1 and re.fullmatch(r'[a-z0-9][a-z0-9.+-]*(?::[\w-]+)?', owners[0]):
            if owners[0].split(':')[0] not in ('cld-os', 'cld-os-wayland') and not owners[0].endswith(('+', '-')):
                preview = subprocess.run(['apt-get', '-s', 'remove', '--', owners[0]],
                                         env={**os.environ, 'LC_ALL': 'C'}, text=True,
                                         capture_output=True, timeout=8, check=True)
                removals = [row.split()[1] for row in preview.stdout.splitlines() if row.startswith('Remv ')]
                if any(name.split(':')[0] in ('cld-os', 'cld-os-wayland') for name in removals):
                    raise ValueError('Remove CLD/OS using APT on the host')
                return dict(source='apt', target=owners[0], removals=removals)
    if personal and binary:
        path = Path(binary)
        if path.is_absolute() and path.resolve() == path and path.is_relative_to(Path.home()) and path.stat().st_uid == os.getuid():
            if path.suffix.lower() == '.appimage':
                return dict(source='AppImage', target=binary)
            directory = path.parent
            if (directory.parent == Path.home() / '.local/share' and directory.name.casefold() == path.name.casefold()
                    and Path(filename).stem.split('.')[-1].casefold() == directory.name.casefold()
                    and directory.stat().st_uid == os.getuid() and not directory.is_mount()):
                return dict(source='portable', target=str(directory))
    if personal and Path(filename).is_file():
        return dict(source='launcher', target=filename)
    raise ValueError('Источник установки не определён')
