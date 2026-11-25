from Xlib import X, XK, display

connection = display.Display()
screen = connection.screen()
window = screen.root.create_window(130, 160, 480, 300, 0, screen.root_depth, X.InputOutput, X.CopyFromParent,
    background_pixel=0x336699, event_mask=X.ButtonPressMask | X.ButtonReleaseMask | X.PointerMotionMask |
    X.FocusChangeMask | X.KeyPressMask)
window.set_wm_name('CLD Pointer Test: idle')
paint = window.create_gc()
window.map()
connection.flush()
held = False
presses = releases = 0
motions = 0
release_key = connection.keysym_to_keycode(XK.XK_F8)
escape_key = connection.keysym_to_keycode(XK.XK_Escape)

while True:
    event = connection.next_event()
    if event.type == X.ButtonPress:
        presses += 1
        if not held:
            result = window.grab_pointer(False, X.ButtonPressMask | X.ButtonReleaseMask | X.PointerMotionMask,
                                         X.GrabModeAsync, X.GrabModeAsync, window, X.NONE, X.CurrentTime)
            held = result == X.GrabSuccess
            window.set_wm_name(f'CLD Pointer Test: {"grabbed" if held else "failed"}')
    elif event.type == X.ButtonRelease:
        releases += 1
    elif held and event.type == X.MotionNotify:
        motions += 1
        paint.change(foreground=0x336600 | (motions % 256))
        window.fill_rectangle(paint, 0, 0, 480, 300)
        window.set_wm_name(f'CLD Pointer Test: motion {event.event_x},{event.event_y} buttons {presses},{releases}')
    elif held and event.type == X.KeyPress and event.detail == escape_key:
        window.set_wm_name('CLD Pointer Test: Escape received')
    elif held and (event.type == X.FocusOut or (event.type == X.KeyPress and event.detail == release_key)):
        connection.ungrab_pointer(X.CurrentTime)
        held = False
        window.set_wm_name(f'CLD Pointer Test: released buttons {presses},{releases}')
    connection.flush()
