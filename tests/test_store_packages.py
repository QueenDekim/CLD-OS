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
