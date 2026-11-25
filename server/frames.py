"""Read and encode X11 window frames outside the session's input queue."""

from concurrent.futures import ThreadPoolExecutor
import io
import struct

from PIL import Image, ImageChops
from Xlib import X, display, error

from gpu import SOFTWARE, VideoEncoder
from xsurfaces import pixels


class Frames:
    def __init__(self):
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='cld-frames')
        self.connection = None
        self.jobs = {}
        self.waiting = {}
        self.running = None
        self.frames = {}
        self.tracked = set()
        self.encoders = {}
        self.encoder_failures = {}

    def next_capture(self):
        if not self.waiting or (self.running is not None and not self.running.done()):
            return
        xid = max(self.waiting, key=lambda identifier: self.waiting[identifier][1])
        request, _ = self.waiting.pop(xid)
        self.running = self.executor.submit(self.capture, xid, *request)
        self.jobs[xid] = (request, self.running)

    def poll(self, xid, known, patches, video, foreground=False):
        if job := self.jobs.get(xid):
            request, future = job
            if not future.done():
                return known, None, True
            del self.jobs[xid]
            if request == (known, patches, video):
                version, contents = future.result()
                self.next_capture()
                return version, contents, False
        request = (known, patches, video)
        self.tracked.add(xid)
        self.waiting[xid] = (request, foreground)
        self.next_capture()
        return known, None, True

    def capture(self, xid, known, patches, video):
        if not self.connection:
            self.connection = display.Display()
        window = self.connection.create_resource_object('window', xid)
        cached = self.frames.get(xid)
        try:
            if window.get_attributes().map_state != X.IsViewable:
                return known, None
            geometry = window.get_geometry()
            if geometry.width * geometry.height > 12000000:
                raise ValueError('Слишком большое окно приложения')
            raw = pixels(window, geometry)
        except (error.BadMatch, error.BadDrawable, error.BadWindow, AttributeError):
            return known, None
        size = geometry.width, geometry.height
        if video is None:
            self.stop_encoder(xid)
            self.encoder_failures.pop(xid, None)
        use_video = video is not None and self.encoder_failures.get(xid) != (video, size)
        if video is SOFTWARE and size[0] * size[1] < 100000:
            use_video = False
        if not cached or size != cached[0] or raw != cached[1]:
            previous = cached
            version = cached[2] + 1 if cached else 1
            cached = [size, raw, version, None, None, None]
            self.frames[xid] = cached
            if (not use_video or video is SOFTWARE) and patches and previous and previous[0] == size and known == previous[2]:
                image = self.image(size, raw)
                box = ImageChops.difference(image, self.image(size, previous[1])).getbbox()
                if box:
                    area = (box[2] - box[0]) * (box[3] - box[1])
                    if area < size[0] * size[1] * .6:
                        region = image.crop(box)
                        compressed = self.encode(region, 'PNG' if area <= 65536 else 'JPEG')
                        cached[4] = struct.pack('!4sHH', b'CLD1', *box[:2]) + compressed
        if known == cached[2]:
            return known, None
        if (not use_video or video is SOFTWARE) and patches and known == cached[2] - 1 and cached[4] is not None:
            return cached[2], cached[4]
        if use_video:
            try:
                encoder = self.encoders.get(xid)
                if not encoder or encoder.size != size or encoder.config != video:
                    self.stop_encoder(xid)
                    encoder = self.encoders[xid] = VideoEncoder(video, size)
                if cached[5] is None or cached[5][0] != video:
                    cached[5] = (video, struct.pack('!4sHH', b'CLV1', *size) + encoder.encode(raw))
                return cached[2], cached[5][1]
            except (OSError, ValueError, IndexError):
                self.stop_encoder(xid)
                self.encoder_failures[xid] = (video, size)
        if cached[3] is None:
            cached[3] = self.encode(self.image(size, raw), 'JPEG')
        return cached[2], cached[3]

    @staticmethod
    def image(size, raw):
        return Image.frombytes('RGB', size, raw, 'raw', 'BGRX')

    @staticmethod
    def encode(image, encoding):
        output = io.BytesIO()
        if encoding == 'PNG':
            image.save(output, 'PNG', compress_level=1)
        else:
            image.save(output, 'JPEG', quality=72 if image.width * image.height > 480000 else 78)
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
