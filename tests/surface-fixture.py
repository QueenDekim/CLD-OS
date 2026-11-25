"""Exercise real X11 popup, iconify and XEmbed messages in the test account."""

from Xlib import X, Xutil, display, protocol


connection = display.Display()
screen = connection.screen()
root = screen.root
tray = connection.get_selection_owner(connection.intern_atom('_NET_SYSTEM_TRAY_S0'))


def make(parent, x, y, width, height, color, **extra):
    return parent.create_window(x, y, width, height, 0, screen.root_depth, X.InputOutput,
                                X.CopyFromParent, background_pixel=color,
                                event_mask=X.ButtonPressMask | X.KeyPressMask, **extra)


main = make(root, 45, 55, 1280, 880, 0x084865)
main.set_wm_name('CLD Surface Fixture')
main.map()
icon = make(root, 0, 0, 24, 24, 0x008040)
icon.set_wm_name('CLD XEmbed Fixture')
tray.send_event(protocol.event.ClientMessage(window=tray,
                client_type=connection.intern_atom('_NET_SYSTEM_TRAY_OPCODE'), data=(32, [0, 0, icon.id, 0, 0])))
connection.flush()
popup, source = None, None
while True:
    event = connection.next_event()
    if event.type == X.KeyPress and connection.keycode_to_keysym(event.detail, 0) == ord('m'):
        root.send_event(protocol.event.ClientMessage(window=main, client_type=connection.intern_atom('WM_CHANGE_STATE'),
                        data=(32, [Xutil.IconicState, 0, 0, 0, 0])), event_mask=X.SubstructureNotifyMask | X.SubstructureRedirectMask)
    if event.type == X.KeyPress and connection.keycode_to_keysym(event.detail, 0) == ord('k'):
        main.destroy()
        connection.flush()
        break
    if event.type == X.ButtonPress:
        if popup and event.window == popup:
            popup.destroy()
            popup = None
            main.set_wm_name('CLD Tray Picked' if source == icon else 'CLD Popup Picked')
        elif event.window == main and event.detail == 1:
            main.set_wm_name(f'CLD Click {event.event_x} {event.event_y}')
        elif event.window in (main, icon) and event.detail == 3:
            if popup:
                popup.destroy()
            source = event.window
            popup = make(root, event.root_x + 5, max(0, event.root_y - 65), 140, 60, 0xff9900, override_redirect=True)
            popup.map()
    connection.flush()
