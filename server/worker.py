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
import secrets
import shlex
import shutil
import signal
import socket
import stat
import struct
import subprocess
import tempfile
import termios

import gi
from graphics import Graphics
from gpu import StreamSettings
from app_icons import AppIcons
from audio import Audio
from chooser import FileChooser
from fonts import Fonts
from mounts import mounted_media
from pacing import application_pacing
from status_notifier import StatusNotifier
from service_admin import exchange as service_admin
from service_config import administrator
from uploads import UPLOAD_ID, Uploads, rename_noreplace
from web_library import Media, library
from desktop_shortcuts import desktop_shortcuts
from window_positions import window_positions
from Xlib.error import DisplayError, XError

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib

FILE_LIMIT = 4 * 1024 * 1024
MESSAGE_LIMIT = 8 * 1024 * 1024


def encode(data):
    return base64.b64encode(data).decode('ascii')


def run(*args, timeout=8):
    result = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            encoding='utf-8', errors='replace', timeout=timeout, env={**os.environ, 'SYSTEMD_PAGER': 'cat'})
    if result.returncode:
        raise RuntimeError((result.stderr or result.stdout or f'Код завершения {result.returncode}')[-3000:].strip())
    return result.stdout[:150000]


def file_path(data, key='path'):
    path = Path(data[key])
    if not path.is_absolute():
        raise ValueError('Требуется абсолютный путь')
    return path


class Session:
    def __init__(self, directory):
        self.directory = directory
        self.graphics = Graphics(directory)
        self.audio = Audio(directory)
        self.fonts = Fonts(directory)
        self.dbus = None
        self.notifier = None
        self.chooser = None
        self.media = Media(directory)
        self.uploads = Uploads()
        self.live_positions = {}
        self.terminals = {}
        self.jobs = {}
        self.commands = []
        self.applications = {}
        self.frame_pacing = application_pacing()
        self.exited_terminals = set()
        self.home = os.environ['HOME']
        self.stream_settings = StreamSettings(self.home)
        self.icons = AppIcons(self.home)
        os.environ.update(XDG_RUNTIME_DIR=str(directory), XDG_CURRENT_DESKTOP='CLD', XDG_SESSION_DESKTOP='CLD')
        os.environ.update(GTK_USE_PORTAL='1', GDK_DEBUG='portals')
        os.environ.update(self.audio.environment)
        os.chdir(self.home if Path(self.home).is_dir() else '/')

    def apps(self):
        context = GLib.MainContext.default()
        for _ in range(32):
            if not context.iteration(False):
                break
        self.applications = {app.get_id(): app for app in Gio.AppInfo.get_all() if app.get_id() and app.should_show()}
        records = [{'id': key, 'name': app.get_display_name(), 'description': app.get_description() or '',
                    'terminal': app.get_boolean('Terminal'), 'wmClass': app.get_startup_wm_class() or app.get_executable(),
                    'icon': self.icons.get(icon.to_string() if (icon := app.get_icon()) else None)}
                   for key, app in self.applications.items() if isinstance(app, Gio.DesktopAppInfo)]
        return sorted(records, key=lambda app: app['name'].casefold())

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
                if self.frame_pacing:
                    with contextlib.suppress(GLib.Error):
                        environment = {key: os.environ[key] for key in ('DISPLAY', 'XAUTHORITY', 'LIBGL_ALWAYS_SOFTWARE')}
                        self.notifier.connection.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
                            'org.freedesktop.DBus', 'UpdateActivationEnvironment',
                            GLib.Variant('(a{ss})', ({**environment, **self.frame_pacing},)), None,
                            Gio.DBusCallFlags.NONE, 1000, None)
        if self.audio.service is None:
            with contextlib.suppress(OSError, RuntimeError):
                self.audio.start()

    def launch(self, data):
        if data.get('path') is not None:
            path = file_path(data)
            target = Gio.File.new_for_path(str(path))
            try:
                app = target.query_default_handler(None)
            except GLib.Error as exc:
                if not exc.matches(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND) or not path.is_file():
                    raise
                mime, _ = Gio.content_type_guess(str(path), None)
                app = Gio.AppInfo.get_default_for_type(mime, False)
            if not app:
                raise ValueError('Для этого типа файла нет приложения')
            files = [target]
        else:
            self.apps()
            app = self.applications[data['id']]
            files = []
        self.display()
        context = Gio.AppLaunchContext()
        for key in ('DISPLAY', 'XAUTHORITY', 'XDG_SESSION_TYPE', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
                    'LIBGL_ALWAYS_SOFTWARE', 'QT_QPA_PLATFORM', 'QT_QPA_PLATFORMTHEME', 'GDK_BACKEND', 'GTK_USE_PORTAL', 'GDK_DEBUG',
                    'PULSE_SERVER', 'PULSE_SINK', 'PULSE_COOKIE'):
            context.setenv(key, os.environ[key])
        for key, value in self.frame_pacing.items():
            context.setenv(key, value)
        if not app.launch(files, context):
            raise RuntimeError('Приложение не запустилось')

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
        path = file_path(data)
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
                    if data.get('picker') and not directory:
                        kind, _ = Gio.content_type_guess(entry.name, None)
                        record['mime'] = Gio.content_type_get_mime_type(kind)
                    entries.append(record)
            return sorted(entries, key=lambda row: (not row['directory'], row['name'].casefold()))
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
        elif action == 'copy':
            destination = file_path(data, 'destination')
            fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
            with os.fdopen(fd, 'rb') as source:
                if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                    raise ValueError('Копирование поддерживается для обычных файлов')
                with destination.open('xb') as target:
                    try:
                        shutil.copyfileobj(source, target)
                        target.flush()
                    except OSError:
                        destination.unlink(missing_ok=True)
                        raise
        elif action == 'rename':
            destination = file_path(data, 'destination')
            rename_noreplace(path, destination)
        elif action == 'delete':
            if not path.is_symlink() and path.is_dir():
                path.rmdir()
            else:
                path.unlink()
        elif action == 'chmod':
            mode = data['mode']
            if not isinstance(mode, str) or len(mode) != 3 or any(digit not in '01234567' for digit in mode):
                raise ValueError('Введите три восьмеричные цифры, например 640')
            path.chmod(int(mode, 8))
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

    def terminal(self, action, data):
        if action == 'list':
            return list(self.terminals)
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
                    shell = os.environ['SHELL']
                    os.execv(shell, [shell, '-i'])
                finally:
                    os._exit(127)
            os.set_blocking(fd, False)
            identifier = secrets.token_hex(12)
            self.terminals[identifier] = (pid, fd)
            return identifier
        identifier = data['id']
        pid, fd = self.terminals[identifier]
        if action == 'read':
            try:
                return {'data': encode(os.read(fd, 65536)), 'closed': False}
            except BlockingIOError:
                return {'data': '', 'closed': False}
            except OSError as exc:
                if exc.errno != errno.EIO:
                    raise
                self.terminal('close', data)
                return {'data': '', 'closed': True}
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
            os.close(fd)
            try:
                os.killpg(pid, signal.SIGHUP)
                self.exited_terminals.add(pid)
            except (ChildProcessError, ProcessLookupError):
                pass
        else:
            raise ValueError('Неизвестная операция терминала')

    def system(self, action, data):
        if action == 'info':
            return {'host': socket.gethostname(), 'os': platform.freedesktop_os_release().get('PRETTY_NAME', 'Linux'),
                    'kernel': os.uname().release, 'uptime': float(Path('/proc/uptime').read_text().split()[0]),
                    'load': list(os.getloadavg()), 'memory': '\n'.join(Path('/proc/meminfo').read_text().splitlines()[:5])}
        commands = {
            'processes': ('ps', '-u', str(os.getuid()), '-o', 'pid,stat,%cpu,%mem,comm', '--sort=-%cpu'),
            'services': ('systemctl', 'list-units', '--type=service', '--all', '--no-pager', '--no-legend'),
            'logs': ('journalctl', '-n', '100', '--no-pager'),
            'network': ('ip', '-brief', 'address'),
            'packages': ('dpkg-query', '-W', '-f=${binary:Package}\t${Version}\n'),
            'users': ('getent', 'passwd'),
            'groups': ('getent', 'group'),
            'storage': ('lsblk', '-o', 'NAME,SIZE,TYPE,FSTYPE,MOUNTPOINTS'),
        }
        if action in commands:
            return run(*commands[action])
        if action == 'signal':
            pid = int(data['pid'])
            if pid <= 1 or pid == os.getpid() or Path(f'/proc/{pid}').stat().st_uid != os.getuid():
                raise ValueError('Процесс не принадлежит пользователю')
            fd = os.pidfd_open(pid)
            try:
                if Path(f'/proc/{pid}').stat().st_uid != os.getuid():
                    raise ValueError('Процесс не принадлежит пользователю')
                signal.pidfd_send_signal(fd, signal.SIGTERM)
            finally:
                os.close(fd)
            return None
        if action == 'service' and data['verb'] in ('start', 'stop', 'restart'):
            unit = data['unit']
            if not isinstance(unit, str) or not unit.endswith('.service') or len(unit) > 256 or '/' in unit:
                raise ValueError('Укажите имя службы .service')
            return run('systemctl', '--no-ask-password', data['verb'], '--', unit)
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
        if operation == 'service-config':
            return service_admin({'action': action, 'values': data.get('values')})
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
        if operation == 'run':
            return self.launch_command(data)
        if operation in ('windows', 'desktop'):
            windows = self.graphics.list()
            self.audio.observe_windows(set(self.graphics.app_pids.values()))
            self.prune_window_positions()
            if operation == 'desktop':
                return {'windows': windows, 'choosers': self.chooser.perform('list', {}) if self.chooser else []}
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
        if operation == 'chooser':
            return self.chooser.perform(action, data) if self.chooser else []
        if operation == 'library':
            return library(self.home, action, data)
        if operation == 'desktop-shortcuts':
            return desktop_shortcuts(self.home, action, data)
        if operation == 'media':
            value = self.media.call(action, data)
            return encode(value) if isinstance(value, bytes) else value
        if operation == 'frame':
            if action == 'release':
                if self.graphics.frames:
                    self.graphics.frames.executor.submit(self.graphics.frames.stop_encoder, int(data['id']))
                return None
            encoder = self.stream_settings.encoder() if data.get('video') is True else None
            version, contents, popups, pending = self.graphics.frame(int(data['id']), data.get('known'), data.get('patches', False), encoder)
            return {'version': version, 'data': encode(contents) if contents is not None else None, 'popups': popups, 'pending': pending}
        if operation == 'window':
            return self.graphics.control(int(data['id']), action, data)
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
                    self.graphics.surfaces.owner = 'tray'
                    screen = self.graphics.connection.screen()
                    return self.notifier.pointer(identifier, int(data['button']), 12, screen.height_in_pixels - 16)
            if action == 'pointer' and self.graphics.connection:
                return self.graphics.surfaces.tray_pointer(data)
            if action == 'dismiss' and self.graphics.connection and self.graphics.surfaces.owner == 'tray':
                return self.graphics.dismiss_popups('tray')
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
            return self.terminal(action, data)
        if operation == 'system':
            return self.system(action, data)
        raise ValueError('Неизвестная операция')

    def window_instances(self):
        return {f'native-{xid}' for xid in self.graphics.windows} | {f'terminal-{identifier}' for identifier in self.terminals}

    def prune_window_positions(self):
        if self.live_positions:
            for instance in self.live_positions.keys() - self.window_instances():
                del self.live_positions[instance]

    def close(self):
        self.uploads.close()
        self.audio.close()
        self.media.close()
        for identifier in list(self.terminals):
            self.terminal('close', {'id': identifier})
        for process, output in self.jobs.values():
            if process.poll() is None:
                process.terminate()
            output.close()
        for process in self.commands:
            if process.poll() is None:
                process.terminate()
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
    if os.getuid() == 0:
        raise SystemExit('Worker must run under the authenticated account')
    with os.fdopen(os.dup(1), 'wb') as output, os.fdopen(os.dup(0), 'rb') as requests:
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
                              'admin': administrator(os.getuid())}})
                while raw := requests.readline(MESSAGE_LIMIT + 1):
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
