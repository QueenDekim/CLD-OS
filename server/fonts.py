"""List fontconfig faces and supply browser-compatible font files."""

import hashlib
from pathlib import Path
import subprocess
import time


FORMATS = {'.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2'}
MAX_FONT = 32 * 1024 * 1024


class Fonts:
    def __init__(self, runtime):
        self.runtime = runtime / 'fonts'
        self.records = {}
        self.prepared = {}
        self.loaded = 0

    def list(self):
        if self.loaded and self.loaded > time.monotonic() - 20:
            return [item[0] for item in self.records.values()]
        command = ['fc-list', '--format', '%{family[0]}\t%{style[0]}\t%{file}\t%{index}\t%{spacing}\n']
        output = subprocess.check_output(command, timeout=6, encoding='utf-8', errors='replace')
        records = {}
        for line in output.splitlines():
            fields = line.split('\t')
            if len(fields) != 5:
                continue
            name, style, path, index, spacing = fields
            if not name or not Path(path).is_absolute() or not index.isdigit():
                continue
            identifier = hashlib.sha256(f'{path}\0{index}'.encode()).hexdigest()[:24]
            records[identifier] = ({'id': identifier, 'family': name, 'style': style,
                                    'mono': spacing in ('90', '100', '110')}, Path(path), int(index))
        self.records = dict(sorted(records.items(), key=lambda pair: (pair[1][0]['family'].casefold(), pair[1][0]['style'].casefold())))
        self.loaded = time.monotonic()
        return [item[0] for item in self.records.values()]

    def file(self, identifier):
        if identifier not in self.records:
            self.list()
        if identifier not in self.records:
            raise ValueError('Шрифт отсутствует на хосте')
        _, path, index = self.records[identifier]
        extension = path.suffix.lower()
        if extension in FORMATS:
            return path, FORMATS[extension]
        if identifier not in self.prepared:
            self.runtime.mkdir(mode=0o700, exist_ok=True)
            destination = self.runtime / f'{identifier}.otf'
            script = Path(__file__).with_name('font_convert.py')
            subprocess.run(['/usr/bin/python3', '-E', script, path, str(index), destination], check=True, timeout=10,
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.prepared[identifier] = destination
            if len(self.prepared) > 40:
                self.prepared.pop(next(iter(self.prepared))).unlink(missing_ok=True)
        return self.prepared[identifier], 'font/otf'

    def serve(self, action, data):
        path, mime = self.file(data['id'])
        with path.open('rb') as font:
            size = path.stat().st_size
            if size > MAX_FONT:
                raise ValueError('Шрифт больше 32 МиБ')
            if action == 'info':
                return {'size': size, 'type': mime}
            offset = int(data['offset'])
            if not 0 <= offset <= size:
                raise ValueError('Некорректное смещение шрифта')
            font.seek(offset)
            return font.read(192 * 1024)
