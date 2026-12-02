"""Provision Docker accounts and supervise the CLD/OS services."""

import grp
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import signal
import socketserver
import subprocess
import sys
import time

LIB = Path('/usr/lib/cld-os')
sys.path.insert(0, str(LIB))

import service_admin
from service_config import FIELDS, STATE, atomic, health, pending, PENDING, validate

ACTIVE = Path('/run/cld-os/container.json')
MANAGED = STATE / 'container.json'
DOCKER_FIELDS = ('bind', 'port', 'login_group')
ENV = os.environ


def flag(name, default, legacy=None):
    value = ENV.get(name, ENV.get(legacy, default) if legacy else default)
    if value not in ('true', 'false', '1', '0'):
        raise ValueError(f'{name} must be true or false')
    return value in ('true', '1')


def account(name, desktop=False):
    if not re.fullmatch(r'[a-z_][a-z0-9_-]{0,30}', name):
        raise ValueError('Expected a Linux account name')
    try:
        user = pwd.getpwnam(name)
    except KeyError:
        uid = ('--uid', '1000') if desktop else ()
        subprocess.run(['useradd', '--create-home', '--user-group', '--shell', '/bin/bash', *uid, name], check=True)
        return
    if not (user.pw_uid == 1000 if desktop else user.pw_uid == 0 or 1000 <= user.pw_uid < 60000):
        raise ValueError(f'{name} is not a desktop login account')


def initial_password(name, supplied, fallback):
    current = subprocess.check_output(['getent', 'shadow', name], text=True).split(':')[1]
    if current and not current.startswith(('!', '*')):
        return
    password = supplied if supplied is not None else fallback()
    if not password or any(char in password for char in '\r\n\0') or len(password.encode()) > 1024:
        raise ValueError(f'Password for {name} must be a non-empty single line of up to 1024 bytes')
    subprocess.run(['chpasswd'], input=f'{name}:{password}\n', text=True, check=True)


def desktop_password():
    file = Path(ENV.get('CLD_PASSWORD_FILE', '/run/secrets/cld-os-password'))
    return file.read_text().rstrip('\n') if file.exists() else 'change_me'


def admin_password():
    file = STATE / 'admin-password'
    if not file.exists():
        atomic(file, secrets.token_urlsafe(24) + '\n', 0o600)
    return file.read_text().strip()


def provision():
    desktop = ENV.get('CLD_USER') or ENV.get('CLD_USERNAME') or 'cld'
    admin = ENV.get('CLD_ADMIN_USER') or 'root'
    public = flag('PUBLIC', 'false')
    sudo = flag('CLD_USER_SUDO', 'true', 'CLD_ADMIN')
    root = flag('CLD_ROOT_ACCESS', 'false', 'CLD_ALLOW_ROOT_LOGIN')
    public_ip = str(ipaddress.ip_address(ENV.get('PUBLIC_IP', '0.0.0.0'))) if public else '127.0.0.1'
    if admin == desktop:
        raise ValueError('CLD_ADMIN_USER must differ from CLD_USER')
    account(desktop, desktop=True)
    account(admin)
    initial_password(desktop, ENV.pop('CLD_PASSWORD', None), desktop_password)
    initial_password(admin, ENV.pop('CLD_ADMIN_PASSWORD', None), admin_password)
    for name in ('cld-os-admin', 'sudo'):
        if sudo:
            subprocess.run(['usermod', '-aG', name, desktop], check=True)
        elif desktop in grp.getgrnam(name).gr_mem:
            subprocess.run(['gpasswd', '-d', desktop, name], check=True)
    login_group = ENV.get('CLD_LOGIN_GROUP', 'cld-os-login')
    subprocess.run(['usermod', '-aG', login_group, desktop], check=True)
    if admin != 'root':
        subprocess.run(['usermod', '-aG', f'{login_group},cld-os-admin,sudo', admin], check=True)
    ENV.update(CLD_ALLOW_ROOT_LOGIN=str(int(root)), CLD_GATEWAY_USER='cld-os', CLD_SOCKET='/run/cld-os/broker.sock')
    return {
        'origin': (ENV.get('PUBLIC_HTTPS_ADDRESS') or ENV.get('CLD_ORIGIN') or 'https://localhost:18443').rstrip('/'),
        'additional_origins': ' '.join(address.rstrip('/') for address in
                                       ENV.get('ADDITIONAL_HTTPS_ADDRESS', ENV.get('CLD_ADDITIONAL_ORIGINS', '')).split()),
        'bind': ENV.get('CLD_BIND') or public_ip,
        'port': ENV.get('CLD_PORT', '18443'),
        'tls_cert': ENV.get('CLD_TLS_CERT', '/etc/cld-os/tls/cert.pem'),
        'tls_key': ENV.get('CLD_TLS_KEY', '/etc/cld-os/tls/key.pem'),
        'login_group': login_group,
    }


class Runtime:
    def __init__(self, base):
        self.base = base
        self.active = {}
        self.children = {}
        self.apply_at = None
        self.apply_error = ''
        self.stopping = False

    def configure(self, changes):
        if not isinstance(changes, dict):
            raise ValueError('Invalid service configuration')
        if any(name in changes and changes[name] != self.base[name] for name in DOCKER_FIELDS):
            raise ValueError('Change the bind address, port and login group through Docker')
        result = validate({**self.base, **changes})
        if not result['tls_cert']:
            raise ValueError('Docker deployments require a TLS certificate and key')
        return result

    def snapshot(self):
        return {
            'active': self.active, 'pending': pending(), 'readOnly': DOCKER_FIELDS, 'applyError': self.apply_error,
            'services': {'broker': self.state('broker'), 'gateway': self.state('gateway'), 'admin socket': 'active'},
        }

    def state(self, name):
        process = self.children.get(name)
        return 'active' if process and process.poll() is None else 'inactive'

    def stage(self, changes):
        if not isinstance(changes, dict):
            raise ValueError('Invalid service configuration')
        values = self.configure({**(pending() or self.active), **changes})
        atomic(PENDING, json.dumps(values), 0o600)
        self.apply_error = ''
        return self.snapshot()

    def schedule_apply(self):
        if pending() is None:
            raise ValueError('No staged service configuration')
        self.apply_at = time.monotonic() + 1
        return {'scheduled': True}

    def start(self, values):
        environment = {**ENV, **{FIELDS[key]: value for key, value in values.items()}}
        python = ('/usr/bin/python3', '-E')
        Path(ENV['CLD_SOCKET']).unlink(missing_ok=True)
        self.children['broker'] = subprocess.Popen([*python, LIB / 'broker.py'], env=environment)
        self.children['gateway'] = subprocess.Popen([
            'setpriv', '--reuid=cld-os', '--regid=cld-os', '--init-groups', '--no-new-privs', *python, LIB / 'gateway.py',
        ], env=environment)
        self.active = values
        atomic(ACTIVE, json.dumps(values), 0o644)

    def stop(self):
        for process in self.children.values():
            if process.poll() is None:
                process.terminate()
        for process in self.children.values():
            try:
                process.wait(timeout=6)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        self.children.clear()

    def apply(self):
        self.apply_at = None
        previous = self.active
        try:
            values = self.configure(pending())
            self.stop()
            self.start(values)
            health(values)
            overrides = {name: value for name, value in values.items() if value != self.base[name]}
            atomic(MANAGED, json.dumps(overrides), 0o600)
        except (ValueError, OSError, RuntimeError, subprocess.SubprocessError) as error:
            self.apply_error = str(error)
            if self.active != previous or len(self.children) != 2 or any(p.poll() is not None for p in self.children.values()):
                self.stop()
                self.start(previous)
                health(previous)
            return
        self.apply_error = ''
        PENDING.unlink(missing_ok=True)

    def serve(self):
        path = Path(service_admin.SOCKET)
        path.parent.mkdir(mode=0o755, exist_ok=True)
        path.unlink(missing_ok=True)

        def request(connection, address, server):
            result = service_admin.handle(connection, self)
            connection.sendall(json.dumps(result, ensure_ascii=False).encode() + b'\n')

        try:
            with socketserver.UnixStreamServer(str(path), request) as server:
                server.timeout = .25
                os.chown(path, 0, grp.getgrnam('cld-os-admin').gr_gid)
                path.chmod(0o660)
                overrides = json.loads(MANAGED.read_text()) if MANAGED.exists() else {}
                self.start(self.configure(overrides))
                while not self.stopping:
                    server.handle_request()
                    if self.apply_at is not None and time.monotonic() >= self.apply_at:
                        self.apply()
                    if any(process.poll() is not None for process in self.children.values()):
                        raise RuntimeError('A CLD/OS process exited')
        finally:
            self.stop()
            path.unlink(missing_ok=True)


if __name__ == '__main__':
    try:
        STATE.mkdir(mode=0o700, exist_ok=True)
        base = provision()
        if (base['tls_cert'], base['tls_key']) == ('/etc/cld-os/tls/cert.pem', '/etc/cld-os/tls/key.pem'):
            subprocess.run([LIB / 'init-local-tls.sh'], check=True)
        runtime = Runtime(base)
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, lambda *_: setattr(runtime, 'stopping', True))
        runtime.serve()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
