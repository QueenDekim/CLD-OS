import select
import sys
import time

from Xlib import X, display

connection = display.Display()
root = connection.screen().root
backgrounds = []
for index in range(int(sys.argv[1]) if len(sys.argv) > 1 else 0):
    background = root.create_window(10 + index * 14, 35 + index * 14, 1400, 900, 0, connection.screen().root_depth,
                                    X.InputOutput, X.CopyFromParent, background_pixel=0x224466)
    background.set_wm_name(f'CLD background {index}')
    background.map()
    backgrounds.append((background, background.create_gc()))
window = root.create_window(20, 30, 460, 260, 0, connection.screen().root_depth, X.InputOutput,
                            X.CopyFromParent, background_pixel=0x224466, event_mask=X.KeyPressMask)
window.set_wm_name('CLD Latency')
window.map()
connection.flush()
gc = window.create_gc()
count = 0
animation = 0
deadline = time.monotonic()
while True:
    while connection.pending_events():
        if connection.next_event().type == X.KeyPress:
            count += 1
            gc.change(foreground=0xDD5533 if count % 2 else 0x33AA55)
            window.fill_rectangle(gc, 0, 0, 460, 260)
            connection.flush()
    now = time.monotonic()
    if backgrounds and now >= deadline:
        animation += 1
        for background, paint in backgrounds:
            paint.change(foreground=0x5A8244 if animation % 2 else 0x536A7B)
            background.fill_rectangle(paint, 0, 0, 1400, 900)
        connection.flush()
        deadline = now + .035
    select.select([connection.fileno()], [], [], max(0, deadline - time.monotonic()) if backgrounds else None)
