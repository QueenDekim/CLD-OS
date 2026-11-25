"""Switch the virtual X keyboard group while preserving physical key positions."""

import ctypes
import subprocess


RUSSIAN = 'ёйцукенгшщзхъфывапролджэячсмитьбю'
PHYSICAL = dict(zip(RUSSIAN, "`qwertyuiop[]asdfghjkl;'zxcvbnm,."))


class Keyboard:
    def __init__(self):
        subprocess.run(['setxkbmap', '-layout', 'us,ru'], check=True, timeout=4, capture_output=True)
        self.library = ctypes.CDLL('libX11.so.6')
        self.library.XOpenDisplay.argtypes = (ctypes.c_char_p,)
        self.library.XOpenDisplay.restype = ctypes.c_void_p
        self.library.XkbLockGroup.argtypes = (ctypes.c_void_p, ctypes.c_uint, ctypes.c_uint)
        self.library.XSync.argtypes = (ctypes.c_void_p, ctypes.c_int)
        self.library.XCloseDisplay.argtypes = (ctypes.c_void_p,)
        self.connection = self.library.XOpenDisplay(None)
        if not self.connection:
            raise RuntimeError('Не удалось открыть раскладки виртуальной клавиатуры')
        self.group = 0

    def select(self, group):
        if group != self.group:
            self.library.XkbLockGroup(self.connection, 0x0100, group)
            self.library.XSync(self.connection, 0)
            self.group = group

    def resolve(self, key, physical, shortcut):
        russian = PHYSICAL.get(key.lower())
        if shortcut and physical.startswith('Key') and len(physical) == 4:
            self.select(0)
            return physical[-1].lower()
        if russian:
            self.select(1)
            return russian
        if len(key) == 1:
            self.select(0)
        return key

    def close(self):
        self.library.XCloseDisplay(self.connection)
