#!/usr/bin/env python3
"""Check disk identity and legacy widget migration with a synthetic Linux block layout."""

import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
import mounts
from monitor_config import monitor_config


with TemporaryDirectory() as scratch:
    root = Path(scratch)
    block, by_number, virtual, btrfs = (root / name for name in ('block', 'by-number', 'virtual', 'btrfs'))
    block.mkdir()
    by_number.mkdir()
    device_numbers = {}

    def add_device(path, number, *, partition=False, slaves=()):
        path.mkdir(parents=True)
        (path / 'dev').write_text(number)
        (path / 'size').write_text('2048')
        (by_number / number).symlink_to(path)
        device_numbers['/dev/' + path.name] = number
        if partition:
            (path / 'partition').write_text('1')
        else:
            (block / path.name).symlink_to(path)
        if slaves:
            (path / 'slaves').mkdir()
            for slave in slaves:
                (path / 'slaves' / slave.name).symlink_to(slave)
        return path

    sda = add_device(root / 'hardware/sda', '8:0')
    a1 = add_device(sda / 'sda1', '8:1', partition=True)
    a2 = add_device(sda / 'sda2', '8:2', partition=True)
    nvme = add_device(root / 'hardware/nvme0n1', '259:0')
    n1 = add_device(nvme / 'nvme0n1p1', '259:1', partition=True)
    add_device(root / 'hardware/sdb', '8:16')  # A disk with no mounted filesystems.
    add_device(virtual / 'dm-0', '253:0', slaves=[a2])
    add_device(virtual / 'md0', '9:0', slaves=[a1, n1])
    add_device(virtual / 'loop0', '7:0')
    group = btrfs / 'test-filesystem/devices'
    group.mkdir(parents=True)
    (group / n1.name).symlink_to(n1)
    attached = [('/', '/', 'ext4', '/dev/sda1', '8:1'),
                ('/mnt/bind', '/sub', 'ext4', '/dev/sda1', '8:1'),
                ('/mnt/lvm', '/', 'ext4', '/dev/dm-0', '253:0'),
                ('/mnt/shared', '/', 'ext4', '/dev/md0', '9:0'),
                ('/mnt/volume', '/data', 'btrfs', '/dev/nvme0n1p1', '0:9'),
                ('/mnt/volume-backup', '/backup', 'btrfs', '/dev/nvme0n1p1', '0:10'),
                ('/snap/tool', '/', 'squashfs', '/dev/loop0', '7:0')]

    with patch.multiple(mounts, SYS_BLOCK=block, SYS_DEV_BLOCK=by_number, SYS_VIRTUAL_BLOCK=virtual, SYS_BTRFS=btrfs), \
            patch.object(mounts, 'block_number', side_effect=lambda path: device_numbers.get(str(path))), \
            patch.object(mounts, 'mounts', return_value=attached):
        disks, numbers, _, aliases = mounts.disk_layout()
        assert numbers == {'/dev/sda': '8:0', '/dev/sdb': '8:16', '/dev/nvme0n1': '259:0'}
        assert disks['/dev/sda']['mounts'] == ['/', '/mnt/lvm']
        assert disks['/dev/sdb']['mounts'] == []
        assert disks['/dev/nvme0n1']['mounts'] == ['/mnt/volume']
        assert aliases['/mnt/bind'] == '/dev/sda' and '/mnt/shared' not in aliases
        assert aliases['/mnt/volume-backup'] == '/dev/nvme0n1'

        profile = root / '.local/share/cld-os/monitor-widgets.json'
        profile.parent.mkdir(parents=True)
        old = [{'id': 'a' * 32, 'kind': 'disk', 'target': '/mnt/bind', 'position': {'x': 8, 'y': 24}},
               {'id': 'b' * 32, 'kind': 'disk', 'target': '/mnt/volume-backup'},
               {'id': 'c' * 32, 'kind': 'disk', 'target': '/mnt/disconnected'},
               {'id': 'd' * 32, 'kind': 'http', 'target': 'https://example.test'}]
        profile.write_text(json.dumps(old))
        updated = monitor_config(root, 'list', {})
        assert [item['target'] for item in updated] == ['/dev/sda', '/dev/nvme0n1', '/mnt/disconnected', 'https://example.test']
        assert updated[0]['position'] == old[0]['position']
        assert updated == json.loads(profile.read_text())

        added = monitor_config(root, 'add', {'item': {'id': 'e' * 32, 'kind': 'disk'}})
        assert added[-1]['target'] == '/dev/sda'
        changed = monitor_config(root, 'update', {'id': 'e' * 32, 'target': '/dev/sdb'})
        assert changed[-1]['target'] == '/dev/sdb'

print('Disk widget identity, filesystem deduplication, and profile migration verified')
