"""StatusNotifier tray host for applications using the private session bus."""

from contextlib import suppress
import time

from gi.repository import Gio, GLib
from PIL import Image

from xsurfaces import png_url


WATCHERS = ('org.kde.StatusNotifierWatcher', 'org.freedesktop.StatusNotifierWatcher')
ITEMS = ('org.kde.StatusNotifierItem', 'org.freedesktop.StatusNotifierItem')
PATH = '/StatusNotifierWatcher'
DBUS = 'org.freedesktop.DBus'
MENU = 'com.canonical.dbusmenu'
XML = '<node>' + ''.join(f'''<interface name="{name}">
  <method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
  <method name="RegisterStatusNotifierHost"><arg type="s" direction="in"/></method>
  <property name="ProtocolVersion" type="i" access="read"/>
  <property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
  <property name="RegisteredStatusNotifierItems" type="as" access="read"/>
  <signal name="StatusNotifierItemRegistered"><arg type="s"/></signal>
  <signal name="StatusNotifierItemUnregistered"><arg type="s"/></signal>
  <signal name="StatusNotifierHostRegistered"/>
</interface>''' for name in WATCHERS) + '</node>'


class StatusNotifier:
    def __init__(self, address, icons):
        self.icons = icons
        self.items = {}
        self.info = {}
        self.connection = Gio.DBusConnection.new_for_address_sync(address,
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
        self.node = Gio.DBusNodeInfo.new_for_xml(XML)
        for interface in self.node.interfaces:
            self.connection.register_object(PATH, interface, self.register, self.property, None)
        for name in WATCHERS:
            self.call(DBUS, '/org/freedesktop/DBus', DBUS, 'RequestName', GLib.Variant('(su)', (name, 4)))
        self.connection.signal_subscribe(DBUS, DBUS, 'NameOwnerChanged', '/org/freedesktop/DBus', None,
                                         Gio.DBusSignalFlags.NONE, self.owner_changed, None)

    def call(self, bus, path, interface, method, parameters=None):
        return self.connection.call_sync(bus, path, interface, method, parameters, None,
                                         Gio.DBusCallFlags.NO_AUTO_START, 220, None).unpack()

    def register(self, connection, sender, path, interface, method, parameters, invocation):
        try:
            if method == 'RegisterStatusNotifierItem':
                value, = parameters.unpack()
                bus, item_path = (sender, value) if value.startswith('/') else (value, '/StatusNotifierItem')
                if not Gio.dbus_is_name(bus) or not GLib.Variant.is_object_path(item_path) or len(self.items) >= 48:
                    raise ValueError('Invalid status notifier item')
                owner, = self.call(DBUS, '/org/freedesktop/DBus', DBUS, 'GetNameOwner', GLib.Variant('(s)', (bus,)))
                if owner != sender:
                    raise ValueError('Status notifier owner mismatch')
                key = f'{bus}{item_path}'
                if key not in self.items:
                    self.items[key] = (owner, item_path, interface.replace('Watcher', 'Item'))
                    self.signal('StatusNotifierItemRegistered', key)
            invocation.return_value(None)
        except (GLib.Error, ValueError) as exc:
            invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', str(exc))

    def signal(self, signal, key):
        for name in WATCHERS:
            self.connection.emit_signal(None, PATH, name, signal, GLib.Variant('(s)', (key,)))

    def property(self, connection, sender, path, interface, name):
        return {'ProtocolVersion': GLib.Variant('i', 0), 'IsStatusNotifierHostRegistered': GLib.Variant('b', True),
                'RegisteredStatusNotifierItems': GLib.Variant('as', list(self.items))}.get(name)

    def owner_changed(self, connection, sender, path, interface, signal, parameters, data):
        name, old, new = parameters.unpack()
        if old and not new:
            for key, (owner, item_path, _) in list(self.items.items()):
                if owner == name or key.removesuffix(item_path) == name:
                    self.items.pop(key)
                    self.info.pop(key, None)
                    self.signal('StatusNotifierItemUnregistered', key)

    @staticmethod
    def pump():
        context = GLib.MainContext.default()
        for _ in range(48):
            if not context.iteration(False):
                break

    def item(self, key):
        now = time.monotonic()
        if key in self.info and self.info[key][0] > now - 1:
            _, properties, icon, name = self.info[key]
            return properties, icon, name
        bus, path, registered = self.items[key]
        properties, icon, name = {}, None, registered
        for namespace in dict.fromkeys([registered, *ITEMS]):
            with suppress(GLib.Error):
                data, = self.call(bus, path, 'org.freedesktop.DBus.Properties', 'GetAll', GLib.Variant('(s)', (namespace,)))
                if data:
                    properties, name = data, namespace
                    break
        icon_name = properties.get('AttentionIconName') if properties.get('Status') == 'NeedsAttention' else None
        if icon_name := icon_name or properties.get('IconName'):
            icon = self.icons.get(icon_name)
        if not icon:
            pixmaps = [(width, height, raw) for width, height, raw in properties.get('IconPixmap', ())
                       if 0 < width <= 256 and 0 < height <= 256 and len(raw) == width * height * 4]
            if pixmaps:
                width, height, raw = min(pixmaps, key=lambda item: abs(item[0] - 24) + abs(item[1] - 24))
                rgba = bytearray(raw)
                alpha = rgba[::4]
                rgba[::4], rgba[1::4], rgba[2::4], rgba[3::4] = rgba[1::4], rgba[2::4], rgba[3::4], alpha
                image = Image.frombytes('RGBA', (width, height), bytes(rgba))
                image.thumbnail((24, 24))
                icon = png_url(image)
        self.info[key] = (now, properties, icon, name)
        return properties, icon, name

    def list(self):
        self.pump()
        result = []
        for key in list(self.items)[:24]:
            properties, icon, _ = self.item(key)
            if properties and properties.get('Status') != 'Passive':
                result.append({'id': key, 'title': (properties.get('Title') or properties.get('Id') or 'Приложение')[:128], 'icon': icon})
        return result

    def pointer(self, key, button, x, y):
        properties, _, interface = self.item(key)
        bus, path, _ = self.items[key]
        if button == 3 or properties.get('ItemIsMenu'):
            if (menu := properties.get('Menu')) and menu != '/':
                with suppress(GLib.Error):
                    self.call(bus, menu, MENU, 'AboutToShow', GLib.Variant('(i)', (0,)))
                with suppress(GLib.Error):
                    _, layout = self.call(bus, menu, MENU, 'GetLayout', GLib.Variant('(iias)', (0, 4, [])))
                    return {'menu': self.menu(layout[2])}
            method = 'ContextMenu'
        else:
            method = 'SecondaryActivate' if button == 2 else 'Activate'
        self.call(bus, path, interface, method, GLib.Variant('(ii)', (x, y)))
        return None

    def menu(self, children, depth=0):
        result = []
        if depth >= 4:
            return result
        for variant in children[:64]:
            identifier, attrs, nested = variant.unpack() if isinstance(variant, GLib.Variant) else variant
            if not attrs.get('visible', True):
                continue
            if attrs.get('type') == 'separator':
                result.append('divider')
            elif label := attrs.get('label'):
                result.append({'id': identifier, 'label': label.replace('_', '')[:128], 'disabled': not attrs.get('enabled', True),
                               'children': self.menu(nested, depth + 1)})
        return result

    def select(self, key, identifier):
        properties, _, _ = self.item(key)
        bus, _, _ = self.items[key]
        return self.call(bus, properties['Menu'], MENU, 'Event', GLib.Variant('(isvu)',
                         (int(identifier), 'clicked', GLib.Variant('i', 0), 0)))

    def close(self):
        with suppress(GLib.Error):
            self.connection.close_sync(None)
