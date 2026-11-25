"""Observe explicit pointer grabs on the private X11 display."""

from contextlib import suppress
import struct
import sys
from threading import Event, Lock, Thread

from Xlib import X, display, error
from Xlib.ext import record

GRAB_POINTER, UNGRAB_POINTER = 26, 27
XI_GRAB_DEVICE, XI_UNGRAB_DEVICE = 51, 52
HIDE_CURSOR, SHOW_CURSOR = 29, 30


class PointerGrabs:
    def __init__(self, control):
        self.control = control
        self.context = None
        self.ready = Event()
        self.lock = Lock()
        self.active = {}
        self.hidden = {}
        self.pending = {}
        self.thread = None
        if not control.has_extension('RECORD'):
            return
        extension = control.query_extension('XInputExtension')
        self.xi = extension.major_opcode if extension else 0
        extension = control.query_extension('XFIXES')
        self.fixes = extension.major_opcode if extension else 0
        self.root = control.screen().root.id
        ext_requests = (self.xi, self.xi, XI_GRAB_DEVICE, XI_UNGRAB_DEVICE) if self.xi else (0, 0, 0, 0)
        ext_replies = (self.xi, self.xi, XI_GRAB_DEVICE, XI_GRAB_DEVICE) if self.xi else (0, 0, 0, 0)
        ranges = [{
            'core_requests': (GRAB_POINTER, UNGRAB_POINTER), 'core_replies': (GRAB_POINTER, GRAB_POINTER),
            'ext_requests': ext_requests, 'ext_replies': ext_replies,
            'delivered_events': (0, 0), 'device_events': (0, 0), 'errors': (0, 0),
            'client_started': False, 'client_died': True,
        }]
        if self.fixes:
            ranges.append({
                'core_requests': (0, 0), 'core_replies': (0, 0),
                'ext_requests': (self.fixes, self.fixes, HIDE_CURSOR, SHOW_CURSOR), 'ext_replies': (0, 0, 0, 0),
                'delivered_events': (0, 0), 'device_events': (0, 0), 'errors': (0, 0),
                'client_started': False, 'client_died': False,
            })
        self.context = control.record_create_context(record.FromClientSequence, [record.AllClients], ranges)
        control.sync()
        self.thread = Thread(target=self.observe, name='x11-pointer-grabs', daemon=True)
        self.thread.start()
        self.ready.wait(.5)

    def observe(self):
        try:
            connection = display.Display()
            try:
                connection.record_enable_context(self.context, self.on_record)
            finally:
                connection.close()
        except (error.XError, error.DisplayError, OSError):
            pass
        finally:
            self.ready.set()
            with self.lock:
                self.active.clear()
                self.hidden.clear()

    def on_record(self, reply):
        if reply.category == record.StartOfData:
            self.ready.set()
            return
        client = reply.id_base
        with self.lock:
            if reply.category == record.ClientDied:
                self.active = {key: xid for key, xid in self.active.items() if key[0] != client}
                self.hidden = {key: count for key, count in self.hidden.items() if key[0] != client}
                self.pending = {key: grab for key, grab in self.pending.items() if key[0] != client}
                return
            wire = ('>' if sys.byteorder == 'little' else '<') if reply.client_swapped else '='
            data = memoryview(reply.data)
            offset = 0
            if reply.category == record.FromClient:
                while offset + 8 <= len(data):
                    sequence = struct.unpack_from('=I', data, offset)[0] & 0xffff
                    start = offset + 4
                    size = struct.unpack_from(wire + 'H', data, start + 2)[0] * 4
                    if size < 4 or start + size > len(data):
                        break
                    self.request(client, sequence, data[start:start + size], wire)
                    offset = start + size
            elif reply.category == record.FromServer:
                while offset + 32 <= len(data):
                    sequence, extra = struct.unpack_from(wire + 'HI', data, offset + 2)
                    pending = self.pending.pop((client, sequence), None)
                    if pending and data[offset] == 1:
                        device, xid, explicit, status = pending
                        if data[offset + status] == X.GrabSuccess:
                            self.active.pop((client, device), None)
                            if xid:
                                self.active[client, device] = (xid, explicit)
                    offset += 32 + extra * 4

    def request(self, client, sequence, data, wire):
        opcode, minor = data[:2]
        if opcode == self.fixes and minor in (HIDE_CURSOR, SHOW_CURSOR) and len(data) == 8:
            key = (client, struct.unpack_from(wire + 'I', data, 4)[0])
            count = self.hidden.get(key, 0) + (1 if minor == HIDE_CURSOR else -1)
            if count > 0:
                self.hidden[key] = count
            else:
                self.hidden.pop(key, None)
        elif opcode == UNGRAB_POINTER:
            self.active.pop((client, None), None)
        elif opcode == GRAB_POINTER and len(data) >= 24:
            xid, mask = struct.unpack_from(wire + 'IH', data, 4)
            confine = struct.unpack_from(wire + 'I', data, 12)[0]
            relative = bool(mask & X.PointerMotionMask and (confine or not minor))
            self.pending[client, sequence] = (None, xid if relative else 0, bool(confine), 1)
        elif opcode == self.xi and minor == XI_UNGRAB_DEVICE and len(data) >= 12:
            self.active.pop((client, struct.unpack_from(wire + 'H', data, 8)[0]), None)
        elif opcode == self.xi and minor == XI_GRAB_DEVICE and len(data) >= 28:
            xid = struct.unpack_from(wire + 'I', data, 4)[0]
            device = struct.unpack_from(wire + 'H', data, 16)[0]
            raw_motion = bool(data[26] & (1 << 1))
            motion = raw_motion or (not data[20] and bool(data[24] & (1 << 6)))
            self.pending[client, sequence] = (device, xid if motion else 0, raw_motion, 8)

    def windows(self):
        with self.lock:
            return {xid for (client, _), (xid, explicit) in self.active.items()
                    if explicit or (client, xid) in self.hidden or (client, self.root) in self.hidden}

    def close(self):
        if self.context is None:
            return
        with suppress(error.XError, error.DisplayError, OSError):
            self.control.record_disable_context(self.context)
            self.control.sync()
            self.thread.join(timeout=.3)
            self.control.record_free_context(self.context)
            self.control.flush()
