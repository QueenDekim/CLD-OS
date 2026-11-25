"""A tray-like X11 client whose audio child keeps running after its window closes."""

import os
from pathlib import Path
import signal
import subprocess
import sys

from Xlib import X, Xatom, display


def stop(*_):
    raise SystemExit


signal.signal(signal.SIGTERM, stop)
name = sys.argv[1]
connection = display.Display()
screen = connection.screen()
window = screen.root.create_window(70, 50, 330, 130, 0, screen.root_depth, X.InputOutput,
                                   X.CopyFromParent, background_pixel=0x334455)
delete = connection.intern_atom('WM_DELETE_WINDOW')
window.set_wm_protocols([delete])
window.set_wm_name(f'CLD Audio {name}')
window.change_property(connection.intern_atom('_NET_WM_PID'), Xatom.CARDINAL, 32, [os.getpid()])
window.map()
connection.flush()
player = subprocess.Popen(['paplay', sys.argv[2]], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
try:
    while True:
        event = connection.next_event()
        if event.type == X.ClientMessage and event.data[1][0] == delete:
            window.destroy()
            connection.flush()
            Path.home().joinpath(f'{name}-alive').write_text(str(player.poll() is None))
finally:
    if player.poll() is None:
        player.terminate()
        player.wait()
