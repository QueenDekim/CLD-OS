"""Execute authenticated operations with the Linux account's UID and groups."""

import base64
import contextlib
import errno
import fcntl
import json
import os
from pathlib import Path
import platform
import pty
import pwd
import re
import secrets
import select
import shlex
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import termios
import time

import gi
from account_profile import AccountProfile
from journal_feed import JournalFeeds
from system_inventory import INVENTORY, send_signal, service_name
from graphics import Graphics
from wayland_graphics import WaylandGraphics
from gpu import StreamSettings
from app_icons import AppIcons
from audio import Audio
from chooser import FileChooser
from cpu_metrics import cpu_snapshot
from editable_focus import EditableFocus
from fonts import Fonts
from mounts import DiskMetrics, mounted_media
from disassembly import Listing
from monitor_config import monitor_config
from pacing import application_pacing
from stream_quality import StreamQuality
from status_notifier import StatusNotifier
from service_admin import exchange as service_admin
from service_config import administrator, atomic
from uploads import UPLOAD_ID, Uploads, rename_noreplace
from web_library import Media, library
from desktop_shortcuts import desktop_shortcuts
from window_positions import window_positions
from wallpapers import wallpapers
from workspace_state import WorkspaceState
from launch_windows import aliases as launch_aliases, associate as associate_launches
from Xlib.error import DisplayError, XError

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib
import explorer_info
from associations import associations

FILE_LIMIT = 4 * 1024 * 1024
MESSAGE_LIMIT = 8 * 1024 * 1024


def valid_launch_id(value):
    return isinstance(value, str) and re.fullmatch(r'[0-9a-f]{32}', value) is not None


def encode(data):
    return base64.b64encode(data).decode('ascii')


def run(*args, timeout=8):
    result = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            encoding='utf-8', errors='replace', timeout=timeout, env={**os.environ, 'SYSTEMD_PAGER': 'cat'})
    if result.returncode:
        raise RuntimeError((result.stderr or result.stdout or f'Код завершения {result.returncode}')[-3000:].strip())
    return result.stdout[:150000]


def network_resources(endpoints):
    resources = {}
    # Use the session's mount namespace. Never probe hosts or mount a share on selection.
    for row in Path('/proc/self/mountinfo').read_text(errors='replace').splitlines():
        fields, _, tail = row.partition(' - ')
        kind = tail.split()[0]
        if kind in ('cifs', 'smb3', 'nfs', 'nfs4', 'fuse.sshfs', 'davfs', 'fuse.davfs', 'ceph', 'fuse.rclone', 'fuse.glusterfs'):
            path = re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), fields.split()[4])
            resources[path] = dict(name=Path(path).name, service=kind, path=path)
    runtime = os.environ.get('XDG_RUNTIME_DIR')
    if runtime:
        try:
            for share in (Path(runtime) / 'gvfs').iterdir():
                protocol = share.name.partition(':')[0]
                if protocol in ('smb-share', 'sftp', 'ftp', 'dav', 'davs', 'afp-volume', 'nfs'):
                    resources[str(share)] = dict(name=share.name, service=protocol, path=str(share))
        except OSError:
            pass
    if shutil.which('avahi-browse'):
        try:
            output = run('/usr/bin/avahi-browse', '-akprt', timeout=6)
        except (OSError, RuntimeError, subprocess.SubprocessError):
            output = ''
        devices = {}
        shares = {}
        routes = {}
        with contextlib.suppress(OSError, ValueError):
            for row in Path('/proc/net/route').read_text().splitlines()[1:]:
                fields = row.split()
                if len(fields) >= 8 and fields[1] == '00000000':
                    routes[fields[0]] = int(fields[6])
        schemes = {'smb': 'smb', 'nfs': 'nfs', 'afpovertcp': 'afp', 'webdav': 'dav',
                   'webdavs': 'davs', 'ftp': 'ftp', 'sftp-ssh': 'sftp'}
        for line in output.splitlines():
            parts = line.split(';')
            if len(parts) < 6 or parts[0] not in ('+', '='):
                continue
            name, service = parts[3:5]
            name = re.sub(rb'\\([0-9]{3})', lambda match: bytes([int(match[1]) % 256]),
                          name.encode()).decode(errors='replace')
            protocol = service.split('.')[0].lstrip('_')
            if not name or not protocol or protocol.startswith('services'):
                continue
            if protocol not in schemes:
                devices.setdefault(name, set()).add(protocol.upper())
                continue
            key = (name, protocol)
            shares.setdefault(key, None)
            if parts[0] != '=' or len(parts) < 9 or not parts[8].isdigit():
                continue
            address = parts[7]
            if ':' in address:
                if address.startswith('fe80:'):
                    continue
                address = '[' + address + ']'
            interface = parts[1]
            rank = (interface in routes, -routes.get(interface, 0),
                    not interface.startswith(('br-', 'docker', 'veth', 'virbr', 'lo')), not address.startswith('['))
            if not shares[key] or rank > shares[key][0]:
                shares[key] = (rank, address, int(parts[8]))
        for name, protocols in devices.items():
            resources[(name, None)] = dict(name=name, service=', '.join(sorted(protocols)))
        for (name, protocol), endpoint in shares.items():
            item = dict(name=name, storage=True, service=protocol.upper())
            if endpoint:
                _, address, port = endpoint
                token = os.urandom(16).hex()
                endpoints[token] = (schemes[protocol], address, port)
                item.update(token=token, address=address)
            resources[(name, protocol)] = item
        while len(endpoints) > 1024:
            del endpoints[next(iter(endpoints))]
    return sorted(resources.values(), key=lambda item: item['name'].casefold())


def file_path(data, key='path'):
    path = Path(data[key])
    if not path.is_absolute():
        raise ValueError('Требуется абсолютный путь')
    return path


def copy_entry(source, destination):
    if source.is_symlink():
        destination.symlink_to(os.readlink(source))
        return
    directory = source.is_dir()
    if directory and destination.resolve().is_relative_to(source.resolve()):
        raise ValueError('Нельзя скопировать папку в саму себя')
    with tempfile.TemporaryDirectory(prefix='.cld-copy-', dir=destination.parent) as staging:
        temporary = Path(staging) / 'entry'
        if directory:
            shutil.copytree(source, temporary, symlinks=True, copy_function=copy_regular_file)
        else:
            copy_regular_file(source, temporary)
        rename_noreplace(temporary, destination)


def copy_regular_file(source, destination):
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('Копирование поддерживается для файлов, папок и символических ссылок')
        with open(destination, 'xb') as target:
            shutil.copyfileobj(stream, target)
            target.flush()
            os.fchmod(target.fileno(), stat.S_IMODE(info.st_mode) & 0o777)
            os.utime(target.fileno(), ns=(info.st_atime_ns, info.st_mtime_ns))


def move_entry(source, destination):
    try:
        rename_noreplace(source, destination)
    except OSError as error:
        if error.errno != errno.EXDEV:
            raise
        copy_entry(source, destination)
        try:
            if not source.is_symlink() and source.is_dir():
                shutil.rmtree(source)
            else:
                source.unlink()
        except OSError as cleanup_error:
            raise ValueError(f'Копия создана, но не удалось полностью удалить источник: {cleanup_error}') from cleanup_error


class Session:
    def __init__(self, directory):
        self.directory = directory
        self.network_endpoints = {}
        backend = WaylandGraphics if Path(__file__).with_name('cld-wayland-keyboard').is_file() else Graphics
        self.graphics = backend(directory)
        self.audio = Audio(directory)
        self.fonts = Fonts(directory)
        self.dbus = None
        self.policy_agent = None
        self.editable = None
        self.notifier = None
        self.chooser = None
        self.media = Media(directory)
        self.uploads = Uploads()
        self.live_positions = {}
        self.terminals = {}
        self.studio_shells = {}
        self.jobs = {}
        self.journals = JournalFeeds()
        self.pings = {}
        self.disks = DiskMetrics()
        self.disassemblies = {}
        self.commands = []
        self.applications = {}
        self.launches = {}
        self.launch_children = {}
        self.sudo_launches = {}
        self.closing_windows = {}
        self.terminal_history = {}
        self.ended_terminals = set()
        self.window_session = {}
        self.workspace_state = WorkspaceState(directory)
        self.frame_pacing = application_pacing()
        self.exited_terminals = set()
        self.home = os.environ['HOME']
        self.account_profile = AccountProfile(self.home)
        self.stream_settings = StreamSettings(self.home)
        self.icons = AppIcons(self.home)
        os.environ.update(XDG_RUNTIME_DIR=str(directory), XDG_CURRENT_DESKTOP='CLD', XDG_SESSION_DESKTOP='CLD')
        os.environ.update(GTK_USE_PORTAL='1', GDK_DEBUG='portals', GTK_A11Y='atspi',
                          QT_LINUX_ACCESSIBILITY_ALWAYS_ON='1', ACCESSIBILITY_ENABLED='1')
        os.environ.update(self.audio.environment)
        os.chdir(self.home if Path(self.home).is_dir() else '/')

    def refresh_applications(self):
        context = GLib.MainContext.default()
        for _ in range(32):
            if not context.iteration(False):
                break
        self.applications = {app.get_id(): app for app in Gio.AppInfo.get_all() if app.get_id() and app.should_show()}

    def apps(self):
        self.refresh_applications()
        return sorted(self.application_records(self.applications.values()), key=lambda app: app['name'].casefold())

    def application_records(self, apps):
        return [{'id': key, 'name': app.get_display_name(), 'description': app.get_description() or '',
                    'terminal': app.get_boolean('Terminal'), 'wmClass': app.get_startup_wm_class() or app.get_executable(),
                    'categories': (app.get_categories() or '').strip(';').split(';'),
                    'icon': self.icons.get(icon.to_string() if (icon := app.get_icon()) else None)}
                   for app in apps if isinstance(app, Gio.DesktopAppInfo) and (key := app.get_id())]

    @staticmethod
    def accepts_file(app):
        return isinstance(app, Gio.DesktopAppInfo) and (app.supports_files() or app.supports_uris())

    def file_applications(self, path):
        target = Gio.File.new_for_path(str(path))
        mime = target.query_info('standard::content-type', Gio.FileQueryInfoFlags.NONE, None).get_content_type()
        preferred = {app.get_id() for app in Gio.AppInfo.get_all_for_type(mime)} if mime else set()
        self.refresh_applications()
        candidates = self.application_records(app for app in self.applications.values() if self.accepts_file(app))
        return sorted(candidates, key=lambda app: (app['id'] not in preferred, app['name'].casefold()))

    def display(self):
        self.graphics.start()
        if self.dbus is None:
            self.dbus = subprocess.Popen(['dbus-daemon', '--session', '--nofork', '--print-address=1'],
                                         stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, text=True)
            os.environ['DBUS_SESSION_BUS_ADDRESS'] = self.dbus.stdout.readline().strip()
            self.dbus.stdout.close()
            if os.environ['DBUS_SESSION_BUS_ADDRESS']:
                self.notifier = StatusNotifier(os.environ['DBUS_SESSION_BUS_ADDRESS'], self.icons)
                self.chooser = FileChooser(self.notifier.connection)
                environment = {key: os.environ[key] for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR',
                               'XDG_SESSION_TYPE', 'LIBGL_ALWAYS_SOFTWARE', 'GDK_BACKEND', 'QT_QPA_PLATFORM')
                               if key in os.environ}
                with contextlib.suppress(GLib.Error):
                    self.notifier.connection.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
                        'org.freedesktop.DBus', 'UpdateActivationEnvironment',
                        GLib.Variant('(a{ss})', ({**environment, **self.frame_pacing},)), None,
                        Gio.DBusCallFlags.NONE, 1000, None)
                self.editable = EditableFocus()
        if (os.environ.get('XDG_SESSION_ID') and os.getuid() != 0
                and (self.policy_agent is None or self.policy_agent.poll() is not None)):
            agent = '/usr/lib/policykit-1-gnome/polkit-gnome-authentication-agent-1'
            if os.access(agent, os.X_OK):
                self.policy_agent = subprocess.Popen(
                    [agent], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                    env={**os.environ, 'GTK_USE_PORTAL': '0'})
        if self.audio.service is None:
            with contextlib.suppress(OSError, RuntimeError):
                self.audio.start()

    def launch(self, data):
        fallback = None
        if data.get('path') is not None:
            path = file_path(data)
            path.stat()
            target = Gio.File.new_for_path(str(path))
            identifier = data.get('id')
            if identifier is not None:
                self.refresh_applications()
                app = self.applications.get(identifier)
                if not self.accepts_file(app):
                    raise ValueError('Программа не может открыть этот файл')
            else:
                try:
                    app = target.query_default_handler(None)
                except GLib.Error as exc:
                    if not any(exc.matches(Gio.io_error_quark(), code)
                               for code in (Gio.IOErrorEnum.NOT_FOUND, Gio.IOErrorEnum.NOT_SUPPORTED)):
                        raise
                    mime, _ = Gio.content_type_guess(str(path), None)
                    app = Gio.AppInfo.get_default_for_type(mime, False)
                if app is None:
                    return {'chooseApplication': True}
            files = [target]
            mime = target.query_info('standard::content-type', Gio.FileQueryInfoFlags.NONE, None).get_content_type()
            if identifier is None and mime and mime.startswith('image/'):
                fallback = next((candidate for candidate in Gio.AppInfo.get_recommended_for_type(mime)
                                 if isinstance(candidate, Gio.DesktopAppInfo) and not candidate.equal(app)
                                 and not candidate.get_boolean('Terminal')
                                 and (candidate.supports_files() or candidate.supports_uris())), None)
        else:
            self.refresh_applications()
            app = self.applications[data['id']]
            files = []
        if data.get('sudo') is True:
            if files or not isinstance(app, Gio.DesktopAppInfo) or app.get_boolean('Terminal'):
                raise ValueError('Запуск через sudo доступен для графических программ')
            return self.launch_with_sudo(app, data)
        self.start_app(app, files, data.get('launchId'), fallback)

    def start_app(self, app, files, launch_id, fallback=None):
        try:
            self.spawn_app(app, files, launch_id, fallback)
        except (GLib.Error, RuntimeError):
            if not fallback:
                raise
            self.spawn_app(fallback, files, launch_id, None)

    def spawn_app(self, app, files, launch_id, fallback, xwayland=False):
        self.display()
        context = Gio.AppLaunchContext()
        for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_SESSION_TYPE', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
                    'LIBGL_ALWAYS_SOFTWARE', 'QT_QPA_PLATFORM', 'QT_QPA_PLATFORMTHEME', 'GDK_BACKEND', 'GTK_USE_PORTAL', 'GDK_DEBUG',
                    'PULSE_SERVER', 'PULSE_SINK', 'PULSE_COOKIE', 'GTK_A11Y', 'QT_LINUX_ACCESSIBILITY_ALWAYS_ON',
                    'ACCESSIBILITY_ENABLED', 'MOZ_ENABLE_WAYLAND', 'ELECTRON_OZONE_PLATFORM_HINT'):
            if key in os.environ:
                context.setenv(key, os.environ[key])
        for key, value in self.frame_pacing.items():
            context.setenv(key, value)
        if xwayland:
            for key in ('WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'XDG_ACTIVATION_TOKEN'):
                context.unsetenv(key)
            for key, value in {'XDG_SESSION_TYPE': 'x11', 'GDK_BACKEND': 'x11', 'QT_QPA_PLATFORM': 'xcb',
                               'MOZ_ENABLE_WAYLAND': '0', 'ELECTRON_OZONE_PLATFORM_HINT': 'x11'}.items():
                context.setenv(key, value)
            if app.get_boolean('DBusActivatable'):
                entry = GLib.KeyFile()
                entry.load_from_file(app.get_filename(), GLib.KeyFileFlags.NONE)
                entry.set_boolean('Desktop Entry', 'DBusActivatable', False)
                app = Gio.DesktopAppInfo.new_from_keyfile(entry)
                if app is None:
                    raise ValueError('Не удалось прочитать параметры запуска приложения')
        if not valid_launch_id(launch_id) or not isinstance(app, Gio.DesktopAppInfo):
            if not app.launch(files, context):
                raise RuntimeError('Приложение не запустилось')
            return
        context.setenv('CLD_LAUNCH_ID', launch_id)
        pids = []
        def on_spawn(_app, pid, *_):
            pids.append(pid)
            self.launch_children[pid] = launch_id

        if not app.launch_uris_as_manager([file.get_uri() for file in files], context,
                GLib.SpawnFlags.SEARCH_PATH | GLib.SpawnFlags.DO_NOT_REAP_CHILD, None, None, on_spawn, None):
            raise RuntimeError('Приложение не запустилось')
        self.track_launch(launch_id, app, pids)
        self.launches[launch_id].update(app=app, files=files, fallback=fallback, exits={}, xwayland=xwayland)

    def reap_launch_children(self):
        for pid, identifier in list(self.launch_children.items()):
            try:
                finished, status = os.waitpid(pid, os.WNOHANG)
            except ChildProcessError:
                self.launch_children.pop(pid)
                continue
            if finished:
                self.launch_children.pop(pid)
                record = self.launches.get(identifier)
                if record and pid in record['pids']:
                    record['exits'][pid] = os.waitstatus_to_exitcode(status)

    def track_launch(self, identifier, app, pids):
        if not valid_launch_id(identifier):
            return
        if len(self.launches) >= 64:
            self.launches.pop(next(iter(self.launches)))
        keys = [app.get_id(), app.get_executable(), app.get_display_name()]
        if isinstance(app, Gio.DesktopAppInfo):
            keys.append(app.get_startup_wm_class())
        self.launches[identifier] = {
            'id': identifier, 'title': app.get_display_name(), 'pids': pids,
            'names': launch_aliases(keys),
            'existing': list(self.graphics.windows), 'since': time.monotonic(),
        }

    def can_retry_xwayland(self, launch):
        return (isinstance(self.graphics, WaylandGraphics) and 'app' in launch and not launch['xwayland']
                and 'window' not in launch and 'error' not in launch
                and not launch['app'].get_boolean('Terminal') and len(launch['pids']) == 1
                and self.launch_children.get(launch['pids'][0]) == launch['id']
                and time.monotonic() - launch['since'] >= 6)

    def retry_xwayland(self, identifier):
        self.launch_updates(self.graphics.list())
        launch = self.launches.get(identifier) if valid_launch_id(identifier) else None
        if not launch or not self.can_retry_xwayland(launch):
            raise ValueError('Повтор запуска через XWayland недоступен')
        try:
            fd = os.pidfd_open(launch['pids'][0])
        except ProcessLookupError:
            pass
        else:
            try:
                with contextlib.suppress(ProcessLookupError):
                    signal.pidfd_send_signal(fd, signal.SIGTERM)
                watcher = select.poll()
                watcher.register(fd, select.POLLIN)
                if not watcher.poll(2500):
                    raise ValueError('Предыдущий запуск ещё завершается')
            finally:
                os.close(fd)
        self.reap_launch_children()
        self.spawn_app(launch['app'], launch['files'], identifier, None, xwayland=True)

    def launch_updates(self, windows):
        self.reap_launch_children()
        for identifier, (process, errors) in list(self.sudo_launches.items()):
            record = self.launches.get(identifier)
            status = process.poll()
            if status is None and record and process.pid not in {window.get('pid') for window in windows}:
                continue
            self.sudo_launches.pop(identifier)
            with errors:
                if status and record:
                    reason = os.pread(errors.fileno(), 2048, 0).decode(errors='replace').strip()
                    record['error'] = reason or f'sudo: {status}'
        if self.launches:
            matched = {item['window'] for item in self.launches.values() if 'window' in item}
            associate_launches(self.launches.values(), windows, self.graphics.active_window())
            for item in self.launches.values():
                xid = item.get('window')
                if xid is not None and xid not in matched:
                    for window in windows:
                        if window['id'] == xid and window['minimized']:
                            with contextlib.suppress(XError):
                                self.graphics.control(xid, 'restore', {})
                                window['minimized'] = False
                            break
            for item in list(self.launches.values()):
                if 'window' in item or 'error' in item:
                    continue
                exits = item.get('exits', {})
                if exits and len(exits) == len(item['pids']) and all(exits.values()):
                    if fallback := item.get('fallback'):
                        try:
                            self.start_app(fallback, item['files'], item['id'])
                            continue
                        except (GLib.Error, RuntimeError, OSError):
                            pass
                    item['error'] = 'Приложение завершилось при запуске'
                elif time.monotonic() - item['since'] >= (30 if item.get('files') else 120):
                    item['error'] = 'Приложение не открыло окно за отведённое время'
        return [{**{key: item[key] for key in ('id', 'title', 'error', 'window') if key in item},
                 'retryXWayland': self.can_retry_xwayland(item)} for item in self.launches.values()]

    def launch_with_sudo(self, app, data):
        password = data.get('password')
        if password is not None and (not isinstance(password, str) or not 0 < len(password.encode()) <= 1024
                                     or any(ch in password for ch in '\n\r\0')):
            raise ValueError('Недопустимый пароль sudo')
        arguments = shlex.split(app.get_string('Exec') or '')
        arguments = [argument.replace('%%', '%') for argument in arguments
                     if not re.fullmatch(r'%[fFuUdDnNickvm]', argument)]
        if not arguments or not arguments[0] or any('%' in argument for argument in arguments):
            raise ValueError('Эту команду запуска sudo обработать нельзя')
        self.commands = [process for process in self.commands if process.poll() is None]
        if len(self.commands) >= 32:
            raise RuntimeError('Открыто слишком много программ')
        self.display()
        with tempfile.TemporaryFile() as errors:
            process = subprocess.Popen(
                ['/usr/bin/sudo', '-H', *(['-S', '-p', ''] if password is not None else ['-n']),
                 '--', *arguments], stdin=subprocess.PIPE if password is not None else subprocess.DEVNULL,
                stdout=subprocess.DEVNULL, stderr=errors, env={**os.environ, 'LC_ALL': 'C'},
                cwd=app.get_string('Path') or self.home)
            if password is not None:
                with contextlib.suppress(BrokenPipeError):
                    with process.stdin:
                        process.stdin.write(password.encode() + b'\n')
            try:
                status = process.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                self.commands.append(process)
                identifier = data.get('launchId')
                self.track_launch(identifier, app, [process.pid])
                if valid_launch_id(identifier):
                    self.sudo_launches[identifier] = (process, os.fdopen(os.dup(errors.fileno()), 'rb'))
                return None
            if status == 0:
                self.track_launch(data.get('launchId'), app, [process.pid])
                return None
            reason = os.pread(errors.fileno(), 2048, 0).decode(errors='replace').strip()
            if password is None and 'a password is required' in reason:
                return {'passwordRequired': True}
            raise RuntimeError(reason or f'sudo: {status}')

    def launch_command(self, data):
        command = data['command']
        if not isinstance(command, str) or not 0 < len(command) <= 4096:
            raise ValueError('Укажите исполняемый файл и параметры')
        arguments = shlex.split(command)
        if not arguments:
            raise ValueError('Укажите исполняемый файл')
        self.commands = [process for process in self.commands if process.poll() is None]
        if len(self.commands) >= 32:
            raise RuntimeError('Открыто слишком много программ')
        self.display()
        self.commands.append(subprocess.Popen(arguments, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                              env={**os.environ, **self.frame_pacing}))

    def files(self, action, data):
        if action == 'network':
            return network_resources(self.network_endpoints)
        if action == 'connect-share':
            endpoint = self.network_endpoints.get(data.get('token'))
            if not endpoint:
                raise ValueError('Обновите список сетевых ресурсов')
            if endpoint[0] != 'smb' or data.get('folder'):
                if not Path('/dev/fuse').exists() or not Path('/usr/libexec/gvfsd-fuse').exists():
                    raise ValueError('Для подключения требуются gvfs-backends, gvfs-fuse и /dev/fuse')
                self.display()
            params = {key: data.get(key, '') for key in ('username', 'password', 'domain', 'folder')}
            if any(not isinstance(value, str) or len(value) > 2048 for value in params.values()):
                raise ValueError('Некорректные параметры подключения')
            try:
                result = subprocess.run(['/usr/bin/python3', '-I', str(Path(__file__).with_name('network_share.py'))],
                                        input=json.dumps(dict(params, endpoint=endpoint)), capture_output=True,
                                        text=True, timeout=15)
            except subprocess.TimeoutExpired:
                raise ValueError('Время ожидания подключения истекло') from None
            if result.returncode:
                raise ValueError('Не удалось подключить сетевой ресурс')
            return json.loads(result.stdout.strip().splitlines()[-1])
        path = file_path(data)
        if action == 'properties':
            return explorer_info.properties(path)
        if action == 'verify-signature':
            return explorer_info.verify(path)
        if action == 'totals':
            return explorer_info.totals(path)
        if action in ('share', 'unshare'):
            return explorer_info.share(path, data)
        if action == 'folder-icon':
            icon = data.get('icon')
            if not path.is_dir() or icon not in explorer_info.ICONS:
                raise ValueError('Invalid folder icon')
            os.setxattr(path, explorer_info.ICON, icon.encode('ascii'), follow_symlinks=False)
            return
        if action == 'counts':
            folders = files = 0
            with os.scandir(path) as iterator:
                for entry in iterator:
                    if entry.is_dir():
                        folders += 1
                    else:
                        files += 1
            return {'files': files, 'folders': folders}
        if action == 'list':
            entries = []
            with os.scandir(path) as iterator:
                for entry in iterator:
                    if len(entries) >= 10000:
                        raise ValueError('В каталоге больше 10 000 элементов')
                    try:
                        info = entry.stat(follow_symlinks=False)
                        directory = entry.is_dir()
                    except OSError:
                        continue
                    record = {'name': os.fsencode(entry.name).decode(errors='replace'), 'path': entry.path,
                              'directory': directory, 'size': info.st_size, 'mode': stat.filemode(info.st_mode)}
                    if directory:
                        record['folderIcon'] = explorer_info.folder_icon(entry.path)
                    else:
                        kind, _ = Gio.content_type_guess(entry.name, None)
                        record['mime'] = Gio.content_type_get_mime_type(kind)
                    entries.append(record)
            return sorted(entries, key=lambda row: (not row['directory'], row['name'].casefold()))
        if action == 'preview':
            offset, length = data.get('offset', 0), data.get('length', 0)
            if not isinstance(offset, int) or not isinstance(length, int) or not 0 <= offset < 32 * 1024**2 or not 0 < length <= 1024**2:
                raise ValueError('Недопустимый диапазон предпросмотра')
            fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
            with os.fdopen(fd, 'rb') as stream:
                if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                    raise ValueError('Выберите обычный файл')
                return encode(os.pread(stream.fileno(), length, offset))
        if action == 'read':
            fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
            with os.fdopen(fd, 'rb') as stream:
                info = os.fstat(stream.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_size > FILE_LIMIT:
                    raise ValueError('Поддерживаются обычные файлы размером до 4 МиБ')
                contents = stream.read(FILE_LIMIT + 1)
                if len(contents) > FILE_LIMIT:
                    raise ValueError('Файл превышает 4 МиБ')
                return encode(contents)
        if action in ('write', 'replace'):
            contents = base64.b64decode(data['content'], validate=True)
            if len(contents) > FILE_LIMIT:
                raise ValueError('Файл превышает 4 МиБ')
            if action == 'replace':
                return self.replace_file(path, contents)
            with path.open('xb') as file:
                try:
                    file.write(contents)
                except OSError:
                    path.unlink(missing_ok=True)
                    raise
        elif action == 'mkdir':
            path.mkdir()
        elif action in ('copy', 'move'):
            destination = file_path(data, 'destination')
            if action == 'move':
                if path.resolve() in (Path('/'), Path(self.home).resolve()) or path.is_mount():
                    raise ValueError('Системную точку монтирования или домашнюю папку переместить нельзя')
                move_entry(path, destination)
            else:
                copy_entry(path, destination)
        elif action == 'rename':
            destination = file_path(data, 'destination')
            rename_noreplace(path, destination)
        elif action == 'delete':
            if not path.is_symlink() and path.is_dir():
                if data.get('recursive') is True:
                    if path.resolve() in (Path('/'), Path(self.home).resolve()) or path.is_mount():
                        raise ValueError('Системную точку монтирования или домашнюю папку удалить нельзя')
                    shutil.rmtree(path)
                else:
                    path.rmdir()
            else:
                path.unlink()
        elif action == 'chmod':
            mode = data['mode']
            if not isinstance(mode, str) or len(mode) != 3 or any(digit not in '01234567' for digit in mode):
                raise ValueError('Введите три восьмеричные цифры, например 640')
            if path.is_symlink():
                raise ValueError('Symbolic link')
            path.chmod((path.stat().st_mode & 0o7000) | int(mode, 8))
        else:
            raise ValueError('Неизвестная файловая операция')

    @staticmethod
    def replace_file(path, contents):
        fd = os.open(path, os.O_WRONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        with os.fdopen(fd, 'wb') as original:
            info = os.fstat(original.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1:
                raise ValueError('Для замены выберите обычный файл, которым вы владеете')
            fd, temporary = tempfile.mkstemp(prefix='.cld-save-', dir=path.parent)
            try:
                with os.fdopen(fd, 'wb') as updated:
                    updated.write(contents)
                    updated.flush()
                    os.fchmod(updated.fileno(), stat.S_IMODE(info.st_mode) & 0o777)
                    os.fsync(updated.fileno())
                current = path.lstat()
                if (current.st_dev, current.st_ino, current.st_ctime_ns) != (info.st_dev, info.st_ino, info.st_ctime_ns):
                    raise ValueError('Файл изменился во время сохранения. Повторите попытку')
                os.replace(temporary, path)
            finally:
                Path(temporary).unlink(missing_ok=True)

    def studio_shell(self, action, data):
        from studio import WorkingTree
        if action == 'studio-open':
            key = data['project']
            if not isinstance(key, str) or not re.fullmatch('[a-z0-9][a-z0-9-]{0,62}', key):
                raise ValueError('Invalid Studio project')
            for identifier, workspace in self.studio_shells.items():
                if workspace.project == key and identifier in self.terminals:
                    return identifier
            if len(self.studio_shells) >= 12:
                raise ValueError('Too many Studio terminals')
            workspace = WorkingTree(self.directory, data['folder'], data['files'])
            try:
                identifier = self.terminal('open', {}, workspace.path)
            except Exception:
                workspace.close()
                raise
            workspace.project = key
            self.studio_shells[identifier] = workspace
            return identifier
        identifier = data['id']
        workspace = self.studio_shells[identifier]
        if action == 'studio-active':
            return identifier in self.terminals
        if action == 'studio-sync':
            return workspace.sync(data['files'])
        if action == 'studio-close':
            if identifier in self.terminals:
                self.terminal('close', data)
            self.studio_shells.pop(identifier).close()
            return None
        raise ValueError('Unknown Studio operation')

    def terminal(self, action, data, cwd=None):
        if action == 'list':
            return [key for key in self.terminals if key not in self.studio_shells]
        if action == 'open':
            if len(self.terminals) >= 12:
                raise RuntimeError('Открыто слишком много терминалов')
            with contextlib.suppress(OSError, RuntimeError, ValueError, DisplayError):
                self.display()
            pid, fd = pty.fork()
            if pid == 0:
                try:
                    os.environ.update(TERM='xterm-256color', COLORTERM='truecolor')
                    os.environ.update(self.frame_pacing)
                    if cwd is not None:
                        os.chdir(cwd)
                        os.environ['PWD'] = str(cwd)
                    shell = os.environ['SHELL']
                    os.execv(shell, [shell, '-i'])
                finally:
                    os._exit(127)
            os.set_blocking(fd, False)
            identifier = secrets.token_hex(12)
            self.terminals[identifier] = (pid, fd)
            self.terminal_history[identifier] = (0, bytearray())
            return identifier
        identifier = data['id']
        if identifier not in self.terminals and identifier in self.ended_terminals:
            if action == 'read':
                return {'data': '', 'closed': True}
            if action == 'close':
                self.ended_terminals.discard(identifier)
                return None
        pid, fd = self.terminals[identifier]
        if action == 'read':
            cursor = data.get('offset', 0)
            if type(cursor) is not int or cursor < 0:
                raise ValueError('Недопустимая позиция терминала')
            offset, history = self.terminal_history[identifier]
            start = min(len(history), max(0, cursor - offset))
            contents = history[start:start + 65536]
            return {'data': encode(contents), 'offset': offset + start + len(contents), 'closed': False}
        if action == 'write':
            chunk = base64.b64decode(data['data'], validate=True)
            if len(chunk) > 65536:
                raise ValueError('Слишком большой ввод')
            return os.write(fd, chunk)
        if action == 'resize':
            width = max(2, min(500, int(data['cols'])))
            height = max(2, min(200, int(data['rows'])))
            fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', height, width, 0, 0))
        elif action == 'close':
            self.terminals.pop(identifier)
            self.terminal_history.pop(identifier, None)
            os.close(fd)
            try:
                os.killpg(pid, signal.SIGHUP)
                self.exited_terminals.add(pid)
            except (ChildProcessError, ProcessLookupError):
                pass
        else:
            raise ValueError('Неизвестная операция терминала')

    def drain_terminal(self, identifier, fd):
        try:
            chunk = os.read(fd, 65536)
        except BlockingIOError:
            return
        except OSError as exc:
            if exc.errno != errno.EIO:
                raise
            chunk = b''
        if not chunk:
            self.terminal('close', {'id': identifier})
            if len(self.ended_terminals) >= 64:
                self.ended_terminals.pop()
            self.ended_terminals.add(identifier)
            return
        offset, history = self.terminal_history[identifier]
        history.extend(chunk)
        excess = len(history) - 1024 * 1024
        if excess > 0:
            del history[:excess]
            self.terminal_history[identifier] = (offset + excess, history)

    def system(self, action, data):
        if action == 'disk-metrics':
            return self.disks.read(data.get('devices'))
        if action == 'metrics':
            memory = dict((parts[0].rstrip(':'), int(parts[1]))
                          for line in Path('/proc/meminfo').read_text().splitlines()
                          if len(parts := line.split()) >= 2)
            total = memory['MemTotal']
            free = min(total, memory['MemFree'])
            shared = min(total - free, memory.get('Shmem', 0))
            buffers = min(total - free - shared, memory.get('Buffers', 0))
            # Cached includes shmem and tmpfs. Count those separately from reclaimable caches.
            cached = max(0, memory.get('Cached', 0) - memory.get('Shmem', 0)) + memory.get('SReclaimable', 0)
            other = total - free - shared - buffers
            cached = min(other, cached)
            breakdown = {'used': other - cached, 'free': free, 'cached': cached, 'buffers': buffers, 'shared': shared}
            disk = shutil.disk_usage('/')
            return {'cpu': cpu_snapshot(),
                    'memory': {'total': total * 1024, 'used': (total - memory['MemAvailable']) * 1024,
                               'breakdown': {name: value * 1024 for name, value in breakdown.items()}},
                    'disk': {'total': disk.total, 'used': disk.used}}
        if action == 'info':
            kernel = os.uname()
            return {'host': socket.gethostname(), 'os': platform.freedesktop_os_release().get('PRETTY_NAME', 'Linux'),
                    'kernel': kernel.release, 'architecture': kernel.machine,
                    'uptime': float(Path('/proc/uptime').read_text().split()[0]),
                    'load': list(os.getloadavg()), 'memory': '\n'.join(Path('/proc/meminfo').read_text().splitlines()[:5])}
        if action in INVENTORY:
            return INVENTORY[action]()
        if action == 'signal':
            return send_signal(data)
        if action == 'service' and data['verb'] in ('start', 'stop', 'restart'):
            unit = service_name(data['unit'])
            return run('systemctl', '--no-ask-password', data['verb'], '--', unit)
        if action == 'adapter':
            return service_admin({'action': 'adapter', 'name': data.get('name'), 'state': data.get('state')})
        if action == 'account':
            if not administrator(os.getuid()):
                raise ValueError('Требуются права администратора CLD/OS')
            operation = {'action': 'account', 'verb': data.get('verb'), 'uid': data.get('uid'),
                         'username': data.get('username')}
            if operation['verb'] == 'save':
                operation['displayName'] = data.get('displayName')
                if 'picture' in data:
                    photo = self.account_profile.avatar(data['picture'])
                    operation['picture'] = {'image': photo.split(',', 1)[1]} if photo else None
            if operation['verb'] == 'password':
                operation['newPassword'] = data.get('newPassword')
            return service_admin(operation)
        if action == 'power' and data['verb'] in ('reboot', 'poweroff'):
            return run('systemctl', '--no-ask-password', data['verb'])
        if action == 'package' and data['verb'] in ('install', 'remove'):
            package = data['package']
            if not isinstance(package, str) or not package.isascii() or not package or not package[0].isalnum() or any(
                    not (ch.isalnum() or ch in '.+-:') for ch in package):
                raise ValueError('Недопустимое имя пакета')
            if len(self.jobs) >= 8:
                self.jobs = {key: job for key, job in self.jobs.items() if job[0].poll() is None}
            if len(self.jobs) >= 8:
                raise ValueError('Слишком много операций с пакетами')
            output = tempfile.TemporaryFile()
            process = subprocess.Popen(['pkcon', '--noninteractive', data['verb'], package], stdin=subprocess.DEVNULL,
                                       stdout=output, stderr=subprocess.STDOUT)
            identifier = secrets.token_hex(12)
            self.jobs[identifier] = (process, output)
            return identifier
        if action == 'job':
            process, output = self.jobs[data['id']]
            status = process.poll()
            position = max(0, os.fstat(output.fileno()).st_size - 18000)
            return {'status': status, 'output': os.pread(output.fileno(), 18000, position).decode(errors='replace')}
        raise ValueError('Неизвестная системная операция')

    def dispatch(self, data):
        operation, action = data['operation'], data.get('action')
        if self.uploads.active:
            self.uploads.prune()
        if self.notifier:
            self.notifier.pump()
        for pid in list(self.exited_terminals):
            try:
                if os.waitpid(pid, os.WNOHANG)[0]:
                    self.exited_terminals.remove(pid)
            except ChildProcessError:
                self.exited_terminals.discard(pid)
        if operation == 'apps':
            return self.apps()
        if operation == 'program-package':
            self.refresh_applications()
            app = self.applications.get(data['id'])
            if not isinstance(app, Gio.DesktopAppInfo):
                raise ValueError('Программа не найдена')
            package = explorer_info.package_for(app)
            if action == 'remove':
                if package != data.get('package'):
                    raise ValueError('Источник установки изменился')
                if package['source'] in ('portable', 'AppImage', 'launcher'):
                    if package['source'] != 'launcher':
                        Gio.File.new_for_path(package['target']).trash(None)
                    Gio.File.new_for_path(app.get_filename()).trash(None)
                    return {}
                if package['source'] in ('steam', 'wine'):
                    command = ('steam steam://uninstall/' + package['target']
                               if package['source'] == 'steam' else 'wine uninstaller')
                    self.launch_command({'command': command})
                    return {}
                if package['source'] == 'pipx':
                    explorer_info.command('pipx', 'uninstall', '--', package['target'])
                    return {}
                if package['source'] == 'flatpak-user':
                    explorer_info.command('flatpak', 'uninstall', '--user', '-y', '--', package['target'])
                    return {}
                return service_admin({'action': 'tool', 'payload': {
                    'section': 'packages', 'action': 'remove', **package}})
            return package
        if operation == 'open-with':
            return self.file_applications(file_path(data))
        if operation == 'viewport':
            return self.graphics.prepare_viewport(data.get('width'), data.get('height'))
        if operation == 'service-config':
            return service_admin({'action': action, 'values': data.get('values')})
        if operation == 'host-admin':
            return service_admin({'action': 'tool', 'payload': data.get('payload')})
        if operation == 'icmp-probe':
            return self.icmp_probe(action, data)
        if operation == 'binary-tools' and action in ('disassemble', 'page', 'symbols', 'address'):
            return self.disassemble(action, data)
        if operation == 'mounts':
            return mounted_media()
        if operation == 'stream-gpu':
            if action == 'get':
                return self.stream_settings.get()
            if action == 'set':
                return self.stream_settings.set(data.get('enabled'))
            raise ValueError('Неизвестная настройка графики')
        if operation == 'launch':
            return self.launch(data)
        if operation == 'launch-retry-xwayland':
            return self.retry_xwayland(data.get('id'))
        if operation == 'launch-status':
            self.launches.pop(data.get('id'), None)
            return None
        if operation == 'run':
            return self.launch_command(data)
        if operation in ('windows', 'desktop'):
            windows = self.graphics.list()
            self.audio.observe_windows(set(self.graphics.app_pids.values()))
            self.prune_window_positions()
            if operation == 'desktop':
                self.closing_windows = {xid: entry for xid, entry in self.closing_windows.items() if xid in self.graphics.windows}
                return {'windows': windows, 'launches': self.launch_updates(windows), 'closing': list(self.closing_windows.items()),
                        'choosers': self.chooser.perform('list', {}) if self.chooser else []}
            return windows
        if operation == 'window-positions':
            saved = window_positions(self.home, action, data)
            self.prune_window_positions()
            if action == 'list':
                return {'saved': saved, 'live': self.live_positions}
            instance, slot = data.get('instance'), data.get('slot')
            if isinstance(instance, str) and instance in self.window_instances() and type(slot) is int and 0 <= slot < 256:
                self.live_positions[instance] = {'key': data['key'], 'slot': slot, 'position': {'x': data['x'], 'y': data['y']}}
            return None
        if operation == 'window-session':
            if action == 'list':
                return self.window_session
            stamp, windows = data.get('updated'), data.get('windows')
            if (action != 'save' or type(stamp) is not int or not isinstance(windows, dict)
                    or len(windows) > 256 or len(json.dumps(windows)) > 48000):
                raise ValueError('Некорректное состояние окон')
            if stamp >= self.window_session.get('updated', 0):
                self.window_session = {'updated': stamp, 'windows': windows}
            return None
        if operation == 'chooser':
            return self.chooser.perform(action, data) if self.chooser else []
        if operation == 'app-state':
            if action == 'append':
                data['content'] = base64.b64decode(data['content'], validate=True)
            result = self.workspace_state.call(action, data)
            return encode(result) if isinstance(result, bytes) else result
        if operation == 'library':
            return library(self.home, action, data)
        if operation in ('desktop-shortcuts', 'taskbar-pins'):
            return desktop_shortcuts(self.home, action, data, operation)
        if operation == 'monitor-widgets':
            return monitor_config(self.home, action, data)
        if operation == 'wallpapers':
            return wallpapers(self.home, action, data)
        if operation == 'audio-volume':
            volume = Path(self.home) / '.local/share/cld-os/volume'
            if action == 'get':
                with contextlib.suppress(OSError, ValueError):
                    return max(0, min(100, int(volume.read_text(encoding='ascii'))))
                return 100
            level = data.get('value')
            if action != 'set' or type(level) is not int or not 0 <= level <= 100:
                raise ValueError('Некорректная громкость')
            volume.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
            atomic(volume, f'{level}\n', 0o600)
            return level
        if operation == 'profile':
            return self.account_profile.perform(action, data)
        if operation == 'associations':
            return associations(action, data)
        if operation == 'media':
            value = self.media.call(action, data)
            return encode(value) if isinstance(value, bytes) else value
        if operation == 'frame':
            if action == 'release':
                if self.graphics.frames:
                    self.graphics.frames.executor.submit(self.graphics.frames.stop_encoder, int(data['id']))
                return None
            encoder = self.stream_settings.encoder() if data.get('video') is True else None
            xid = int(data['id'])
            version, contents, popups, pending = self.graphics.frame(
                xid, data.get('known'), data.get('patches', False), encoder, data.get('foreground') is True,
                StreamQuality.read(data.get('quality', {})))
            frame = {'version': version, 'data': encode(contents) if contents is not None else None, 'popups': popups, 'pending': pending}
            if data.get('debugPointer') is True:
                frame['cursor'] = self.graphics.cursor_position(xid)
            return frame
        if operation == 'window':
            xid = int(data['id'])
            if action == 'text-focus':
                return bool(self.editable and self.graphics.active_window() == xid
                            and self.editable.matches(self.graphics.app_pids.get(xid)))
            value = self.graphics.control(xid, action, data)
            if action == 'close':
                self.closing_windows[xid] = {'title': self.graphics.window_title(xid),
                                             'started': int(time.time() * 1000)}
            return value
        if operation == 'audio':
            if action == 'open':
                self.display()
                return self.audio.capture(data.get('codec') == 'opus')
            elif action == 'close':
                self.audio.stop_capture()
            else:
                raise ValueError('Неизвестная аудиооперация')
            return None
        if operation == 'fonts':
            if action == 'list':
                return self.fonts.list()
            if action in ('info', 'read'):
                result = self.fonts.serve(action, data)
                return encode(result) if isinstance(result, bytes) else result
            raise ValueError('Неизвестная операция со шрифтом')
        if operation == 'tray':
            identifier = data.get('id')
            if self.notifier and isinstance(identifier, str) and identifier in self.notifier.items:
                if action == 'item':
                    self.notifier.select(identifier, data['item'])
                    return None
                if action == 'pointer':
                    return self.notifier.pointer(identifier, int(data['button']), *self.graphics.tray_position())
            if action in ('pointer', 'touch', 'dismiss'):
                return self.graphics.tray_control(action, data)
            tray = self.graphics.tray()
            if self.notifier:
                tray['icons'].extend(self.notifier.list())
            return tray
        if operation == 'files':
            return self.files(action, data)
        if operation == 'upload':
            identifier = data.get('id')
            if not isinstance(identifier, str) or not UPLOAD_ID.fullmatch(identifier):
                raise ValueError('Некорректная загрузка файла')
            if action == 'start':
                return self.uploads.start(identifier, file_path(data), data.get('size'))
            if action == 'chunk':
                return self.uploads.write(identifier, data['offset'], data['content'])
            if action == 'finish':
                return self.uploads.finish(identifier)
            if action == 'cancel':
                return self.uploads.cancel(identifier)
            raise ValueError('Неизвестное действие с загрузкой')
        if operation == 'terminal':
            if action in ('studio-open', 'studio-sync', 'studio-active', 'studio-close'):
                return self.studio_shell(action, data)
            return self.terminal(action, data)
        if operation == 'system':
            return self.system(action, data)
        if operation == 'journal':
            return self.journals.call(action, data)
        raise ValueError('Неизвестная операция')

    def window_instances(self):
        return {f'native-{xid}' for xid in self.graphics.windows} | {f'terminal-{identifier}' for identifier in self.terminals}

    def prune_window_positions(self):
        if self.live_positions:
            for instance in self.live_positions.keys() - self.window_instances():
                del self.live_positions[instance]

    def disassemble(self, action, data):
        now = time.monotonic()
        for identifier, listing in list(self.disassemblies.items()):
            if now - listing.touched > 1800:
                self.disassemblies.pop(identifier).close()
        if action == 'disassemble':
            path = Path(data['path'])
            tool = shutil.which('objdump')
            if not tool:
                return {'missing': 'binutils'}
            if not path.is_absolute() or not path.is_file() or path.stat().st_size > FILE_LIMIT:
                raise ValueError('Выберите бинарный файл размером до 4 МиБ')
            output = tempfile.TemporaryFile()
            try:
                process = subprocess.run([tool, '-d', '-C', '--', str(path)], stdin=subprocess.DEVNULL, stdout=output,
                                         stderr=subprocess.PIPE, timeout=10)
                if process.returncode:
                    raise ValueError(process.stderr[:600].decode(errors='replace').strip() or 'Не удалось разобрать бинарный файл')
                listing = Listing(output)
            except Exception:
                output.close()
                raise
            if len(self.disassemblies) >= 8:
                self.disassemblies.pop(next(iter(self.disassemblies))).close()
            identifier, offset = secrets.token_hex(16), 0
        else:
            identifier, offset = data.get('listing'), data.get('offset')
            if not isinstance(identifier, str) or identifier not in self.disassemblies:
                raise ValueError('Список устарел. Запустите дизассемблирование снова')
            listing = self.disassemblies[identifier]
        listing.touched = now
        self.disassemblies.pop(identifier, None)
        self.disassemblies[identifier] = listing
        if action == 'symbols':
            return listing.symbols(data.get('query', ''), offset)
        if action == 'address':
            offset, address = listing.at_address(data.get('address'))
            return {**listing.page(identifier, offset), 'address': address}
        page = listing.page(identifier, offset)
        return {**page, **listing.symbols('', 0)} if action == 'disassemble' else page

    def icmp_probe(self, action, data):
        if action == 'start':
            target = data.get('target')
            if not isinstance(target, str) or not re.fullmatch(r'[A-Za-z0-9:][A-Za-z0-9.:-]{0,252}', target):
                raise ValueError('Некорректный адрес проверки')
            if not Path('/usr/bin/ping').is_file():
                return {'ok': False, 'missing': 'iputils-ping'}
            for identifier, process in list(self.pings.items()):
                if process.poll() is not None:
                    self.icmp_probe('close', {'id': identifier})
            if len(self.pings) >= 4:
                raise ValueError('Слишком много параллельных проверок')
            identifier = secrets.token_hex(16)
            self.pings[identifier] = subprocess.Popen(
                ['/usr/bin/timeout', '--kill-after=1', '3', '/usr/bin/ping', '-n', '-c', '1', '-W', '2', '--', target],
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env={**os.environ, 'LC_ALL': 'C'})
            return {'id': identifier}
        identifier = data.get('id')
        process = self.pings.get(identifier)
        if action == 'close':
            if process is not None:
                self.pings.pop(identifier)
                with contextlib.suppress(ProcessLookupError):
                    if process.poll() is None:
                        process.terminate()
                process.stdout.close()
            return None
        if action != 'get' or process is None:
            return {'ok': False}
        if process.poll() is None:
            return None
        output, _ = process.communicate()
        self.icmp_probe('close', {'id': identifier})
        match = re.search(rb'time[=<]([0-9.]+)', output)
        return {'ok': process.returncode == 0, 'milliseconds': float(match[1]) if match else None}

    def close(self):
        self.journals.close_all()
        self.disks.close()
        for listing in self.disassemblies.values():
            listing.close()
        for identifier in list(self.pings):
            self.icmp_probe('close', {'id': identifier})
        self.workspace_state.close()
        self.uploads.close()
        self.audio.close()
        self.media.close()
        for identifier in list(self.studio_shells):
            self.studio_shell("studio-close", {"id": identifier})
        for identifier in list(self.terminals):
            self.terminal('close', {'id': identifier})
        for process, output in self.jobs.values():
            if process.poll() is None:
                process.terminate()
            output.close()
        for process in self.commands:
            if process.poll() is None:
                with contextlib.suppress(OSError):
                    process.terminate()
        for _, output in self.sudo_launches.values():
            output.close()
        self.reap_launch_children()
        for pid in self.launch_children:
            with contextlib.suppress(ProcessLookupError):
                os.kill(pid, signal.SIGTERM)
        if self.editable:
            self.editable.close()
        if self.policy_agent is not None and self.policy_agent.poll() is None:
            self.policy_agent.terminate()
            try:
                self.policy_agent.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.policy_agent.kill()
                self.policy_agent.wait()
        self.graphics.close()
        if self.dbus:
            if self.notifier:
                self.notifier.close()
            for mount in ('doc', 'gvfs'):
                with contextlib.suppress(OSError, subprocess.SubprocessError):
                    subprocess.run(['fusermount3', '-uz', str(self.directory / mount)], timeout=2,
                                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.dbus.terminate()
            try:
                self.dbus.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.dbus.kill()
                self.dbus.wait()


if __name__ == '__main__':
    if os.getuid() == 0 and not (os.environ.get('USER') == 'root' and os.environ.get('CLD_ALLOW_ROOT_LOGIN') == '1'):
        raise SystemExit('Worker must run under the authenticated account')
    with os.fdopen(os.dup(1), 'wb') as output, os.fdopen(os.dup(0), 'rb') as requests:
        if '--session' in sys.argv:
            # Do not start D-Bus or any application before logind moves us.
            session_id = requests.readline(128)
            if not session_id.endswith(b'\n'):
                raise SystemExit('Missing broker handshake')
            if session_id != b'\n':
                os.environ['XDG_SESSION_ID'] = session_id.rstrip().decode('ascii')
        with open(os.devnull, 'r+b') as null:
            os.dup2(null.fileno(), 0)
            os.dup2(null.fileno(), 1)
        with tempfile.TemporaryDirectory(prefix=f'cld-{os.getuid()}-', ignore_cleanup_errors=True) as directory:
            session = Session(Path(directory))

            def reply(data):
                payload = json.dumps(data, ensure_ascii=True).encode()
                if len(payload) > MESSAGE_LIMIT:
                    payload = b'{"error":"Response exceeds size limit"}'
                output.write(payload + b'\n')
                output.flush()

            try:
                reply({'ok': {'username': os.environ['USER'], 'home': session.home, 'host': socket.gethostname(),
                              'os': platform.freedesktop_os_release().get('PRETTY_NAME', 'Linux'),
                              'admin': administrator(os.getuid())}})
                while True:
                    terminal_fds = {fd: identifier for identifier, (_, fd) in session.terminals.items()}
                    ready, _, _ = select.select([requests, *terminal_fds], [], [], .5 if session.launch_children else None)
                    session.reap_launch_children()
                    for fd in ready:
                        if fd != requests:
                            session.drain_terminal(terminal_fds[fd], fd)
                    if requests in ready:
                        raw = requests.readline(MESSAGE_LIMIT + 1)
                        if len(raw) > MESSAGE_LIMIT or not raw.endswith(b'\n'):
                            break
                        try:
                            reply({'ok': session.dispatch(json.loads(raw))})
                        except (ValueError, OSError, RuntimeError, KeyError, TypeError, XError, DisplayError, GLib.Error,
                                subprocess.SubprocessError) as exc:
                            reply({'error': str(exc)[:3000] or 'Операция не выполнена'})
            except BrokenPipeError:
                pass
            finally:
                session.close()
