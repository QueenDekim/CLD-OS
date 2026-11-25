"""Handle a single systemd-activated request from a Linux service administrator."""

import json
import os
import socket
import struct
import subprocess
import sys

from service_config import administrator, schedule_apply, snapshot, stage
from host_admin import run_host_admin

SOCKET = '/run/cld-os-admin/config.sock'
MAX_REQUEST = 128 * 1024


def exchange(data):
    if not administrator(os.getuid()):
        raise ValueError('Требуются права администратора CLD/OS')
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(10)
        client.connect(SOCKET)
        client.sendall(json.dumps(data, ensure_ascii=False).encode() + b'\n')
        with client.makefile('rb') as response:
            result = json.loads(response.readline(MAX_REQUEST))
    if 'error' in result:
        raise ValueError(result['error'])
    return result['ok']


def handle():
    try:
        with socket.fromfd(0, socket.AF_UNIX, socket.SOCK_STREAM) as connection:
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
                result = snapshot()
            elif action == 'stage':
                result = stage(request['values'])
            elif action == 'apply':
                result = schedule_apply()
            elif action == 'tool':
                result = run_host_admin(request.get('payload'), uid)
            else:
                raise ValueError('Unknown administrator operation')
        return {'ok': result}
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as error:
        return {'error': str(error)}


if __name__ == '__main__':
    print(json.dumps(handle(), ensure_ascii=False), file=sys.stdout, flush=True)
