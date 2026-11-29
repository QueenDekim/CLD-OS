"""Short-lived, administrator-owned captures of packet headers on host interfaces."""

import base64
import fcntl
from pathlib import Path
import re
import shutil
import time
from uuid import uuid4


ROOT = Path('/run/cld-os-captures')
CAPTURE_LIMIT = 8 * 1024 * 1024
CHUNK = 48 * 1024
MAX_DURATION = 24 * 60 * 60
IDENTIFIER = re.compile('[a-f0-9]{32}')


def unit_name(uid, identifier):
    return f'cld-capture-{uid}-{identifier}.service'


def active(execute, unit):
    state = execute('systemctl', 'show', '-p', 'ActiveState', '--value', unit, allow_failure=True)
    return state in ('active', 'activating', 'deactivating')


def latest_capture(uid):
    owner = ROOT / str(uid)
    if not owner.is_dir():
        return None
    with (owner / '.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_SH)
        entries = [path for path in owner.iterdir() if IDENTIFIER.fullmatch(path.name)]
        return max(entries, key=lambda path: path.stat().st_mtime).name if entries else None


def capture(payload, uid, execute):
    tcpdump = shutil.which('tcpdump')
    if not tcpdump:
        return {'missing': 'tcpdump'}
    owner = ROOT / str(uid)
    action = payload['action']
    if action == 'start':
        interface = payload.get('target')
        duration = payload.get('duration', 0)
        if (not isinstance(interface, str) or not re.fullmatch('[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,63}', interface)
                or not (Path('/sys/class/net') / interface).exists()):
            raise ValueError('Select a host network interface')
        if type(duration) is not int or not 0 <= duration <= MAX_DURATION:
            raise ValueError('Capture duration must be between 1 second and 24 hours')
        owner.mkdir(mode=0o700, parents=True, exist_ok=True)
        with (owner / '.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            previous = [path for path in owner.iterdir() if IDENTIFIER.fullmatch(path.name)]
            if any(active(execute, unit_name(uid, path.name)) for path in previous):
                raise ValueError('Stop the current capture before starting another one')
            # Leave a small export history for this administrator.
            for path in sorted(previous, key=lambda item: item.stat().st_mtime, reverse=True)[2:]:
                shutil.rmtree(path)
            identifier = uuid4().hex
            directory = owner / identifier
            directory.mkdir(mode=0o700)
            unit = unit_name(uid, identifier)
            try:
                execute('systemd-run', '--quiet', '--no-block', f'--unit={unit}',
                        f'--property=RuntimeMaxSec={duration or MAX_DURATION}s',
                        f'--property=LimitFSIZE={CAPTURE_LIMIT}', '--property=KillSignal=SIGINT',
                        '--property=PrivateTmp=yes', '--property=NoNewPrivileges=yes',
                        '--property=CapabilityBoundingSet=CAP_NET_RAW', '--property=UMask=0077', '--',
                        tcpdump, '-Z', 'root', '-nn', '-p', '-s', '96', '-c', '70000', '-U', '-i', interface,
                        '-w', str(directory / 'capture.pcap'))
            except (ValueError, OSError):
                directory.rmdir()
                raise
            return {'capture': identifier, 'running': True}
    identifier = payload.get('capture')
    if not isinstance(identifier, str) or not IDENTIFIER.fullmatch(identifier) or not (owner / identifier).is_dir():
        raise ValueError('Capture is unavailable')
    unit = unit_name(uid, identifier)
    path = owner / identifier / 'capture.pcap'
    if action == 'stop':
        execute('systemctl', 'stop', '--no-block', unit, allow_failure=True)
        return {'capture': identifier}
    running = active(execute, unit)
    size = path.stat().st_size if path.exists() else 0
    if action == 'export':
        offset = payload.get('offset')
        if running or not size or type(offset) is not int or not 0 <= offset < size:
            raise ValueError('Stop the capture before exporting it')
        with path.open('rb') as stream:
            stream.seek(offset)
            data = stream.read(CHUNK)
        return {'chunk': base64.b64encode(data).decode('ascii'), 'size': size}
    if action == 'status':
        updated = payload.get('size') != size or payload.get('running') != running
        summary = (execute(tcpdump, '-nn', '-tttt', '-r', str(path), allow_failure=True).splitlines()[-180:]
                   if size and updated else None)
        error = ''
        if not running and not size:
            error = execute('journalctl', '-q', '-n', '5', '--no-pager', '-o', 'cat', '-u', unit, allow_failure=True)[-1500:]
        return {'running': running, 'size': size, **({'packets': summary} if summary is not None else {}), 'error': error}
    raise ValueError('Unsupported capture operation')
