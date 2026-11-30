"""Keep a broker-only snapshot of the display names and avatars shown in the user list."""

from contextlib import ExitStack, suppress
import json
import logging
import os
from pathlib import Path
import pwd
import stat
import subprocess
import threading

from account_profile import AVATAR_LIMIT, PNG_DATA_URL, account_sources
from service_config import atomic


SCRIPT = Path(__file__).with_name('account_profile.py')
CACHE = Path('/var/lib/cld-os-profiles/directory.json')
REFRESH_SECONDS = 30


def key(account):
    return account.pw_uid, account.pw_name, account.pw_dir


def signature(path, follow_symlinks=False):
    try:
        info = path.stat(follow_symlinks=follow_symlinks)
        if stat.S_ISREG(info.st_mode):
            return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns
    except OSError:
        pass
    return None


def read_profile(account, sources, signatures):
    default = {'displayName': account.pw_gecos.split(',', 1)[0].strip() or account.pw_name, 'avatar': None}
    if not any(signatures):
        return default
    # The account reads its own files. A protected AccountsService icon can be passed
    # as an already open file, but all image decoding still takes place as the account.
    with ExitStack() as stack:
        arguments = ['/usr/bin/python3', '-E', '-s', str(SCRIPT), 'public-profile', account.pw_name]
        descriptors = ()
        icon = sources[1]
        if signatures[1] and icon.name == account.pw_name:
            with suppress(OSError):
                fd = os.open(icon, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                stack.callback(os.close, fd)
                info = os.fstat(fd)
                if stat.S_ISREG(info.st_mode) and info.st_uid in (0, account.pw_uid) and info.st_size <= AVATAR_LIMIT:
                    descriptors = (fd,)
                    arguments.append(str(fd))
        process = subprocess.run(arguments, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                 user=account.pw_uid, group=account.pw_gid,
                                 extra_groups=os.getgrouplist(account.pw_name, account.pw_gid),
                                 pass_fds=descriptors, cwd='/', env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'},
                                 timeout=3, check=True)
    result = json.loads(process.stdout)['ok']
    name, avatar = result['displayName'], result['avatar']
    return {'displayName': name if isinstance(name, str) and 0 < len(name) <= 256 and name.isprintable()
            else default['displayName'],
            'avatar': avatar if isinstance(avatar, str) and len(avatar) <= 128 * 1024
            and avatar.startswith(PNG_DATA_URL) else None}


class ProfileDirectory:
    def __init__(self, cache=CACHE):
        self.cache = cache
        self.records = {}
        self.signatures = {}
        self.changed = threading.Event()
        self.stopped = False
        with suppress(OSError, ValueError, KeyError, TypeError):
            rows = json.loads(self.cache.read_text(encoding='utf-8'))
            self.records = {(row['uid'], row['username'], row['home']): row['profile'] for row in rows}

    def run(self):
        while not self.stopped:
            self.changed.clear()
            try:
                self.sync()
            except (OSError, ValueError):
                logging.exception('Could not update the CLD/OS profile directory')
            self.changed.wait(REFRESH_SECONDS)

    def close(self):
        self.stopped = True
        self.changed.set()

    def sync(self):
        records, fingerprints = {}, {}
        for account in pwd.getpwall():
            identity = key(account)
            sources = account_sources(account)
            signatures = (None,) * len(sources)
            if Path(account.pw_dir).is_absolute():
                signatures = tuple(signature(path, follow_symlinks=index >= 2) for index, path in enumerate(sources))
            fingerprint = (account.pw_gecos, account.pw_gid, *signatures)
            if self.signatures.get(identity) == fingerprint:
                records[identity] = self.records[identity]
                fingerprints[identity] = fingerprint
                continue
            try:
                records[identity] = read_profile(account, sources, signatures)
                fingerprints[identity] = fingerprint
            except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
                if identity in self.records:
                    records[identity] = self.records[identity]
        if records != self.records or not self.cache.exists():
            self.cache.parent.mkdir(mode=0o700, exist_ok=True)
            self.cache.parent.chmod(0o700)
            rows = [dict(uid=uid, username=username, home=home, profile=profile)
                    for (uid, username, home), profile in records.items()]
            atomic(self.cache, json.dumps(rows, ensure_ascii=True), 0o600)
            self.records = records
        self.signatures = fingerprints

    def names(self, rows):
        records = self.records
        for row in rows:
            profile = records.get((row['uid'], row['username'], row['home']))
            if profile:
                row['displayName'] = profile['displayName']
        return rows

    def avatar(self, uid, username):
        try:
            account = pwd.getpwnam(username) if isinstance(username, str) else pwd.getpwuid(uid)
        except KeyError:
            return None
        if account.pw_uid != uid:
            return None
        return self.records.get(key(account), {}).get('avatar')
