"""Account-private source projects and immutable-at-launch app snapshots."""

from contextlib import closing
import base64
from io import BytesIO
import json
from pathlib import Path
import tempfile
import re
import sqlite3
import zipfile
import zlib

import store_packages as packages

def validate_files(files):
    """Paths are relative. A trailing slash records an explicit (possibly empty) directory."""
    if not isinstance(files, dict) or len(files) > 512:
        raise ValueError('Expected up to 512 project entries')
    for name, value in files.items():
        parts = name.removesuffix('/').split('/')
        if (len(parts) > 64 or len(name.encode()) > 4096 or re.search(r'[\\\x00-\x1f]', name)
                or re.match(r'^[A-Za-z]:', name)
                or any(part in ('', '.', '..') or len(part.encode()) > 255 for part in parts)):
            raise ValueError('Invalid relative project path')
        if any('/'.join(parts[:i]) in files for i in range(1, len(parts) + int(name.endswith('/')))):
            raise ValueError('File and folder names conflict')
        if name.endswith('/'):
            if value != '':
                raise ValueError('Invalid directory')
        elif not isinstance(value, str):
            if not isinstance(value, dict) or set(value) != {'base64'} or not isinstance(value['base64'], str):
                raise ValueError('Invalid file contents')
            base64.b64decode(value['base64'], validate=True)


def decode_file(data):
    if b'\x00' not in data:
        try:
            return data.decode('utf-8')
        except UnicodeDecodeError:
            pass
    return {'base64': base64.b64encode(data).decode('ascii')}


def unpack(encoded):
    if not isinstance(encoded, str) or len(encoded) > 5600000:
        raise ValueError('ZIP exceeds 4 MiB')
    try:
        with zipfile.ZipFile(BytesIO(base64.b64decode(encoded, validate=True))) as archive:
            names = archive.namelist()
            if (len(names) > 512 or len(set(names)) != len(names) or
                    any(name.startswith('/') or '\\' in name or '..' in name.split('/') for name in names)):
                raise ValueError('Unsafe or duplicate ZIP path')
            # Strip only a common wrapper of an SDK archive. Never discard sibling files.
            prefix = names[0].split('/')[0] + '/' if names else ''
            if not all(name.startswith(prefix) for name in names) or prefix + 'manifest.json' not in names:
                prefix = ''
            files = {}
            remaining = 2 * 1024 * 1024
            for item in archive.infolist():
                name = item.filename[len(prefix):]
                if not name and item.is_dir():
                    continue
                if item.file_size > remaining:
                    raise ValueError('ZIP project exceeds 2 MiB')
                if item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                    raise ValueError('Unsupported ZIP compression')
                remaining -= item.file_size
                files[name] = decode_file(archive.read(item))
            validate_files(files)
            return files
    except (zipfile.BadZipFile, RuntimeError, zlib.error, EOFError) as error:
        raise ValueError('Invalid ZIP archive') from error


def entry(key, manifest):
    return {**manifest, 'id': 'studio:' + key, 'store': True, 'terminal': False,
            'url': '/api/studio/run/' + key, 'icon': '/store-apps/_studio/icons/' + manifest['icon'] + '.svg'}


def execute(directory, data):
    action = data.get('action')
    if action == 'unpack':
        return unpack(data.get('archive'))
    if action in ('apps', 'list') and not (directory / 'projects.sqlite').is_file():
        return []
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(directory / 'projects.sqlite')) as db, db:
        db.execute('''CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY, revision INTEGER, files TEXT, manifest TEXT, bundle TEXT)''')
        db.execute('CREATE TABLE IF NOT EXISTS folders (id TEXT PRIMARY KEY, name TEXT UNIQUE)')
        if action == 'apps':
            return [entry(key, json.loads(raw)) for key, raw in db.execute(
                'SELECT id, manifest FROM projects WHERE manifest IS NOT NULL')]
        if action == 'list':
            return [dict(id=key, revision=revision, installed=bool(installed), folder=folder)
                    for key, revision, installed, folder in db.execute(
                        '''SELECT id,revision,manifest IS NOT NULL,COALESCE(name,id)
                           FROM projects LEFT JOIN folders USING(id) ORDER BY 4''')]
        key = data.get('id')
        if not isinstance(key, str) or not packages.APP_ID.fullmatch(key):
            raise ValueError('Invalid project ID')
        if action == 'run':
            row = db.execute('SELECT manifest,bundle FROM projects WHERE id=?', (key,)).fetchone()
            if not row or not row[0]:
                raise ValueError('Application is not installed')
            return {'permissions': json.loads(row[0]).get('permissions', []), 'bundle': json.loads(row[1])}
        if action == 'open':
            row = db.execute('SELECT files,revision,manifest IS NOT NULL FROM projects WHERE id=?', (key,)).fetchone()
            if not row:
                raise ValueError('Unknown project')
            return dict(id=key, files=json.loads(row[0]), revision=row[1], installed=bool(row[2]))
        db.execute('BEGIN IMMEDIATE')
        row = db.execute('SELECT revision,manifest IS NOT NULL FROM projects WHERE id=?', (key,)).fetchone()
        revision, installed = row or (0, False)
        if data.get('revision') != revision:
            raise ValueError('Project changed in another window. Reopen it before saving.')
        if action == 'delete' and row:
            db.execute('DELETE FROM folders WHERE id=?', (key,))
            db.execute('DELETE FROM projects WHERE id=?', (key,))
            return {'deleted': key}
        if action == 'rename' and row:
            name = data.get('folder')
            if (not isinstance(name, str) or not re.fullmatch(r'[^/\\\x00-\x1f]{1,80}', name)
                    or name.strip() != name or name in ('.', '..')):
                raise ValueError('Invalid project folder name')
            if db.execute('''SELECT 1 FROM projects LEFT JOIN folders USING(id)
                             WHERE id<>? AND (id=? OR name=?)''', (key, name, name)).fetchone():
                raise ValueError('Project folder already exists')
            db.execute('INSERT INTO folders VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name', (key, name))
            db.execute('UPDATE projects SET revision=revision+1 WHERE id=?', (key, ))
            return dict(revision=revision + 1, folder=name)
        if action == 'uninstall' and installed:
            db.execute('UPDATE projects SET manifest=NULL,bundle=NULL,revision=revision+1 WHERE id=?', (key,))
            return dict(revision=revision + 1, installed=False)
        if action not in ('save', 'install'):
            raise ValueError('Invalid project action')
        files = data.get('files')
        if not row and db.execute('SELECT 1 FROM folders WHERE name=?', (key,)).fetchone():
            raise ValueError('Project folder already exists')
        validate_files(files)
        source = json.dumps(files, ensure_ascii=False)
        if len(source.encode()) > 2 * 1024 * 1024:
            raise ValueError('Project exceeds 2 MiB')
        if not row and db.execute('SELECT count(*) FROM projects').fetchone()[0] >= 100:
            raise ValueError('Project limit reached')
        db.execute('''INSERT INTO projects(id,files,revision) VALUES(?,?,?)
                   ON CONFLICT(id) DO UPDATE SET files=excluded.files,revision=excluded.revision''',
                   (key, source, revision + 1))
        result = dict(revision=revision + 1, installed=bool(installed))
        if action == 'install':
            if not isinstance(files.get('manifest.json'), str):
                raise ValueError('Missing manifest.json')
            raw = json.loads(files['manifest.json'].lstrip('\ufeff'))
            manifest = packages.metadata(raw)
            # The workspace key scopes local installs. The manifest ID travels with exported packages.
            if raw.get('runtime') != 2 or 'webUrl' in raw or 'mediaHandler' in raw:
                raise ValueError('Expected an SDK runtime 2 application')
            for field in ('author', 'categories', 'icon'):
                if field not in manifest:
                    raise ValueError('Missing manifest field: ' + field)
            if not packages.ICON_NAME.fullmatch(manifest['icon']):
                raise ValueError('Expected a React95 icon name')
            bundle = data.get('bundle')
            if not isinstance(bundle, dict) or any(not isinstance(bundle.get(k), str) for k in ('js', 'css')):
                raise ValueError('Invalid build')
            output = {'js': bundle['js'], 'css': bundle['css']}
            if bundle.get('module') is True:
                output['module'] = True
            compiled = json.dumps(output, ensure_ascii=False)
            if len(compiled.encode()) > 2 * 1024 * 1024:
                raise ValueError('Build exceeds 2 MiB')
            db.execute('UPDATE projects SET manifest=?,bundle=? WHERE id=?',
                       (json.dumps(manifest), compiled, key))
            result.update(installed=True, app=entry(key, manifest))
        return result


class WorkingTree:
    """Private checkout created and accessed only by the logged-in user worker."""

    def __init__(self, directory, folder, files):
        if not isinstance(folder, str) or not folder or folder in ('.', '..') or '/' in folder:
            raise ValueError('Invalid project folder')
        self.temp = tempfile.TemporaryDirectory(dir=directory, prefix='studio-', ignore_cleanup_errors=True)
        self.path = Path(self.temp.name) / folder
        self.path.mkdir(mode=0o700)
        self.base = {}
        self.sync(files)

    def close(self):
        self.temp.cleanup()

    def scan(self):
        result = {}
        size = 0

        def visit(root, prefix):
            nonlocal size
            if root.is_symlink() or not root.is_dir():
                raise ValueError('Invalid working directory')
            for path in root.iterdir():
                name = prefix + path.name
                if path.is_symlink():
                    if name in self.base or any(key.startswith(name + '/') for key in self.base):
                        raise ValueError('Cannot sync symbolic link: ' + name)
                    continue
                if (path.is_dir() and path.name in ('.git', 'node_modules') and
                                         not any(key.startswith(name + '/') for key in self.base)):
                    continue
                if name.count('/') >= 64 or len(result) >= 512:
                    raise ValueError('Too many terminal files')
                if path.is_dir():
                    if name + '/' in self.base or not any(path.iterdir()):
                        result[name + '/'] = ''
                    visit(path, name + '/')
                elif path.is_file():
                    with path.open('rb') as stream:
                        data = stream.read(2097153 - size)
                    size += len(data)
                    if size > 2097152:
                        raise ValueError('Project exceeds 2 MiB')
                    result[name] = decode_file(data)
        visit(self.path, '')
        return result

    def sync(self, editor):
        validate_files(editor)
        disk = self.scan()
        merged = dict(editor)
        for key in self.base.keys() | disk.keys():
            if disk.get(key) == self.base.get(key):
                continue
            if editor.get(key) not in (self.base.get(key), disk.get(key)):
                raise ValueError('Terminal / editor conflict: ' + key)
            if key in disk:
                merged[key] = disk[key]
            else:
                merged.pop(key, None)
        validate_files(merged)
        if len(json.dumps(merged, ensure_ascii=False).encode()) > 2097152:
            raise ValueError('Project exceeds 2 MiB')
        changed = [key for key in disk.keys() | merged.keys() if disk.get(key) != merged.get(key)]
        for key in changed:
            path = self.path / key
            if path.resolve() != path or path.is_symlink():
                raise ValueError('Cannot sync symbolic link: ' + key)
        for key in sorted(changed, reverse=True):
            if key in disk and key not in merged:
                path = self.path / key
                if key.endswith('/'):
                    if not any(path.iterdir()):
                        path.rmdir()
                else:
                    path.unlink()
        # Drop implicit directories after moving or removing their last file.
        parents = {part for key in disk.keys() - merged.keys() for part in Path(key).parents if part != Path('.')}
        for part in sorted(parents, key=lambda p: len(p.parts), reverse=True):
            path = self.path / part
            if str(part) + '/' not in merged and path.is_dir() and not any(path.iterdir()):
                path.rmdir()
        for key in sorted(changed):
            if key not in merged:
                continue
            path = self.path / key
            if key.endswith('/'):
                path.mkdir(parents=True, exist_ok=True)
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                data = merged[key]
                with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
                    out.write(data.encode() if isinstance(data, str) else base64.b64decode(data['base64']))
                tmp = Path(out.name)
                if path.is_file():
                    tmp.chmod(path.stat().st_mode & 0o777)
                tmp.replace(path)
        self.base = merged
        return merged
