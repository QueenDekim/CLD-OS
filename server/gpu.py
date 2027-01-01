"""H.264 encoding for native window streams."""

from dataclasses import dataclass
import os
from pathlib import Path
import select
import subprocess
import tempfile
import time

from stream_quality import StreamQuality


@dataclass(frozen=True)
class EncoderConfig:
    inputs: tuple
    outputs: tuple


NVENC = EncoderConfig((), ('-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p', '-c:v', 'h264_nvenc',
                          '-preset', 'p1', '-tune', 'ull', '-zerolatency', '1', '-delay', '0'))
SOFTWARE = EncoderConfig((), ('-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p', '-c:v', 'libx264',
                             '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '24', '-threads', '2',
                             '-x264-params', 'repeat-headers=1'))


def candidates():
    # Device names alone miss WSL2 (/dev/dxg) and vendor-specific drivers.
    # Only advertise an encoder after it produces a frame in our stream pipeline.
    try:
        listing = subprocess.check_output(
            ['ffmpeg', '-hide_banner', '-encoders'], stderr=subprocess.DEVNULL,
            timeout=3, text=True, errors='replace')
    except (OSError, subprocess.SubprocessError):
        return
    codecs = {parts[1] for line in listing.splitlines() if len(parts := line.split()) >= 2
              and parts[0].startswith('V') and parts[1].startswith('h264_')}
    devices = [str(d) for d in sorted(Path('/dev/dri').glob('renderD*'))
               if os.access(d, os.R_OK | os.W_OK)]
    if not devices:
        devices = [str(d) for d in sorted(Path('/dev/dri').glob('card[0-9]*'))
                   if os.access(d, os.R_OK | os.W_OK)]
    if 'h264_nvenc' in codecs:
        yield NVENC
    pad = 'pad=ceil(iw/2)*2:ceil(ih/2)*2,format=nv12'
    if 'h264_vaapi' in codecs:
        for device in devices or [None]:
            inputs = ('-vaapi_device', device) if device else ('-init_hw_device', 'vaapi')
            yield EncoderConfig(inputs, ('-vf', pad + ',hwupload', '-c:v', 'h264_vaapi', '-async_depth', '1'))
    if 'h264_qsv' in codecs:
        for device in [*devices, None]:
            inputs = ('-qsv_device', device) if device else ()
            yield EncoderConfig(inputs, ('-vf', pad, '-c:v', 'h264_qsv', '-async_depth', '1', '-look_ahead', '0'))
    if 'h264_amf' in codecs:
        yield EncoderConfig((), ('-vf', pad, '-c:v', 'h264_amf', '-usage', 'ultralowlatency'))
    # Also try vendor builds (e.g. V4L2 M2M and Rockchip MPP) with system-memory input.
    for codec in sorted(codecs - {'h264_vaapi', 'h264_qsv', 'h264_nvenc', 'h264_amf'}):
        yield EncoderConfig((), ('-vf', pad, '-c:v', codec))


def rate_control(config, bitrate):
    codec = config.outputs[config.outputs.index('-c:v') + 1]
    if bitrate is None:
        return {
            'h264_nvenc': ('-rc', 'constqp', '-qp', '24'),
            'h264_vaapi': ('-qp', '24'),
            'h264_qsv': ('-global_quality', '24'),
            'h264_amf': ('-rc', 'cqp', '-qp_i', '24', '-qp_p', '24'),
        }.get(codec, ())
    mode = ('-rc', 'vbr') if codec == 'h264_nvenc' else ()
    return (*mode, '-b:v', f'{bitrate}k', '-maxrate', f'{bitrate}k', '-bufsize', f'{max(64, bitrate // 4)}k')


class VideoEncoder:
    def __init__(self, config, size, fps=StreamQuality.fps, bitrate=None, *, probe=False):
        self.size = size
        self.config = config
        self.rate = fps, bitrate
        self.buffer = b''
        self.records, sender = os.pipe()
        try:
            self.process = subprocess.Popen([
                'ffmpeg', '-nostdin', '-loglevel', 'error', *config.inputs, '-probesize', '32', '-analyzeduration', '0',
                '-f', 'rawvideo', '-pixel_format', 'bgr0', '-video_size', f'{size[0]}x{size[1]}', '-framerate', str(fps),
                '-i', 'pipe:0', '-map', '0:v:0', *config.outputs, *rate_control(config, bitrate),
                '-g', '1', '-bf', '0', '-flush_packets', '1',
                '-f', 'tee', f'[f=framecrc:flush_packets=1]pipe:{sender}|[f=h264:flush_packets=1]pipe:1',
            ], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE if probe else subprocess.DEVNULL,
                bufsize=0, pass_fds=(sender,))
        except OSError:
            os.close(self.records)
            raise
        finally:
            os.close(sender)
        os.set_blocking(self.process.stdin.fileno(), False)

    def read(self, descriptor, length, deadline):
        # Some FFmpeg versions report a failed hardware init but keep waiting
        # for more stdin. Stop the probe as soon as the error is available.
        readers = [descriptor]
        if self.process.stderr is not None:
            readers.append(self.process.stderr)
        ready = select.select(readers, [], [], max(0, deadline - time.monotonic()))[0]
        if self.process.stderr in ready:
            raise OSError('H.264 encoder initialization failed')
        if not ready:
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
        if self.process.stderr is not None:
            self.process.stderr.close()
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
                encoder = VideoEncoder(config, (320, 240), probe=True)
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
        return {'available': available, 'enabled': self.enabled}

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
