"""Local administration for an installed CLD/OS service."""

import argparse
import json
import os
from pathlib import Path
import pwd
import subprocess
import sys

from service_config import apply, command, effective, pending, restart, snapshot, stage, status, validate


def allow_user(name, admin):
    account = pwd.getpwnam(name)
    if not 1000 <= account.pw_uid < 60000 or account.pw_shell.endswith(('/false', 'nologin')):
        raise ValueError('Choose a non-system Linux login account')
    command('usermod', '-aG', effective()['login_group'], '--', name)
    if admin:
        command('usermod', '-aG', 'cld-os-admin', '--', name)


def parser():
    root = argparse.ArgumentParser(prog='cld-os', description=__doc__)
    version = Path(__file__).with_name('VERSION')
    root.add_argument('--version', action='version', version=version.read_text().strip() if version.exists() else 'source checkout')
    commands = root.add_subparsers(dest='command', required=True)
    commands.add_parser('status', help='show systemd service states')
    commands.add_parser('apply', help='apply staged settings and verify the listener')
    for verb in ('start', 'stop', 'restart'):
        commands.add_parser(verb, help=f'{verb} CLD/OS')
    init = commands.add_parser('init', help='initialize TLS, grant access, and enable the service')
    init.add_argument('--user', required=True)
    init.add_argument('--admin', action='store_true')
    access = commands.add_parser('allow-user', help='grant access to a Linux account')
    access.add_argument('user')
    access.add_argument('--admin', action='store_true')
    config = commands.add_parser('config', help='inspect, stage or validate service settings')
    config_commands = config.add_subparsers(dest='action', required=True)
    config_commands.add_parser('show')
    config_commands.add_parser('validate')
    update = config_commands.add_parser('set', help='stage setting changes')
    for name in ('origin', 'additional_origins', 'bind', 'port', 'tls_cert', 'tls_key', 'store_url', 'login_group'):
        update.add_argument('--' + name.replace('_', '-'))
    return root


def main():
    args = parser().parse_args()
    if args.command != 'status' and os.geteuid() != 0:
        raise ValueError('Run this command using sudo')
    if args.command == 'status':
        print(json.dumps(status(), indent=2))
    elif args.command == 'config':
        if args.action == 'show':
            print(json.dumps(snapshot(), indent=2))
        elif args.action == 'validate':
            validate(pending() or effective())
            print('Configuration is valid.')
        else:
            updates = {key: value for key, value in vars(args).items() if key not in ('command', 'action') and value is not None}
            if not updates:
                raise ValueError('Specify at least one setting')
            stage(updates)
            print('Configuration staged. Apply with sudo cld-os apply.')
    elif args.command == 'apply':
        apply()
        print('Configuration applied. Gateway is healthy.')
    elif args.command in ('allow-user', 'init'):
        if args.command == 'init' and effective()['tls_cert'] == '/etc/cld-os/tls/cert.pem':
            command('/bin/sh', str(Path(__file__).with_name('init-local-tls.sh')))
        allow_user(args.user, args.admin)
        if args.command == 'init':
            validate(effective())
            command('systemctl', 'enable', '--now', 'cld-os-admin.socket', 'cld-os.service')
    elif args.command == 'restart':
        restart()
    elif args.command == 'start':
        command('systemctl', 'start', 'cld-os-admin.socket', 'cld-os.service')
    elif args.command == 'stop':
        command('systemctl', 'stop', 'cld-os.service', 'cld-os-broker.service')


if __name__ == '__main__':
    try:
        main()
    except (KeyError, ValueError, RuntimeError, OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
