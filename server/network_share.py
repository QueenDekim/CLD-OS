"""Mount one user-selected GVfs location on the CLD session bus."""
import json
import os
from pathlib import Path
import sys
import time
from urllib.parse import quote

from gi.repository import Gio, GLib


def connect(data):
    scheme, host, port = data['endpoint']
    folder = data.get('folder', '').strip('/')
    if '..' in folder.split('/') or '\0' in folder:
        raise ValueError('Invalid share path')
    user = data.get('username', '')
    if scheme == 'smb' and not folder:
        # List disk shares without mounting one or reusing a cached guest mount.
        import smbc
        domain = data.get('domain', '')
        def credentials(server, share, workgroup, *_):
            return domain or workgroup or '', user or 'guest', data.get('password', '')
        client = smbc.Context(auth_fn=credentials)
        client.optionNoAutoAnonymousLogin = bool(user)
        client.port = port
        try:
            entries = client.opendir(f'smb://{host}/').getdents()
        except PermissionError:
            return {'auth': True}
        names = [entry.name for entry in entries if entry.smbc_type == smbc.FILE_SHARE
                 and not entry.name.endswith('$')]
        return {'shares': sorted(names, key=str.casefold)}
    account = quote(user, safe='') + '@' if user else ''
    target = Gio.File.new_for_uri(f'{scheme}://{account}{host}:{port}/' + quote(folder))
    loop = GLib.MainLoop()
    operation = Gio.MountOperation()
    operation.set_password_save(Gio.PasswordSave.NEVER)
    error = []
    prompted = False

    def password(op, message, default_user, domain, flags):
        nonlocal prompted
        if prompted or (not user and not flags & Gio.AskPasswordFlags.ANONYMOUS_SUPPORTED):
            op.reply(Gio.MountOperationResult.ABORTED)
            return
        prompted = True
        op.set_anonymous(not user)
        if user:
            op.set_username(user)
            op.set_domain(data.get('domain') or domain or '')
            op.set_password(data.get('password', ''))
        op.reply(Gio.MountOperationResult.HANDLED)

    def done(file, result):
        try:
            file.mount_enclosing_volume_finish(result)
        except GLib.Error as exc:
            if not exc.matches(Gio.io_error_quark(), Gio.IOErrorEnum.ALREADY_MOUNTED):
                error.append(exc.message)
        loop.quit()

    operation.connect('ask-password', password)
    operation.connect('ask-question', lambda op, *_: op.reply(Gio.MountOperationResult.ABORTED))
    target.mount_enclosing_volume(Gio.MountMountFlags.NONE, operation, None, done)
    loop.run()
    if error:
        return {'error': error[0]}
    if scheme == 'afp' and not folder:
        listing = target.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, None)
        shares = [item.get_name() for item in listing if not item.get_name().endswith('$')]
        return {'shares': sorted(shares, key=str.casefold)}
    # The FUSE bridge can register a moment after the backend completes.
    root = Path(os.environ['XDG_RUNTIME_DIR']) / 'gvfs'
    for _ in range(20):
        path = target.get_path()
        if path and Path(path).is_relative_to(root) and Path(path).is_dir():
            return {'path': path}
        time.sleep(.05)
    return {'error': 'GVfs FUSE mount unavailable'}


if __name__ == '__main__':
    try:
        print(json.dumps(connect(json.load(sys.stdin))))
    except (ValueError, OSError, GLib.Error) as exc:
        print(json.dumps({'error': str(exc)[:400]}))
