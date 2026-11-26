"""Expose mounted media visible to the authenticated Linux account."""

import os
from pathlib import Path
import re
import subprocess
import time

MEDIA_ROOTS = ('/media', '/run/media', '/mnt')
ESCAPE = re.compile(r'\\([0-7]{3})')
VIRTUAL = {'autofs', 'devpts', 'devtmpfs', 'proc', 'ramfs', 'sysfs', 'tmpfs', 'fuse.portal', 'fuse.gvfsd-fuse'}


def unescape(value):
    return ESCAPE.sub(lambda match: chr(int(match[1], 8)), value)


def mounts():
    with open('/proc/self/mountinfo', encoding='utf-8', errors='surrogateescape') as source:
        for line in source:
            mount, separator, filesystem = line.partition(' - ')
            if not separator:
                continue
            kind, device, _ = filesystem.split(maxsplit=2)
            root, target = mount.split()[3:5]
            yield unescape(target), unescape(root), kind, unescape(device)


def is_media(target):
    return any(target == root or target.startswith(root + '/') for root in MEDIA_ROOTS)


def mounted_media():
    volumes = {target: {'path': target, 'name': Path(target).name}
               for target, _, kind, _ in mounts()
               if kind not in VIRTUAL and is_media(target) and os.access(target, os.R_OK | os.X_OK)}
    return sorted(volumes.values(), key=lambda item: (item['name'].casefold(), item['path']))


class DiskMetrics:
    """Sample mounted filesystems without blocking the desktop worker on slow mounts."""

    def __init__(self):
        self.jobs = {}
        self.samples = {}

    def read(self, requested):
        if (not isinstance(requested, list) or len(requested) > 32
                or any(not isinstance(path, str) or len(path) > 4096 for path in requested)):
            raise ValueError('Некорректный список дисков')
        volumes = {}
        for path, root, kind, source in mounts():
            volumes.pop(path, None)
            if path == '/' or (kind not in VIRTUAL and (is_media(path) or (
                    (root == '/' or kind == 'btrfs') and (source.startswith('/dev/') or kind.startswith('fuse')
                    or kind in ('nfs', 'nfs4', 'cifs', 'smb3', 'zfs', 'ceph'))))):
                volumes[path] = {'path': path, 'source': source, 'filesystem': kind}

        now = time.monotonic()
        self.samples = {key: sample for key, sample in self.samples.items()
                        if now - sample[0] < 10 and key[0] in volumes}
        for key, process in list(self.jobs.items()):
            if process.poll() is None:
                continue
            output, _ = process.communicate()
            usage = None
            if process.returncode == 0:
                try:
                    blocks, free, size = map(int, output.split())
                    usage = {'total': blocks * size, 'used': (blocks - free) * size}
                except ValueError:
                    pass
            self.samples[key] = (now, usage)
            del self.jobs[key]
        stats = {}
        for path in dict.fromkeys(requested):
            volume = volumes.get(path)
            if not volume:
                continue
            key = (path, volume['source'], volume['filesystem'])
            timestamp, usage = self.samples.get(key, (0, None))
            if key not in self.jobs and len(self.jobs) < 32 and (key not in self.samples or now - timestamp >= 2):
                self.jobs[key] = subprocess.Popen(
                    ['/usr/bin/timeout', '-k', '1', '3', '/usr/bin/stat', '-f', '-c', '%b %f %S', '--', path],
                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            if key in self.samples:
                stats[path] = usage
        return {'volumes': sorted(volumes.values(), key=lambda volume: volume['path']), 'usage': stats}

    def close(self):
        for process in self.jobs.values():
            process.terminate()
            process.stdout.close()
