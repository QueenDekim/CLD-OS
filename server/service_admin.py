"""Handle a single systemd-activated request from a Linux service administrator."""

import json
import os
from pathlib import Path
import pwd
import socket
import struct
import subprocess
import sys

import service_config
from service_config import administrator
from host_admin import run_host_admin
from account_profile import read_password
from system_inventory import change_adapter, login_account

SOCKET = '/run/cld-os-admin/config.sock'
MAX_REQUEST = 128 * 1024


def exchange(data):
    if not administrator(os.getuid()):
        raise ValueError('Требуются права администратора CLD/OS')
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(10)
        try:
            client.connect(SOCKET)
        except FileNotFoundError:
            raise ValueError('Сокет управления службой CLD/OS недоступен') from None
        client.sendall(json.dumps(data, ensure_ascii=False).encode() + b'\n')
        with client.makefile('rb') as response:
            result = json.loads(response.readline(MAX_REQUEST))
    if 'error' in result:
        raise ValueError(result['error'])
    return result['ok']


def edit_account(request):
    account = pwd.getpwuid(int(request['uid']))
    if account.pw_name != request.get('username') or not login_account(account) or any(ch in account.pw_name for ch in ':\r\n'):
        raise ValueError('Этот профиль нельзя редактировать')
    verb = request.get('verb')
    if verb == 'password':
        password = read_password(request, 'newPassword')
        result = subprocess.run(['/usr/sbin/chpasswd'], input=account.pw_name.encode() + b':' + password + b'\n',
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=8)
        if result.returncode:
            raise ValueError('Не удалось изменить пароль')
        return None
    if verb not in ('get', 'save'):
        raise ValueError('Неизвестное действие с профилем')
    script = Path(__file__).with_name('account_profile.py').resolve()
    process = subprocess.run(['/usr/bin/python3', '-E', '-s', str(script)],
                             input=json.dumps(request).encode(), capture_output=True, timeout=8, check=True,
                             user=account.pw_uid, group=account.pw_gid, extra_groups=os.getgrouplist(account.pw_name, account.pw_gid),
                             cwd='/', env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'HOME': account.pw_dir, 'USER': account.pw_name})
    response = json.loads(process.stdout)
    if 'error' in response:
        raise ValueError(response['error'])
    return response['ok']


def handle(connection, config=service_config):
    try:
        _, uid, _ = struct.unpack('3i', connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        if not administrator(uid):
            raise ValueError('Требуются права администратора CLD/OS')
        connection.settimeout(6)
        with connection.makefile('rb') as input_stream:
            raw = input_stream.readline(MAX_REQUEST + 1)
        if len(raw) > MAX_REQUEST or not raw.endswith(b'\n'):
            raise ValueError('Invalid administrator request')
        request = json.loads(raw)
        action = request['action']
        if action == 'get':
            result = config.snapshot()
        elif action == 'stage':
            result = config.stage(request['values'])
        elif action == 'apply':
            result = config.schedule_apply()
        elif action == 'tool':
            result = run_host_admin(request.get('payload'), uid)
        elif action == 'adapter':
            result = change_adapter(request.get('name'), request.get('state'))
        elif action == 'account':
            result = edit_account(request)
        else:
            raise ValueError('Unknown administrator operation')
        return {'ok': result}
    except (ValueError, KeyError, TypeError, RuntimeError, OSError, subprocess.SubprocessError) as error:
        return {'error': str(error)}


if __name__ == '__main__':
    with socket.fromfd(0, socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        print(json.dumps(handle(connection), ensure_ascii=False), file=sys.stdout, flush=True)
