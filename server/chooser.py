"""FileChooser portal backend for the private CLD/OS session bus."""

import os
from pathlib import Path
import secrets
import time

from gi.repository import Gio, GLib

NAME = 'org.freedesktop.impl.portal.desktop.cld'
PATH = '/org/freedesktop/portal/desktop'
INTERFACE = 'org.freedesktop.impl.portal.FileChooser'
XML = '<node><interface name="' + INTERFACE + '">' + ''.join(f'''<method name="{method}">
  <arg type="o" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/>
  <arg type="s" direction="in"/><arg type="a{{sv}}" direction="in"/>
  <arg type="u" direction="out"/><arg type="a{{sv}}" direction="out"/>
</method>''' for method in ('OpenFile', 'SaveFile', 'SaveFiles')) + '</interface></node>'
REQUEST = '<node><interface name="org.freedesktop.impl.portal.Request"><method name="Close"/></interface></node>'


def local_name(value):
    return bool(value and value not in ('.', '..') and '/' not in value and '\0' not in value)


class FileChooser:
    def __init__(self, connection):
        self.connection = connection
        self.pending = {}
        self.node = Gio.DBusNodeInfo.new_for_xml(XML)
        self.request = Gio.DBusNodeInfo.new_for_xml(REQUEST)
        connection.register_object(PATH, self.node.interfaces[0], self.open, None, None)
        connection.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RequestName',
                             GLib.Variant('(su)', (NAME, 4)), None, Gio.DBusCallFlags.NONE, 1000, None)

    def open(self, connection, sender, path, interface, method, parameters, invocation):
        handle, app, _, title, options = parameters.unpack()
        self.expire()
        if len(self.pending) >= 12 or any(entry['handle'] == handle for entry in self.pending.values()):
            invocation.return_value(GLib.Variant('(ua{sv})', (2, {})))
            return
        directory = method == 'SaveFiles' or (method == 'OpenFile' and options.get('directory', False))
        folder = os.fsdecode(bytes(options.get('current_folder', [])).rstrip(b'\0'))
        if not folder and options.get('current_file'):
            folder = str(Path(os.fsdecode(bytes(options['current_file']).rstrip(b'\0'))).parent)
        if not Path(folder).is_absolute() or not Path(folder).is_dir():
            folder = os.environ['HOME']
        filters = options.get('filters', [])[:50]
        code = secrets.token_urlsafe(15)
        request = {'id': code, 'title': title[:200], 'app': app[:160], 'folder': folder, 'directory': directory,
                   'multiple': method == 'OpenFile' and options.get('multiple', False), 'save': method == 'SaveFile',
                   'name': options.get('current_name', '')[:255], 'accept': options.get('accept_label', '').replace('_', ''),
                   'filters': filters, 'filterIndex': filters.index(options['current_filter'])
                   if options.get('current_filter') in filters else 0}

        def close(_connection, caller, _path, _interface, _method, _parameters, reply):
            if caller != sender:
                reply.return_dbus_error('org.freedesktop.DBus.Error.AccessDenied', 'Request belongs to another client')
                return
            reply.return_value(None)
            self.finish(code, 1)

        registration = connection.register_object(handle, self.request.interfaces[0], close, None, None)
        self.pending[code] = {'request': request, 'handle': handle, 'registration': registration, 'invocation': invocation,
                              'expires': time.monotonic() + 900, 'method': method, 'options': options, 'filters': filters}

    def expire(self):
        now = time.monotonic()
        for code, entry in list(self.pending.items()):
            if entry['expires'] <= now:
                self.finish(code, 1)

    def finish(self, code, response, results=None):
        entry = self.pending.pop(code)
        self.connection.unregister_object(entry['registration'])
        entry['invocation'].return_value(GLib.Variant('(ua{sv})', (response, results or {})))

    def perform(self, action, data):
        self.expire()
        if action == 'list':
            return [entry['request'] for entry in self.pending.values()]
        code = data['id']
        if code not in self.pending:
            return None
        entry = self.pending[code]
        if action == 'cancel':
            self.finish(code, 1)
            return None
        if action != 'select':
            raise ValueError('Неизвестное действие диалога')
        paths = data.get('paths')
        request = entry['request']
        if not isinstance(paths, list) or not 1 <= len(paths) <= (512 if request['multiple'] else 1):
            raise ValueError('Выберите файл или папку')
        selected = []
        for raw in paths:
            candidate = Path(raw)
            if not candidate.is_absolute() or (request['directory'] and not candidate.is_dir()) or (
                    request['save'] and (not local_name(candidate.name) or not candidate.parent.is_dir() or candidate.is_dir())) or (
                    not request['save'] and not request['directory'] and not candidate.is_file()):
                raise ValueError('Выберите файл или папку')
            selected.append(candidate)
        if entry['method'] == 'SaveFiles':
            directory = selected[0]
            names = [os.fsdecode(bytes(raw).rstrip(b'\0')) for raw in entry['options'].get('files', [])]
            selected = []
            for name in names:
                if not local_name(name):
                    raise ValueError('Недопустимое имя файла')
                path = directory / name
                sequence = 1
                while path.exists() or path in selected:
                    path = directory / f'{Path(name).stem} ({sequence}){Path(name).suffix}'
                    sequence += 1
                selected.append(path)
        results = {'uris': GLib.Variant('as', [path.as_uri() for path in selected])}
        filter_index = data.get('filterIndex', 0)
        if isinstance(filter_index, int) and 0 <= filter_index < len(entry['filters']):
            results['current_filter'] = GLib.Variant('(sa(us))', entry['filters'][filter_index])
        if choices := entry['options'].get('choices'):
            results['choices'] = GLib.Variant('a(ss)', [(identifier, initial) for identifier, _, _, initial in choices])
        self.finish(code, 0, results)
