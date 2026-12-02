"""Private headless Sway session for native Wayland and XWayland windows."""

from contextlib import suppress
import io
import json
import os
from pathlib import Path
import re
import select
import shlex
import socket
import struct
import subprocess
import time

from PIL import Image

from frames import Frames
from keyboard import PHYSICAL
from stream_quality import StreamQuality


HEADER = struct.Struct('<6sII')
OUTPUT = re.compile(r'HEADLESS-[1-9][0-9]*')
BUTTON = {1: 272, 2: 274, 3: 273}
SCROLL = {4: (0, -1), 5: (0, 1), 6: (1, -1), 7: (1, 1)}
KEYS = {name: index for start, names in (
    (1, 'Escape Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace Tab'),
    (16, 'KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Enter ControlLeft'),
    (30, 'KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Backquote ShiftLeft Backslash'),
    (44, 'KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight NumpadMultiply AltLeft Space CapsLock'),
    (59, 'F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 NumLock ScrollLock Numpad7 Numpad8 Numpad9 NumpadSubtract '
         'Numpad4 Numpad5 Numpad6 NumpadAdd Numpad1 Numpad2 Numpad3 Numpad0 NumpadDecimal'),
    (87, 'F11 F12'),
    (96, 'NumpadEnter ControlRight NumpadDivide PrintScreen AltRight'),
    (102, 'Home ArrowUp PageUp ArrowLeft ArrowRight End ArrowDown PageDown Insert Delete'),
    (125, 'MetaLeft MetaRight ContextMenu'),
) for index, name in enumerate(names.split(), start)}


def receive(pipe, size):
    buffer = bytearray()
    while len(buffer) < size:
        contents = pipe.recv(size - len(buffer))
        if not contents:
            raise RuntimeError('Соединение с Wayland-композитором закрыто')
        buffer.extend(contents)
    return buffer


def views(tree, output=None):
    if tree['type'] == 'output':
        output = tree['name']
    if tree.get('shell') in ('xdg_shell', 'xwayland') and tree.get('pid'):
        yield tree, output
    for node in tree.get('nodes', []) + tree.get('floating_nodes', []):
        yield from views(node, output)


class WaylandGraphics:
    def __init__(self, runtime):
        self.runtime = runtime
        self.compositor = None
        self.ipc = None
        self.keyboard = None
        self.frames = None
        self.windows = {}
        self.app_pids = {}
        self.capture_locations = {}
        self.slots = {}
        self.outputs = []
        self.output_bounds = None
        self.width, self.height = 1920, 1200
        self.focused = None
        self.keys = {}
        self.buttons = set()
        self.cursor = {}
        self.group = 0
        self.touch = None

    def prepare_viewport(self, width, height):
        if any(type(value) is not int or not 1 <= value <= 32767 for value in (width, height)):
            raise ValueError('Некорректные размеры рабочего стола')
        if self.compositor is None:
            self.width = min(4096, max(self.width, width))
            self.height = min(2400, max(self.height, height))

    def start(self):
        if self.compositor is not None and self.compositor.poll() is None:
            return
        self.close()
        if os.getuid() == 0:
            raise RuntimeError('Графическая сессия Wayland требует непривилегированную учётную запись')
        ready = self.runtime / 'wayland-ready'
        ready.unlink(missing_ok=True)
        # A wildcard display number permits selecting the XWayland display after
        # startup. Both Xlib and XWayland use this session's private cookie.
        authority = self.runtime / 'Xauthority'
        fields = [socket.gethostname().encode(), b'', b'MIT-MAGIC-COOKIE-1', os.urandom(16)]
        authority.write_bytes(b'\x01\x00' + b''.join(struct.pack('!H', len(field)) + field for field in fields))
        authority.chmod(0o600)
        config = self.runtime / 'sway.conf'
        config.write_text(
            'xwayland force\n'
            f'output * mode {self.width}x{self.height}@60Hz\n'
            'output HEADLESS-1 position 0 0\n'
            'default_border none\n'
            'default_floating_border none\n'
            'floating_minimum_size 1 x 1\n'
            'floating_maximum_size -1 x -1\n'
            'focus_follows_mouse no\n'
            'mouse_warping none\n'
            'assign [shell=".*"] output HEADLESS-1\n'
            'for_window [shell=".*"] floating enable, border none\n'
            f'exec printf \'%s\\n\' "$WAYLAND_DISPLAY" "$DISPLAY" "$SWAYSOCK" > {shlex.quote(str(ready))}\n',
            encoding='utf-8')
        binaries = Path(__file__).parent
        environment = {**os.environ, 'WLR_BACKENDS': 'headless', 'WLR_RENDERER': 'pixman', 'WLR_HEADLESS_OUTPUTS': '1',
                       'WLR_LIBINPUT_NO_DEVICES': '1', 'WLR_XWAYLAND': str(binaries / 'cld-xwayland'),
                       'LD_PRELOAD': str(binaries / 'cld-wayland-cursor.so'),
                       'XAUTHORITY': str(authority)}
        for key in ('WAYLAND_SOCKET', 'WAYLAND_DISPLAY', 'DISPLAY', 'SWAYSOCK'):
            environment.pop(key, None)
        log = self.runtime / 'sway.log'
        with log.open('wb') as stderr:
            self.compositor = subprocess.Popen(['/usr/bin/sway', '-c', str(config)], stdin=subprocess.DEVNULL,
                                               stdout=subprocess.DEVNULL, stderr=stderr, env=environment)
        try:
            for _ in range(100):
                if self.compositor.poll() is not None:
                    break
                with suppress(FileNotFoundError):
                    lines = ready.read_text().splitlines()
                    if len(lines) == 3 and all(lines):
                        break
                time.sleep(.05)
            else:
                lines = []
            if self.compositor.poll() is not None or not lines:
                raise RuntimeError(f'Не удалось запустить Wayland: {log.read_text(errors="replace")[-1400:]}')
            wayland, display, sway_socket = lines
            os.environ.update(WAYLAND_DISPLAY=wayland, DISPLAY=display, SWAYSOCK=sway_socket,
                              XAUTHORITY=str(authority), XDG_SESSION_TYPE='wayland', LIBGL_ALWAYS_SOFTWARE='1',
                              GDK_BACKEND='wayland,x11', QT_QPA_PLATFORM='wayland;xcb',
                              QT_QPA_PLATFORMTHEME='xdgdesktopportal', MOZ_ENABLE_WAYLAND='1',
                              ELECTRON_OZONE_PLATFORM_HINT='auto')
            self.ipc = socket.socket(socket.AF_UNIX)
            self.ipc.settimeout(2)
            self.ipc.connect(sway_socket)
            self.keyboard = subprocess.Popen([str(binaries / 'cld-wayland-keyboard')], stdin=subprocess.PIPE,
                                             stdout=subprocess.PIPE)
            if not select.select([self.keyboard.stdout], [], [], 3)[0] or self.keyboard.stdout.readline() != b'ready\n':
                raise RuntimeError('Не удалось запустить клавиатуру Wayland')
            self.keyboard.stdout.close()
            self.frames = Frames(self.capture)
        except (OSError, RuntimeError, subprocess.SubprocessError):
            self.close()
            raise

    def ipc_request(self, kind, message=''):
        data = message.encode()
        self.ipc.sendall(HEADER.pack(b'i3-ipc', len(data), kind) + data)
        magic, size, reply = HEADER.unpack(receive(self.ipc, HEADER.size))
        if magic != b'i3-ipc' or size > 8388608 or kind != reply:
            raise RuntimeError('Некорректный ответ Wayland-композитора')
        return json.loads(receive(self.ipc, size))

    def command(self, command, optional=False):
        replies = self.ipc_request(0, command)
        if not optional:
            for reply in replies:
                if not reply['success']:
                    raise ValueError(reply.get('error', 'Команда Wayland не выполнилась'))

    def allocate(self):
        occupied = set(self.slots.values())
        for output in self.outputs:
            if output not in occupied:
                return output
        # Limit the total number of headless framebuffers in a workspace.
        if len(occupied) >= 24:
            return None
        names = {row['name'] for row in self.ipc_request(3)}
        self.command('create_output')
        outputs = [row['name'] for row in self.ipc_request(3)
                   if row['name'] not in names and OUTPUT.fullmatch(row['name'])]
        if len(outputs) != 1:
            raise RuntimeError('Не удалось выделить виртуальный экран для окна Wayland')
        output = outputs[0]
        index = len(self.outputs) + 1
        self.command(f'output {output} position {(index % 6) * self.width} {(index // 6) * self.height}')
        rectangles = [row['rect'] for row in self.ipc_request(3) if row['active'] and OUTPUT.fullmatch(row['name'])]
        left, top = min(rect['x'] for rect in rectangles), min(rect['y'] for rect in rectangles)
        right = max(rect['x'] + rect['width'] for rect in rectangles)
        bottom = max(rect['y'] + rect['height'] for rect in rectangles)
        self.output_bounds = (left, top, right - left, bottom - top)
        self.outputs.append(output)
        return output

    def list(self):
        if self.ipc is None or self.compositor.poll() is not None:
            return []
        items = dict((item['id'], (item, output)) for item, output in views(self.ipc_request(4)))
        self.capture_locations = {key: value for key, value in self.capture_locations.items() if key in items}
        self.slots = {key: output for key, output in self.slots.items() if key in items}
        if self.focused not in items:
            self.release_input()
        moved = False
        for identifier, (item, output) in items.items():
            if identifier not in self.slots:
                target = self.allocate()
                if not target:
                    continue
                self.slots[identifier] = target
            target = self.slots[identifier]
            if output != target:
                self.command(f'[con_id={identifier}] move container to output {target}', optional=True)
                self.command(f'[con_id={identifier}] move position center', optional=True)
                self.command(f'[con_id={identifier}] fullscreen disable', optional=True)
                moved = True
        if moved:
            items = dict((item['id'], (item, output)) for item, output in views(self.ipc_request(4)))
        by_xid = {item['window']: identifier for identifier, (item, _) in items.items() if item.get('window')}
        windows, capture = {}, {}
        for identifier, (item, output) in items.items():
            if self.slots.get(identifier) != output or output not in self.outputs:
                continue
            rect = item['rect']
            width, height = rect['width'], rect['height']
            if width < 1 or height < 1 or width * height > 12000000:
                continue
            old = self.windows.get(identifier, {})
            props = item.get('window_properties') or {}
            parent = by_xid.get(props.get('transient_for'))
            dialog = bool(parent or 'dialog' in (props.get('window_type') or []))
            capture[identifier] = (output, rect['x'], rect['y'], width, height)
            windows[identifier] = {
                'id': identifier, 'pid': item['pid'], 'title': (item['name'] or 'Приложение')[:256],
                'width': width, 'height': height, 'x': old.get('x', 0), 'y': old.get('y', 0),
                'minWidth': 1, 'minHeight': 1, 'maxWidth': self.width, 'maxHeight': self.height,
                'resizable': True, 'minimized': False, 'minimizeSerial': 0, 'transientFor': parent,
                'dialog': dialog, 'modal': bool(parent), 'pointerGrab': False, 'icon': None,
                'wmClass': [value for value in (item.get('app_id'), props.get('instance'), props.get('class')) if value],
                'backend': item['shell'], 'active': item['focused'],
            }
        self.windows = windows
        self.app_pids = {key: item['pid'] for key, item in windows.items()}
        self.capture_locations = capture
        self.cursor = {key: value for key, value in self.cursor.items() if key in windows}
        self.frames.retain(windows)
        return list(windows.values())

    def capture(self, identifier):
        region = self.capture_locations.get(identifier)
        if not region:
            return None
        _, x, y, width, height = region
        try:
            result = subprocess.run(['/usr/bin/grim', '-g', f'{x},{y} {width}x{height}', '-t', 'ppm', '-'],
                                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=1)
            if result.returncode or self.capture_locations.get(identifier) != region:
                return None
            with Image.open(io.BytesIO(result.stdout)) as image:
                if image.size != (width, height):
                    return None
                return image.size, image.convert('RGB').tobytes('raw', 'BGRX')
        except (OSError, subprocess.SubprocessError):
            return None

    def frame(self, identifier, known=None, patches=False, video=None, foreground=False, quality=StreamQuality()):
        if identifier not in self.windows:
            return known, None, [], False
        version, contents, pending = self.frames.poll(identifier, known, patches, video, foreground, quality)
        return version, contents, [], pending

    def window_title(self, identifier):
        return self.windows[identifier]['title']

    def active_window(self):
        return self.focused if self.focused in self.windows else next(
            (key for key, item in self.windows.items() if item['active']), None)

    def tray(self):
        return {'icons': [], 'popups': []}

    def tray_position(self):
        return 12, self.height - 16

    def tray_control(self, action, data):
        return None

    def cursor_position(self, identifier):
        return self.cursor.get(identifier)

    def scroll_or_button(self, button, down):
        if button in BUTTON:
            self.input(f'b {BUTTON[button]} {int(down)}')
            if down:
                self.buttons.add(button)
            else:
                self.buttons.discard(button)
        elif down and button in SCROLL:
            axis, steps = SCROLL[button]
            self.input(f's {axis} {steps}')

    def input(self, message):
        self.keyboard.stdin.write((message + '\n').encode())
        self.keyboard.stdin.flush()

    def key(self, code, down):
        self.input(f'k {code} {int(down)} {self.group}')

    def release_input(self):
        if self.keys:
            for code in set(self.keys.values()):
                self.key(code, False)
            self.keys.clear()
        for button in list(self.buttons):
            self.scroll_or_button(button, False)
        self.touch = self.focused = None

    def point(self, identifier, data, bounded=True):
        _, left, top, width, height = self.capture_locations[identifier]
        x = int(data['x']) * width // max(1, int(data.get('viewWidth', width)))
        y = int(data['y']) * height // max(1, int(data.get('viewHeight', height)))
        if bounded:
            x, y = max(0, min(width - 1, x)), max(0, min(height - 1, y))
        x, y = max(-32767, min(x, 32767)), max(-32767, min(y, 32767))
        self.cursor[identifier] = {'x': x, 'y': y}
        origin_x, origin_y, extent_x, extent_y = self.output_bounds
        position_x = max(0, min(left + x - origin_x, extent_x - 1))
        position_y = max(0, min(top + y - origin_y, extent_y - 1))
        self.input(f'a {position_x} {position_y} {extent_x} {extent_y}')

    def touch_input(self, identifier, data):
        for contact in data.get('contacts', [])[:16]:
            phase, touch = contact['phase'], int(contact['id'])
            if phase == 'begin' and self.touch is None:
                self.touch = touch
                self.point(identifier, {**data, **contact})
                self.scroll_or_button(1, True)
            elif self.touch == touch:
                if phase != 'cancel':
                    self.point(identifier, {**data, **contact})
                if phase in ('end', 'cancel'):
                    self.scroll_or_button(1, False)
                    self.touch = None

    def control(self, identifier, kind, data):
        window = self.windows[identifier]
        selector = f'[con_id={identifier}]'
        if kind == 'place':
            for axis, key in (('x', 'left'), ('y', 'top')):
                position = data.get(key)
                if type(position) is int and abs(position) <= 32767:
                    window[axis] = position
            return
        if kind in ('resize', 'close', 'force-close'):
            if kind == 'resize':
                width = max(1, min(self.width, int(data['width'])))
                height = max(1, min(self.height, int(data['height'])))
                if (width, height) != (window['width'], window['height']):
                    self.command(f'{selector} resize set {width} px {height} px')
                    self.command(f'{selector} move position center')
            else:
                if self.focused == identifier:
                    self.release_input()
                if kind == 'force-close':
                    pid = self.app_pids[identifier]
                    if pid > 1:
                        os.kill(pid, 9)
                else:
                    self.command(f'{selector} kill')
            return
        if kind in ('blur', 'capture-end'):
            if self.focused == identifier:
                self.release_input()
            return
        if kind == 'desktop-pointer':
            if self.focused == identifier:
                self.point(identifier, data, bounded=False)
            return
        if self.focused != identifier:
            if data.get('down') is False:
                return
            self.release_input()
            self.command(f'{selector} focus')
            self.focused = identifier
        if kind in ('focus', 'restore'):
            return
        if kind == 'pointer':
            self.point(identifier, data)
            button = data.get('button')
            if type(button) is int:
                self.scroll_or_button(button, data.get('down') is True)
        elif kind == 'relative-pointer':
            dx, dy = int(data['dx']), int(data['dy'])
            if max(abs(dx), abs(dy)) <= 32767:
                self.input(f'm {dx} {dy}')
        elif kind == 'touch':
            self.touch_input(identifier, data)
        elif kind == 'dismiss':
            self.key(KEYS['Escape'], True)
            self.key(KEYS['Escape'], False)
        elif kind == 'key':
            physical = data.get('code', '')
            if data.get('down') is True:
                code = KEYS.get(physical)
                if code is not None and physical not in self.keys:
                    label = data['key']
                    if 29 in self.keys.values() or 97 in self.keys.values():
                        self.group = 0
                    elif isinstance(label, str) and len(label) == 1:
                        self.group = int(label.lower() in PHYSICAL)
                    self.keys[physical] = code
                    self.key(code, True)
            elif physical in self.keys:
                self.key(self.keys.pop(physical), False)
        elif kind in ('paste', 'text'):
            text = data['text']
            if not isinstance(text, str) or len(text) > 65536 or '\0' in text:
                raise ValueError('Некорректный текст для буфера обмена')
            if kind == 'text' and len(text) <= 64:
                subprocess.run(['/usr/bin/wtype', '-'], input=text.encode(), check=True, timeout=2)
            else:
                subprocess.run(['/usr/bin/wl-copy', '--type', 'text/plain;charset=utf-8'], input=text.encode(),
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=3)
                self.chord('KeyV')
        elif kind == 'copy':
            if data.get('capture') is True:
                self.chord('KeyC')
                time.sleep(.05)
            text = subprocess.run(['/usr/bin/wl-paste', '--no-newline', '--type', 'text'], stdin=subprocess.DEVNULL,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=3).stdout
            return text[:65536].decode(errors='replace')
        else:
            raise ValueError('Неизвестное событие окна Wayland')

    def chord(self, key):
        self.release_input()
        self.group = 0
        self.key(KEYS['ControlLeft'], True)
        self.key(KEYS[key], True)
        self.key(KEYS[key], False)
        self.key(KEYS['ControlLeft'], False)

    def close(self):
        self.capture_locations.clear()
        if self.frames:
            self.frames.close()
            self.frames = None
        if self.ipc:
            self.ipc.close()
            self.ipc = None
        for process in (self.keyboard, self.compositor):
            if process and process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
        self.keyboard = self.compositor = self.focused = self.touch = None
        self.windows.clear()
        self.app_pids.clear()
        self.slots.clear()
        self.outputs.clear()
        self.output_bounds = None
        self.cursor.clear()
        self.keys.clear()
        self.buttons.clear()
