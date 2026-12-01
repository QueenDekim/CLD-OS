"""Report focus from the authenticated user's AT-SPI session without blocking X11 input."""

import os
from pathlib import Path
import subprocess
import sys


class EditableFocus:
    def __init__(self):
        self.process = subprocess.Popen([sys.executable, '-E', '-s', str(Path(__file__).resolve())],
                                        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                        stderr=subprocess.DEVNULL)
        os.set_blocking(self.process.stdout.fileno(), False)
        self.pending = b''
        self.pid = None

    def matches(self, pid):
        if self.process.poll() is not None:
            return False
        if chunk := self.process.stdout.read1(8192):
            records = (self.pending + chunk).split(b'\n')
            self.pending = records.pop()
            if records:
                self.pid = int(records[-1])
        return pid is not None and pid == self.pid

    def close(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self.process.stdout.close()


def observe():
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi, GLib
    Atspi.set_timeout(250, 500)
    Atspi.init()
    focused = None

    def check(event, _data):
        nonlocal focused
        source = event.source
        if not source or (not event.detail1 and source != focused):
            return
        focused = source if event.detail1 else None
        pid = 0
        if focused:
            try:
                states = focused.get_state_set()
                if states.contains(Atspi.StateType.EDITABLE):
                    pid = focused.get_process_id()
            except GLib.Error:
                pass
        print(pid, flush=True)

    listener = Atspi.EventListener.new(check, None)
    if listener.register('object:state-changed:focused'):
        Atspi.event_main()


if __name__ == '__main__':
    observe()
