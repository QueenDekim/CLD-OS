from Xlib import X, display


connection = display.Display()
screen = connection.screen()
root = screen.root
window = root.create_window(120, 110, 440, 310, 0, screen.root_depth, X.InputOutput,
                            X.CopyFromParent, background_pixel=0x226688,
                            event_mask=X.ButtonPressMask | X.ButtonReleaseMask | X.PointerMotionMask)
counts = {'left': 0, 'released': 0, 'drag': 0, 'right': 0, 'vertical': 0, 'horizontal': 0, 'menu': 0}
popup = None
last_release = (0, 0)


def update():
    state = ' '.join(f'{name}={value}' for name, value in counts.items())
    window.set_wm_name(f'CLD Touch Probe: {state} release={last_release[0]},{last_release[1]}')
    connection.flush()


window.map()
update()
while True:
    event = connection.next_event()
    if popup and getattr(event, 'window', None) == popup:
        if event.type == X.ButtonRelease and event.detail == 1:
            counts['menu'] += 1
            popup.destroy()
            popup = None
    elif event.type == X.MotionNotify:
        if not event.state & X.Button1Mask:
            continue
        counts['drag'] += 1
    elif event.type == X.ButtonPress:
        action = {1: 'left', 3: 'right', 4: 'vertical', 5: 'vertical', 6: 'horizontal', 7: 'horizontal'}.get(event.detail)
        if action:
            counts[action] += 1
    elif event.type == X.ButtonRelease:
        if event.detail == 1:
            counts['released'] += 1
            last_release = (event.event_x, event.event_y)
        elif event.detail == 3 and not popup:
            popup = root.create_window(event.root_x, event.root_y, 120, 60, 0, screen.root_depth,
                                       X.InputOutput, X.CopyFromParent, background_pixel=0x558822,
                                       override_redirect=True, event_mask=X.ButtonPressMask | X.ButtonReleaseMask)
            popup.map()
    update()
