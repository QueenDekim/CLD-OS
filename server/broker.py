"""Authenticate the gateway's login requests, then hand each socket to a Unix user."""

import contextlib
import grp
import json
import os
from pathlib import Path
import pwd
import socket
import socketserver
import struct
import subprocess

from gi.repository import Gio, GLib


BASE = Path(__file__).resolve().parent
GATEWAY = pwd.getpwnam(os.getenv('CLD_GATEWAY_USER', 'cld-os'))
SOCKET = Path(os.getenv('CLD_SOCKET', '/run/cld-os/broker.sock'))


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


class Login(socketserver.BaseRequestHandler):
    def reply(self, data):
        self.request.sendall(json.dumps(data).encode() + b'\n')

    def handle(self):
        credentials = self.request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
        if struct.unpack('3i', credentials)[1] != GATEWAY.pw_uid:
            return
        self.request.settimeout(10)
        try:
            with self.request.makefile('rb', buffering=0) as stream:
                raw = stream.readline(8193)
            if len(raw) > 8192 or not raw.endswith(b'\n'):
                return
            data = json.loads(raw)
            name, password = data['username'], data['password']
            if not isinstance(name, str) or not isinstance(password, str):
                raise ValueError
            password = password.encode()
            if not 0 < len(name) <= 128 or '\0' in name or not 0 < len(password) <= 1024:
                raise ValueError
            auth = subprocess.run([BASE / 'pam-check', name], input=password, timeout=15,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if auth.returncode:
                raise ValueError
            account = pwd.getpwnam(name)
            allowed_group = os.getenv('CLD_LOGIN_GROUP', '')
            groups = os.getgrouplist(name, account.pw_gid)
            if (account.pw_uid < 1000 or account.pw_uid >= 60000 or account.pw_shell.endswith(('nologin', '/false'))
                    or (allowed_group and grp.getgrnam(allowed_group).gr_gid not in groups)):
                raise ValueError
        except (KeyError, TypeError, ValueError, UnicodeError, OSError, subprocess.TimeoutExpired):
            self.reply({'error': 'Неверные учётные данные или вход запрещён'})
            return

        environment = {
            'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C.UTF-8', 'CLD_GATEWAY_USER': GATEWAY.pw_name,
            'USER': name, 'LOGNAME': name, 'HOME': account.pw_dir, 'SHELL': account.pw_shell or '/bin/sh',
            'XDG_DATA_DIRS': (f'{account.pw_dir}/.local/share/flatpak/exports/share:'
                              '/var/lib/flatpak/exports/share:/var/lib/snapd/desktop:/usr/local/share:/usr/share'),
        }
        self.request.settimeout(None)
        inhibitor = inhibit_idle()
        try:
            process = subprocess.Popen(
                ['/usr/bin/python3', '-E', str(BASE / 'worker.py')], stdin=self.request,
                stdout=self.request, cwd='/', env=environment, user=account.pw_uid,
                group=account.pw_gid, extra_groups=groups, umask=0o077, start_new_session=True,
            )
            self.request.close()
            process.wait()
        except OSError:
            with contextlib.suppress(OSError):
                self.reply({'error': 'Не удалось запустить сеанс'})
        finally:
            if inhibitor is not None:
                os.close(inhibitor)


class Broker(socketserver.ForkingMixIn, socketserver.UnixStreamServer):
    max_children = 48
    block_on_close = False


if __name__ == '__main__':
    if os.getuid() != 0 or GATEWAY.pw_uid == 0:
        raise SystemExit('Start the broker as root and configure an unprivileged gateway account')
    os.umask(0o177)
    SOCKET.unlink(missing_ok=True)
    with Broker(str(SOCKET), Login) as server:
        os.chown(SOCKET, 0, GATEWAY.pw_gid)
        SOCKET.chmod(0o660)
        server.serve_forever()
