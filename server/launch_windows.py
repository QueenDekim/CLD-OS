"""Associate a launcher with a window even when desktop wrappers fork or forward the request."""

import contextlib
import os
from pathlib import Path
import re
import time


GENERIC = {'app', 'application', 'bin', 'browser', 'com', 'desktop', 'editor', 'env', 'flatpak', 'local',
           'media', 'net', 'org', 'player', 'snap', 'usr', 'sh', 'bash', 'viewer'}


def aliases(values):
    names = set()
    for value in values:
        if not value:
            continue
        name = Path(value).name.casefold().removesuffix('.desktop')
        parts = re.findall(r'[a-z0-9]+', name)
        names.update(''.join(parts[index:]) for index in range(len(parts)))
        names.update(parts)
    return {name for name in names if len(name) >= 3 and name not in GENERIC}


def identity(pid):
    if not pid:
        return set(), set(), None
    proc = Path('/proc') / str(pid)
    if not proc.exists():
        return set(), set(), None
    names = set()
    parents = set()
    marker = None
    with contextlib.suppress(OSError):
        names.update(aliases([os.readlink(proc / 'exe')]))
    with contextlib.suppress(OSError):
        with (proc / 'environ').open('rb') as source:
            for value in source.read(262144).split(b'\0'):
                if value.startswith(b'CLD_LAUNCH_ID='):
                    marker = value.split(b'=', 1)[1].decode('ascii', errors='ignore')
                    break
    for _ in range(8):
        if pid <= 1 or pid in parents:
            break
        parents.add(pid)
        try:
            stat = (Path('/proc') / str(pid) / 'stat').read_text()
            pid = int(stat.rsplit(')', 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            break
    return names, parents, marker


def associate(launches, windows, active):
    reserved = {launch['window'] for launch in launches if 'window' in launch}
    candidates = []
    identities = {}
    for window in windows:
        xid = window['id']
        if xid in reserved:
            continue
        pid = window.get('pid')
        if pid not in identities:
            identities[pid] = identity(pid)
        process, parents, marker = identities[pid]
        candidates.append((window, aliases(window['wmClass']), process, parents, marker))

    for launch in launches:
        if 'window' in launch or launch.get('error'):
            continue
        matches = []
        reuse = time.monotonic() - launch['since'] > 1 and not any(
            (Path('/proc') / str(pid)).exists() for pid in launch['pids'])
        for window, classes, process, parents, marker in candidates:
            xid = window['id']
            if xid in reserved:
                continue
            existing = xid in launch['existing']
            named = launch['names'] & classes
            if existing:
                if reuse and named and not (window['dialog'] or window['transientFor']):
                    matches.append((2 if xid == active else 1, xid))
            elif marker == launch['id']:
                matches.append((9 if not window['dialog'] else 5, xid))
            elif parents.intersection(launch['pids']):
                matches.append((8 if not window['dialog'] else 4, xid))
            elif not (window['dialog'] or window['transientFor']):
                if named:
                    matches.append((7, xid))
                elif launch['names'] & process:
                    matches.append((6, xid))
        if matches:
            _, xid = max(matches)
            launch['window'] = xid
            reserved.add(xid)
