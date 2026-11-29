"""Follow the journal using the logged-in account's systemd permissions."""

import contextlib
import json
import os
import secrets
import subprocess

from system_inventory import service_name


class JournalFeeds:
    def __init__(self):
        self.feeds = {}

    def close(self, identifier):
        feed = self.feeds.pop(identifier, None)
        if not feed:
            return
        process, _ = feed
        with contextlib.suppress(ProcessLookupError):
            process.kill()
        process.stdout.close()
        process.wait(timeout=2)

    def close_all(self):
        for identifier in list(self.feeds):
            self.close(identifier)

    def call(self, action, data):
        if action == 'open':
            unit = data.get('unit')
            arguments = ['journalctl', '-q', '--no-pager', '--follow', '-n', '250', '-o', 'json',
                         '--output-fields=__CURSOR,__REALTIME_TIMESTAMP,PRIORITY,_SYSTEMD_UNIT,_SYSTEMD_USER_UNIT,SYSLOG_IDENTIFIER,_COMM,MESSAGE']
            if unit is not None:
                arguments.extend(['--unit', service_name(unit)])
            process = subprocess.Popen(arguments, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                       stderr=subprocess.DEVNULL)
            os.set_blocking(process.stdout.fileno(), False)
            identifier = secrets.token_hex(16)
            self.feeds[identifier] = (process, b'')
            return identifier
        identifier = data['id']
        if action == 'close':
            self.close(identifier)
            return None
        if action != 'read':
            raise ValueError('Неизвестная операция журнала')
        process, pending = self.feeds[identifier]
        try:
            chunk = os.read(process.stdout.fileno(), 65536)
        except BlockingIOError:
            return []
        if not chunk:
            raise ValueError('Журнал недоступен для этой учётной записи')
        *lines, pending = (pending + chunk).split(b'\n')
        if len(pending) > 65536:
            pending = b''
        self.feeds[identifier] = (process, pending)
        rows = []
        for line in lines:
            with contextlib.suppress(ValueError, KeyError, TypeError):
                record = json.loads(line)
                message = record.get('MESSAGE')
                if isinstance(message, list):
                    message = bytes(message).decode('utf-8', errors='replace')
                rows.append(dict(id=record['__CURSOR'], time=int(record['__REALTIME_TIMESTAMP']) // 1000,
                                 priority=int(record.get('PRIORITY', '6')),
                                 unit=record.get('_SYSTEMD_UNIT') or record.get('_SYSTEMD_USER_UNIT') or '',
                                 source=record.get('SYSLOG_IDENTIFIER') or record.get('_COMM') or '',
                                 message=message if isinstance(message, str) else ''))
        return rows
