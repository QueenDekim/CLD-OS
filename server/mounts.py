"""Expose mounted media and monitor the Linux block devices visible to the session."""

from functools import lru_cache
import os
from pathlib import Path
import re
import stat
import subprocess
import time

MEDIA_ROOTS = ('/media', '/run/media', '/mnt')
ESCAPE = re.compile(r'\\([0-7]{3})')
VIRTUAL = {'autofs', 'devpts', 'devtmpfs', 'proc', 'ramfs', 'sysfs', 'tmpfs', 'fuse.portal', 'fuse.gvfsd-fuse'}
SYS_BLOCK = Path('/sys/block')
SYS_DEV_BLOCK = Path('/sys/dev/block')
SYS_VIRTUAL_BLOCK = Path('/sys/devices/virtual/block')
SYS_BTRFS = Path('/sys/fs/btrfs')
DEV = Path('/dev')
SECTOR_BYTES = 512


def unescape(value):
    return ESCAPE.sub(lambda match: chr(int(match[1], 8)), value)


def mounts():
    with open('/proc/self/mountinfo', encoding='utf-8', errors='surrogateescape') as source:
        for line in source:
            mount, separator, filesystem = line.partition(' - ')
            if not separator:
                continue
            kind, device, _ = filesystem.split(maxsplit=2)
            number, root, target = mount.split()[2:5]
            yield unescape(target), unescape(root), kind, unescape(device), number


def is_media(target):
    return any(target == root or target.startswith(root + '/') for root in MEDIA_ROOTS)


def mounted_media():
    volumes = {target: {'path': target, 'name': Path(target).name}
               for target, _, kind, _, _ in mounts()
               if kind not in VIRTUAL and is_media(target) and os.access(target, os.R_OK | os.X_OK)}
    return sorted(volumes.values(), key=lambda item: (item['name'].casefold(), item['path']))


def block_number(path):
    try:
        info = os.stat(path)
        if stat.S_ISBLK(info.st_mode):
            return f'{os.major(info.st_rdev)}:{os.minor(info.st_rdev)}'
    except OSError:
        pass


def disk_layout():
    disks = {}
    numbers = {}
    names = {}
    for entry in sorted(SYS_BLOCK.glob('*')):
        device = DEV / entry.name
        number = block_number(device)
        if not number:
            continue
        try:
            syspath = entry.resolve(strict=True)
            if syspath.parent == SYS_VIRTUAL_BLOCK or (entry / 'dev').read_text().strip() != number:
                continue
            size = int((entry / 'size').read_text()) * SECTOR_BYTES
        except (OSError, ValueError):
            continue
        name = str(device)
        names[syspath] = name
        numbers[name] = number
        disks[name] = {'path': name, 'size': size, 'mounts': []}

    @lru_cache(maxsize=None)
    def owners(device):
        if device in names:
            return {device}
        if (device / 'partition').is_file():
            return owners(device.parent)
        slaves = list((device / 'slaves').glob('*'))
        return set().union(*(owners(slave.resolve(strict=True)) for slave in slaves)) if slaves else {device}

    @lru_cache(maxsize=1)
    def btrfs_devices():
        groups = {}
        for fs in SYS_BTRFS.glob('*/devices'):
            try:
                members = {entry.resolve(strict=True) for entry in fs.iterdir()}
                for member in members:
                    groups[member] = (fs.parent.name, members)
            except OSError:
                continue
        return groups

    aliases = {}
    volumes = {name: {} for name in disks}
    visible = {path: (root, kind, source, number) for path, root, kind, source, number in mounts()} if disks else {}
    # Prefer one filesystem root over a bind mount or a subvolume of the same filesystem.
    for path, (root, kind, source, number) in sorted(visible.items(), key=lambda item: (item[1][0] != '/', len(item[0]), item[0])):
        if kind in VIRTUAL:
            continue
        try:
            if kind == 'btrfs':
                number = block_number(source) if source.startswith('/dev/') else None
                if not number:
                    continue
            device = (SYS_DEV_BLOCK / number).resolve(strict=True)
            identity, members = number, {device}
            if kind == 'btrfs':
                group = btrfs_devices().get(device)
                if group is None:
                    continue
                identity, members = group
            physical = set().union(*(owners(member) for member in members))
        except OSError:
            continue
        if len(physical) != 1 or (name := names.get(next(iter(physical)))) is None:
            continue
        aliases[path] = name
        volumes[name].setdefault(identity, (path, identity, kind))
    for name, filesystems in volumes.items():
        disks[name]['mounts'] = [key[0] for key in filesystems.values()]
    return disks, numbers, volumes, aliases


def resolve_disk_targets(records):
    pending = [item for item in records if item['kind'] == 'disk' and not item.get('target', '').startswith('/dev/')]
    if not pending:
        return False
    disks, _, _, aliases = disk_layout()
    default = aliases.get('/') or next(iter(disks), None)
    changed = False
    for item in pending:
        target = item.get('target')
        disk = aliases.get(target) if target else default
        if disk:
            item['target'] = disk
            changed = True
    return changed


class DiskMetrics:
    """Sample disk counters and mounted capacity without blocking on slow filesystems."""

    def __init__(self):
        self.jobs = {}
        self.samples = {}

    def read(self, requested):
        if (not isinstance(requested, list) or len(requested) > 32
                or any(not isinstance(device, str) or len(device) > 4096 for device in requested)):
            raise ValueError('Некорректный список дисков')
        disks, numbers, volumes, _ = disk_layout()
        selected = [device for device in dict.fromkeys(requested) if device in disks]
        available = {key for device in selected for key in volumes[device].values()}

        now = time.monotonic()
        self.samples = {key: sample for key, sample in self.samples.items()
                        if key in available}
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
            if key in available:
                self.samples[key] = (now, usage)
            del self.jobs[key]
        stats = {}
        drive_io = {}
        with open('/proc/diskstats', encoding='ascii') as source:
            counters = {f'{parts[0]}:{parts[1]}': (int(parts[5]) * SECTOR_BYTES, int(parts[9]) * SECTOR_BYTES)
                        for line in source if len(parts := line.split()) >= 14}
        for key in sorted(available - self.jobs.keys(), key=lambda key: (self.samples.get(key, (0,))[0], key)):
            if len(self.jobs) >= 32:
                break
            if key not in self.samples or now - self.samples[key][0] >= 2:
                self.jobs[key] = subprocess.Popen(
                    ['/usr/bin/timeout', '-k', '1', '3', '/usr/bin/stat', '-f', '-c', '%b %f %S', '--', key[0]],
                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        for device in selected:
            filesystems = list(volumes[device].values())
            if filesystems and all(key in self.samples for key in filesystems):
                measured = [self.samples[key][1] for key in filesystems]
                stats[device] = ({field: sum(sample[field] for sample in measured) for field in ('total', 'used')}
                                 if all(sample is not None for sample in measured) else None)
            number = numbers[device]
            if number in counters:
                read, written = counters[number]
                drive_io[device] = {'device': number, 'read': read, 'written': written, 'time': now}
        return {'disks': list(disks.values()), 'usage': stats, 'io': drive_io}

    def close(self):
        for process in self.jobs.values():
            process.terminate()
            process.stdout.close()
