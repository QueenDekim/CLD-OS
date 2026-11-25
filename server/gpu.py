"""H.264 encoding for native window streams."""

from dataclasses import dataclass
import os
from pathlib import Path
import select
import subprocess
import tempfile
import time

from pacing import FPS_LIMIT


@dataclass(frozen=True)
class EncoderConfig:
    inputs: tuple
    outputs: tuple


NVENC = EncoderConfig((), ('-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p', '-c:v', 'h264_nvenc',
                          '-preset', 'p1', '-tune', 'ull', '-rc', 'constqp', '-qp', '24', '-zerolatency', '1', '-delay', '0'))
SOFTWARE = EncoderConfig((), ('-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p', '-c:v', 'libx264',
                             '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '24', '-threads', '2',
                             '-x264-params', 'repeat-headers=1'))


def candidates():
    if any(Path('/dev').glob('nvidia[0-9]*')):
        yield NVENC
    for device in sorted(Path('/dev/dri').glob('renderD*')):
        if os.access(device, os.R_OK | os.W_OK):
            yield EncoderConfig(('-vaapi_device', str(device)), ('-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2,format=nv12,hwupload',
                                                                 '-c:v', 'h264_vaapi', '-qp', '24', '-async_depth', '1'))


class VideoEncoder:
    def __init__(self, config, size):
        self.size = size
        self.config = config
        self.buffer = b''
        self.records, sender = os.pipe()
        try:
            self.process = subprocess.Popen([
                'ffmpeg', '-nostdin', '-loglevel', 'error', *config.inputs, '-probesize', '32', '-analyzeduration', '0',
                '-f', 'rawvideo', '-pixel_format', 'bgr0', '-video_size', f'{size[0]}x{size[1]}', '-framerate', str(FPS_LIMIT),
                '-i', 'pipe:0', '-map', '0:v:0', *config.outputs, '-g', '1', '-bf', '0', '-flush_packets', '1',
                '-f', 'tee', f'[f=framecrc:flush_packets=1]pipe:{sender}|[f=h264:flush_packets=1]pipe:1',
            ], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0, pass_fds=(sender,))
        except OSError:
            os.close(self.records)
            raise
        finally:
            os.close(sender)
        os.set_blocking(self.process.stdin.fileno(), False)

    @staticmethod
    def read(descriptor, length, deadline):
        if not select.select([descriptor], [], [], max(0, deadline - time.monotonic()))[0]:
            raise TimeoutError('H.264 encoder did not produce a frame')
        block = os.read(descriptor, length)
        if not block:
            raise OSError('H.264 encoder exited')
        return block

    def encode(self, raw, timeout=.75):
        deadline = time.monotonic() + timeout
        data = memoryview(raw)
        target = self.process.stdin.fileno()
        while data:
            if not select.select([], [target], [], max(0, deadline - time.monotonic()))[1]:
                raise TimeoutError('H.264 encoder did not accept the frame')
            data = data[os.write(target, data):]
        while True:
            while b'\n' not in self.buffer:
                self.buffer += self.read(self.records, 4096, deadline)
            record, self.buffer = self.buffer.split(b'\n', 1)
            if record and not record.startswith(b'#'):
                break
        length = int(record.split(b',')[4])
        if not 0 < length <= 4 * 1024 * 1024:
            raise ValueError('H.264 frame exceeds size limit')
        packet = bytearray()
        while len(packet) < length:
            packet.extend(self.read(self.process.stdout.fileno(), length - len(packet), deadline))
        return bytes(packet)

    def close(self):
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait()
        self.process.stdin.close()
        self.process.stdout.close()
        os.close(self.records)


class StreamSettings:
    def __init__(self, home):
        self.path = Path(home) / '.local/share/cld-os/stream-gpu'
        self.hardware = None
        self.checked = False
        self.enabled = False

    def detect(self):
        if self.checked:
            return self.hardware
        self.checked = True
        for config in candidates():
            try:
                encoder = VideoEncoder(config, (320, 240))
                try:
                    encoder.encode(bytes(320 * 240 * 4), timeout=3)
                finally:
                    encoder.close()
            except (OSError, ValueError, IndexError):
                continue
            self.hardware = config
            break
        return self.hardware

    def get(self):
        available = self.detect() is not None
        self.enabled = available
        if available:
            try:
                with self.path.open(encoding='ascii', errors='replace') as source:
                    self.enabled = source.read(8).strip() != 'off'
            except FileNotFoundError:
                pass
        state = {'available': available, 'enabled': self.enabled}
        if not available:
            cards = (path for path in Path('/sys/class/drm').glob('card*') if path.name[4:].isdigit())
            drivers = {(card / 'device/driver').resolve().name for card in cards if (card / 'device/driver').is_symlink()}
            if drivers == {'mgag200'}:
                state['reason'] = 'Matrox G200 выводит изображение. Кодирование стрима выполняет процессор.'
        return state

    def set(self, enabled):
        if type(enabled) is not bool or (enabled and self.detect() is None):
            raise ValueError('Аппаратное ускорение GPU недоступно')
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        descriptor, pending = tempfile.mkstemp(prefix='.gpu-', dir=self.path.parent)
        try:
            with os.fdopen(descriptor, 'w', encoding='ascii') as output:
                output.write('on\n' if enabled else 'off\n')
            os.replace(pending, self.path)
        finally:
            Path(pending).unlink(missing_ok=True)
        return self.get()

    def encoder(self):
        if not self.checked:
            self.get()
        return self.hardware if self.enabled else SOFTWARE
