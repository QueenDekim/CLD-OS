"""Run with the system Python and PyGObject on Debian or Ubuntu."""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
from associations import associations
from explorer_info import package_for, properties, totals, share


class ExplorerTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = patch.dict(os.environ, HOME=tmp.name)
        env.start()
        self.addCleanup(env.stop)
        self.file = self.root / 'file.txt'
        self.file.write_text('test')

    def test_package_from_executable(self):
        app = Mock()
        app.get_filename.return_value = '/usr/share/applications/custom.desktop'
        app.get_commandline.return_value = 'env TERM=xterm byobu'
        def which(name):
            return '/usr/bin/' + name
        with patch('explorer_info.shutil.which', side_effect=which), patch('explorer_info.subprocess.run') as run:
            run.side_effect = [Mock(stdout=''), Mock(stdout='byobu: /usr/bin/byobu'),
                               Mock(stdout='Remv hollywood [1]\nRemv byobu [1]')]
            self.assertEqual(package_for(app), dict(source='apt', target='byobu', removals=['hollywood', 'byobu']))

    def test_personal_wrapper_does_not_remove_interpreter(self):
        app = Mock()
        shortcut = self.root / '.local/share/applications/a.desktop'
        shortcut.parent.mkdir(parents=True)
        shortcut.touch()
        app.get_filename.return_value = str(shortcut)
        app.get_commandline.return_value = '/usr/bin/python3 /tmp/example.py'
        with patch('explorer_info.subprocess.run', return_value=Mock(stdout='')) as run, \
                patch('explorer_info.shutil.which', side_effect=lambda name: None if name == 'pipx' else name):
            self.assertEqual(package_for(app), dict(source='launcher', target=str(shortcut)))
            run.assert_called_once()

    def test_sizes_do_not_follow_links(self):
        (self.root / 'folder').mkdir()
        (self.root / 'folder' / 'loop').symlink_to(self.root)
        result = totals(self.root)
        self.assertEqual((result['files'], result['folders']), (2, 1))
        self.assertFalse(result['partial'])
        self.assertEqual(properties(self.file)['size'], 4)

    def test_document_handler(self):
        associations('set', {'mime': 'text/plain', 'desktopId': 'store:notepad'})
        self.assertEqual(associations('resolve', {'path': str(self.file)}), 'store:notepad')
        with self.assertRaises(ValueError):
            associations('set', {'mime': 'text/plain', 'desktopId': 'store:../bad'})

    def test_share_does_not_replace_another_directory(self):
        with patch('explorer_info.shares', return_value={'Docs': '/other'}), patch('explorer_info.command') as run:
            for action in ('share', 'unshare'):
                with self.assertRaises(ValueError):
                    share(self.root, {'action': action, 'name': 'Docs'})
            run.assert_not_called()


if __name__ == '__main__':
    unittest.main()
