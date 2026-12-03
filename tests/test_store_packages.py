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
    def test_external_shortcut_metadata(self):
        manifest = {'id': 'shortcut', 'name': 'Shortcut', 'description': '', 'version': '1.0.0', 'runtime': 2,
                    'webUrl': 'https://example.org/game/', 'icon': 'icons/favicon.png'}
        self.assertEqual(packages.metadata(manifest)['webUrl'], manifest['webUrl'])
        self.assertEqual(packages.metadata(manifest)['icon'], manifest['icon'])
        for invalid in ({'permissions': ['documents']}, {'webUrl': 'https://user@example.org/'},
                        {'webUrl': 'javascript:alert(0)'}, {'icon': 'data:image/svg+xml,<svg/>'}, {'icon': '../favicon.png'}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                packages.metadata(manifest | invalid)

    def test_extract_requires_the_declared_icon_asset(self):
        manifest = {'id': 'example', 'name': 'Example', 'description': '', 'version': '1.0.0', 'runtime': 2,
                    'icon': 'Winmine1'}
        app = {**manifest, 'sha256': '0' * 64}
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / 'package.zip'
            with ZipFile(archive, 'w') as bundle:
                bundle.writestr('index.html', '<title>Example</title>')
                bundle.writestr('manifest.json', json.dumps(manifest))
            with self.assertRaises(FileNotFoundError):
                packages.extract(archive, root / 'missing', app)
            with ZipFile(archive, 'a') as bundle:
                bundle.writestr('react95-icons/Winmine1.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>')
            package = root / 'example' / '1.0.0'
            packages.extract(archive, package, app)
            self.assertTrue((package / 'react95-icons/Winmine1.svg').is_file())

    def test_media_handler_requires_document_permission(self):
        manifest = {'id': 'player', 'name': 'Player', 'description': '', 'version': '1.0.0', 'runtime': 2}
        for invalid in ({'mediaHandler': True}, {'mediaHandler': 1, 'permissions': ['documents']}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                packages.metadata(manifest | invalid)
        allowed = manifest | {'permissions': ['documents'], 'mediaHandler': True}
        self.assertIs(packages.metadata(allowed)['mediaHandler'], True)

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
                        self.assertNotIn('permissions', packages.read_manifest(app['id'], app['version']))
                        with self.assertRaises(FileNotFoundError):
                            packages.read_manifest(app['id'], '2.0.0')
                else:
                    with self.assertRaises(ValueError):
                        packages.extract(archive, root / ('invalid-' + version + str(len(path))), app)
                    self.assertFalse((root / 'outside').exists())


if __name__ == '__main__':
    unittest.main()
