"""Per-stream encoding settings and feedback from the browser's frame acknowledgements."""

from dataclasses import dataclass

from pacing import FPS_LIMIT


MIN_BITRATE = 256
MAX_BITRATE = 24000


@dataclass(frozen=True)
class StreamQuality:
    fps: int = FPS_LIMIT
    depth: int = 24
    bitrate: int = 6000
    adaptive: bool = False

    @classmethod
    def read(cls, data):
        if not isinstance(data, dict):
            raise ValueError('Invalid stream quality')
        fps = data.get('fps', FPS_LIMIT)
        depth = data.get('depth', 24)
        bitrate = data.get('bitrate', 6000)
        adaptive = data.get('adaptive', False)
        if (type(fps) is not int or not 5 <= fps <= FPS_LIMIT or type(depth) is not int or depth not in (8, 16, 24)
                or type(bitrate) is not int or not MIN_BITRATE <= bitrate <= MAX_BITRATE or type(adaptive) is not bool):
            raise ValueError('Invalid stream quality')
        return cls(fps, depth, bitrate, adaptive)

    @property
    def frame_bytes(self):
        return self.bitrate * 125 // self.fps


class AdaptiveBitrate:
    def __init__(self):
        self.configure(StreamQuality(), 0)

    def configure(self, quality, now):
        self.quality = quality
        self.bitrate = quality.bitrate
        self.minimum_delay = None
        self.healthy_intervals = 0
        self.reset_sample(now)

    def reset_sample(self, now):
        self.started = now
        self.sent = self.acked = self.painted = 0

    def acknowledge(self, acked, painted, delay):
        self.acked += acked
        self.painted += painted
        if self.minimum_delay is None or delay < self.minimum_delay:
            self.minimum_delay = delay

    def adjust(self, now, fps, pending, age):
        elapsed = now - self.started
        if not self.quality.adaptive or elapsed < 1:
            return
        baseline = min(self.minimum_delay or 0, .5)
        congested = pending > 0 and age > baseline + max(.16, 3 / fps)
        dropped = self.acked >= 4 and self.painted < self.acked * .8
        behind = self.sent >= fps * elapsed * .75 and self.painted < fps * elapsed * .75 and pending >= 3
        if congested or dropped or behind:
            self.bitrate = max(MIN_BITRATE, int(self.bitrate * .7) // 64 * 64)
            self.healthy_intervals = 0
        elif self.painted >= fps * elapsed * .7 and self.painted >= self.acked * .9 and pending <= 2:
            self.healthy_intervals += 1
            if self.healthy_intervals >= 2:
                self.bitrate = min(self.quality.bitrate, self.bitrate + max(64, self.bitrate // 8))
                self.healthy_intervals = 0
        else:
            self.healthy_intervals = 0
        self.reset_sample(now)
