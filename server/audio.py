"""A private PulseAudio sink for each web desktop session."""

from contextlib import suppress
import json
import os
from pathlib import Path
import pwd
import secrets
import socket
import struct
import subprocess
import threading
import time

from opus import Opus


def process_identity(pid):
    with suppress(OSError, ValueError, IndexError):
        fields = Path(f'/proc/{pid}/stat').read_text(errors='replace').rsplit(')', 1)[1].split()
        return int(fields[1]), int(fields[19])
    return None


def ancestry(pid):
    chain = set()
    for _ in range(20):
        identity = process_identity(pid)
        if not identity or pid <= 1:
            break
        parent, started = identity
        chain.add((pid, started))
        pid = parent
    return chain


class Audio:
    def __init__(self, directory):
        self.directory = directory
        self.socket = directory / 'sound.sock'
        self.service = None
        self.recorder = None
        self.listener = None
        self.capture_thread = None
        self.stopped = threading.Event()
        self.window_changed = threading.Condition()
        self.active_windows = set()
        self.closed_windows = set()
        self.controller = None
        self.monitor_audio = False
        self.shutdown = False
        self.reset = threading.Event()
        self.environment = {'PULSE_SERVER': f'unix:{self.socket}', 'PULSE_SINK': 'cld_audio',
                            'PULSE_COOKIE': str(directory / 'sound.cookie')}

    def start(self):
        if self.service is not None and self.service.poll() is None:
            return
        self.socket.unlink(missing_ok=True)
        cookie = self.directory / 'sound.cookie'
        cookie.write_bytes(os.urandom(256))
        cookie.chmod(0o600)
        runtime = self.directory / 'pulse'
        runtime.mkdir(mode=0o700, exist_ok=True)
        self.service = subprocess.Popen([
            'pulseaudio', '-n', '--daemonize=no', '--use-pid-file=no', '--exit-idle-time=-1',
            '--disable-shm=yes', '--log-target=stderr',
            '--load=module-null-sink sink_name=cld_audio rate=48000 channels=2 format=s16le',
            f'--load=module-native-protocol-unix socket={self.socket} auth-cookie={cookie}',
        ], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            env={**os.environ, **self.environment, 'PULSE_RUNTIME_PATH': str(runtime)})
        for _ in range(75):
            if self.socket.is_socket():
                return
            if self.service.poll() is not None:
                break
            time.sleep(0.02)
        self.close()
        raise RuntimeError('Не удалось запустить виртуальное аудиоустройство')

    def capture(self, opus=False):
        self.start()
        self.stop_capture()
        name = 'cld-audio-' + secrets.token_hex(20)
        listener = socket.socket(socket.AF_UNIX)
        listener.bind('\0' + name)
        listener.listen(2)
        listener.settimeout(.25)
        self.listener = listener
        self.stopped.clear()
        self.reset.clear()
        self.capture_thread = threading.Thread(target=self.feed, args=(listener, opus), daemon=True)
        self.capture_thread.start()
        with self.window_changed:
            self.monitor_audio = True
            self.start_controller()
            self.window_changed.notify()
        return name

    def feed(self, listener, opus):
        gateway = pwd.getpwnam(os.getenv('CLD_GATEWAY_USER', 'cld-os')).pw_uid
        process = None
        encoder = None
        deadline = time.monotonic() + 4
        try:
            while not self.stopped.is_set() and time.monotonic() < deadline:
                try:
                    peer, _ = listener.accept()
                except TimeoutError:
                    continue
                with peer:
                    credentials = peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
                    if struct.unpack('3i', credentials)[1] != gateway:
                        continue
                    peer.settimeout(.5)
                    process = subprocess.Popen([
                        'parec', '--raw', '--format=s16le', '--rate=48000', '--channels=2',
                        '--latency-msec=20', '--device=cld_audio.monitor',
                    ], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, env={**os.environ, **self.environment})
                    self.recorder = process
                    encoder = Opus() if opus else None
                    while not self.stopped.is_set() and len(block := process.stdout.read(3840)) == 3840:
                        if self.reset.is_set():
                            self.reset.clear()
                            if encoder:
                                encoder.reset()
                            peer.sendall(b'\x00\x00')
                            continue
                        contents = encoder.encode(block) if encoder else block
                        peer.sendall(struct.pack('!H', len(contents)) + contents)
                    break
        except (OSError, RuntimeError):
            pass
        finally:
            listener.close()
            if encoder:
                encoder.close()

    def observe_windows(self, pids):
        active = {(pid, identity[1]) for pid in pids if (identity := process_identity(pid))}
        with self.window_changed:
            if active == self.active_windows:
                return
            self.closed_windows.update(self.active_windows - active)
            self.closed_windows.difference_update(active)
            self.active_windows = active
            if self.closed_windows:
                self.start_controller()
            self.window_changed.notify()

    def start_controller(self):
        if self.controller is None:
            self.controller = threading.Thread(target=self.control_mute, daemon=True)
            self.controller.start()

    def pulse(self, *arguments):
        return subprocess.run(['pactl', *arguments], env={**os.environ, **self.environment},
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              timeout=.5, check=True).stdout

    def control_mute(self):
        muted = {}
        remembered = {}
        previous = set()
        while True:
            with self.window_changed:
                if self.shutdown:
                    return
                closed = {entry for entry in self.closed_windows if (identity := process_identity(entry[0])) and identity[1] == entry[1]}
                just_closed = self.closed_windows - previous
                self.closed_windows.intersection_update(closed)
                active = self.active_windows.copy()
                if not closed and not muted and not just_closed and not (self.monitor_audio and active):
                    previous = set()
                    self.window_changed.wait()
                    continue
            try:
                sources = json.loads(self.pulse('--format=json', 'list', 'sink-inputs'))
                by_index = {source['index']: source for source in sources}
                for index in muted.keys() - by_index.keys():
                    del muted[index]
                for index in remembered.keys() - by_index.keys():
                    del remembered[index]
                changed = bool(just_closed and not sources)
                for index, source in by_index.items():
                    raw = str(source.get('properties', {}).get('application.process.id', ''))
                    pid = int(raw) if raw.isdecimal() else 0
                    process = process_identity(pid)
                    origin = (pid, process[1]) if process else None
                    identity = ancestry(pid) if process else set()
                    prior = remembered.get(index)
                    if origin and identity & active:
                        remembered[index] = (origin, identity & active)
                    owners = identity | (prior[1] if prior and origin == prior[0] else set())
                    if owners & (closed | just_closed) and not owners & active and not source['mute']:
                        self.pulse('set-sink-input-mute', str(index), '1')
                        muted[index] = origin
                        changed = True
                    elif origin and muted.get(index) == origin and owners & active:
                        self.pulse('set-sink-input-mute', str(index), '0')
                        del muted[index]
                if changed:
                    self.reset.set()
                previous = closed
            except (OSError, ValueError, KeyError, subprocess.SubprocessError):
                pass
            with self.window_changed:
                if self.shutdown:
                    return
                self.window_changed.wait(.25)

    @staticmethod
    def stop(process):
        if process is None:
            return
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        if process.stdout:
            process.stdout.close()

    def stop_capture(self):
        with self.window_changed:
            self.monitor_audio = False
            self.window_changed.notify()
        self.stopped.set()
        if self.listener:
            self.listener.close()
            self.listener = None
        recorder = self.recorder
        if recorder and recorder.poll() is None:
            recorder.terminate()
        if self.capture_thread:
            self.capture_thread.join(timeout=.75)
            self.capture_thread = None
        self.stop(self.recorder)
        self.recorder = None

    def close(self):
        with self.window_changed:
            self.shutdown = True
            self.window_changed.notify()
        self.stop_capture()
        self.stop(self.service)
        self.service = None
