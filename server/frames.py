"""Read and encode window frames outside the session's input queue."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
import io
import struct
import time

from PIL import Image, ImageChops
from Xlib import X, display, error

from gpu import SOFTWARE, VideoEncoder
from stream_quality import StreamQuality
from xsurfaces import pixels


def color_table(components):
    return [((value >> (8 - bits)) * 255 + ((1 << bits) - 1) // 2) // ((1 << bits) - 1)
            for bits in components for value in range(256)]


PALETTES = {8: color_table((3, 3, 2)), 16: color_table((5, 6, 5))}


@dataclass
class FrameSample:
    size: tuple
    raw: bytes
    version: int
    depth: int
    jpeg: tuple | None = None
    patch: tuple | None = None
    video: tuple | None = None
    changed_at: float = field(default_factory=time.monotonic)
    refined: bool = False


class Frames:
    def __init__(self, source=None):
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='cld-frames')
        self.connection = None
        self.jobs = {}
        self.waiting = {}
        self.running = None
        self.frames = {}
        self.tracked = set()
        self.encoders = {}
        self.encoder_failures = {}
        self.source = source or self.capture_x11

    def next_capture(self):
        if not self.waiting or (self.running is not None and not self.running.done()):
            return
        xid = max(self.waiting, key=lambda identifier: self.waiting[identifier][1])
        request, _ = self.waiting.pop(xid)
        self.running = self.executor.submit(self.capture, xid, *request)
        self.jobs[xid] = (request, self.running)

    def poll(self, xid, known, patches, video, foreground=False, quality=StreamQuality()):
        requested = (known, patches, video, quality)
        if job := self.jobs.get(xid):
            request, future = job
            if not future.done():
                return known, None, True
            del self.jobs[xid]
            if request == requested:
                version, contents = future.result()
                self.next_capture()
                return version, contents, False
        self.tracked.add(xid)
        self.waiting[xid] = (requested, foreground)
        self.next_capture()
        return known, None, True

    def capture_x11(self, xid):
        if not self.connection:
            self.connection = display.Display()
        window = self.connection.create_resource_object('window', xid)
        try:
            if window.get_attributes().map_state != X.IsViewable:
                return None
            geometry = window.get_geometry()
            if geometry.width * geometry.height > 12000000:
                raise ValueError('Слишком большое окно приложения')
            return (geometry.width, geometry.height), pixels(window, geometry)
        except (error.XError, AttributeError):
            return None

    def capture(self, xid, known, patches, video, quality):
        sample = self.source(xid)
        if sample is None:
            return known, None
        size, raw = sample
        cached = self.frames.get(xid)
        if quality.depth != 24:
            raw = self.image(size, raw).point(PALETTES[quality.depth]).tobytes('raw', 'BGRX')
        rate = quality.fps, quality.bitrate if quality.adaptive else None
        encoder_key = video, size, rate
        budget = quality.frame_bytes
        if video is None:
            self.stop_encoder(xid)
            self.encoder_failures.pop(xid, None)
        use_video = video is not None and self.encoder_failures.get(xid) != encoder_key
        if video is SOFTWARE and size[0] * size[1] < 100000:
            use_video = False
        if not cached or size != cached.size or raw != cached.raw or quality.depth != cached.depth:
            previous = cached
            version = cached.version + 1 if cached else 1
            cached = FrameSample(size, raw, version, quality.depth)
            self.frames[xid] = cached
            if ((not use_video or video is SOFTWARE) and patches and previous and previous.size == size
                    and previous.depth == quality.depth and known == previous.version):
                image = self.image(size, raw)
                box = ImageChops.difference(image, self.image(size, previous.raw)).getbbox()
                if box:
                    area = (box[2] - box[0]) * (box[3] - box[1])
                    if area < size[0] * size[1] * .6:
                        region = image.crop(box)
                        compressed = self.encode(region, budget, prefer_png=area <= 65536)
                        cached.patch = budget, struct.pack('!4sHH', b'CLD1', *box[:2]) + compressed
        # A paused scene can retain a heavily quantized video frame or a
        # mosaic of patches. Also refine keyframes requested during idle.
        if (quality.adaptive and (known is None or (known == cached.version and not cached.refined))
                and time.monotonic() - cached.changed_at >= .6):
            still = self.encode(self.image(size, raw), min(384 * 1024, quality.bitrate * 32), still=True)
            cached.refined = True
            return cached.version, still
        if known == cached.version:
            return known, None
        if ((not use_video or video is SOFTWARE) and patches and known == cached.version - 1
                and cached.patch and cached.patch[0] == budget):
            return cached.version, cached.patch[1]
        if use_video:
            try:
                encoder = self.encoders.get(xid)
                if not encoder or (encoder.config, encoder.size, encoder.rate) != encoder_key:
                    self.stop_encoder(xid)
                    encoder = self.encoders[xid] = VideoEncoder(video, size, *rate)
                if cached.video is None or cached.video[0] != encoder_key:
                    cached.video = encoder_key, struct.pack('!4sHH', b'CLV1', *size) + encoder.encode(raw)
                return cached.version, cached.video[1]
            except (OSError, ValueError, IndexError):
                self.stop_encoder(xid)
                self.encoder_failures[xid] = encoder_key
        if cached.jpeg is None or cached.jpeg[0] != budget:
            cached.jpeg = budget, self.encode(self.image(size, raw), budget)
        return cached.version, cached.jpeg[1]

    @staticmethod
    def image(size, raw):
        return Image.frombytes('RGB', size, raw, 'raw', 'BGRX')

    @staticmethod
    def encode(image, budget, prefer_png=False, still=False):
        if prefer_png:
            output = io.BytesIO()
            image.save(output, 'PNG', compress_level=1)
            if budget is None or output.tell() <= budget:
                return output.getvalue()
        quality = 72 if image.width * image.height > 480000 else 78
        if still:
            quality = 92
        for attempt in range(3):
            output = io.BytesIO()
            image.save(output, 'JPEG', quality=quality, subsampling=0 if still else 2)
            if budget is None or output.tell() <= budget or quality == 8 or attempt == 2:
                break
            quality = max(8, min(quality - 1, int(quality * budget / output.tell())))
        return output.getvalue()

    def retain(self, windows):
        for xid in self.tracked - windows.keys():
            self.waiting.pop(xid, None)
            if job := self.jobs.pop(xid, None):
                job[1].cancel()
            self.executor.submit(self.forget, xid)
        self.tracked.intersection_update(windows)

    def stop_encoder(self, xid):
        if encoder := self.encoders.pop(xid, None):
            encoder.close()

    def forget(self, xid):
        self.stop_encoder(xid)
        self.encoder_failures.pop(xid, None)
        self.frames.pop(xid, None)

    def close(self):
        self.executor.shutdown(wait=True, cancel_futures=True)
        for xid in list(self.encoders):
            self.stop_encoder(xid)
        if self.connection:
            self.connection.close()
