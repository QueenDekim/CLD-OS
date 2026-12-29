"""Exercise Studio persistence without touching installed apps."""

import base64
from io import BytesIO
import json
import zipfile
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
import studio


class Projects(unittest.TestCase):
    def test_freeform_draft(self):
        files = {'папка без файлов/': '', 'src/Документ.xyz': 'текст', '.env.example': '',
                 'LICENSE': 'Example', 'icons/data': {'base64': 'AP8='}}
        with TemporaryDirectory() as root:
            path = Path(root)
            for revision, draft in enumerate([{}, files]):
                studio.execute(path, dict(action='save', id='draft', files=draft, revision=revision))
                self.assertEqual(studio.execute(path, dict(action='open', id='draft'))['files'], draft)
        for invalid in [{'../x': ''}, {'/x': ''}, {'file': '', 'file/nested': ''}, {'x': '', 'x/': ''}]:
            with self.assertRaises(ValueError):
                studio.validate_files(invalid)

    def test_working_tree(self):
        with TemporaryDirectory() as root:
            initial = {'app.tsx': 'draft', 'src/x': 'one', 'asset': {'base64': 'AP8='}}
            tree = studio.WorkingTree(Path(root), 'My Project', initial)
            self.assertEqual((tree.path / 'asset').read_bytes(), bytes([0, 255]))
            (tree.path / 'src/x').write_text('shell')
            (tree.path / 'result').write_text('output')
            result = tree.sync({**initial, 'app.tsx': 'editor'})
            self.assertEqual(result['src/x'], 'shell')
            self.assertEqual(result['result'], 'output')
            self.assertEqual((tree.path / 'app.tsx').read_text(), 'editor')
            (tree.path / 'app.tsx').write_text('conflict')
            with self.assertRaisesRegex(ValueError, 'conflict'):
                tree.sync({**result, 'app.tsx': 'other'})
            self.assertEqual((tree.path / 'app.tsx').read_text(), 'conflict')
            tree.close()
            self.assertFalse(tree.path.exists())

    def test_zip(self):
        def unpack(path):
            output = BytesIO()
            with zipfile.ZipFile(output, 'w') as archive:
                archive.writestr('folder/manifest.json', '{}')
                archive.writestr(path, 'example')
            return studio.unpack(base64.b64encode(output.getvalue()).decode())

        self.assertEqual(unpack('folder/src/example.ts')['src/example.ts'], 'example')
        with self.assertRaises(ValueError):
            unpack('folder/../example.ts')

    def test_install_edit_and_remove(self):
        manifest = dict(id='different-id', name='Sample', runtime=2, version='1.0.0', description='',
                        author=dict(name='Example', url='https://example.org/profile'),
                        categories=['Development'], icon='HtmlPage', permissions=['documents'])
        files = {'manifest.json': json.dumps(manifest), 'app.tsx': 'original'}
        bundle = {'js': 'original', 'css': ''}
        with TemporaryDirectory() as root:
            def execute(action, **args):
                return studio.execute(Path(root) / 'alice', dict(id='sample', action=action, **args))

            result = execute('install', files=files, revision=0, bundle=bundle)
            self.assertEqual(result['app']['id'], 'studio:sample')
            self.assertEqual(execute('apps'), [result['app']])
            self.assertEqual(studio.execute(Path(root) / 'bob', dict(action='apps')), [])
            files['app.tsx'] = 'edited'
            execute('save', files=files, revision=1)
            with self.assertRaises(ValueError):
                execute('save', files=files, revision=1)
            with self.assertRaises(ValueError):
                execute('install', files={**files, 'manifest.json': '{}'}, revision=2, bundle=bundle)
            self.assertEqual(execute('run'), dict(bundle=bundle, permissions=['documents']))
            execute('rename', revision=2, folder='My Project')
            self.assertEqual(execute('list')[0]['folder'], 'My Project')
            self.assertEqual(execute('apps'), [result['app']])
            with self.assertRaises(ValueError):
                execute('rename', revision=3, folder='../invalid')
            execute('uninstall', revision=3)
            self.assertEqual(execute('open')['files'], files)
            self.assertEqual(execute('apps'), [])
            with self.assertRaises(ValueError):
                execute('delete', revision=3)
            execute('delete', revision=4)
            self.assertEqual(execute('list'), [])
            with self.assertRaises(ValueError):
                execute('open')
            with self.assertRaises(ValueError):
                execute('run')


if __name__ == '__main__':
    unittest.main()
