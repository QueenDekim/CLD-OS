"""Headless X11 application windows. Never capture the root window."""

import os
from contextlib import suppress
from pathlib import Path
import select
import socket
import struct
import subprocess
import time

from PIL import Image
from Xlib import X, XK, Xatom, Xutil, display, error, protocol
from Xlib.ext import composite, xtest
from frames import Frames
from keyboard import Keyboard, PHYSICAL
from pointer_grabs import PointerGrabs
from stream_quality import StreamQuality
from xsurfaces import AuxiliarySurfaces, png_url


KEYS = {
    'Backspace': 'BackSpace', 'Enter': 'Return', 'ArrowUp': 'Up', 'ArrowDown': 'Down',
    'ArrowLeft': 'Left', 'ArrowRight': 'Right', 'Control': 'Control_L', 'Shift': 'Shift_L',
    'Alt': 'Alt_L', 'Meta': 'Super_L', 'PageUp': 'Page_Up', 'PageDown': 'Page_Down', ' ': 'space',
}
DEFAULT_DISPLAY = (1920, 1200)
TOUCH_PHASE = {'begin': 1, 'update': 2, 'end': 3, 'cancel': 3}
TOUCH_AXIS_MAX = 65535


def xorg_socket_options():
    # WSLg owns a read-only X11 socket directory. Use Linux abstract
    # sockets and avoid display numbers whose filesystem path leads to WSLg.
    directory = Path('/tmp/.X11-unix')
    if not directory.is_dir() or not os.statvfs(directory).f_flag & os.ST_RDONLY:
        return []
    start = int.from_bytes(os.urandom(2), 'big') % 1000
    for offset in range(1000):
        number = 100 + (start + offset) % 1000
        if not (directory / f'X{number}').exists() and not Path(f'/tmp/.X{number}-lock').exists():
            return [f':{number}', '-nolisten', 'unix']
    raise RuntimeError('Нет свободных номеров виртуального дисплея')


class Graphics:
    def __init__(self, runtime):
        self.runtime = runtime
        self.processes = []
        self.connection = None
        self.keyboard = None
        self.windows = {}
        self.first_seen = {}
        self.pressed = set()
        self.keycodes = {}
        self.focused = None
        self.frames = None
        self.decoration_ids = set()
        self.minimize = {}
        self.iconic = set()
        self.web_minimized = set()
        self.app_icons = {}
        self.app_pids = {}
        self.position_requests = {}
        self.web_positions = {}
        self.display_size = DEFAULT_DISPLAY
        self.touch_socket = None
        self.contacts = {}
        self.touch_id = 0
        self.pointer_grabs = None

    def prepare_viewport(self, width, height):
        if any(type(value) is not int or not 1 <= value <= 32767 for value in (width, height)):
            raise ValueError('Некорректные размеры рабочего стола')
        if not self.connection:
            self.display_size = (max(self.display_size[0], min(width, 4096)),
                                 max(self.display_size[1], min(height, 2400)))

    def start(self):
        if self.connection:
            return
        authority = self.runtime / 'Xauthority'
        cookie = os.urandom(16)
        fields = [socket.gethostname().encode(), b'', b'MIT-MAGIC-COOKIE-1', cookie]
        authority.write_bytes(b'\x01\x00' + b''.join(struct.pack('!H', len(value)) + value for value in fields))
        reader, writer = os.pipe()
        try:
            try:
                self.touch_socket, driver_socket = socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)
                self.touch_socket.settimeout(.03)
                with driver_socket:
                    process = subprocess.Popen(
                        ['/usr/lib/xorg/Xorg', *xorg_socket_options(), '-seat', 'cld', '-config', 'cld-headless.conf', '-displayfd',
                         str(writer), '-auth', str(authority), '-nolisten', 'tcp', '-noreset'],
                        env={**os.environ, 'CLD_TOUCH_FD': str(driver_socket.fileno())},
                        pass_fds=(writer, driver_socket.fileno()), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                    )
                    self.processes.append(process)
            finally:
                os.close(writer)
            if not select.select([reader], [], [], 8)[0]:
                raise RuntimeError('Виртуальный дисплей не запустился')
            reply = os.read(reader, 32).strip()
            if not reply.isdigit():
                raise RuntimeError('Xorg не запустился. Проверьте журнал в ~/.local/share/xorg/')
            number = int(reply)
            fields[1] = str(number).encode()
            authority.write_bytes(b'\x01\x00' + b''.join(struct.pack('!H', len(value)) + value for value in fields))
            os.environ.update(DISPLAY=f':{number}', XAUTHORITY=str(authority), XDG_SESSION_TYPE='x11',
                              LIBGL_ALWAYS_SOFTWARE='1', GDK_BACKEND='x11', QT_QPA_PLATFORM='xcb',
                              QT_QPA_PLATFORMTHEME='xdgdesktopportal')
            if not select.select([self.touch_socket], [], [], 2)[0] or self.touch_socket.recv(1) != b'R':
                raise RuntimeError('Не удалось подключить виртуальный сенсорный экран')
            self.configure_display()
            self.connection = display.Display()
            self.connection.set_screen_saver(0, 0, X.DontPreferBlanking, X.DontAllowExposures)
            self.keyboard = Keyboard()
            self.root = self.connection.screen().root
            self.atoms = {name: self.connection.intern_atom(name) for name in (
                '_NET_CLIENT_LIST', '_NET_WM_NAME', 'UTF8_STRING', '_NET_ACTIVE_WINDOW',
                '_NET_CLOSE_WINDOW', '_NET_MOVERESIZE_WINDOW', '_NET_WM_STATE', '_NET_WM_STATE_MAXIMIZED_HORZ',
                '_NET_WM_STATE_MAXIMIZED_VERT', '_NET_WM_STATE_FULLSCREEN', '_NET_WM_ALLOWED_ACTIONS',
                '_NET_WM_ACTION_RESIZE', '_NET_WM_STATE_HIDDEN', '_NET_WM_ICON', '_NET_WM_STATE_MODAL', '_NET_WM_PID',
                '_NET_WM_WINDOW_TYPE', '_NET_WM_WINDOW_TYPE_DIALOG')}
            config = Path(__file__).with_name('openbox.xml')
            self.processes.append(subprocess.Popen(['openbox', '--config-file', str(config)],
                                                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL))
            for _ in range(80):
                if self.root.get_full_property(self.connection.intern_atom('_NET_SUPPORTING_WM_CHECK'), Xatom.WINDOW):
                    self.surfaces = AuxiliarySurfaces(self.connection, self.root)
                    self.frames = Frames()
                    with suppress(error.XError, error.DisplayError, OSError):
                        self.pointer_grabs = PointerGrabs(self.connection)
                    return
                time.sleep(0.05)
            raise RuntimeError('Менеджер виртуальных окон не запустился')
        except Exception:
            self.close()
            raise
        finally:
            os.close(reader)

    def configure_display(self):
        width, height = self.display_size
        size = f'{width}x{height}'
        mode = f'CLD-{size}'
        clock = (width + 160) * (height + 35) * 25 / 1_000_000
        timings = [width, width + 48, width + 80, width + 160, height, height + 3, height + 9, height + 35]
        for command in (['--newmode', mode, f'{clock:.3f}', *map(str, timings)],
                        ['--addmode', 'DUMMY0', mode], ['--fb', size, '--output', 'DUMMY0', '--mode', mode]):
            subprocess.run(['xrandr', *command], check=True, timeout=4, stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    def list(self):
        if not self.connection:
            return []
        self.surfaces.drain()
        clients = self.root.get_full_property(self.atoms['_NET_CLIENT_LIST'], Xatom.WINDOW)
        current = {}
        records = []
        decorations = set()
        now = time.monotonic()
        for xid in clients.value if clients else []:
            window = self.windows.get(xid) or self.connection.create_resource_object('window', xid)
            first_seen = self.first_seen.setdefault(xid, now)
            try:
                state = window.get_full_property(self.atoms['_NET_WM_STATE'], Xatom.ATOM)
                if now - first_seen < 5 and self.restore_initial_state(window, state):
                    if xid not in self.windows:
                        continue
                geometry = window.get_geometry()
                position = self.root.translate_coords(window, 0, 0)
                self.sync_position(window, geometry, position)
                limits = self.size_limits(window, geometry)
                ancestor = window
                for _ in range(5):
                    parent = ancestor.query_tree().parent
                    if not parent or parent.id == self.root.id:
                        break
                    ancestor = parent
                    decorations.add(parent.id)
                types = window.get_full_property(self.atoms['_NET_WM_WINDOW_TYPE'], Xatom.ATOM)
                self.sync_minimization(window, state)
                parent = window.get_wm_transient_for()
                if xid not in self.windows:
                    window.composite_redirect_window(composite.RedirectAutomatic)
                title = window.get_full_property(self.atoms['_NET_WM_NAME'], self.atoms['UTF8_STRING'])
                title = title.value.decode('utf-8', errors='replace') if title else window.get_wm_name()
                if xid not in self.app_icons:
                    self.app_icons[xid] = self.window_icon(window)
                if xid not in self.app_pids:
                    pid = window.get_property(self.atoms['_NET_WM_PID'], Xatom.CARDINAL, 0, 1)
                    if pid and len(pid.value) and pid.value[0] > 1:
                        self.app_pids[xid] = int(pid.value[0])
                wm_class = list(window.get_wm_class() or ())
            except error.XError:
                continue
            current[xid] = window
            records.append({'id': xid, 'title': str(title or 'Приложение')[:256],
                            'x': position.x, 'y': position.y, 'width': geometry.width,
                            'height': geometry.height, 'minimizeSerial': self.minimize.get(xid, 0),
                            'minimized': xid in self.web_minimized, 'transientFor': parent.id if parent else None,
                            'modal': bool(state and self.atoms['_NET_WM_STATE_MODAL'] in state.value),
                            'dialog': bool(parent or (types and self.atoms['_NET_WM_WINDOW_TYPE_DIALOG'] in types.value)),
                            'icon': self.app_icons[xid], 'wmClass': wm_class, 'pid': self.app_pids.get(xid), **limits})
        if self.focused is not None and self.focused not in current:
            self.release_input()
        for closed in self.windows.keys() - current.keys():
            self.finish_touches(closed)
        self.windows = current
        grabbed = set()
        if self.pointer_grabs:
            for xid in self.pointer_grabs.windows():
                target = self.connection.create_resource_object('window', xid)
                with suppress(error.XError):
                    for _ in range(12):
                        if not target or target.id == self.root.id:
                            break
                        if target.id in current:
                            grabbed.add(target.id)
                            break
                        target = target.query_tree().parent
        for record in records:
            record['pointerGrab'] = record['id'] in grabbed and not (record['dialog'] or record['modal'] or record['minimized'])
        self.decoration_ids = decorations | current.keys()
        self.first_seen = {xid: self.first_seen[xid] for xid in (clients.value if clients else [])}
        self.iconic.intersection_update(current)
        self.web_minimized.intersection_update(current)
        self.minimize = {xid: count for xid, count in self.minimize.items() if xid in current}
        self.app_icons = {xid: icon for xid, icon in self.app_icons.items() if xid in current}
        self.app_pids = {xid: pid for xid, pid in self.app_pids.items() if xid in current}
        self.frames.retain(current)
        self.position_requests = {xid: position for xid, position in self.position_requests.items() if xid in current}
        self.web_positions = {xid: position for xid, position in self.web_positions.items() if xid in current}
        self.connection.flush()
        return records

    def active_window(self):
        if self.connection:
            active = self.root.get_full_property(self.atoms['_NET_ACTIVE_WINDOW'], Xatom.WINDOW)
            if active and len(active.value):
                return int(active.value[0])
        return None

    def sync_position(self, window, geometry, position):
        screen = self.connection.screen()
        requested = self.web_positions.get(window.id)
        if requested is None:
            maximum_x = max(0, screen.width_in_pixels - geometry.width)
            maximum_y = max(0, screen.height_in_pixels - geometry.height)
            x, y = max(0, min(position.x, maximum_x)), max(0, min(position.y, maximum_y))
        else:
            left, top, viewport_width, viewport_height = requested
            x = max(1 - geometry.width, min(left + (screen.width_in_pixels - viewport_width) // 2, screen.width_in_pixels - 1))
            y = max(1 - geometry.height, min(top + (screen.height_in_pixels - viewport_height) // 2, screen.height_in_pixels - 1))
        if (x, y) == (position.x, position.y):
            self.position_requests.pop(window.id, None)
            return
        observed = (position.x, position.y, x, y)
        if self.position_requests.get(window.id) != observed:
            self.position_requests[window.id] = observed
            self.message(window, '_NET_MOVERESIZE_WINDOW',
                         [X.StaticGravity | (3 << 8) | (2 << 12), x & 0xffffffff, y & 0xffffffff, 0, 0])

    def place(self, window, data):
        bounds = tuple(data.get(key) for key in ('left', 'top', 'viewportWidth', 'viewportHeight'))
        if any(type(value) is not int or abs(value) > 32767 for value in bounds) or min(bounds[2:]) < 1:
            raise ValueError('Некорректные размеры рабочего стола')
        if self.web_positions.get(window.id) == bounds:
            return
        self.web_positions[window.id] = bounds
        self.sync_position(window, window.get_geometry(), self.root.translate_coords(window, 0, 0))

    def move_pointer(self, target, data, bounded):
        geometry = target.get_geometry()
        position = self.root.translate_coords(target, 0, 0)
        frame_width = max(1, min(12000000, int(data.get('viewWidth', geometry.width))))
        frame_height = max(1, min(12000000, int(data.get('viewHeight', geometry.height))))
        x, y = self.root_coordinates(geometry, position, frame_width, frame_height, int(data['x']), int(data['y']), bounded)
        xtest.fake_input(self.connection, X.MotionNotify, root=self.root, x=x, y=y)

    def root_coordinates(self, geometry, position, width, height, x, y, bounded):
        x, y = x * geometry.width // width, y * geometry.height // height
        if bounded:
            x, y = max(0, min(x, geometry.width - 1)), max(0, min(y, geometry.height - 1))
        screen = self.connection.screen()
        return (max(0, min(position.x + x, screen.width_in_pixels - 1)),
                max(0, min(position.y + y, screen.height_in_pixels - 1)))

    def post_touch(self, phase, identifier, x, y):
        screen = self.connection.screen()
        x = (x * TOUCH_AXIS_MAX + screen.width_in_pixels // 2) // screen.width_in_pixels
        y = (y * TOUCH_AXIS_MAX + screen.height_in_pixels // 2) // screen.height_in_pixels
        self.touch_socket.send(struct.pack('!4I', phase, identifier, x, y))

    def finish_touches(self, owner):
        for key in list(self.contacts):
            if key[0] == owner:
                self.finish_touch(key)

    def finish_touch(self, key):
        if contact := self.contacts.get(key):
            self.post_touch(TOUCH_PHASE['end'], *contact)
            del self.contacts[key]

    def touch(self, owner, target, data):
        batch = data.get('contacts')
        if not isinstance(batch, list) or not 0 < len(batch) <= 16 or any(
                not isinstance(contact, dict) or not isinstance(contact.get('phase'), str)
                or contact['phase'] not in TOUCH_PHASE
                or type(contact.get('id')) is not int or not 0 <= contact['id'] <= 2147483647
                or any(type(contact.get(axis)) is not int for axis in ('x', 'y')) for contact in batch):
            raise ValueError('Некорректные данные сенсорного экрана')
        self.surfaces.drain()
        if 'popup' in data:
            try:
                target = self.surfaces.popup(owner, data['popup'])
            except ValueError:
                for contact in batch:
                    self.finish_touch((owner, contact['id']))
                return
        if target is None:
            return
        self.surfaces.owner = owner
        geometry = target.get_geometry()
        position = self.root.translate_coords(target, 0, 0)
        width = max(1, min(12000000, int(data.get('viewWidth', geometry.width))))
        height = max(1, min(12000000, int(data.get('viewHeight', geometry.height))))
        for contact in batch:
            key = (owner, contact['id'])
            previous = self.contacts.get(key)
            phase = contact['phase']
            if phase == 'begin':
                if previous or len(self.contacts) >= 16:
                    continue
                self.touch_id = self.touch_id % 0xffffffff + 1
                identifier = self.touch_id
            elif previous:
                identifier = previous[0]
            else:
                continue
            coordinates = previous[1:] if phase == 'cancel' else self.root_coordinates(
                geometry, position, width, height, contact['x'], contact['y'], bounded=phase == 'begin')
            self.post_touch(TOUCH_PHASE[phase], identifier, *coordinates)
            if phase in ('end', 'cancel'):
                del self.contacts[key]
            else:
                self.contacts[key] = (identifier, *coordinates)

    def window_icon(self, window):
        raw = window.get_property(self.atoms['_NET_WM_ICON'], Xatom.CARDINAL, 0, 65536)
        if not raw:
            return None
        icons = []
        offset = 0
        while offset + 2 <= len(raw.value):
            width, height = raw.value[offset:offset + 2]
            end = offset + 2 + width * height
            if not width or not height or end > len(raw.value):
                break
            if width <= 512 and height <= 512:
                icons.append((abs(width - 32) + abs(height - 32), width, height, offset + 2, end))
            offset = end
        if not icons:
            return None
        _, width, height, start, end = min(icons)
        data = struct.pack(f'<{end - start}I', *raw.value[start:end])
        image = Image.frombytes('RGBA', (width, height), data, 'raw', 'BGRA')
        image.thumbnail((32, 32))
        return png_url(image)

    def sync_minimization(self, window, hidden):
        state = window.get_wm_state()
        if (state and state.state == Xutil.IconicState) or (hidden and self.atoms['_NET_WM_STATE_HIDDEN'] in hidden.value):
            if window.id not in self.iconic:
                self.minimize[window.id] = self.minimize.get(window.id, 0) + 1
                self.iconic.add(window.id)
                self.web_minimized.add(window.id)
                if self.focused == window.id:
                    self.control(window.id, 'blur', {})
                window.map()
        else:
            self.iconic.discard(window.id)

    def restore_initial_state(self, window, state):
        if not state:
            return False
        maximum_h = self.atoms['_NET_WM_STATE_MAXIMIZED_HORZ']
        maximum_v = self.atoms['_NET_WM_STATE_MAXIMIZED_VERT']
        fullscreen = self.atoms['_NET_WM_STATE_FULLSCREEN']
        if fullscreen in state.value:
            self.message(window, '_NET_WM_STATE', [0, fullscreen, 0, 2, 0])
        if maximum_h in state.value or maximum_v in state.value:
            self.message(window, '_NET_WM_STATE', [0, maximum_h, maximum_v, 2, 0])
        return fullscreen in state.value or maximum_h in state.value or maximum_v in state.value

    def size_limits(self, window, geometry):
        hints = window.get_wm_normal_hints()
        flags = hints.flags if hints else 0
        screen = self.connection.screen()
        limit_width, limit_height = screen.width_in_pixels, screen.height_in_pixels
        min_width = max(1, hints.min_width) if flags & Xutil.PMinSize else 1
        min_height = max(1, hints.min_height) if flags & Xutil.PMinSize else 1
        max_width = max(min_width, hints.max_width) if flags & Xutil.PMaxSize else limit_width
        max_height = max(min_height, hints.max_height) if flags & Xutil.PMaxSize else limit_height
        actions = window.get_full_property(self.atoms['_NET_WM_ALLOWED_ACTIONS'], Xatom.ATOM)
        resizable = ((min_width < max_width or min_height < max_height)
                     and (actions is None or self.atoms['_NET_WM_ACTION_RESIZE'] in actions.value))
        return {
            'resizable': resizable, 'minWidth': min_width if resizable else geometry.width,
            'minHeight': min_height if resizable else geometry.height,
            'maxWidth': max(min_width, min(limit_width, max_width)) if resizable else geometry.width,
            'maxHeight': max(min_height, min(limit_height, max_height)) if resizable else geometry.height,
        }

    def frame(self, xid, known=None, patches=False, video=None, foreground=False, quality=StreamQuality()):
        window = self.windows.get(xid)
        if window is None:
            return known, None, [], False
        self.surfaces.drain()
        menus = self.surfaces.popup_list(xid, self.decoration_ids, window) if self.surfaces.owner == xid and self.surfaces.mapped else []
        version, contents, pending = self.frames.poll(xid, known, patches, video, foreground, quality)
        return version, contents, menus, pending

    def cursor_position(self, xid):
        with suppress(error.BadWindow, KeyError):
            pointer = self.windows[xid].query_pointer()
            if pointer.same_screen:
                return {'x': pointer.win_x, 'y': pointer.win_y}
        return None

    def tray(self):
        if not self.connection:
            return {'icons': [], 'popups': []}
        icons = self.surfaces.tray_list()
        menus = self.surfaces.popup_list('tray', self.decoration_ids) if self.surfaces.owner == 'tray' else []
        return {'icons': icons, 'popups': menus}

    def tray_position(self):
        self.surfaces.owner = 'tray'
        return 12, self.connection.screen().height_in_pixels - 16

    def tray_control(self, action, data):
        if not self.connection:
            return None
        if action == 'pointer':
            return self.surfaces.tray_pointer(data)
        if action == 'touch':
            return self.touch('tray', None, data)
        if action == 'dismiss' and self.surfaces.owner == 'tray':
            self.finish_touches('tray')
            self.dismiss_popups('tray')
        return None

    def window_title(self, xid):
        return self.windows[xid].get_wm_name() or 'Приложение'

    def dismiss_popups(self, owner):
        if not self.connection:
            return
        self.surfaces.drain()
        if not any(mapped_owner == owner and xid in self.surfaces.popups and xid not in self.decoration_ids
                   for xid, (_, mapped_owner) in self.surfaces.mapped.items()):
            return
        code = self.connection.keysym_to_keycode(XK.XK_Escape)
        xtest.fake_input(self.connection, X.KeyPress, code)
        xtest.fake_input(self.connection, X.KeyRelease, code)
        self.connection.flush()

    def message(self, window, name, values):
        event = protocol.event.ClientMessage(window=window, client_type=self.atoms[name], data=(32, values))
        self.root.send_event(event, event_mask=X.SubstructureNotifyMask | X.SubstructureRedirectMask)
        self.connection.flush()

    def chord(self, letter):
        self.keyboard.select(0)
        control = self.connection.keysym_to_keycode(XK.XK_Control_L)
        code = self.connection.keysym_to_keycode(ord(letter))
        held = (X.KeyRelease, control) in self.pressed
        if not held:
            xtest.fake_input(self.connection, X.KeyPress, control)
        xtest.fake_input(self.connection, X.KeyPress, code)
        xtest.fake_input(self.connection, X.KeyRelease, code)
        if not held:
            xtest.fake_input(self.connection, X.KeyRelease, control)
        self.connection.flush()

    def paste_text(self, text):
        subprocess.run(['xclip', '-selection', 'clipboard', '-i'], input=text.encode(), check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3)
        self.chord('v')

    def type_text(self, text):
        keys = []
        for character in text:
            russian = PHYSICAL.get(character.lower())
            if not russian and not character.isascii():
                self.paste_text(text)
                return
            symbol = ord(russian or character)
            mapping = next(((code, level) for code, level in self.connection.keysym_to_keycodes(symbol) if level < 2), None)
            if mapping is None:
                self.paste_text(text)
                return
            keys.append((int(russian is not None), mapping[0], bool(mapping[1] or russian and character.isupper())))
        original_group = self.keyboard.group
        shift = self.connection.keysym_to_keycode(XK.XK_Shift_L)
        shift_held = (X.KeyRelease, shift) in self.pressed
        for group, code, shifted in keys:
            if group != self.keyboard.group:
                self.connection.sync()
                self.keyboard.select(group)
            if shifted and not shift_held:
                xtest.fake_input(self.connection, X.KeyPress, shift)
            xtest.fake_input(self.connection, X.KeyPress, code)
            xtest.fake_input(self.connection, X.KeyRelease, code)
            if shifted and not shift_held:
                xtest.fake_input(self.connection, X.KeyRelease, shift)
        self.connection.sync()
        self.keyboard.select(original_group)

    def release_input(self, ungrab=False):
        for device, code in self.pressed:
            xtest.fake_input(self.connection, device, code)
        self.pressed.clear()
        self.keycodes.clear()
        self.surfaces.popup_buttons.clear()
        self.focused = None
        if ungrab:
            self.root.set_input_focus(X.RevertToPointerRoot, X.CurrentTime)
        self.connection.flush()

    def control(self, xid, kind, data):
        if kind in ('blur', 'capture-end', 'force-close', 'close'):
            self.finish_touches(xid)
        window = self.windows[xid]
        if kind == 'touch':
            self.touch(xid, window, data)
            return
        if kind == 'place':
            self.place(window, data)
            return
        if kind == 'desktop-pointer':
            self.move_pointer(window, data, bounded=False)
            self.connection.flush()
            return
        if kind == 'close':
            if self.focused == xid:
                self.release_input()
            self.message(window, '_NET_CLOSE_WINDOW', [X.CurrentTime, 2, 0, 0, 0])
            return
        if kind == 'force-close':
            if self.focused == xid:
                self.release_input()
            window.kill_client()
            self.connection.flush()
            return
        if kind == 'restore':
            self.web_minimized.discard(xid)
            if window.get_attributes().map_state != X.IsViewable:
                window.map()
            self.message(window, '_NET_ACTIVE_WINDOW', [2, X.CurrentTime, 0, 0, 0])
            return
        if kind == 'dismiss':
            if self.surfaces.owner == xid:
                self.dismiss_popups(xid)
            return
        if kind == 'resize':
            current = window.get_geometry()
            limits = self.size_limits(window, current)
            if not limits['resizable']:
                raise ValueError('Размер этого окна задан приложением')
            width = max(limits['minWidth'], min(limits['maxWidth'], int(data['width'])))
            height = max(limits['minHeight'], min(limits['maxHeight'], int(data['height'])))
            if (current.width, current.height) != (width, height):
                self.message(window, '_NET_MOVERESIZE_WINDOW', [1 | (3 << 10) | (2 << 12), 0, 0, width, height])
            return
        if kind in ('blur', 'capture-end'):
            if self.focused == xid:
                self.release_input(kind == 'capture-end')
            return
        if self.focused != xid and data.get('down') is False:
            return
        self.surfaces.drain()
        if self.focused != xid and 'popup' not in data:
            if self.focused in self.windows:
                self.control(self.focused, 'blur', {})
            self.message(window, '_NET_ACTIVE_WINDOW', [2, X.CurrentTime, 0, 0, 0])
            if window.get_attributes().map_state != X.IsViewable:
                return
            failed = error.CatchError(error.BadWindow, error.BadMatch)
            window.set_input_focus(X.RevertToParent, X.CurrentTime, onerror=failed)
            self.connection.sync()
            if failed.get_error():
                return
            self.focused = xid
        self.surfaces.owner = xid
        if kind in ('pointer', 'relative-pointer'):
            button = int(data.get('button', 0))
            if kind == 'relative-pointer':
                dx, dy = data.get('dx', 0), data.get('dy', 0)
                if type(dx) is not int or type(dy) is not int or max(abs(dx), abs(dy)) > 32767:
                    raise ValueError('Некорректное относительное движение мыши')
                if dx or dy:
                    xtest.fake_input(self.connection, X.MotionNotify, detail=1, x=dx, y=dy)
            else:
                target = window
                if 'popup' in data:
                    try:
                        target = self.surfaces.popup(xid, data['popup'])
                    except ValueError:
                        if data.get('down') is False and (X.ButtonRelease, button) in self.pressed:
                            xtest.fake_input(self.connection, X.ButtonRelease, button)
                            self.pressed.discard((X.ButtonRelease, button))
                            self.connection.flush()
                            return
                        raise
                self.move_pointer(target, data, bounded='popup' in data or data.get('down') is not False)
            if button in (1, 2, 3, 4, 5, 6, 7):
                if data.get('down'):
                    xtest.fake_input(self.connection, X.ButtonPress, button)
                    if 'popup' in data:
                        self.surfaces.popup_buttons[button] = int(data['popup'])
                    self.pressed.add((X.ButtonRelease, button))
                else:
                    xtest.fake_input(self.connection, X.ButtonRelease, button)
                    self.surfaces.popup_buttons.pop(button, None)
                    self.pressed.discard((X.ButtonRelease, button))
        elif kind == 'key':
            key = data['key']
            physical = data.get('code', key)
            shortcut = any((X.KeyRelease, self.connection.keysym_to_keycode(symbol)) in self.pressed
                           for symbol in (XK.XK_Control_L, XK.XK_Control_R))
            if data.get('down'):
                key = self.keyboard.resolve(key, physical, shortcut)
            name = KEYS.get(key, key)
            symbol = XK.string_to_keysym(name)
            if not symbol and len(key) == 1:
                symbol = ord(key) if ord(key) < 256 else (0x01000000 | ord(key))
            mapping = list(self.connection.keysym_to_keycodes(symbol)) if symbol else []
            if data.get('down') and mapping:
                code, _ = mapping[0]
                self.keycodes[physical] = code
                xtest.fake_input(self.connection, X.KeyPress, code)
                self.pressed.add((X.KeyRelease, code))
            elif not data.get('down') and physical in self.keycodes:
                code = self.keycodes.pop(physical)
                xtest.fake_input(self.connection, X.KeyRelease, code)
                self.pressed.discard((X.KeyRelease, code))
        elif kind in ('paste', 'text'):
            text = data['text']
            if not isinstance(text, str) or len(text) > 65536:
                raise ValueError('Слишком большой буфер обмена')
            if kind == 'text' and len(text) <= 64:
                self.type_text(text)
            else:
                self.paste_text(text)
        elif kind == 'copy':
            if data.get('capture'):
                self.control(xid, 'blur', {})
                self.control(xid, 'focus', {})
                if self.focused != xid:
                    return ''
                self.chord('c')
                time.sleep(0.06)
            return subprocess.run(['xclip', '-selection', 'clipboard', '-o'], stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, timeout=3, check=True).stdout[:65536].decode(errors='replace')
        elif kind != 'focus':
            raise ValueError('Неизвестное событие окна')
        self.connection.flush()

    def close(self):
        self.contacts.clear()
        if self.touch_socket:
            self.touch_socket.close()
            self.touch_socket = None
        if self.pointer_grabs:
            self.pointer_grabs.close()
            self.pointer_grabs = None
        if self.frames:
            self.frames.close()
            self.frames = None
        if self.keyboard:
            self.keyboard.close()
            self.keyboard = None
        if self.connection:
            self.connection.close()
            self.connection = None
        for process in reversed(self.processes):
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
        self.processes.clear()
