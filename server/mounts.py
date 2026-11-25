"""Expose mounted media visible to the authenticated Linux account."""

import os
from pathlib import Path
import re

MEDIA_ROOTS = ('/media', '/run/media', '/mnt')
ESCAPE = re.compile(r'\\([0-7]{3})')
VIRTUAL = {'autofs', 'devpts', 'devtmpfs', 'proc', 'ramfs', 'sysfs', 'tmpfs', 'fuse.portal', 'fuse.gvfsd-fuse'}


def mounted_media():
    volumes = {}
    with open('/proc/self/mountinfo', encoding='utf-8', errors='surrogateescape') as source:
        for line in source:
            mount, separator, filesystem = line.partition(' - ')
            if not separator or filesystem.split()[0] in VIRTUAL:
                continue
            target = ESCAPE.sub(lambda match: chr(int(match[1], 8)), mount.split()[4])
            if not any(target == root or target.startswith(root + '/') for root in MEDIA_ROOTS):
                continue
            if os.access(target, os.R_OK | os.X_OK):
                volumes[target] = {'path': target, 'name': Path(target).name}
    return sorted(volumes.values(), key=lambda item: (item['name'].casefold(), item['path']))
