"""Manage WebGUI appearance and change the current Linux account's password."""

import base64
import fcntl
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import select
import stat
import subprocess
import sys
import tempfile
import time

from PIL import Image, ImageOps
from service_config import atomic


PNG_DATA_URL = 'data:image/png;base64,'
PROFILE_LIMIT = 128 * 1024
AVATAR_LIMIT = 4 * 1024 * 1024
PASSWORD_ERROR = 'Не удалось изменить пароль. Проверьте текущий пароль и требования Linux к новому.'


def thumbnail(source):
    with Image.open(source) as image:
        if image.width * image.height > 16_000_000:
            raise ValueError('Слишком большое изображение')
        picture = ImageOps.exif_transpose(image).convert('RGBA')
        picture.thumbnail((128, 128), Image.Resampling.LANCZOS)
        output = BytesIO()
        picture.save(output, 'PNG')
        return PNG_DATA_URL + base64.b64encode(output.getvalue()).decode('ascii')


def account_sources(account):
    home = Path(account.pw_dir)
    return (home / '.local/share/cld-os/profile.json', Path('/var/lib/AccountsService/icons') / account.pw_name,
            home / '.face', home / '.face.icon')


def public_profile(account, system_icon=None):
    paths = account_sources(account)
    name = account.pw_gecos.split(',', 1)[0].strip() or account.pw_name
    for path in paths:
        try:
            flags = os.O_RDONLY | os.O_NONBLOCK
            if path in paths[:2]:
                flags |= os.O_NOFOLLOW
            elif not path.is_file():
                continue
            descriptor = os.dup(system_icon) if path == paths[1] and system_icon is not None else os.open(path, flags)
            with os.fdopen(descriptor, 'rb') as source:
                info = os.fstat(source.fileno())
                owner = {account.pw_uid} if path == paths[0] else {0, account.pw_uid}
                if not stat.S_ISREG(info.st_mode) or info.st_uid not in owner or info.st_size > AVATAR_LIMIT:
                    continue
                if path == paths[0]:
                    record = json.loads(source.read(PROFILE_LIMIT))
                    display_name = record.get('displayName')
                    if isinstance(display_name, str) and 0 < len(display_name) <= 80 and display_name.isprintable():
                        name = display_name.strip() or name
                    avatar = record.get('avatar')
                    if isinstance(avatar, str) and avatar.startswith(PNG_DATA_URL):
                        return {'displayName': name,
                                'avatar': thumbnail(BytesIO(base64.b64decode(avatar[len(PNG_DATA_URL):], validate=True)))}
                else:
                    return {'displayName': name, 'avatar': thumbnail(source)}
        except (OSError, ValueError, AttributeError, Image.DecompressionBombError):
            continue
    return {'displayName': name, 'avatar': None}


def read_password(data, field):
    value = data.get(field)
    if not isinstance(value, str) or any(character in value for character in ('\0', '\r', '\n')):
        raise ValueError('Недопустимый пароль')
    encoded = value.encode('utf-8')
    if not 0 < len(encoded) <= 511:
        raise ValueError('Недопустимый пароль')
    return encoded


def change_password(current, new):
    # Run as the workspace user, so passwd enforces PAM and account policy.
    # Send a secret only when the expected prompt is present.
    prompts = ((b'Current password:', current), (b'New password:', new), (b'Retype new password:', new))
    deadline = time.monotonic() + 14
    with subprocess.Popen(['/usr/bin/passwd'], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                          stderr=subprocess.PIPE, bufsize=0, env={**os.environ, 'LC_ALL': 'C'}) as process:
        try:
            output = b''
            for prompt, response in prompts:
                while prompt not in output:
                    if len(output) > 4096 or not select.select([process.stderr], [], [], max(0, deadline - time.monotonic()))[0]:
                        raise ValueError(PASSWORD_ERROR)
                    chunk = os.read(process.stderr.fileno(), 1024)
                    if not chunk:
                        raise ValueError(PASSWORD_ERROR)
                    output += chunk
                output = output.split(prompt, 1)[1]
                process.stdin.write(response + b'\n')
            process.stdin.close()
            if process.wait(timeout=max(0, deadline - time.monotonic())):
                raise ValueError(PASSWORD_ERROR)
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            if process.poll() is None:
                process.kill()
            raise ValueError(PASSWORD_ERROR) from error


class AccountProfile:
    def __init__(self, home):
        self.home = Path(home)
        self.username = os.environ['USER']
        self.path = self.home / '.local/share/cld-os/profile.json'
        self.next_password_attempt = 0

    def read(self):
        try:
            with self.path.open('rb') as source:
                record = json.loads(source.read(PROFILE_LIMIT))
            return record if isinstance(record, dict) else {}
        except (OSError, ValueError):
            return {}

    def host_avatar(self):
        for source in (Path('/var/lib/AccountsService/icons') / self.username, self.home / '.face', self.home / '.face.icon'):
            try:
                if source.is_file():
                    return thumbnail(source)
            except (OSError, ValueError, Image.DecompressionBombError):
                continue
        return None

    def get(self):
        record = self.read()
        default_name = pwd.getpwuid(os.getuid()).pw_gecos.split(',', 1)[0].strip() or self.username
        name = record.get('displayName')
        avatar = record.get('avatar')
        custom = isinstance(avatar, str) and avatar.startswith(PNG_DATA_URL)
        return {'displayName': name if isinstance(name, str) and name else default_name,
                'avatar': avatar if custom else self.host_avatar(), 'customAvatar': custom}

    def rating_id(self):
        directory = self.path.parent
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        path = directory / 'rating-id'
        with (directory / '.rating-id.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            try:
                with path.open(encoding='ascii') as source:
                    seed = source.read(65).strip()
            except FileNotFoundError:
                seed = secrets.token_hex(32)
                atomic(path, seed, 0o600)
            if not re.fullmatch(r'[a-f0-9]{64}', seed):
                raise ValueError('Некорректный идентификатор рейтинга')
        return hashlib.sha256(f'cld-os:rating:{os.getuid()}:{seed}'.encode('ascii')).hexdigest()

    def avatar(self, picture):
        if picture is None:
            return None
        if not isinstance(picture, dict):
            raise ValueError('Выберите изображение')
        if isinstance(path := picture.get('path'), str):
            source = Path(path)
            if not source.is_absolute() or not source.is_file():
                raise ValueError('Выберите изображение')
        else:
            image = picture.get('image')
            if not isinstance(image, str) or len(image) > (AVATAR_LIMIT + 2) // 3 * 4:
                raise ValueError('Выберите изображение до 4 МиБ')
            source = BytesIO(base64.b64decode(image, validate=True))
            if source.getbuffer().nbytes > AVATAR_LIMIT:
                raise ValueError('Выберите изображение до 4 МиБ')
        try:
            return thumbnail(source)
        except (OSError, Image.DecompressionBombError) as error:
            raise ValueError('Не удалось открыть изображение') from error

    def perform(self, action, data):
        if action == 'get':
            return self.get()
        if action == 'rating-id':
            return self.rating_id()
        if action == 'save':
            name = data.get('displayName')
            if not isinstance(name, str) or len(name) > 80 or (name and not name.isprintable()):
                raise ValueError('Недопустимое отображаемое имя')
            record = self.read()
            record['displayName'] = name.strip()
            if 'picture' in data:
                record['avatar'] = self.avatar(data['picture'])
            self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=self.path.parent, delete=False) as output:
                temporary = Path(output.name)
                try:
                    json.dump(record, output, ensure_ascii=False)
                    output.close()
                    os.replace(temporary, self.path)
                finally:
                    temporary.unlink(missing_ok=True)
            return self.get()
        if action == 'password':
            current = read_password(data, 'currentPassword')
            new = read_password(data, 'newPassword')
            if new == current:
                raise ValueError('Новый пароль должен отличаться от текущего')
            if time.monotonic() < self.next_password_attempt:
                raise ValueError('Повторите попытку через несколько секунд')
            self.next_password_attempt = time.monotonic() + 5
            change_password(current, new)
            return None
        raise ValueError('Неизвестное действие с профилем')


if __name__ == '__main__':
    try:
        if sys.argv[1:2] == ['public-profile']:
            account = pwd.getpwnam(sys.argv[2])
            if account.pw_uid != os.getuid():
                raise ValueError('Invalid account')
            result = {'ok': public_profile(account, int(sys.argv[3]) if len(sys.argv) == 4 else None)}
        else:
            request = json.load(sys.stdin)
            action = request['verb']
            if action not in ('get', 'save'):
                raise ValueError('Неизвестное действие с профилем')
            profile = AccountProfile(pwd.getpwuid(os.getuid()).pw_dir)
            result = {'ok': profile.perform(action, request)}
    except (OSError, ValueError, KeyError, TypeError) as error:
        result = {'error': str(error)}
    print(json.dumps(result, ensure_ascii=False))
