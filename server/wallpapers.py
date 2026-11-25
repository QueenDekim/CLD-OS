"""Store images in the authenticated user's CLD/OS profile."""

import base64
import io
import os
from pathlib import Path
import re
import secrets
import tempfile

from PIL import Image, ImageOps


def wallpapers(home, action, data):
    directory = Path(home) / '.local/share/cld-os/wallpapers'
    if action == 'list':
        return sorted(file.stem for file in directory.glob('*.webp')
                      if re.fullmatch(r'[a-f0-9]{32}', file.stem))
    if action in ('read', 'delete'):
        identifier = data.get('id')
        if not isinstance(identifier, str) or not re.fullmatch(r'[a-f0-9]{32}', identifier):
            raise ValueError('Некорректные обои')
        file = directory / f'{identifier}.webp'
        if action == 'delete':
            file.unlink(missing_ok=True)
            return None
        if data.get('preview') is True:
            with Image.open(file) as image:
                image.thumbnail((240, 150), Image.Resampling.LANCZOS)
                output = io.BytesIO()
                image.save(output, 'WEBP', quality=75)
                contents = output.getvalue()
        else:
            with file.open('rb') as source:
                contents = source.read(4 * 1024 * 1024 + 1)
        if len(contents) > 4 * 1024 * 1024:
            raise ValueError('Слишком большой файл обоев')
        return base64.b64encode(contents).decode('ascii')
    if action != 'add':
        raise ValueError('Неизвестное действие с обоями')
    if 'path' in data:
        source = Path(data['path'])
        if not source.is_absolute() or not source.is_file():
            raise ValueError('Выберите изображение')
    else:
        encoded = data.get('image')
        if not isinstance(encoded, str) or len(encoded) > 3_000_000:
            raise ValueError('Некорректное изображение')
        source = io.BytesIO(base64.b64decode(encoded, validate=True))
    try:
        with Image.open(source) as image:
            if image.width * image.height > 64_000_000:
                raise ValueError('Слишком большое изображение')
            picture = ImageOps.exif_transpose(image).convert('RGB')
            picture.thumbnail((2560, 2560), Image.Resampling.LANCZOS)
    except (OSError, Image.DecompressionBombError) as exc:
        raise ValueError('Не удалось открыть изображение') from exc
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    identifier = secrets.token_hex(16)
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as output:
        temporary = Path(output.name)
    try:
        picture.save(temporary, 'WEBP', quality=88)
        os.replace(temporary, directory / f'{identifier}.webp')
    finally:
        temporary.unlink(missing_ok=True)
    return identifier
