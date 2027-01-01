"""Verify that idle and partially updated windows recover across rate changes."""

import io
from pathlib import Path
import sys

from PIL import Image, ImageChops, ImageDraw, ImageStat

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
from frames import Frames
from gpu import NVENC, SOFTWARE, rate_control
from stream_quality import AdaptiveBitrate, StreamQuality


image = Image.new('RGB', (800, 480), '#15202b')
draw = ImageDraw.Draw(image)
for y in range(0, 480, 17):
    draw.text((10, y), 'Graphics settings  |  Library  |  Network  ' * 3, fill='#92c4ee')
frames = Frames(lambda _: (image.size, image.tobytes('raw', 'BGRX')))


def capture(version, bitrate):
    return frames.capture(42, version, True, None, StreamQuality(fps=60, bitrate=bitrate, adaptive=True))


def distortion(packet):
    return sum(ImageStat.Stat(ImageChops.difference(Image.open(io.BytesIO(packet)), image)).mean)


try:
    version, initial = capture(None, 1000)
    draw.rectangle((0, 0, 9, 9), fill='red')
    version, patch = capture(version, 1000)
    assert patch.startswith(b'CLD1')
    rate = AdaptiveBitrate()
    rate.configure(StreamQuality(fps=60, bitrate=12000, adaptive=True), 0)
    rate.acknowledge(1, 1, .01)
    assert not rate.adjust(.5, 60, 2, 1)
    assert rate.bitrate < rate.ceiling
    frames.frames[42].changed_at -= 1
    version, still = capture(version, rate.bitrate)
    assert distortion(still) < distortion(initial)
    assert capture(version, rate.bitrate) == (version, None)
    for step in range(1, 17):
        rate.idle = True
        previous = rate.bitrate
        refresh = rate.adjust(.5 + step / 2, 60, 0, 0)
        assert refresh == (rate.bitrate > previous)
        version, packet = capture(None if refresh else version, rate.bitrate)
        if refresh:
            assert Image.open(io.BytesIO(packet)).size == image.size
            assert distortion(packet) < distortion(initial)
        else:
            assert packet is None
    assert rate.bitrate == rate.ceiling
    draw.point((2, 3), fill='blue')
    assert capture(version, rate.bitrate)[1].startswith(b'CLD1')

    # Disabling adaptation must remove both the frame budget and rate caps.
    fixed = StreamQuality(fps=60, bitrate=256)
    version, full = frames.capture(42, None, True, None, fixed)
    assert full == frames.capture(42, None, True, None, StreamQuality(bitrate=24000))[1]
    assert distortion(full) < distortion(initial)
    frames.frames[42].changed_at -= 1
    assert frames.capture(42, version, True, None, fixed) == (version, None)
    draw.rectangle((0, 0, 120, 110), fill='blue')
    assert frames.capture(42, version, True, None, fixed)[1][8:12] == b'\x89PNG'
    assert 'constqp' in rate_control(NVENC, None)
    assert not rate_control(SOFTWARE, None)
    assert '-maxrate' in rate_control(NVENC, 1000)
finally:
    frames.close()
