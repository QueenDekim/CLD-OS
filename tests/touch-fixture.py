import gi

gi.require_version('Gtk', '3.0')
from gi.repository import Gdk, Gtk


window = Gtk.Window()
window.set_default_size(440, 310)
window.add_events(Gdk.EventMask.TOUCH_MASK | Gdk.EventMask.BUTTON_PRESS_MASK)
contacts = {}
positions = {}
state = {'begin': 0, 'update': 0, 'end': 0, 'peak': 0, 'device': 0, 'mouse': 0}
closed = (0, 0)


def report():
    counters = ' '.join(f'{key}={value}' for key, value in state.items())
    points = ' '.join(f'p{index}={x},{y}' for index, (x, y) in sorted(positions.items()))
    window.set_title(f'CLD Touch Probe: {counters} active={len(contacts)} closed={closed[0]},{closed[1]} {points}')


def touch(_widget, event):
    global closed
    kind = event.type
    sequence = event.get_event_sequence()
    _, x, y = event.get_coords()
    position = (round(x), round(y))
    if kind == Gdk.EventType.TOUCH_BEGIN:
        state['begin'] += 1
        state['device'] += int(event.get_source_device().get_source() == Gdk.InputSource.TOUCHSCREEN)
        contacts[sequence] = state['begin']
        positions[contacts[sequence]] = position
        state['peak'] = max(state['peak'], len(contacts))
    elif kind == Gdk.EventType.TOUCH_UPDATE and sequence in contacts:
        state['update'] += 1
        positions[contacts[sequence]] = position
    elif kind in (Gdk.EventType.TOUCH_END, Gdk.EventType.TOUCH_CANCEL) and sequence in contacts:
        state['end'] += 1
        closed = position
        positions.pop(contacts.pop(sequence))
    report()
    return True


def mouse(_widget, _event):
    state['mouse'] += 1
    report()
    return True


window.connect('touch-event', touch)
window.connect('button-press-event', mouse)
window.connect('destroy', Gtk.main_quit)
report()
window.show_all()
Gtk.main()
