from pathlib import Path

import gi
from gi.repository import Gio, GLib


connection = Gio.bus_get_sync(Gio.BusType.SESSION, None)
node = Gio.DBusNodeInfo.new_for_xml('''<node>
<interface name="org.kde.StatusNotifierItem">
  <property name="Title" type="s" access="read"/>
  <property name="Status" type="s" access="read"/>
  <property name="IconName" type="s" access="read"/>
  <property name="Menu" type="o" access="read"/>
</interface>
<interface name="com.canonical.dbusmenu">
  <method name="GetLayout"><arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="as" direction="in"/>
    <arg type="u" direction="out"/><arg type="(ia{sv}av)" direction="out"/></method>
  <method name="Event"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="u" direction="in"/></method>
</interface></node>''')


def prop(connection, sender, path, interface, key):
    return {'Title': GLib.Variant('s', 'CLD Indicator Fixture'), 'Status': GLib.Variant('s', 'Active'),
            'IconName': GLib.Variant('s', 'filezilla'), 'Menu': GLib.Variant('o', '/TrayMenu')}[key]


def menu(connection, sender, path, interface, method, parameters, invocation):
    if method == 'GetLayout':
        item = GLib.Variant('(ia{sv}av)', (1, {'label': GLib.Variant('s', 'Indicator command')}, []))
        invocation.return_value(GLib.Variant('(u(ia{sv}av))', (1, (0, {}, [item]))))
    elif method == 'Event':
        Path.home().joinpath('sni-clicked').write_text(str(parameters.unpack()[0]))
        invocation.return_value(None)


connection.register_object('/StatusNotifierItem', node.interfaces[0], None, prop, None)
connection.register_object('/TrayMenu', node.interfaces[1], menu, None, None)
connection.call_sync('org.kde.StatusNotifierWatcher', '/StatusNotifierWatcher', 'org.kde.StatusNotifierWatcher',
                     'RegisterStatusNotifierItem', GLib.Variant('(s)', ('/StatusNotifierItem',)), None,
                     Gio.DBusCallFlags.NONE, 4500, None)
GLib.MainLoop().run()
