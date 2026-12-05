"""Run installed Windows screen savers on a private Xvfb display."""

import base64
from contextlib import suppress
from io import BytesIO
import os
from pathlib import Path
import re
import secrets
import select
import shutil
import socket
import struct
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic

from PIL import Image
from Xlib import X, display, error


FILES = Path('/usr/local/share/cld-os/screensavers')
NAMES = {'scrnsave': 'Blank', 'ss3dfo': '3D Flying Objects', 'ssbezier': '3D Beziers', 'ssflwbox': '3D FlowerBox',
         'ssmarque': 'Marquee', 'ssmaze': '3D Maze', 'ssmyst': 'Mystify', 'sspipes': '3D Pipes',
         'ssstars': 'Starfield', 'sstext3d': '3D Text'}
SIZE = (960, 720)


class ScreenSavers:
    def __init__(self, runtime, home):
        self.authority = runtime / 'screensaver.xauthority'
        self.prefix = Path(home) / '.local/share/cld-os/screensaver-wine32'
        self.server = self.process = self.display = self.token = None
        self.bootstrap = self.environment = self.path = None
        self.ready = False
        self.deadline = self.startup_deadline = 0
        self.depth = 24

    def catalog(self):
        files = {} if not FILES.is_dir() else {
            path.name: path for path in FILES.iterdir()
            if path.is_file() and not path.is_symlink() and re.fullmatch(r'[\w -]{1,60}\.scr', path.name, re.I)
        }
        return files

    def list(self):
        return {'available': all(shutil.which(command) for command in ('wine', 'wineboot', 'wineserver', 'Xvfb')),
                'entries': [{'id': key, 'name': NAMES.get(path.stem.casefold(), path.stem)}
                            for key, path in sorted(self.catalog().items())]}

    def start(self, name):
        path = self.catalog().get(name)
        if not path or not self.list()['available']:
            raise ValueError('Заставка или Wine недоступны')
        self.close()
        # 3D Maze's legacy OpenGL renderer requires a 16-bit pixel format with Xvfb.
        self.depth = 16 if path.stem.casefold() == 'ssmaze' else 24
        fields = [socket.gethostname().encode(), b'', b'MIT-MAGIC-COOKIE-1', os.urandom(16)]

        def write_authority():
            self.authority.write_bytes(b'\x01\x00' + b''.join(struct.pack('!H', len(value)) + value for value in fields))

        write_authority()
        reader, writer = os.pipe()
        try:
            try:
                width, height = SIZE
                self.server = subprocess.Popen(['Xvfb', '-displayfd', str(writer), '-auth', str(self.authority),
                    '-nolisten', 'tcp', '-noreset', '-screen', '0', f'{width}x{height}x{self.depth}'],
                    pass_fds=(writer,), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            finally:
                os.close(writer)
            if not select.select([reader], [], [], 5)[0]:
                raise ValueError('Не удалось запустить дисплей заставки')
            fields[1] = str(int(os.read(reader, 32))).encode()
            write_authority()
            address = ':' + fields[1].decode()
            previous = os.environ.get('XAUTHORITY')
            os.environ['XAUTHORITY'] = str(self.authority)
            try:
                self.display = display.Display(address)
            finally:
                if previous is None:
                    os.environ.pop('XAUTHORITY')
                else:
                    os.environ['XAUTHORITY'] = previous
            self.prefix.parent.mkdir(parents=True, exist_ok=True)
            environment = {**os.environ, 'DISPLAY': address, 'XAUTHORITY': str(self.authority), 'WINEPREFIX': str(self.prefix),
                           'WINEARCH': 'win32', 'WINEDLLOVERRIDES': 'winemenubuilder.exe,mscoree,mshtml=d',
                           'WINEDEBUG': '-all', 'LIBGL_ALWAYS_SOFTWARE': '1'}
            for key in ('WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'PULSE_SERVER'):
                environment.pop(key, None)
            self.path, self.environment = path, environment
            if self.prefix.is_dir():
                self.spawn('wine', str(path), '/s')
            else:
                self.bootstrap = TemporaryDirectory(prefix='.screensaver-wine-', dir=self.prefix.parent)
                environment['WINEPREFIX'] = self.bootstrap.name
                self.spawn('wineboot', '--init')
            self.token = secrets.token_urlsafe(24)
            now = monotonic()
            self.deadline = now + 15
            self.startup_deadline = now + 120
            return self.token
        except (OSError, ValueError, error.DisplayError):
            self.close()
            raise ValueError('Не удалось запустить заставку') from None
        finally:
            os.close(reader)

    def spawn(self, *command):
        self.process = subprocess.Popen(command, cwd=FILES, env=self.environment,
                                        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def stop_wine(self):
        if self.environment is not None:
            with suppress(OSError, subprocess.TimeoutExpired):
                subprocess.run(['wineserver', '-k'], env=self.environment, timeout=2,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def reap(self):
        if not self.token:
            return
        now = monotonic()
        if now > self.deadline or (not self.ready and now > self.startup_deadline):
            self.close()
            return
        status = self.process.poll()
        if status is None:
            return
        if not self.bootstrap or status:
            self.close()
            return
        try:
            self.stop_wine()
            Path(self.bootstrap.name).rename(self.prefix)
            self.bootstrap.cleanup()
            self.bootstrap = None
            self.environment['WINEPREFIX'] = str(self.prefix)
            self.spawn('wine', str(self.path), '/s')
        except OSError:
            self.close()

    def frame(self, identifier):
        self.reap()
        if not self.token or self.token != identifier:
            raise ValueError('Заставка завершилась')
        self.deadline = monotonic() + 15
        root = self.display.screen().root
        width, height = SIZE
        if not self.ready:
            if self.bootstrap:
                return None
            for window in root.query_tree().children:
                with suppress(error.BadWindow, error.BadDrawable):
                    if window.get_attributes().map_state == X.IsViewable:
                        bounds = window.get_geometry()
                        if (bounds.width, bounds.height) == SIZE:
                            self.ready = True
                            break
            if not self.ready:
                return None
        pixels = root.get_image(0, 0, width, height, X.ZPixmap, 0xffffff)
        image = Image.frombytes('RGB', SIZE, pixels.data, 'raw', 'BGR;16' if self.depth == 16 else 'BGRX')
        result = BytesIO()
        image.save(result, format='JPEG', quality=82)
        return base64.b64encode(result.getvalue()).decode('ascii')

    def stop(self, identifier):
        if self.token == identifier:
            self.close()

    def close(self):
        self.token = None
        self.ready = False
        self.stop_wine()
        if self.display is not None:
            with suppress(OSError, error.DisplayError):
                self.display.close()
            self.display = None
        for process in (self.process, self.server):
            if process is not None and process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
        self.process = self.server = None
        if self.bootstrap is not None:
            self.bootstrap.cleanup()
            self.bootstrap = None
        self.environment = self.path = None
        self.authority.unlink(missing_ok=True)
