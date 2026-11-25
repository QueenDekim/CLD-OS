"""Read and encode X11 window frames outside the session's input queue."""

from concurrent.futures import ThreadPoolExecutor
import io
import struct
import time

from PIL import Image, ImageChops
from Xlib import X, display, error

from gpu import VideoEncoder
from xsurfaces import pixels


class Frames:
    def __init__(self):
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='cld-frames')
        self.connection = None
        self.jobs = {}
        self.frames = {}
        self.tracked = set()
        self.encoders = {}
        self.encoder_failures = {}

    def poll(self, xid, known, patches, video):
        if job := self.jobs.get(xid):
            request, future = job
            if not future.done():
                return known, None, True
            del self.jobs[xid]
            if request == (known, patches, video):
                sampled, version, contents = future.result()
                if time.monotonic() - sampled <= .30 or contents and contents.startswith(b'CLV1'):
                    return version, contents, False
        request = (known, patches, video)
        self.tracked.add(xid)
        self.jobs[xid] = (request, self.executor.submit(self.capture, xid, *request))
        return known, None, True

    def capture(self, xid, known, patches, video):
        sampled = time.monotonic()
        if not self.connection:
            self.connection = display.Display()
        window = self.connection.create_resource_object('window', xid)
        cached = self.frames.get(xid)
        try:
            if window.get_attributes().map_state != X.IsViewable:
                return sampled, known, None
            geometry = window.get_geometry()
            if geometry.width * geometry.height > 12000000:
                raise ValueError('Слишком большое окно приложения')
            raw = pixels(window, geometry)
        except (error.BadMatch, error.BadDrawable, error.BadWindow, AttributeError):
            return sampled, known, None
        size = geometry.width, geometry.height
        if video is None:
            self.stop_encoder(xid)
            self.encoder_failures.pop(xid, None)
        use_video = video is not None and self.encoder_failures.get(xid) != size
        if not cached or size != cached[0] or raw != cached[1]:
            previous = cached
            version = cached[2] + 1 if cached else 1
            cached = [size, raw, version, None, None, None]
            self.frames[xid] = cached
            if not use_video and patches and previous and previous[0] == size and known == previous[2]:
                image = self.image(size, raw)
                box = ImageChops.difference(image, self.image(size, previous[1])).getbbox()
                if box:
                    area = (box[2] - box[0]) * (box[3] - box[1])
                    if area < size[0] * size[1] * .6:
                        region = image.crop(box)
                        compressed = self.encode(region, 'PNG' if area <= 65536 else 'JPEG')
                        cached[4] = struct.pack('!4sHH', b'CLD1', *box[:2]) + compressed
        if known == cached[2]:
            return sampled, known, None
        if use_video:
            try:
                encoder = self.encoders.get(xid)
                if not encoder or encoder.size != size:
                    self.stop_encoder(xid)
                    encoder = self.encoders[xid] = VideoEncoder(video, size)
                if cached[5] is None:
                    cached[5] = struct.pack('!4sHH', b'CLV1', *size) + encoder.encode(raw)
                return sampled, cached[2], cached[5]
            except (OSError, ValueError, IndexError):
                self.stop_encoder(xid)
                self.encoder_failures[xid] = size
        if patches and known == cached[2] - 1 and cached[4] is not None:
            return sampled, cached[2], cached[4]
        if cached[3] is None:
            cached[3] = self.encode(self.image(size, raw), 'JPEG')
        return sampled, cached[2], cached[3]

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
