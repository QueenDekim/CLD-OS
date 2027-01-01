"""Run from a root system service against an installed CLD/OS, without entering a password."""

import json
import os
import pwd
import subprocess
import sys
import time

sys.path.insert(0, '/usr/lib/cld-os')
from broker import Workspace


def request(operation, **fields):
    workspace.worker.sendall(json.dumps(dict(operation=operation, **fields)).encode() + b'\n')
    return json.loads(workspace.responses.readline())['ok']


account = pwd.getpwnam(sys.argv[1])
assert os.getuid() == 0 and account.pw_uid != 0
workspace = Workspace(account, os.getgrouplist(account.pw_name, account.pw_gid))
try:
    assert workspace.session_fd is not None
    with open(f'/proc/{workspace.process.pid}/cgroup') as source:
        scope = source.read().split('/session-')[1].split('.scope')[0]
    properties = subprocess.check_output(['loginctl', 'show-session', scope], text=True).splitlines()
    assert 'Remote=yes' in properties and f'User={account.pw_uid}' in properties
    request('run', command='pkexec --disable-internal-agent /usr/bin/true')
    for _ in range(50):
        windows = request('windows')
        if any('polkit' in name.lower() for window in windows for name in window.get('wmClass', [])):
            break
        time.sleep(.1)
    else:
        raise AssertionError('The desktop did not expose a PolicyKit dialog')
finally:
    workspace.stop()
    workspace.process.wait(timeout=12)
