"""Prepare new or replica Samba DCs in isolated root-owned directories."""

import ipaddress
import fcntl
import json
import logging
import os
from pathlib import Path
import re
import subprocess
import sys
from uuid import uuid4
from service_config import atomic


STAGING = Path('/var/lib/cld-os-samba')
DNS_NAME = r'[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+'
NETBIOS = r'[A-Za-z][A-Za-z0-9-]{0,14}'


def read_field(payload, key, pattern, optional=False):
    value = payload.get(key, '')
    if not isinstance(value, str) or len(value) > 253 or ((not optional or value) and not re.fullmatch(pattern, value)):
        raise ValueError(f'Invalid Samba setting: {key}')
    return value


def prepare(payload):
    mode = payload.get('mode')
    if mode not in ('primary', 'replica', 'read-only'):
        raise ValueError('Select primary, replica, or read-only replica')
    realm = read_field(payload, 'realm', DNS_NAME)
    hostname = read_field(payload, 'hostname', NETBIOS, optional=True)
    backend = payload.get('backend', 'SAMBA_INTERNAL')
    if backend not in ('SAMBA_INTERNAL', 'BIND9_DLZ'):
        raise ValueError('Select an available DNS backend')
    password = payload.get('password')
    if not isinstance(password, str) or not 1 <= len(password) <= 512 or any(char in password for char in '\0\r\n'):
        raise ValueError('Enter the administrator password')
    values = {'mode': mode, 'realm': realm, 'hostname': hostname, 'backend': backend, 'password': password,
              'site': read_field(payload, 'site', r'[A-Za-z0-9_.-]{1,64}', optional=True)}
    if mode == 'primary':
        if len(password) < 8:
            raise ValueError('Use at least eight characters for the new domain administrator password')
        values['netbios'] = read_field(payload, 'netbios', NETBIOS)
        address = payload.get('forwarder', '')
        values['forwarder'] = str(ipaddress.ip_address(address)) if address else None
        values['rfc2307'] = payload.get('rfc2307') is True
    else:
        values['server'] = read_field(payload, 'server', DNS_NAME, optional=True)
        values['username'] = read_field(payload, 'username', r'[A-Za-z0-9_.@\\-]{1,128}')
    STAGING.mkdir(mode=0o700, parents=True, exist_ok=True)
    identifier = uuid4().hex[:12]
    directory = STAGING / identifier
    directory.mkdir(mode=0o700)
    secret = directory / 'request.json'
    with os.fdopen(os.open(secret, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w', encoding='utf-8') as output:
        json.dump(values, output)
    unit = f'cld-package-{identifier}'
    try:
        subprocess.run(['systemd-run', '--quiet', '--no-block', f'--unit={unit}', '--property=UMask=0077',
                        '--property=RuntimeMaxSec=15min', '--', sys.executable, str(Path(__file__).resolve()), identifier],
                       capture_output=True, check=True, timeout=8)
    except (OSError, subprocess.SubprocessError):
        secret.unlink(missing_ok=True)
        raise
    return {'text': 'Samba setup queued. The existing service configuration stays in place.',
            'job': unit, 'controller': identifier}


def run(identifier):
    if not re.fullmatch(r'[a-f0-9]{12}', identifier):
        raise ValueError('Invalid Samba setup identifier')
    directory = STAGING / identifier
    request = directory / 'request.json'
    try:
        values = json.loads(request.read_text(encoding='utf-8'))
    finally:
        request.unlink(missing_ok=True)
    instance = directory / 'instance'
    instance.mkdir(mode=0o700)
    secret = values.pop('password')
    if values['mode'] == 'primary':
        from samba.auth import system_session
        from samba.dsdb import DS_DOMAIN_FUNCTION_2008_R2
        from samba.provision import provision

        logging.basicConfig(level=logging.INFO)
        provision(logging.getLogger('samba'), system_session(), targetdir=str(instance), realm=values['realm'].upper(),
                  domain=values['netbios'].upper(), hostname=values['hostname'] or None,
                  sitename=values['site'] or None, adminpass=secret, dns_backend=values['backend'],
                  dns_forwarder=values['forwarder'], use_rfc2307=values['rfc2307'],
                  serverrole='active directory domain controller', dom_for_fun_level=DS_DOMAIN_FUNCTION_2008_R2,
                  skip_sysvolacl=False)
    else:
        command = ['samba-tool', 'domain', 'join', values['realm'],
                   'DC' if values['mode'] == 'replica' else 'RODC', f'--targetdir={instance}',
                   f'--dns-backend={values["backend"]}', '-U', values['username']]
        if values['server']:
            command.append(f'--server={values["server"]}')
        if values['site']:
            command.append(f'--site={values["site"]}')
        if values['hostname']:
            command.extend(['--option', f'netbios name={values["hostname"]}'])
        env = {**os.environ, 'PASSWD': secret}
        with open(os.devnull, 'rb') as source:
            subprocess.run(command, stdin=source, env=env, check=True)
    config = instance / 'etc' / 'smb.conf'
    # Samba's targetdir generates a cache path but older versions do not create it.
    (instance / 'cache').mkdir(mode=0o755, exist_ok=True)
    instance.chmod(0o755)
    subprocess.run(['testparm', '-s', str(config)], stdout=subprocess.DEVNULL, check=True, timeout=10)
    (directory / 'ready').touch(mode=0o600)
    print(f'Samba configuration prepared at {config}.')


def activate(identifier):
    if not isinstance(identifier, str) or not re.fullmatch(r'[a-f0-9]{12}', identifier):
        raise ValueError('Enter a valid prepared controller ID')
    if not (STAGING / identifier / 'ready').is_file():
        raise ValueError('This controller has not completed preparation')
    job = f'cld-package-{uuid4().hex[:12]}'
    subprocess.run(['systemd-run', '--quiet', '--no-block', f'--unit={job}', '--property=RuntimeMaxSec=3min', '--',
                    sys.executable, str(Path(__file__).resolve()), 'activate', identifier],
                   capture_output=True, check=True, timeout=8)
    return {'text': 'Samba activation queued.', 'job': job}


def activate_prepared(identifier):
    if not re.fullmatch(r'[a-f0-9]{12}', identifier):
        raise ValueError('Invalid Samba setup identifier')
    directory = STAGING / identifier
    instance = directory / 'instance'
    configured = instance / 'etc' / 'smb.conf'
    destination = Path('/etc/samba/smb.conf')
    if not (directory / 'ready').is_file() or destination.is_symlink():
        raise ValueError('The prepared Samba configuration or the target path is invalid')
    with (STAGING / 'activation.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if subprocess.run(['systemctl', 'is-active', '--quiet', 'samba-ad-dc']).returncode == 0:
            raise ValueError('A Samba AD controller is already running on this host')
        if destination.exists():
            old_role = subprocess.run(['testparm', '-s', '--parameter-name=server role', str(destination)],
                                      check=True, text=True, capture_output=True, timeout=10).stdout.strip().lower()
            if old_role == 'active directory domain controller':
                raise ValueError('An existing Samba AD configuration is already present')
        original = destination.read_text(encoding='utf-8') if destination.exists() else None
        original_mode = destination.stat().st_mode & 0o777 if original is not None else 0o644
        if original is not None:
            atomic(directory / 'smb.conf.previous', original, 0o600)
        prior = [name for name in ('smbd', 'nmbd', 'winbind')
                 if subprocess.run(['systemctl', 'is-active', '--quiet', name]).returncode == 0]
        for parent in (STAGING, directory):
            parent.chmod(0o711)
        try:
            if prior:
                subprocess.run(['systemctl', 'stop', *prior], check=True, timeout=25)
            atomic(destination, configured.read_text(encoding='utf-8'), 0o644)
            subprocess.run(['systemctl', 'start', 'samba-ad-dc'], check=True, timeout=35)
            subprocess.run(['systemctl', 'enable', 'samba-ad-dc'], check=True, timeout=15)
        except (OSError, subprocess.SubprocessError):
            subprocess.run(['systemctl', 'stop', 'samba-ad-dc'], timeout=20)
            if original is None:
                destination.unlink(missing_ok=True)
            else:
                atomic(destination, original, original_mode)
            if prior:
                subprocess.run(['systemctl', 'start', *prior], timeout=25)
            raise
        print('Samba AD controller started and enabled.')


if __name__ == '__main__':
    if sys.argv[1] == 'activate':
        activate_prepared(sys.argv[2])
    else:
        run(sys.argv[1])
