import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
import store_packages as packages


class StorePackagesTest(unittest.TestCase):
    def test_author_is_optional_and_profile_links_are_validated(self):
        manifest = {'id': 'calculator', 'name': 'Calculator', 'description': '', 'version': '1.0.7'}
        self.assertNotIn('author', packages.metadata(manifest))
        author = {'name': 'QueenDekim', 'url': 'https://github.com/QueenDekim'}
        self.assertEqual(packages.metadata({**manifest, 'author': author})['author'], author)
        for url in ('https://github.com/', 'javascript:alert(0)', 'https://user@github.com/profile',
                    'https://github.com/profile?a=1', 'https://github.com/profile#section'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                packages.metadata({**manifest, 'author': {**author, 'url': url}})

    def test_package_author_must_match_catalog(self):
        manifest = {'id': 'calculator', 'name': 'Calculator', 'description': '', 'version': '1.0.7', 'runtime': 2,
                    'author': {'name': 'QueenDekim', 'url': 'https://github.com/QueenDekim'}}
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / 'package.zip'
            with ZipFile(archive, 'w') as bundle:
                bundle.writestr('index.html', '<title>Calculator</title>')
                bundle.writestr('manifest.json', json.dumps(manifest))
            app = packages.release({**manifest, 'author': {**manifest['author'], 'url': 'https://github.com/another'},
                                    'sha256': hashlib.sha256(archive.read_bytes()).hexdigest(),
                                    'bytes': archive.stat().st_size})
            with self.assertRaises(ValueError):
                packages.extract(archive, root / 'calculator', app)

    def test_extraction_verifies_identity_and_refuses_paths_outside_package(self):
        manifest = {'id': 'calculator', 'name': 'Calculator', 'description': '', 'version': '1.0.6', 'runtime': 2}
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / 'package.zip'
            output = root / manifest['id'] / manifest['version']
            for path, version in [('index.html', '1.0.6'), ('../outside', '1.0.6'), ('index.html', '2.0.0')]:
                with ZipFile(archive, 'w') as bundle:
                    bundle.writestr(path, '<title>Calculator</title>')
                    bundle.writestr('manifest.json', json.dumps({**manifest, 'version': version}))
                app = packages.release({**manifest, 'sha256': hashlib.sha256(archive.read_bytes()).hexdigest(),
                                        'bytes': archive.stat().st_size})
                if not output.exists() and path == 'index.html':
                    packages.extract(archive, output, app)
                    with patch.object(packages, 'PACKAGES', root):
                        self.assertTrue(packages.installed(app))
                        self.assertFalse(packages.installed({**app, 'sha256': '0' * 64}))
                else:
                    with self.assertRaises(ValueError):
                        packages.extract(archive, root / ('invalid-' + version + str(len(path))), app)
                    self.assertFalse((root / 'outside').exists())


if __name__ == '__main__':
    unittest.main()
