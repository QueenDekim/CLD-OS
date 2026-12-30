"""Structured host administration commands executed by the authenticated admin socket."""

import configparser
import json
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import pwd
import re
import shutil
import stat
import subprocess
import tempfile
import sys
from uuid import uuid4
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import urlopen
import xml.etree.ElementTree as ET
import configuration_files as configurations
from host_capture import capture, latest_capture
from host_storage import disk_action
from samba_setup import activate as activate_samba, prepare as prepare_samba
from samba_directory import browse as browse_samba, open_directory, relative_container


SERVICES = {
    'nginx': ('nginx', 'nginx.service'), 'apache': ('apache2', 'apache2.service'),
    'ssh': ('openssh-server', 'ssh.service'), 'ftp': ('vsftpd', 'vsftpd.service'),
    'smb': ('samba', 'smbd.service'),
}
MAIL_SERVICES = {
    'smtp': ('postfix', 'postfix.service'), 'imap': ('dovecot-imapd', 'dovecot.service'),
    'submission': ('dovecot-submissiond', 'dovecot.service'),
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
PACKAGE_SOURCES = ('apt', 'snap', 'flatpak', 'flatpak-user', 'pipx')
PACKAGE_NAME = r'[a-zA-Z0-9][a-zA-Z0-9.+_:-]{0,127}'


def execute(*args, allow_failure=False, content=None, accepted=(0,), merge_logs=False):
    stderr = subprocess.STDOUT if merge_logs else subprocess.PIPE
    result = subprocess.run(args, stdin=subprocess.DEVNULL if content is None else None, input=content,
                            stdout=subprocess.PIPE, stderr=stderr, text=True,
                            encoding='utf-8', errors='replace', timeout=8,
                            env={**os.environ, 'LC_ALL': 'C', 'SYSTEMD_COLORS': '0', 'SYSTEMD_PAGER': ''})
    if result.returncode not in accepted and not allow_failure:
        raise ValueError((result.stderr or result.stdout).strip()[-1200:] or f'{Path(args[0]).name} exited with {result.returncode}')
    return result.stdout.strip()


def target(payload, pattern):
    value = payload.get('target')
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        raise ValueError('Invalid target')
    return value


# The container runs a persistent administrator service without systemd.
_container_jobs = {}


def package_job(*args):
    unit = f'cld-package-{uuid4().hex[:12]}'
    if not Path('/run/systemd/system').exists() and args[0] == '/usr/bin/apt-get' and args[1] == 'remove':
        for key, (process, log) in list(_container_jobs.items()):
            if process.poll() is not None and len(_container_jobs) >= 16:
                _container_jobs.pop(key, None)
                log.close()
        if len(_container_jobs) >= 16:
            raise ValueError('Too many package jobs')
        log = tempfile.TemporaryFile()
        process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                   env={**os.environ, 'DEBIAN_FRONTEND': 'noninteractive'})
        _container_jobs[unit] = (process, log)
        return {'job': unit}
    execute('systemd-run', '--quiet', '--no-block', f'--unit={unit}', '--setenv=DEBIAN_FRONTEND=noninteractive',
            '--property=TimeoutStartSec=15min', '--', *args)
    return {'text': f'Package operation queued in {unit}.service', 'job': unit}


def installed(package):
    return execute('dpkg-query', '-W', '-f=${db:Status-Status}', package, allow_failure=True) == 'installed'


def guest_resources(payload):
    memory, processors = payload.get('memory'), payload.get('processors')
    if type(memory) is not int or not 256 <= memory <= 131072 or type(processors) is not int or not 1 <= processors <= 64:
        raise ValueError('Use 256–131072 MiB of memory and 1–64 virtual CPUs')
    return str(memory), str(processors)


def configuration_files(package):
    output = execute('dpkg-query', '-W', '-f=${Conffiles}', package, allow_failure=True)
    return [Path(parts[0]) for line in output.splitlines() if (parts := line.split()) and parts[0].startswith('/etc/')
            and 'obsolete' not in parts]


def package_commands(source, uid):
    tool = 'flatpak' if source == 'flatpak-user' else source
    account = pwd.getpwuid(uid).pw_name
    as_user = ('/usr/sbin/runuser', '-u', account, '--')
    binary = shutil.which(tool)
    if not binary:
        return (), (), 'snapd' if source == 'snap' else tool
    if source == 'pipx':
        return (*as_user, binary), (), ''
    if source.startswith('flatpak'):
        return (*as_user, binary) if source == 'flatpak-user' else (binary,), (
            '--user' if source == 'flatpak-user' else '--system',), ''
    return (binary,), (), ''


def package_rows(source, command, scope, apps_only=False):
    if source == 'apt':
        lines = execute('dpkg-query', '-W', '-f=${db:Status-Status}\t${binary:Package}\t${Version}\n').splitlines()
        rows = [line.split('\t')[1:] for line in lines if line.startswith('installed\t')]
    elif source == 'snap':
        rows = [line.split()[:2] for line in execute(*command, 'list').splitlines()[1:]]
    elif source == 'pipx':
        records = json.loads(execute(*command, 'list', '--json')).get('venvs', {})
        rows = [[name, str(venv.get('metadata', {}).get('main_package', {}).get('package_version') or '')]
                for name, venv in records.items()]
    else:
        selection = ('--app',) if apps_only else ()
        rows = [line.split('\t') for line in execute(*command, 'list', *scope, *selection,
                                                    '--columns=application,version').splitlines()]
    return [row for row in rows if row and re.fullmatch(PACKAGE_NAME, row[0])]


def package_search(source, command, scope, query):
    if not query:
        return []
    if source == 'apt':
        lines = execute('/usr/bin/apt-cache', 'search', '--names-only', '--', re.escape(query)).splitlines()
        found = ((parts[0], '', parts[1]) for line in lines if len(parts := line.split(' - ', 1)) == 2)
    elif source == 'snap':
        lines = execute(*command, 'find', '--', query, allow_failure=True).splitlines()[1:]
        found = ((parts[0], '', parts[1]) for line in lines if len(parts := line.split(None, 1)) == 2)
    elif source == 'pipx':
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,79}', query):
            return []
        try:
            with urlopen(f'https://pypi.org/pypi/{quote(query, safe="")}/json', timeout=5) as response:
                info = json.loads(response.read(4 * 1024 * 1024))['info']
        except HTTPError as error:
            if error.code == 404:
                return []
            raise
        found = [(info['name'], '', f"{info['version']} · {info.get('summary') or ''}")]
    else:
        lines = execute(*command, 'search', *scope, '--columns=application:f,remotes:f,description:f', '--', query).splitlines()
        found = ((parts[0], remote, parts[2] if len(parts) > 2 else '') for line in lines
                 if len(parts := line.split('\t', 2)) >= 2 for remote in parts[1].split(','))
    return [{'id': name, 'origin': origin.strip(), 'values': [name, description[:280], origin.strip()]}
            for name, origin, description in found if re.fullmatch(PACKAGE_NAME, name)][:125]


def package_binaries(source, command, scope, name):
    if source == 'apt':
        paths = execute('dpkg-query', '-L', name).splitlines()
        return [path for path in paths if re.match(r'^/(?:usr/(?:local/)?)?s?bin/', path)
                and Path(path).is_file() and os.access(path, os.X_OK)]
    if source == 'snap':
        return [str(path) for path in sorted(Path('/snap/bin').glob('*'))
                if path.name == name or path.name.startswith(name + '.')]
    if source == 'pipx':
        app = json.loads(execute(*command, 'list', '--json')).get('venvs', {}).get(name, {})
        return [entry['__Path__'] for entry in app.get('metadata', {}).get('main_package', {}).get('app_paths', [])
                if isinstance(entry, dict) and isinstance(entry.get('__Path__'), str)]
    location = execute(*command, 'info', *scope, '--show-location', '--', name)
    metadata = configparser.ConfigParser(interpolation=None, strict=False)
    metadata.read_string(execute(*command, 'info', *scope, '--show-metadata', '--', name))
    entry = metadata.get('Application', 'command', fallback='')
    return [str(Path(location) / 'files/bin' / entry)] if entry and '/' not in entry else []


def configuration_admin(payload, uid):
    action = payload['action']
    source = payload.get('source', 'apt')
    if action == 'inventory':
        query = str(payload.get('query', '')).strip().casefold()[:80]
        offset = payload.get('offset', 0)
        if type(offset) is not int or not 0 <= offset <= 100000:
            raise ValueError('Invalid application list offset')
        sources = PACKAGE_SOURCES if source == 'all' else (source,)
        def list_source(item):
            if item not in PACKAGE_SOURCES:
                raise ValueError('Select a package source')
            command, scope, missing = package_commands(item, uid)
            if missing:
                return [], False
            try:
                return [{'id': name, 'source': item, 'version': version[0] if version else ''}
                        for name, *version in package_rows(item, command, scope, apps_only=True) if query in name.casefold()], False
            except (ValueError, subprocess.SubprocessError, OSError):
                return [], True
        records, unavailable = [], []
        with ThreadPoolExecutor(max_workers=len(sources)) as pool:
            for item, (rows, failed) in zip(sources, pool.map(list_source, sources)):
                records.extend(rows)
                if failed:
                    unavailable.append(item)
        records.sort(key=lambda row: (row['id'].casefold(), row['source']))
        return {'applications': records[offset:offset + 100], 'total': len(records), 'unavailable': unavailable}
    if source not in PACKAGE_SOURCES:
        raise ValueError('Select a package source')
    name = target(payload, PACKAGE_NAME)
    command, scope, missing = package_commands(source, uid)
    if missing:
        return {'missing': missing}
    if not any(row[0] == name for row in package_rows(source, command, scope, apps_only=True)):
        raise ValueError('The selected application is no longer installed')
    filename, body = payload.get('file'), payload.get('body')
    system_files = []
    if source == 'apt':
        system_files = configuration_files(name)
    elif source == 'snap':
        system_files = configurations.discover(configurations.snap_paths(Path('/var/snap') / name), system=True)
    if action in ('list', 'files'):
        files = configurations.operate('files', None, None, system_files, system=True)
        if action == 'files':
            files += user_configuration('files', source, name, uid)
        return {'files': files[:160]} if action == 'files' else {
            'rows': [{'id': filename, 'values': [filename]} for filename in files[:160]]}
    if action not in ('read', 'save') or not isinstance(filename, str):
        raise ValueError('Invalid configuration file operation')
    if Path(filename) in system_files:
        result = configurations.operate(action, filename, body, (Path(filename),), system=True)
    else:
        result = user_configuration(action, source, name, uid, filename, body)
    return result if action == 'read' else {**result, 'text': 'Configuration saved. Reload its service when ready.'}


def user_configuration(action, source, name, uid, filename=None, body=None):
    account = pwd.getpwuid(uid).pw_name
    output = execute('/usr/sbin/runuser', '-u', account, '--', sys.executable, configurations.__file__,
                     action, source, name, content=json.dumps({'file': filename, 'body': body}))
    return json.loads(output)


def docker_logs(docker, identifier):
    info = json.loads(execute(docker, 'container', 'inspect', '--', identifier))[0]
    driver = info.get('HostConfig', {}).get('LogConfig', {}).get('Type')
    identifier = info['Id']
    path = Path(info.get('LogPath') or '.')
    expected = ('containers', identifier, f'{identifier}-json.log')
    if driver == 'json-file' and path.is_absolute() and path.parts[-3:] == expected:
        try:
            offset = 0
            with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as source:
                info = os.fstat(source.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_uid != 0:
                    raise OSError('Unexpected Docker log file')
                offset = max(0, info.st_size - 2 * 1024 * 1024)
                lines = os.pread(source.fileno(), 2 * 1024 * 1024, offset).splitlines()
            messages = []
            for line in lines[1 if offset else 0:]:
                try:
                    entry = json.loads(line)
                    messages.append(f"{entry['time']} {entry['log'].rstrip()}")
                except (ValueError, KeyError, TypeError, AttributeError):
                    continue
            if messages:
                return {'text': '\n'.join(messages[-200:])[-32000:]}
            if not offset and not lines and not path.with_name(path.name + '.1').exists() and not path.with_name(path.name + '.1.gz').exists():
                return {'text': 'No log entries'}
        except OSError:
            pass
    unit = f'cld-docker-log-{uuid4().hex[:12]}'
    execute('systemd-run', '--quiet', '--no-block', f'--unit={unit}', '--property=RuntimeMaxSec=60s',
            '--property=StandardOutput=journal', '--property=StandardError=journal', '--',
            docker, 'logs', '--timestamps', '--tail', '200', '--', identifier)
    return {'logJob': unit, 'pending': True}


def docker_admin(payload):
    docker = shutil.which('docker')
    if not docker:
        return {'missing': 'docker.io'}
    action = payload['action']
    if action == 'log-state':
        unit = target(payload, r'cld-docker-log-[a-f0-9]{12}') + '.service'
        state = execute('systemctl', 'is-active', unit, allow_failure=True)
        text = execute('journalctl', '--no-pager', '-n', '200', '-o', 'cat', '-u', unit)
        pending = state in ('active', 'activating', 'deactivating')
        return {'pending': pending, 'text': text[-32000:] or ('' if pending else 'No log entries')}
    inventories = {
        'list': (('container', 'ls', '--all'), '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'),
        'images': (('image', 'ls', '--no-trunc'), '{{.ID}}\t{{.Repository}}\t{{.Tag}}\t{{.Size}}'),
        'networks': (('network', 'ls'), '{{.ID}}\t{{.Name}}\t{{.Driver}}\t{{.Scope}}'),
        'volumes': (('volume', 'ls'), '{{.Name}}\t{{.Name}}\t{{.Driver}}\t{{.Scope}}'),
    }
    if action in inventories:
        command, format_ = inventories[action]
        listing = execute(docker, *command, '--format', format_)
        columns = format_.count('\t') + 1
        line_items = [line.split('\t') for line in listing.splitlines()[:150]]
        return {'rows': [{'id': values[0], 'values': (values + [''] * columns)[1:columns]} for values in line_items]}
    if action == 'pull-image':
        image = target(payload, r'[A-Za-z0-9][A-Za-z0-9._:/@-]{0,254}')
        return package_job(docker, 'image', 'pull', '--', image)
    if action == 'remove-image':
        image = target(payload, r'(?:sha256:)?[a-f0-9]{12,64}')
        return {'text': execute(docker, 'image', 'rm', '--', image)}
    identifier = target(payload, r'[a-f0-9]{12,64}')
    if action in ('start', 'stop', 'restart', 'pause', 'unpause', 'rm'):
        args = ('--time', '3') if action in ('stop', 'restart') else ()
        return {'text': execute(docker, 'container', action, *args, '--', identifier)}
    if action == 'rename':
        name = payload.get('name')
        if not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{1,63}', name):
            raise ValueError('Enter a valid Docker container name')
        execute(docker, 'container', 'rename', '--', identifier, name)
        return {'text': f'Renamed to {name}'}
    if action == 'logs':
        return docker_logs(docker, identifier)
    if action == 'stats':
        output = execute(docker, 'stats', '--no-stream', '--format', '{{json .}}', '--', identifier)
        stat = json.loads(output.splitlines()[0]) if output else {}
        return {'details': {'CPU': stat.get('CPUPerc'), 'Memory': stat.get('MemUsage'), 'Memory usage': stat.get('MemPerc'),
                            'Network I/O': stat.get('NetIO'), 'Block I/O': stat.get('BlockIO'), 'Processes': stat.get('PIDs')}}
    if action == 'inspect':
        result = json.loads(execute(docker, 'container', 'inspect', '--', identifier))[0]
        state = result.get('State', {})
        network = result.get('NetworkSettings', {})
        ports = [f"{binding['HostIp']}:{binding['HostPort']} → {container}"
                 for container, bindings in (network.get('Ports') or {}).items() for binding in bindings or []]
        return {'details': {
            'Container ID': result['Id'], 'Image': result.get('Config', {}).get('Image'), 'Created': result.get('Created'),
            'Status': state.get('Status'), 'Health': state.get('Health', {}).get('Status'),
            'Restart policy': result.get('HostConfig', {}).get('RestartPolicy', {}).get('Name'),
            'Network': ', '.join(network.get('Networks') or {}), 'Published ports': ', '.join(ports),
            'Mounts': '\n'.join(f"{item.get('Source')} → {item.get('Destination')}" for item in result.get('Mounts', [])),
        }}
    raise ValueError('Unsupported Docker operation')


def run_host_admin(payload, uid=0):
    if not isinstance(payload, dict):
        raise ValueError('Invalid host administration request')
    section, action = payload['section'], payload['action']
    if action == 'job':
        unit = target(payload, r'cld-package-[a-f0-9]{12}')
        if unit in _container_jobs:
            process, log = _container_jobs[unit]
            code = process.poll()
            return {'state': 'active' if code is None else 'failed' if code else 'inactive',
                    'text': os.pread(log.fileno(), 20000, max(0, os.fstat(log.fileno()).st_size - 20000)).decode(errors='replace'),
                    'job': unit}
        state = execute('systemctl', 'is-active', f'{unit}.service', allow_failure=True)
        return {'state': state.strip(), 'text': execute('journalctl', '--no-pager', '-n', '100', '-u', f'{unit}.service')[-20000:], 'job': unit}
    if section in ('services', 'mail'):
        services = SERVICES if section == 'services' else MAIL_SERVICES
        if action == 'list':
            records = []
            for key, (package, unit) in services.items():
                available = installed(package)
                state = execute('systemctl', 'is-active', unit, allow_failure=True)
                records.append({'id': key, 'values': [package, unit, state or 'unknown', 'Installed' if available else 'Missing']})
            return {'rows': records}
        package, unit = services.get(payload.get('target'), (None, None))
        if unit is None:
            if section == 'mail' and action in ('domain', 'use-dc-domain', 'set-domain'):
                if not installed('postfix'):
                    return {'missing': 'postfix'}
                if action == 'domain':
                    return {'text': execute('postconf', 'mydomain', 'myhostname', 'myorigin', 'mydestination')}
                domain = (execute('testparm', '-s', '--parameter-name=realm').lower()
                          if action == 'use-dc-domain' and installed('samba-ad-dc') else payload.get('domain'))
                if action == 'use-dc-domain' and not installed('samba-ad-dc'):
                    return {'missing': 'samba-ad-dc'}
                if not isinstance(domain, str) or not re.fullmatch(r'(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}', domain):
                    raise ValueError('Enter a valid mail domain or configure the Samba AD domain controller')
                execute('postconf', '-e', f'mydomain = {domain.lower()}', 'myorigin = $mydomain')
                return {'text': execute('postconf', 'mydomain', 'myorigin')}
            raise ValueError('Unknown service')
        if action == 'install':
            return package_job('/usr/bin/apt-get', 'install', '-y', package)
        if action in ('start', 'stop', 'restart', 'enable', 'disable'):
            execute('systemctl', action, unit)
            return {'text': execute('systemctl', 'is-active', unit, allow_failure=True)}
        if action == 'logs':
            return {'text': execute('journalctl', '--no-pager', '-n', '100', '-u', unit)[-12000:]}
    elif section == 'docker':
        return docker_admin(payload)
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
        if action == 'undefine':
            return {'text': execute(*virsh, 'undefine', domain)}
        if action == 'configure':
            memory, processors = guest_resources(payload)
            config = ET.fromstring(execute(*virsh, 'dumpxml', '--inactive', domain))
            for name in ('memory', 'currentMemory'):
                element = config.find(name)
                if element is None:
                    element = ET.SubElement(config, name)
                element.set('unit', 'MiB')
                element.text = memory
            vcpus = config.find('vcpu')
            if vcpus is None:
                vcpus = ET.SubElement(config, 'vcpu')
            vcpus.attrib.pop('current', None)
            vcpus.text = processors
            return {'text': execute(*virsh, 'define', '/dev/stdin', content=ET.tostring(config, encoding='unicode'))}
        if action == 'create':
            if not shutil.which('virt-install'):
                return {'missing': 'virtinst'}
            memory, processors = guest_resources(payload)
            disk = payload.get('disk')
            if not isinstance(disk, str) or not re.fullmatch(r'/[A-Za-z0-9_ .\-/]{1,510}\.qcow2', disk) or not Path(disk).is_file():
                raise ValueError('Select the absolute path of an existing QCOW2 disk')
            xml = execute('virt-install', '--connect', 'qemu:///system', '--name', domain, '--import',
                          '--memory', memory, '--vcpus', processors, '--os-variant', 'generic',
                          '--graphics', 'none', '--network', 'none', '--disk', f'path={disk},format=qcow2', '--print-xml')
            return {'text': execute(*virsh, 'define', '/dev/stdin', content=xml)}
    elif section == 'disks':
        return disk_action(payload, execute)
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
        if action in ('allow-port', 'remove-port') and engine in FIREWALLS:
            port = payload.get('port')
            protocol = payload.get('protocol')
            if type(port) is not int or not 1 <= port <= 65535 or protocol not in ('tcp', 'udp'):
                raise ValueError('Enter a port between 1 and 65535 and select TCP or UDP')
            rule = f'{port}/{protocol}'
            if engine == 'ufw':
                command = ('allow', rule) if action == 'allow-port' else ('--force', 'delete', 'allow', rule)
                return {'text': execute(binary, *command)}
            if engine == 'iptables':
                option = '-I' if action == 'allow-port' else '-D'
                return {'text': execute('iptables', '-w', '2', option, 'INPUT', '-p', protocol, '--dport', str(port),
                                        '-m', 'comment', '--comment', 'CLD/OS', '-j', 'ACCEPT')}
            if engine == 'nftables':
                table, chain = (payload.get(key) for key in ('table', 'chain'))
                family = payload.get('family', 'inet')
                if family not in ('inet', 'ip', 'ip6') or not all(
                        isinstance(name, str) and re.fullmatch(r'[A-Za-z_][A-Za-z0-9_-]{0,63}', name) for name in (table, chain)):
                    raise ValueError('Enter the family and valid names for an existing nftables table and chain')
                marker = f'cld-os:{rule}'
                record = json.loads(execute('nft', '-j', '-a', 'list', 'chain', family, table, chain))
                matching = [item['rule']['handle'] for item in record['nftables']
                            if 'rule' in item and item['rule'].get('comment') == marker]
                if action == 'allow-port' and not matching:
                    execute('nft', 'insert', 'rule', family, table, chain, protocol, 'dport', str(port),
                            'accept', 'comment', f'"{marker}"')
                elif action == 'remove-port' and matching:
                    execute('nft', '-f', '-', content='\n'.join(
                        f'delete rule {family} {table} {chain} handle {int(handle)}' for handle in matching) + '\n')
                return {'text': execute('nft', '-a', 'list', 'chain', family, table, chain)[-14000:]}
            option = '--add-port' if action == 'allow-port' else '--remove-port'
            return {'text': execute(binary, '--permanent', f'{option}={rule}')}
    elif section == 'samba':
        if action == 'install':
            return package_job('/bin/sh', '-ec', '''
for package do
    if ! /usr/bin/apt-cache --no-all-versions show "$package" >/dev/null 2>&1; then
        /usr/bin/apt-get -o APT::Get::List-Cleanup=false update || true
        break
    fi
done
exec /usr/bin/apt-get install -y "$@"
''', 'cld-samba-install', 'samba-ad-dc', 'samba-ad-provision')
        if not installed('samba-ad-dc') or not shutil.which('samba-tool'):
            return {'missing': 'samba-ad-dc'}
        if action == 'prepare':
            if not installed('samba-ad-provision'):
                return {'missing': 'samba-ad-provision'}
            return prepare_samba(payload)
        if action == 'activate':
            return activate_samba(payload.get('target'))
        if action in ('directory', 'directory-objects', 'directory-properties', 'create-ou'):
            try:
                return browse_samba(open_directory(), action, payload)
            except Exception as error:
                raise ValueError(str(error)[-1000:]) from None
        view = SAMBA_VIEWS.get(action)
        if view:
            if action == 'shares':
                return {'text': execute('testparm', '-s')[-14000:]}
            if action == 'domain':
                directory = Path(execute('testparm', '-s', '--parameter-name=private dir'))
                if not (directory / 'sam.ldb').is_file():
                    return {'text': 'The Samba AD domain controller has not been configured on this host.'}
            output = execute('samba-tool', *view)
            if action in ('users', 'groups', 'units'):
                names = output.splitlines()[:200]
                return {'rows': [{'id': name, 'values': [name]} for name in names]}
            return {'text': output[-14000:]}
        if action in ('enable-user', 'disable-user'):
            name = target(payload, r'[A-Za-z0-9_.@-]{1,128}')
            return {'text': execute('samba-tool', 'user', action.split('-')[0], '--', name)}
        if action in ('create-group', 'delete-group', 'delete-user'):
            name = target(payload, r'[A-Za-z0-9_][A-Za-z0-9_. -]{0,127}')
            if action == 'create-group' and payload.get('parent'):
                try:
                    directory = open_directory()
                    directory.newgroup(name, groupou=relative_container(directory, payload.get('parent')))
                except Exception as error:
                    raise ValueError(str(error)[-1000:]) from None
                return {'text': f'Created directory group {name}'}
            commands = {'create-group': ('group', 'add'), 'delete-group': ('group', 'delete'), 'delete-user': ('user', 'delete')}
            return {'text': execute('samba-tool', *commands[action], '--', name)}
        if action in ('add-member', 'remove-member'):
            member = target(payload, r'[A-Za-z0-9_][A-Za-z0-9_.@-]{0,127}')
            group = payload.get('group')
            if not isinstance(group, str) or not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_. -]{0,127}', group):
                raise ValueError('Enter a valid directory group name')
            command = 'addmembers' if action == 'add-member' else 'removemembers'
            return {'text': execute('samba-tool', 'group', command, '--', group, member)}
        if action in ('create-user', 'reset-password'):
            username = target(payload, r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,19}')
            password = payload.get('password')
            if not isinstance(password, str) or not 8 <= len(password) <= 512 or any(char in password for char in '\0\n\r'):
                raise ValueError('Enter a new password with at least eight characters')
            try:
                directory = open_directory()
                if action == 'create-user':
                    directory.newuser(username, password, userou=relative_container(directory, payload.get('parent')),
                                      force_password_change_at_next_login_req=True)
                else:
                    directory.setpassword(f'(&(objectClass=user)(sAMAccountName={username}))', password,
                                          force_change_at_next_login=True)
            except Exception as error:
                raise ValueError(str(error).replace(password, '…')[-1200:]) from None
            return {'text': f'Directory user updated: {username}'}
    elif section == 'network':
        adapters = sorted(path.name for path in Path('/sys/class/net').iterdir())
        if action == 'list':
            return {'rows': [{'id': name, 'values': [name]} for name in adapters], 'capture': latest_capture(uid)}
        if action == 'capture':
            tool = shutil.which('tcpdump')
            if not tool:
                return {'missing': 'tcpdump'}
            adapter = target(payload, r'[A-Za-z0-9_][A-Za-z0-9_.:-]{0,63}')
            if adapter not in adapters:
                raise ValueError('Select a host network interface')
            packets = execute('timeout', '--signal=INT', '5', tool, '-nn', '-p', '-c', '25', '-s', '96',
                              '-i', adapter, accepted=(0, 124))
            return {'text': packets or 'No packet headers captured during the interval.'}
        if action in ('start', 'stop', 'status', 'export'):
            return capture(payload, uid, execute)
    elif section == 'config':
        return configuration_admin(payload, uid)
    elif section == 'packages':
        source = payload.get('source')
        if source not in PACKAGE_SOURCES:
            raise ValueError('Select a package source')
        command, scope, missing = package_commands(source, uid)
        if missing:
            return {'missing': missing}
        if action == 'list':
            query = str(payload.get('query', '')).strip().casefold()[:80]
            rows = package_rows(source, command, scope)
            return {'rows': [{'id': row[0], 'values': row} for row in rows if query in row[0].casefold()][:150]}
        if action == 'search':
            query = payload.get('query', '')
            if not isinstance(query, str) or re.search(r'[\x00-\x1f]', query) or len(query) > 80:
                raise ValueError('Invalid search phrase')
            return {'rows': package_search(source, command, scope, query.strip())}
        name = target(payload, PACKAGE_NAME)
        if action == 'binaries':
            return {'paths': package_binaries(source, command, scope, name)[:150]}
        if action == 'install':
            if source == 'apt':
                return package_job('/usr/bin/apt-get', 'install', '-y', '--', name)
            if source in ('snap', 'pipx'):
                if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}', name):
                    raise ValueError('Invalid package name')
                return package_job(*command, 'install', '--', name)
            origin = payload.get('origin')
            remotes = execute(*command, 'remotes', *scope, '--columns=name:f').splitlines()
            if not isinstance(origin, str) or not re.fullmatch(PACKAGE_NAME, origin) or origin not in remotes:
                raise ValueError('Choose a package from a configured Flatpak remote')
            return package_job(*command, 'install', *scope, '-y', '--', origin, name)
        if action in ('remove', 'purge'):
            purge = action == 'purge'
            commands = {'apt': ('/usr/bin/apt-get', 'remove', '-y', name), 'snap': ('/usr/bin/snap', 'remove', name),
                        'flatpak': (*command, 'uninstall', *scope, '-y', '--', name),
                        'flatpak-user': (*command, 'uninstall', *scope, '-y', '--', name),
                        'pipx': (*command, 'uninstall', name)}
            if source == 'apt' and name.split(':')[0].rstrip('+-') in ('cld-os', 'cld-os-wayland'):
                raise ValueError('Remove CLD/OS using APT on the host')
            if purge and source == 'apt':
                return package_job('/usr/bin/apt-get', 'purge', '-y', '--', name)
            if purge and source == 'snap':
                return package_job(*command, 'remove', '--purge', name)
            if purge and source in ('flatpak', 'flatpak-user'):
                return package_job(*command, 'uninstall', *scope, '--delete-data', '-y', '--', name)
            return package_job(*commands[source])
        if action == 'reinstall' and source == 'apt':
            return package_job('/usr/bin/apt-get', 'install', '--reinstall', '-y', name)
        if action == 'reinstall' and source == 'pipx':
            return package_job(*command, 'reinstall', name)
        if action == 'reinstall' and source in ('flatpak', 'flatpak-user'):
            origin = execute(*command, 'info', *scope, '--show-origin', '--', name)
            if not origin:
                raise ValueError('The installed Flatpak has no remote origin')
            return package_job(*command, 'install', '--reinstall', *scope, '-y', '--', origin, name)
        if action == 'refresh' and source == 'snap':
            return package_job('/usr/bin/snap', 'refresh', name)
    raise ValueError('Unsupported host administration operation')
