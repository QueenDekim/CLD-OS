"""Authenticate users and own workspaces independently of gateway connections."""

import contextlib
import grp
import json
import logging
import os
from pathlib import Path
import pwd
import re
import secrets
import socket
import socketserver
import struct
import subprocess
import threading

from gi.repository import Gio, GLib

from profile_directory import ProfileDirectory
from system_inventory import users

BASE = Path(__file__).resolve().parent
GATEWAY = pwd.getpwnam(os.getenv('CLD_GATEWAY_USER', 'cld-os'))
SOCKET = Path(os.getenv('CLD_SOCKET', '/run/cld-os/broker.sock'))
LIMIT = 8 * 1024 * 1024
TOKEN = re.compile(r'[A-Za-z0-9_-]{43}')
ALLOW_ROOT_LOGIN = os.getenv('CLD_ALLOW_ROOT_LOGIN') == '1'


def inhibit_idle():
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
        result, files = bus.call_with_unix_fd_list_sync(
            'org.freedesktop.login1', '/org/freedesktop/login1', 'org.freedesktop.login1.Manager', 'Inhibit',
            GLib.Variant('(ssss)', ('idle', 'CLD/OS', 'Active WebGUI session', 'block')),
            GLib.VariantType.new('(h)'), Gio.DBusCallFlags.NONE, 1500, None, None,
        )
        return files.get(result.unpack()[0])
    except GLib.Error:
        return None


def register_session(uid, pid):
    """Put the worker and its future children in a seatless remote login scope."""
    if not Path('/run/systemd/system').is_dir():
        return '', None
    backend = 'wayland' if (BASE / 'cld-wayland-keyboard').is_file() else 'x11'
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
        result, files = bus.call_with_unix_fd_list_sync(
            'org.freedesktop.login1', '/org/freedesktop/login1', 'org.freedesktop.login1.Manager',
            'CreateSession', GLib.Variant('(uusssssussbssa(sv))', (
                uid, pid, 'cld-os', backend, 'user', 'CLD', '', 0, '', '', True, '', '', [],
            )), GLib.VariantType.new('(soshusub)'), Gio.DBusCallFlags.NONE, 5000, None, None,
        )
        session, _, _, handle, owner, _, _, existing = result.unpack()
        if existing or owner != uid:
            raise RuntimeError('Unexpected logind session for CLD/OS worker')
        return session, files.get(handle)
    except GLib.Error as exc:
        logging.warning('Cannot register CLD/OS session with logind: %s', exc)
        return '', None


class Workspace:
    def __init__(self, account, groups):
        self.token = secrets.token_urlsafe(32)
        self.uid = account.pw_uid
        self.attached = False
        self.locked = False
        self.stopped = False
        self.inhibitor = inhibit_idle()
        self.session_fd = None
        self.process = None
        self.worker, peer = socket.socketpair()
        try:
            with peer:
                home = account.pw_dir
                name = account.pw_name
                environment = {
                    'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C.UTF-8',
                    'CLD_GATEWAY_USER': GATEWAY.pw_name, 'USER': name, 'LOGNAME': name,
                    'HOME': home, 'SHELL': account.pw_shell or '/bin/sh',
                    'XDG_DATA_DIRS': (f'{home}/.local/share/flatpak/exports/share:'
                                      '/var/lib/flatpak/exports/share:/var/lib/snapd/desktop:/usr/local/share:/usr/share'),
                }
                if account.pw_uid == 0 and ALLOW_ROOT_LOGIN:
                    environment['CLD_ALLOW_ROOT_LOGIN'] = '1'
                self.process = subprocess.Popen(
                    ['/usr/bin/python3', '-E', '-s', str(BASE / 'worker.py'), '--session'],
                    stdin=peer, stdout=peer, cwd='/',
                    env=environment, user=account.pw_uid, group=account.pw_gid, extra_groups=groups,
                    umask=0o077, start_new_session=True,
                )
            session, self.session_fd = register_session(self.uid, self.process.pid)
            self.worker.sendall(session.encode('ascii') + b'\n')
            self.responses = self.worker.makefile('rb')
            self.worker.settimeout(8)
            identity = json.loads(self.responses.readline(LIMIT + 1))['ok']
            self.worker.settimeout(None)
            self.identity = {**identity, 'workspace': secrets.token_urlsafe(16)}
        except Exception:
            self.stop()
            raise

    def stop(self):
        if self.stopped:
            return
        self.stopped = True
        with contextlib.suppress(OSError):
            self.worker.shutdown(socket.SHUT_RDWR)
        self.worker.close()
        if hasattr(self, 'responses'):
            self.responses.close()
        if self.inhibitor is not None:
            os.close(self.inhibitor)
        if self.session_fd is not None:
            os.close(self.session_fd)


class Connection(socketserver.BaseRequestHandler):
    def reply(self, data):
        self.request.sendall(json.dumps(data).encode() + b'\n')

    def authenticate(self, data):
        if data.get('action') == 'resume':
            token = data.get('token')
            if not isinstance(token, str) or not TOKEN.fullmatch(token):
                return None
            with self.server.lock:
                return self.server.workspaces.get(token)
        try:
            name, password = data['username'], data['password']
            if not isinstance(name, str) or not isinstance(password, str):
                raise ValueError
            password = password.encode()
            if not 0 < len(name) <= 128 or '\0' in name or not 0 < len(password) <= 1024:
                raise ValueError
            account = pwd.getpwnam(name)
            root = account.pw_uid == 0 and name == account.pw_name == 'root' and ALLOW_ROOT_LOGIN
            if (not (root or 1000 <= account.pw_uid < 60000)
                    or account.pw_shell.endswith(('nologin', '/false'))):
                raise ValueError
            groups = os.getgrouplist(name, account.pw_gid)
            allowed_group = os.getenv('CLD_LOGIN_GROUP', '')
            if not root and allowed_group and grp.getgrnam(allowed_group).gr_gid not in groups:
                raise ValueError
            auth = subprocess.run([BASE / 'pam-check', name], input=password, timeout=15,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if auth.returncode:
                raise ValueError
        except (KeyError, TypeError, ValueError, UnicodeError, OSError, subprocess.TimeoutExpired):
            return None
        with self.server.lock:
            self.server.reap()
            existing = next((workspace for workspace in self.server.workspaces.values()
                             if workspace.uid == account.pw_uid and workspace.identity['username'] == name), None)
            if existing:
                return existing
            if len(self.server.workspaces) >= 24:
                raise RuntimeError('Открыто слишком много сеансов')
            workspace = Workspace(account, groups)
            self.server.workspaces[workspace.token] = workspace
            return workspace

    def handle(self):
        credentials = self.request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
        if struct.unpack('3i', credentials)[1] != GATEWAY.pw_uid:
            return
        self.request.settimeout(10)
        try:
            with self.request.makefile('rb') as stream:
                raw = stream.readline(8193)
                if len(raw) > 8192 or not raw.endswith(b'\n'):
                    return
                data = json.loads(raw)
                try:
                    workspace = self.authenticate(data)
                except (RuntimeError, OSError, KeyError, ValueError) as exc:
                    self.reply({'unavailable': str(exc)})
                    return
                if not workspace:
                    self.reply({'error': 'Неверные учётные данные или вход запрещён'})
                    return
                with self.server.lock:
                    if workspace.stopped or workspace.process.poll() is not None:
                        self.reply({'error': 'Сеанс завершён'})
                        return
                    if data.get('action') != 'resume':
                        workspace.locked = False
                    identity = {'ok': workspace.identity, 'token': workspace.token, 'locked': workspace.locked}
                    if workspace.attached:
                        self.reply({**identity, 'attached': True})
                        return
                    workspace.attached = True
                try:
                    self.request.settimeout(None)
                    self.reply(identity)
                    while raw := stream.readline(LIMIT + 1):
                        if len(raw) > LIMIT or not raw.endswith(b'\n'):
                            break
                        request = json.loads(raw)
                        operation, action = request.get('operation'), request.get('action')
                        if operation == 'lock-session':
                            with self.server.lock:
                                workspace.locked = True
                            self.reply({'ok': None})
                            continue
                        if workspace.locked and (operation, action) not in (
                                ('audio', 'close'), ('frame', 'release'), ('window', 'blur'), ('journal', 'close')):
                            self.reply({'locked': True})
                            continue
                        if operation == 'exit-session':
                            with self.server.lock:
                                self.server.workspaces.pop(workspace.token, None)
                                self.server.stopping.append(workspace.process)
                                workspace.stop()
                            self.reply({'ok': None})
                            break
                        if operation == 'system' and action in ('users', 'avatar'):
                            try:
                                directory = self.server.profiles
                                if action == 'users':
                                    result = directory.names(users())
                                else:
                                    result = directory.avatar(int(request['uid']), request.get('username'))
                                self.reply({'ok': result})
                            except (KeyError, ValueError, TypeError, OverflowError, OSError):
                                self.reply({'error': 'Не удалось получить сведения о пользователях'})
                            continue
                        workspace.worker.sendall(raw)
                        response = workspace.responses.readline(LIMIT + 1)
                        if not response or len(response) > LIMIT:
                            break
                        if ((operation == 'profile' and action == 'save')
                                or (operation == 'system' and action == 'account' and request.get('verb') == 'save')):
                            if response.startswith(b'{"ok":'):
                                self.server.profiles.changed.set()
                        self.request.sendall(response)
                finally:
                    with self.server.lock:
                        workspace.attached = False
        except (ConnectionError, OSError, ValueError, AttributeError):
            return


class Broker(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True

    def __init__(self, *args):
        self.lock = threading.Lock()
        self.workspaces = {}
        self.stopping = []
        self.profiles = ProfileDirectory()
        super().__init__(*args)
        threading.Thread(target=self.profiles.run, name='profile-directory', daemon=True).start()

    def server_close(self):
        self.profiles.close()
        super().server_close()

    def reap(self):
        self.stopping = [process for process in self.stopping if process.poll() is None]
        for token, workspace in list(self.workspaces.items()):
            if workspace.process.poll() is not None:
                self.workspaces.pop(token)
                workspace.stop()

    def service_actions(self):
        with self.lock:
            self.reap()


if __name__ == '__main__':
    if os.getuid() != 0 or GATEWAY.pw_uid == 0:
        raise SystemExit('Start the broker as root and configure an unprivileged gateway account')
    os.umask(0o177)
    SOCKET.unlink(missing_ok=True)
    with Broker(str(SOCKET), Connection) as server:
        os.chown(SOCKET, 0, GATEWAY.pw_gid)
        SOCKET.chmod(0o660)
        server.serve_forever()
