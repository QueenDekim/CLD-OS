"""Resolve an account's freedesktop application icons to small PNGs."""

import base64
from configparser import ConfigParser, Error as ConfigError
from functools import lru_cache
from pathlib import Path

import gi

gi.require_version('Gtk', '3.0')
gi.require_version('GdkPixbuf', '2.0')
from gi.repository import GdkPixbuf, Gio, GLib, Gtk


class AppIcons:
    def __init__(self, home):
        config = ConfigParser(interpolation=None)
        try:
            config.read(Path(home) / '.config/gtk-3.0/settings.ini', encoding='utf-8')
            preferred = config.get('Settings', 'gtk-icon-theme-name', fallback='')
        except (ConfigError, OSError, UnicodeError):
            preferred = ''
        self.themes = []
        for name in dict.fromkeys(filter(None, [preferred, 'hicolor', 'Adwaita', 'breeze'])):
            theme = Gtk.IconTheme.new()
            for export in (Path(home) / '.local/share/flatpak/exports/share/icons',
                           Path('/var/lib/flatpak/exports/share/icons')):
                theme.append_search_path(str(export))
            theme.set_custom_theme(name)
            self.themes.append(theme)

    @lru_cache(maxsize=512)
    def get(self, serialized):
        if not serialized:
            return None
        try:
            icon = Gio.Icon.new_for_string(serialized)
            if isinstance(icon, Gio.FileIcon):
                path = icon.get_file().get_path()
            else:
                path = next((info.get_filename() for theme in self.themes
                             if (info := theme.lookup_by_gicon(icon, 32, Gtk.IconLookupFlags.FORCE_SIZE))), None)
            if path and Path(path).is_file() and Path(path).stat().st_size <= 4 * 1024 * 1024:
                pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, 32, 32, True)
                ok, png = pixbuf.save_to_bufferv('png', [], [])
                if ok:
                    return 'data:image/png;base64,' + base64.b64encode(png).decode('ascii')
        except (GLib.Error, OSError, TypeError):
            pass
        return None
