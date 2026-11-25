"""Structured host administration commands executed by the authenticated admin socket."""

import os
from pathlib import Path
import re
import shutil
import subprocess
from uuid import uuid4


SERVICES = {
    'nginx': ('nginx', 'nginx.service'), 'apache': ('apache2', 'apache2.service'),
    'ssh': ('openssh-server', 'ssh.service'), 'ftp': ('vsftpd', 'vsftpd.service'),
    'smb': ('samba', 'smbd.service'), 'smtp': ('postfix', 'postfix.service'),
    'imap': ('dovecot-imapd', 'dovecot.service'),
}
FIREWALLS = {
    'ufw': ('ufw', ('status', 'verbose')),
    'firewalld': ('firewall-cmd', ('--list-all-zones',)),
    'nftables': ('nft', ('list', 'ruleset')),
    'iptables': ('iptables-save', ()),
}
SAMBA_VIEWS = {
    'domain': ('domain', 'level', 'show'), 'users': ('user', 'list'),
    'groups': ('group', 'list'), 'units': ('ou', 'list'), 'policy': ('gpo', 'listall'),
    'password': ('domain', 'passwordsettings', 'show'), 'replication': ('drs', 'showrepl'),
    'roles': ('fsmo', 'show'), 'shares': ('testparm',),
}


def execute(*args, allow_failure=False):
    result = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                            encoding='utf-8', errors='replace', timeout=8,
                            env={**os.environ, 'LC_ALL': 'C', 'SYSTEMD_COLORS': '0', 'SYSTEMD_PAGER': ''})
    if result.returncode and not allow_failure:
        raise ValueError((result.stderr or result.stdout).strip()[-1200:] or f'{Path(args[0]).name} exited with {result.returncode}')
    return result.stdout.strip()


def target(payload, pattern):
    value = payload.get('target')
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        raise ValueError('Invalid target')
    return value


def package_job(*args):
    unit = f'cld-package-{uuid4().hex[:12]}'
    execute('systemd-run', '--quiet', '--no-block', f'--unit={unit}', '--setenv=DEBIAN_FRONTEND=noninteractive',
            '--property=TimeoutStartSec=15min', '--', *args)
    return {'text': f'Package operation queued in {unit}.service', 'job': unit}


def run_host_admin(payload):
    if not isinstance(payload, dict):
        raise ValueError('Invalid host administration request')
    section, action = payload['section'], payload['action']
    if action == 'job':
        unit = target(payload, r'cld-package-[a-f0-9]{12}')
        return {'text': execute('journalctl', '--no-pager', '-n', '100', '-u', f'{unit}.service')}
    if section == 'services':
        if action == 'list':
            records = []
            for key, (package, unit) in SERVICES.items():
                installed = execute('dpkg-query', '-W', '-f=${db:Status-Status}', package, allow_failure=True) == 'installed'
                state = execute('systemctl', 'is-active', unit, allow_failure=True)
                records.append({'id': key, 'values': [package, unit, state or 'unknown', 'Installed' if installed else 'Missing']})
            return {'rows': records}
        package, unit = SERVICES.get(payload.get('target'), (None, None))
        if unit is None:
            raise ValueError('Unknown service')
        if action == 'install':
            return package_job('/usr/bin/apt-get', 'install', '-y', package)
        if action in ('start', 'stop', 'restart', 'enable', 'disable'):
            execute('systemctl', action, unit)
            return {'text': execute('systemctl', 'is-active', unit, allow_failure=True)}
        if action == 'logs':
            return {'text': execute('journalctl', '--no-pager', '-n', '100', '-u', unit)[-12000:]}
    elif section == 'docker':
        if not shutil.which('docker'):
            return {'missing': 'docker.io'}
        if action == 'list':
            rows = execute('docker', 'container', 'ls', '--all', '--format', '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}')
            return {'rows': [{'id': parts[0], 'values': parts[1:]} for line in rows.splitlines()[:100] if len(parts := line.split('\t')) == 4]}
        identifier = target(payload, r'[a-f0-9]{12,64}')
        if action in ('start', 'stop', 'restart', 'pause', 'unpause', 'rm'):
            args = ('--time', '3') if action in ('stop', 'restart') else ()
            return {'text': execute('docker', 'container', action, *args, identifier)}
        if action == 'logs':
            return {'text': execute('docker', 'logs', '--tail', '100', identifier)[-14000:]}
    elif section == 'qemu':
        if not shutil.which('virsh'):
            return {'missing': 'libvirt-clients'}
        virsh = ('virsh', '--connect', 'qemu:///system')
        if action == 'list':
            lines = execute(*virsh, 'list', '--all').splitlines()[2:102]
            rows = []
            for line in lines:
                parts = line.split(None, 2)
                if len(parts) == 3:
                    rows.append({'id': parts[1], 'values': parts})
            return {'rows': rows}
        domain = target(payload, r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}')
        if action in ('dominfo', 'start', 'shutdown', 'reboot', 'suspend', 'resume', 'autostart'):
            return {'text': execute(*virsh, action, domain)}
    elif section == 'disks':
        if action == 'list':
            return {'text': execute('lsblk', '-e', '7', '-o', 'NAME,TYPE,SIZE,FSTYPE,FSUSE%,MOUNTPOINTS,MODEL')
                            + '\n\n' + execute('df', '-hT', '-x', 'tmpfs', '-x', 'devtmpfs')}
        if action == 'smart':
            if not shutil.which('smartctl'):
                return {'missing': 'smartmontools'}
            device = target(payload, r'/dev/[A-Za-z][A-Za-z0-9_-]{0,63}')
            listed = execute('lsblk', '-dnpo', 'NAME,TYPE')
            if device not in {row.split()[0] for row in listed.splitlines() if row.endswith(' disk')}:
                raise ValueError('Select a physical disk shown by lsblk')
            return {'text': execute('smartctl', '-a', device, allow_failure=True)[-15000:]}
    elif section == 'firewall':
        if action == 'list':
            return {'rows': [{'id': name, 'values': [name, binary, 'Installed' if shutil.which(binary) else 'Missing']}
                             for name, (binary, _) in FIREWALLS.items()]}
        engine = payload.get('target')
        if engine not in FIREWALLS:
            raise ValueError('Select a firewall backend')
        binary, view = FIREWALLS[engine]
        if not shutil.which(binary):
            return {'missing': engine}
        if action == 'rules':
            return {'text': execute(binary, *view)[-14000:]}
        if action == 'reload' and engine in ('ufw', 'firewalld'):
            return {'text': execute(binary, 'reload' if engine == 'ufw' else '--reload')}
        if action in ('allow-port', 'remove-port') and engine in ('ufw', 'firewalld'):
            port = payload.get('port')
            protocol = payload.get('protocol')
            if type(port) is not int or not 1 <= port <= 65535 or protocol not in ('tcp', 'udp'):
                raise ValueError('Enter a port between 1 and 65535 and select TCP or UDP')
            rule = f'{port}/{protocol}'
            if engine == 'ufw':
                command = ('allow', rule) if action == 'allow-port' else ('--force', 'delete', 'allow', rule)
                return {'text': execute(binary, *command)}
            option = '--add-port' if action == 'allow-port' else '--remove-port'
            return {'text': execute(binary, '--permanent', f'{option}={rule}')}
    elif section == 'samba':
        if not shutil.which('samba-tool'):
            return {'missing': 'samba-ad-dc'}
        view = SAMBA_VIEWS.get(action)
        if view:
            if action == 'shares':
                return {'text': execute('testparm', '-s')[-14000:]}
            return {'text': execute('samba-tool', *view)[-14000:]}
    elif section == 'packages':
        source = payload.get('source')
        if source not in ('apt', 'snap', 'flatpak'):
            raise ValueError('Select a package source')
        if source != 'apt' and not shutil.which(source):
            return {'missing': 'snapd' if source == 'snap' else 'flatpak'}
        if action == 'list':
            query = str(payload.get('query', '')).strip().casefold()[:80]
            if source == 'apt':
                lines = execute('dpkg-query', '-W', '-f=${db:Status-Status}\t${binary:Package}\t${Version}\n').splitlines()
                rows = [line.split('\t')[1:] for line in lines if line.startswith('installed\t')]
            elif source == 'snap':
                rows = [line.split()[:2] for line in execute('snap', 'list').splitlines()[1:]]
            else:
                rows = [line.split('\t') for line in execute('flatpak', 'list', '--system', '--columns=application,version').splitlines()]
            return {'rows': [{'id': row[0], 'values': row} for row in rows if row and query in row[0].casefold()][:150]}
        name = target(payload, r'[a-zA-Z0-9][a-zA-Z0-9.+_:.-]{0,127}')
        if action == 'remove':
            commands = {'apt': ('/usr/bin/apt-get', 'remove', '-y', name), 'snap': ('/usr/bin/snap', 'remove', name),
                        'flatpak': ('/usr/bin/flatpak', 'uninstall', '--system', '-y', name)}
            if source == 'apt' and name.split(':')[0] == 'cld-os':
                raise ValueError('Remove CLD/OS using APT on the host')
            return package_job(*commands[source])
        if action == 'reinstall' and source == 'apt':
            return package_job('/usr/bin/apt-get', 'install', '--reinstall', '-y', name)
    raise ValueError('Unsupported host administration operation')
