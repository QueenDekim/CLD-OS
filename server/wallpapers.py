"""Store images in the authenticated user's CLD/OS profile."""

import base64
import io
import os
from pathlib import Path
import re
import secrets
import tempfile

from PIL import Image, ImageOps


IMAGE_LIMIT = 4 * 1024 * 1024


def wallpapers(home, action, data):
    directory = Path(home) / '.local/share/cld-os/wallpapers'
    if action == 'list':
        pictures = sorted(file for file in directory.iterdir() if file.suffix in ('.gif', '.webp')
                          and re.fullmatch(r'[a-f0-9]{32}', file.stem)) if directory.is_dir() else []
        result = []
        for file in pictures:
            label = file.with_suffix('.name')
            name = label.read_text(encoding='utf-8')[:120] if label.is_file() else ''
            result.append({'id': file.stem, 'name': name})
        return result
    if action in ('read', 'delete', 'rename'):
        identifier = data.get('id')
        if not isinstance(identifier, str) or not re.fullmatch(r'[a-f0-9]{32}', identifier):
            raise ValueError('Некорректные обои')
        file = directory / f'{identifier}.webp'
        if not file.is_file():
            file = file.with_suffix('.gif')
        label = file.with_suffix('.name')
        if action == 'delete':
            file.unlink(missing_ok=True)
            label.unlink(missing_ok=True)
            return None
        if action == 'rename':
            name = data.get('name')
            if not file.is_file() or not isinstance(name, str) or not 1 <= len(name.strip()) <= 120 or any(ord(c) < 32 for c in name):
                raise ValueError('Некорректное название обоев')
            with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=directory, delete=False) as output:
                pending = Path(output.name)
                output.write(name.strip())
            try:
                os.replace(pending, label)
            finally:
                pending.unlink(missing_ok=True)
            return None
        if data.get('preview') is True:
            with Image.open(file) as image:
                image.thumbnail((240, 150), Image.Resampling.LANCZOS)
                output = io.BytesIO()
                image.save(output, 'WEBP', quality=75)
                contents = output.getvalue()
        else:
            with file.open('rb') as source:
                contents = source.read(IMAGE_LIMIT + 1)
        if len(contents) > IMAGE_LIMIT:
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
        if not isinstance(encoded, str) or len(encoded) > 4 * ((IMAGE_LIMIT + 2) // 3):
            raise ValueError('Некорректное изображение')
        source = io.BytesIO(base64.b64decode(encoded, validate=True))
    animation = None
    try:
        with Image.open(source) as image:
            if image.width * image.height > 64_000_000:
                raise ValueError('Слишком большое изображение')
            if image.format == 'GIF' and image.is_animated:
                with source.open('rb') if isinstance(source, Path) else io.BytesIO(source.getbuffer()) as gif:
                    animation = gif.read(IMAGE_LIMIT + 1)
                if len(animation) > IMAGE_LIMIT:
                    raise ValueError('Слишком большой файл обоев')
            else:
                picture = ImageOps.exif_transpose(image).convert('RGB')
                picture.thumbnail((2560, 2560), Image.Resampling.LANCZOS)
    except (OSError, Image.DecompressionBombError) as exc:
        raise ValueError('Не удалось открыть изображение') from exc
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    identifier = secrets.token_hex(16)
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as output:
        temporary = Path(output.name)
    try:
        if animation is not None:
            temporary.write_bytes(animation)
            os.replace(temporary, directory / f'{identifier}.gif')
        else:
            picture.save(temporary, 'WEBP', quality=88)
            os.replace(temporary, directory / f'{identifier}.webp')
    finally:
        temporary.unlink(missing_ok=True)
    return identifier
