"""Configuration shared by the local CLI and the service administrator socket."""

from contextlib import contextmanager, suppress
import fcntl
import grp
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import shlex
import ssl
import subprocess
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, HTTPSHandler, build_opener

BASE = Path('/etc/cld-os/cld-os.env')
MANAGED = Path('/etc/cld-os/service.env')
STATE = Path('/var/lib/cld-os-config')
PENDING = STATE / 'pending.json'
FIELDS = {
    'origin': 'CLD_ORIGIN', 'additional_origins': 'CLD_ADDITIONAL_ORIGINS', 'bind': 'CLD_BIND', 'port': 'CLD_PORT',
    'tls_cert': 'CLD_TLS_CERT', 'tls_key': 'CLD_TLS_KEY', 'login_group': 'CLD_LOGIN_GROUP',
}
DEFAULTS = dict(origin='https://localhost:18443', additional_origins='', bind='127.0.0.1', port='18443',
                tls_cert='', tls_key='', login_group='cld-os-login')


def command(*args, capture=False):
    return subprocess.run(args, check=True, text=True, timeout=25, capture_output=capture).stdout


def administrator(uid):
    if uid == 0:
        return True
    try:
        user = pwd.getpwuid(uid)
        group = grp.getgrnam('cld-os-admin').gr_gid
        return group in os.getgrouplist(user.pw_name, user.pw_gid)
    except KeyError:
        return False


def parse_environment(tokens):
    values = {}
    for token in tokens:
        name, separates, value = token.partition('=')
        if separates:
            values[name] = value
    return values


def environment_file(path):
    try:
        lines = path.read_text(encoding='utf-8').splitlines()
    except FileNotFoundError:
        return {}
    tokens = []
    for line in lines:
        if line.lstrip().startswith(('#', ';')) or '=' not in line:
            continue
        name, value = line.split('=', 1)
        if name.strip() in FIELDS.values():
            tokens.append(f'{name.strip()}={" ".join(shlex.split(value))}')
    return parse_environment(tokens)


def effective():
    values = {}
    for unit in ('cld-os-broker.service', 'cld-os.service'):
        with suppress(OSError, subprocess.SubprocessError):
            values.update(parse_environment(shlex.split(command('systemctl', 'show', '--property=Environment', '--value', unit, capture=True))))
    values.update(environment_file(BASE))
    values.update(environment_file(MANAGED))
    return {field: values.get(variable, DEFAULTS[field]) for field, variable in FIELDS.items()}


def origin(value):
    parsed = urlsplit(value)
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.username is not None or parsed.password is not None
            or parsed.path or parsed.query or parsed.fragment or not re.fullmatch(r'[A-Za-z0-9.\-:\[\]]+', parsed.netloc)
            or parsed.port == 0):
        raise ValueError(f'Expected an HTTPS origin: {value}')
    return parsed.hostname, parsed.port or 443


def validate(values, check_files=True):
    if not isinstance(values, dict) or not values.keys() <= FIELDS.keys():
        raise ValueError('Unknown service configuration field')
    if any(not isinstance(value, str) or len(value) > 2048 or any(ord(char) < 32 for char in value) for value in values.values()):
        raise ValueError('Invalid service configuration value')
    values = {name: values.get(name, default).strip() for name, default in DEFAULTS.items()}
    ipaddress.ip_address(values['bind'])
    if not values['port'].isascii() or not values['port'].isdecimal() or not 1 <= int(values['port']) <= 65535:
        raise ValueError('Port must be between 1 and 65535')
    values['port'] = str(int(values['port']))
    origins = {origin(item) for item in (values['origin'], *values['additional_origins'].split())}
    values['additional_origins'] = ' '.join(values['additional_origins'].split())
    if origin('https://cld-store.dekimdev.ru') in origins:
        raise ValueError('The app store must use a separate HTTPS origin')
    if not re.fullmatch(r'[A-Za-z0-9_.-]{1,64}', values['login_group']):
        raise ValueError('A Linux login group is required')
    if check_files:
        try:
            grp.getgrnam(values['login_group'])
        except KeyError:
            raise ValueError('The Linux login group does not exist') from None
    certificate, key = values['tls_cert'], values['tls_key']
    if bool(certificate) != bool(key):
        raise ValueError('Set both TLS paths or clear both for a reverse proxy')
    for path in (certificate, key):
        if path and (not path.startswith('/') or Path(path).parts[1:2] in (('home',), ('root',))):
            raise ValueError('Use absolute TLS paths accessible to the gateway, such as /etc/cld-os/tls')
    if certificate and check_files:
        try:
            command('runuser', '-u', 'cld-os', '--', '/usr/bin/python3', '-I', '-c',
                    'import os, ssl, sys; assert all(os.path.isfile(p) for p in sys.argv[1:]); '
                    'ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(*sys.argv[1:])', certificate, key, capture=True)
        except (OSError, subprocess.SubprocessError):
            raise ValueError('The gateway cannot read a matching TLS certificate and key') from None
    return values


@contextmanager
def locked():
    STATE.mkdir(mode=0o700, exist_ok=True)
    with (STATE / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def atomic(path, body, mode):
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix=f'.{path.name}-')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as output:
            output.write(body)
            os.fchmod(output.fileno(), mode)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def pending():
    try:
        values = json.loads(PENDING.read_text(encoding='utf-8'))
        values.pop('store_url', None)
        return values
    except FileNotFoundError:
        return None


def status():
    states = {}
    for unit in ('cld-os.service', 'cld-os-broker.service', 'cld-os-admin.socket'):
        result = subprocess.run(['systemctl', 'is-active', unit], capture_output=True, timeout=5, text=True)
        states[unit] = result.stdout.strip() or 'unknown'
    return states


def snapshot():
    return {'active': effective(), 'pending': pending(), 'services': status()}


def stage(changes):
    if not isinstance(changes, dict):
        raise ValueError('Invalid service configuration')
    with locked():
        values = validate({**(pending() or effective()), **changes})
        atomic(PENDING, json.dumps(values), 0o600)
    return snapshot()


def restart():
    command('systemctl', 'restart', 'cld-os-broker.service', 'cld-os.service')
    command('systemctl', 'try-restart', 'cld-os-npm-bridge.service')


def health(values):
    address = {'0.0.0.0': '127.0.0.1', '::': '::1'}.get(values['bind'], values['bind'])
    if ':' in address:
        address = f'[{address}]'
    scheme = 'https' if values['tls_cert'] else 'http'
    opener = build_opener(ProxyHandler({}), HTTPSHandler(context=ssl._create_unverified_context()))
    for _ in range(20):
        try:
            with opener.open(f'{scheme}://{address}:{values["port"]}/health', timeout=1) as response:
                if json.load(response).get('broker_socket') is True:
                    return
        except (OSError, ValueError):
            pass
        time.sleep(.25)
    raise RuntimeError('Gateway failed its health check')


def apply():
    with locked():
        values = pending()
        if values is None:
            raise ValueError('No staged service configuration')
        values = validate(values)
        previous = MANAGED.read_text(encoding='utf-8') if MANAGED.exists() else None
        def environment_line(name, value):
            escaped = value.replace('\\', '\\\\').replace('"', '\\"')
            return f'{FIELDS[name]}="{escaped}"\n'

        body = ''.join(environment_line(name, value) for name, value in values.items())
        atomic(MANAGED, body, 0o644)
        try:
            restart()
            health(values)
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
            if previous is None:
                MANAGED.unlink()
            else:
                atomic(MANAGED, previous, 0o644)
            restart()
            raise
        PENDING.unlink()


def schedule_apply():
    if pending() is None:
        raise ValueError('No staged service configuration')
    command('systemd-run', '--quiet', '--collect', '--unit=cld-os-config-apply', '--on-active=2s', '/usr/bin/cld-os', 'apply')
    return {'scheduled': True}
