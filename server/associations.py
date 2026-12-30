"""Edit file associations through GIO as the logged-in Linux user."""

import re
import json
from pathlib import Path
from service_config import atomic

from gi.repository import Gio


def search(query, registered):
    if not isinstance(query, str) or len(query) > 128 or '\0' in query:
        raise ValueError('Некорректный поисковый запрос')
    query = query.strip().casefold()
    preferred = query if query in registered else None
    if re.fullmatch(r'\.?[a-z0-9][a-z0-9._+-]{0,31}', query):
        mime, uncertain = Gio.content_type_guess(f'file.{query.lstrip(".")}', None)
        if not uncertain and mime in registered:
            preferred = mime
    if not query:
        types = sorted(registered)
    else:
        types = [mime for mime in sorted(registered) if mime != preferred and
                 (query in mime.casefold() or query in Gio.content_type_get_description(mime).casefold())]
        if preferred:
            types.insert(0, preferred)
    return [{'mime': mime, 'description': Gio.content_type_get_description(mime)} for mime in types]


def associations(action, data):
    folder = Path.home() / '.local/share/cld-os/handlers'
    def handler(mime):
        if not isinstance(mime, str) or not re.fullmatch(r'[\w.+-]+/[\w.+-]+', mime):
            raise ValueError('Invalid MIME type')
        return folder / mime.replace('/', '@')
    if action == 'resolve':
        file = Gio.File.new_for_path(data['path'])
        mime = file.query_info('standard::content-type', Gio.FileQueryInfoFlags.NONE, None).get_content_type()
        path = handler(mime)
        if not path.exists():
            return None
        identifier = json.loads(path.read_text())
        if identifier.startswith(('store:', 'studio:')):
            return identifier
        native = Gio.AppInfo.get_default_for_type(mime, False)
        return native.get_id() if native else None
    registered = set(Gio.content_types_get_registered())
    if action == 'search':
        return search(data.get('query', ''), registered)
    mime = data.get('mime')
    if not isinstance(mime, str) or mime not in registered:
        raise ValueError('Неизвестный тип файла')
    if action not in ('get', 'set'):
        raise ValueError('Недопустимая операция с ассоциациями')

    current = Gio.AppInfo.get_default_for_type(mime, False)
    apps = {app.get_id(): app for app in [*Gio.AppInfo.get_all(), current]
            if isinstance(app, Gio.DesktopAppInfo) and app.get_id() and (app.should_show() or app == current)
            and (app.supports_files() or app.supports_uris())}
    path = handler(mime)
    if action == 'set':
        identifier = data.get('desktopId')
        if not isinstance(identifier, str):
            raise ValueError('Invalid application')
        if identifier in apps:
            if not apps[identifier].set_as_default_for_type(mime):
                raise ValueError('Не удалось сохранить ассоциацию')
            current = apps[identifier]
        elif not re.fullmatch(r'(store|studio):[a-z0-9._-]{1,128}', identifier):
            raise ValueError('Программа не найдена')
        folder.mkdir(parents=True, mode=0o700, exist_ok=True)
        atomic(path, json.dumps(identifier), 0o600)
    selected = json.loads(path.read_text()) if path.exists() else None
    if selected in apps:
        # GIO also reflects changes made outside CLD/OS.
        selected = current.get_id() if current else None
    return {'mime': mime, 'selected': selected,
            'current': {'id': current.get_id(), 'name': current.get_display_name()} if current else None,
            'apps': sorted(({'id': key, 'name': app.get_display_name()} for key, app in apps.items()),
                           key=lambda app: (app['name'].casefold(), app['id']))}
