import sys
import time

from Xlib import X, Xatom, Xutil, display

connection = display.Display()
root = connection.screen().root
fixed = sys.argv[1] == 'fixed'
window = root.create_window(80, 75, 320, 190, 0, connection.screen().root_depth, X.InputOutput,
                            X.CopyFromParent, background_pixel=connection.screen().white_pixel)
window.set_wm_name({'fixed': 'CLD Fixed Geometry', 'resizable': 'CLD Resizable Geometry',
                    'animate': 'CLD Animated Geometry'}[sys.argv[1]])
window.set_wm_normal_hints(flags=Xutil.PMinSize | Xutil.PMaxSize, min_width=320 if fixed else 160,
                           min_height=190 if fixed else 120, max_width=320 if fixed else 990,
                           max_height=190 if fixed else 800)
window.change_property(connection.intern_atom('_NET_WM_STATE'), Xatom.ATOM, 32, [
    connection.intern_atom('_NET_WM_STATE_MAXIMIZED_HORZ'), connection.intern_atom('_NET_WM_STATE_MAXIMIZED_VERT'),
    connection.intern_atom('_NET_WM_STATE_FULLSCREEN'),
])
window.map()
connection.flush()
if sys.argv[1] == 'animate':
    color = window.create_gc()
    deadline = time.monotonic()
    for step in range(360):
        color.change(foreground=0x008877 if step % 2 else 0xAA6600)
        window.fill_rectangle(color, 0, 0, 160, 110)
        connection.flush()
        deadline += 1 / 33
        time.sleep(max(0, deadline - time.monotonic()))
while True:
    connection.next_event()
