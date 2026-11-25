"""Edit file associations through GIO as the logged-in Linux user."""

import re

from gi.repository import Gio


COMMON_TYPES = ('image/jpeg', 'image/png', 'application/pdf', 'text/plain', 'audio/mpeg',
                'video/mp4', 'application/zip', 'text/html')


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
        types = [mime for mime in COMMON_TYPES if mime in registered]
    else:
        types = [mime for mime in sorted(registered) if mime != preferred and
                 (query in mime.casefold() or query in Gio.content_type_get_description(mime).casefold())][:60]
        if preferred:
            types.insert(0, preferred)
    return [{'mime': mime, 'description': Gio.content_type_get_description(mime)} for mime in types]


def associations(action, data):
    registered = set(Gio.content_types_get_registered())
    if action == 'search':
        return search(data.get('query', ''), registered)
    mime = data.get('mime')
    if not isinstance(mime, str) or mime not in registered:
        raise ValueError('Неизвестный тип файла')
    if action not in ('get', 'set'):
        raise ValueError('Недопустимая операция с ассоциациями')

    current = Gio.AppInfo.get_default_for_type(mime, False)
    apps = {}
    for app in [current, *Gio.AppInfo.get_all_for_type(mime)]:
        if (isinstance(app, Gio.DesktopAppInfo) and app.get_id() and not app.get_boolean('Terminal')
                and (app.supports_files() or app.supports_uris())):
            apps[app.get_id()] = app
    if action == 'set':
        identifier = data.get('desktopId')
        app = apps.get(identifier) if isinstance(identifier, str) else None
        if app is None:
            raise ValueError('Приложение не зарегистрировано для этого типа файла')
        if not app.set_as_default_for_type(mime):
            raise ValueError('Не удалось сохранить ассоциацию')
        current = app

    return {'mime': mime, 'current': {'id': current.get_id(), 'name': current.get_display_name()} if current else None,
            'apps': sorted(({'id': identifier, 'name': app.get_display_name()} for identifier, app in apps.items()),
                           key=lambda app: (app['name'].casefold(), app['id']))}
