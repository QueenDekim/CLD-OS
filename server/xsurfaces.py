"""X11 override-redirect surfaces and XEmbed icons on a private display."""

import base64
from contextlib import suppress
import io

from PIL import Image
from Xlib import X, Xatom, error, protocol
from Xlib.ext import composite, xtest


def png_url(image):
    output = io.BytesIO()
    image.save(output, 'PNG')
    return 'data:image/png;base64,' + base64.b64encode(output.getvalue()).decode('ascii')


def pixels(window, geometry):
    pixmap = window.composite_name_window_pixmap()
    try:
        return pixmap.get_image(0, 0, geometry.width, geometry.height, X.ZPixmap, 0xffffffff).data
    finally:
        pixmap.free()


class AuxiliarySurfaces:
    def __init__(self, connection, root):
        self.connection, self.root = connection, root
        self.root.change_attributes(event_mask=X.SubstructureNotifyMask)
        screen = connection.screen()
        self.host = root.create_window(12, screen.height_in_pixels - 28, 640, 24, 0, screen.root_depth,
                                       X.InputOutput, X.CopyFromParent, background_pixel=0xc3c3c3,
                                       override_redirect=True, event_mask=X.StructureNotifyMask)
        name = self.atom('_NET_SYSTEM_TRAY_S0')
        self.opcode = self.atom('_NET_SYSTEM_TRAY_OPCODE')
        self.host.change_property(self.atom('_NET_SYSTEM_TRAY_ORIENTATION'), Xatom.CARDINAL, 32, [0])
        self.host.set_selection_owner(name, X.CurrentTime)
        root.send_event(protocol.event.ClientMessage(window=root, client_type=self.atom('MANAGER'),
                        data=(32, [X.CurrentTime, name, self.host.id, 0, 0])), event_mask=X.StructureNotifyMask)
        self.host.map()
        self.connection.flush()
        self.tray = {}
        self.mapped = {}
        self.popups = {}
        self.icons = {}
        self.pressed = set()
        self.popup_buttons = {}
        self.owner = None

    def atom(self, name):
        return self.connection.intern_atom(name)

    def drain(self):
        while self.connection.pending_events():
            event = self.connection.next_event()
            if event.type == X.ClientMessage and event.client_type == self.opcode and event.data[1][1] == 0:
                with suppress(error.XError):
                    self.dock(event.data[1][2])
            elif event.type == X.MapNotify and event.override and event.window.id != self.host.id:
                self.mapped[event.window.id] = (event.window, self.owner)
            elif event.type in (X.UnmapNotify, X.DestroyNotify):
                self.mapped.pop(event.window.id, None)
                self.popups.pop(event.window.id, None)
                for button, xid in list(self.popup_buttons.items()):
                    if xid == event.window.id:
                        xtest.fake_input(self.connection, X.ButtonRelease, button)
                        del self.popup_buttons[button]
                if event.type == X.DestroyNotify:
                    self.tray.pop(event.window.id, None)
                    self.icons.pop(event.window.id, None)

    def dock(self, xid):
        if xid in self.tray or len(self.tray) >= 24 or xid in (self.host.id, self.root.id):
            return
        window = self.connection.create_resource_object('window', xid)
        geometry = window.get_geometry()
        used = {entry[1] for entry in self.tray.values()}
        index = next(index for index in range(24) if index not in used)
        window.change_save_set(X.SetModeInsert)
        window.change_attributes(event_mask=X.StructureNotifyMask)
        window.reparent(self.host, index * 24, 0)
        window.configure(width=24, height=24, border_width=0)
        window.send_event(protocol.event.ClientMessage(window=window, client_type=self.atom('_XEMBED'),
                          data=(32, [X.CurrentTime, 0, 0, self.host.id, 0])))
        window.composite_redirect_window(composite.RedirectAutomatic)
        window.map()
        self.connection.flush()
        if geometry.width and geometry.height:
            self.tray[xid] = (window, index)

    def picture(self, window, geometry, cache):
        raw = pixels(window, geometry)
        size = (geometry.width, geometry.height)
        previous = cache.get(window.id)
        if previous and previous[0] == size and previous[1] == raw:
            return previous[2]
        image = (Image.frombytes('RGBA', size, raw, 'raw', 'BGRA') if geometry.depth == 32
                 else Image.frombytes('RGB', size, raw, 'raw', 'BGRX'))
        url = png_url(image)
        cache[window.id] = (size, raw, url)
        return url

    def popup_list(self, owner, excluded, anchor=None):
        result = []
        base = self.root.translate_coords(anchor, 0, 0) if anchor else None
        for xid, (window, mapped_for) in list(self.mapped.items())[-24:]:
            if mapped_for != owner or xid in excluded or xid in self.tray:
                continue
            try:
                attributes = window.get_attributes()
                geometry = window.get_geometry()
                if attributes.map_state != X.IsViewable or geometry.width < 2 or geometry.height < 2:
                    continue
                if geometry.width * geometry.height > 600000:
                    continue
                if xid not in self.popups:
                    window.composite_redirect_window(composite.RedirectAutomatic)
                position = self.root.translate_coords(window, 0, 0)
                result.append({'id': xid, 'x': position.x - (base.x if base else 0),
                               'y': position.y - (base.y if base else 0), 'width': geometry.width,
                               'height': geometry.height, 'icon': self.picture(window, geometry, self.popups)})
            except (error.XError, ValueError, AttributeError):
                continue
            if len(result) == 8:
                break
        return result

    def tray_list(self):
        self.drain()
        records = []
        for xid, (window, _) in self.tray.items():
            try:
                geometry = window.get_geometry()
                if geometry.width * geometry.height > 4096 or window.get_attributes().map_state != X.IsViewable:
                    continue
                label = window.get_wm_name() or next(iter(window.get_wm_class() or ()), 'Приложение')
                records.append({'id': xid, 'title': str(label)[:128], 'icon': self.picture(window, geometry, self.icons)})
            except (error.XError, ValueError, AttributeError):
                continue
        return records

    def popup(self, owner, xid):
        record = self.mapped.get(int(xid))
        if not record or record[1] != owner or int(xid) not in self.popups:
            raise ValueError('Всплывающее окно закрыто')
        return record[0]

    def tray_pointer(self, data):
        self.drain()
        self.owner = 'tray'
        button = int(data.get('button', 0))
        if 'popup' in data:
            try:
                window = self.popup('tray', data['popup'])
            except ValueError:
                if data.get('down') is False and button in self.pressed:
                    xtest.fake_input(self.connection, X.ButtonRelease, button)
                    self.pressed.discard(button)
                    self.connection.flush()
                    return
                raise
        else:
            window, _ = self.tray[int(data['id'])]
            self.host.configure(stack_mode=X.Above)
        geometry = window.get_geometry()
        position = self.root.translate_coords(window, 0, 0)
        x = position.x + min(geometry.width - 1, max(0, int(data.get('x', geometry.width // 2))))
        y = position.y + min(geometry.height - 1, max(0, int(data.get('y', geometry.height // 2))))
        xtest.fake_input(self.connection, X.MotionNotify, x=x, y=y)
        if button in (1, 2, 3, 4, 5, 6, 7):
            if 'down' in data:
                if data['down']:
                    self.pressed.add(button)
                    if 'popup' in data:
                        self.popup_buttons[button] = int(data['popup'])
                    xtest.fake_input(self.connection, X.ButtonPress, button)
                else:
                    self.pressed.discard(button)
                    self.popup_buttons.pop(button, None)
                    xtest.fake_input(self.connection, X.ButtonRelease, button)
            else:
                xtest.fake_input(self.connection, X.ButtonPress, button)
                xtest.fake_input(self.connection, X.ButtonRelease, button)
        self.connection.flush()
