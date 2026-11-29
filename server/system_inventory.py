"""Structured system information and account-scoped process actions."""

import grp
import json
import os
from pathlib import Path
import pwd
import re
import signal
import socket
import subprocess


UNIT = re.compile(r'(?:[a-zA-Z0-9_.:@-]|\\x[0-9a-fA-F]{2})+\.service')
SIGNALS = {sig.name: sig for sig in signal.Signals}


def service_name(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 255 or not UNIT.fullmatch(value):
        raise ValueError('Укажите имя службы .service')
    return value


def command(*arguments):
    result = subprocess.run(arguments, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                            encoding='utf-8', errors='replace', timeout=8,
                            env={**os.environ, 'LC_ALL': 'C', 'SYSTEMD_COLORS': '0', 'SYSTEMD_PAGER': 'cat'})
    if result.returncode:
        raise ValueError((result.stderr or result.stdout).strip()[-3000:] or f'Код завершения {result.returncode}')
    return result.stdout


def process_start(pid):
    return Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()[19]


def processes():
    rows = []
    for line in command('ps', '-eo', 'pid=,uid=,user:32=,stat=,pcpu=,pmem=,comm=', '--sort=-pcpu').splitlines():
        parts = line.split(None, 6)
        if len(parts) < 7:
            continue
        pid, uid, username, state, cpu, memory, name = parts
        pid, uid = int(pid), int(uid)
        started = None
        if pid > 1 and pid != os.getpid() and uid == os.getuid():
            try:
                started = process_start(pid)
            except OSError:
                continue
        rows.append(dict(pid=pid, username=username, state=state, cpu=cpu, memory=memory, name=name, started=started))
    return {'rows': rows, 'signals': list(SIGNALS)}


def send_signal(data):
    pid = int(data['pid'])
    name = data.get('signal', 'SIGTERM')
    if not isinstance(name, str) or name not in SIGNALS:
        raise ValueError('Некорректный сигнал')
    path = Path(f'/proc/{pid}')
    if pid <= 1 or pid == os.getpid() or path.stat().st_uid != os.getuid():
        raise ValueError('Процесс не принадлежит пользователю')
    fd = os.pidfd_open(pid)
    try:
        if path.stat().st_uid != os.getuid() or ('started' in data and data['started'] != process_start(pid)):
            raise ValueError('Процесс уже изменился. Обновите список.')
        signal.pidfd_send_signal(fd, SIGNALS[name])
    finally:
        os.close(fd)


def services():
    rows = {}
    for line in command('systemctl', 'list-units', '--type=service', '--all', '--plain', '--no-legend', '--no-pager').splitlines():
        parts = line.split(None, 4)
        if len(parts) >= 4 and UNIT.fullmatch(parts[0]):
            name, load, active, state = parts[:4]
            rows[name] = dict(name=name, load=load, active=active, state=state, description=parts[4] if len(parts) > 4 else '')
    for line in command('systemctl', 'list-unit-files', '--type=service', '--no-legend', '--no-pager').splitlines():
        parts = line.split()
        if len(parts) >= 2 and UNIT.fullmatch(parts[0]) and not parts[0].endswith('@.service'):
            name, enabled = parts[:2]
            row = rows.setdefault(name, dict(name=name, load='', active='inactive', state='', description=''))
            row['enabled'] = enabled
    return sorted(rows.values(), key=lambda row: row['name'])


def packages():
    output = command('dpkg-query', '-W', '-f=${db:Status-Status}\t${binary:Package}\t${Version}\t${Architecture}\n')
    return [dict(name=name, version=version, architecture=architecture) for status, name, version, architecture
            in (line.split('\t') for line in output.splitlines()) if status == 'installed']


def adapters():
    return [dict(name=row['ifname'], physical=(Path('/sys/class/net') / row['ifname'] / 'device').exists(),
                 up='UP' in row.get('flags', []), state=row.get('operstate', ''), mac=row.get('address', ''),
                 addresses=[f"{entry['local']}/{entry['prefixlen']}" for entry in row.get('addr_info', []) if 'local' in entry])
            for row in json.loads(command('ip', '-j', 'address', 'show'))]


def change_adapter(name, state):
    if state not in ('up', 'down') or not isinstance(name, str) or name not in {name for _, name in socket.if_nameindex()}:
        raise ValueError('Некорректный сетевой адаптер')
    command('ip', 'link', 'set', 'dev', name, state)


def disks():
    def flatten(rows, depth=0):
        for row in rows:
            if row['type'] == 'loop':
                continue
            yield dict(path=row['path'], name=row['name'], size=row['size'], type=row['type'], model=row['model'],
                       filesystem=row['fstype'], mounts=[point for point in row['mountpoints'] or [] if point], depth=depth)
            yield from flatten(row.get('children', []), depth + 1)
    rows = json.loads(command('lsblk', '-J', '-b', '-e', '7', '-o', 'NAME,PATH,SIZE,TYPE,FSTYPE,MOUNTPOINTS,MODEL'))
    return list(flatten(rows['blockdevices']))


def login_account(account):
    # Only local interactive accounts can be edited through the administration socket.
    if account.pw_uid < 1000 or Path(account.pw_shell).name in ('nologin', 'false') or not account.pw_dir.startswith('/'):
        return False
    return any(line.split(':', 3)[:3:2] == [account.pw_name, str(account.pw_uid)]
               for line in Path('/etc/passwd').read_text().splitlines())


def users():
    return [dict(username=account.pw_name, uid=account.pw_uid, gid=account.pw_gid, home=account.pw_dir,
                 shell=account.pw_shell, displayName=account.pw_gecos.split(',', 1)[0].strip() or account.pw_name,
                 editable=login_account(account)) for account in sorted(pwd.getpwall(), key=lambda entry: entry.pw_uid)]


def groups():
    primary = {}
    for account in pwd.getpwall():
        primary.setdefault(account.pw_gid, []).append(account.pw_name)
    return [dict(name=group.gr_name, gid=group.gr_gid, members=sorted(set(group.gr_mem + primary.get(group.gr_gid, []))))
            for group in sorted(grp.getgrall(), key=lambda entry: entry.gr_gid)]


INVENTORY = {'processes': processes, 'services': services, 'packages': packages, 'network': adapters,
             'storage': disks, 'users': users, 'groups': groups}
