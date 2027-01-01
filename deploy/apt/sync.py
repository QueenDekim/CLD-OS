"""Publish the latest successful owner-triggered CLD/OS release."""

import fcntl
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile


STATE = Path('/var/lib/cld-os-apt')
PUBLIC = STATE / 'public'
REPO = 'QueenDekim/CLD-OS'
API = f'https://api.github.com/repos/{REPO}'
PACKAGES = ('cld-os', 'cld-os-wayland')
BOT = 'github-actions[bot]'


def fetch(url):
    return subprocess.check_output([
        'curl', '-fsSL', '--proto', '=https', '--retry', '2', '--max-time', '90',
        '--max-filesize', '67108864', url,
    ])


def field(path, key):
    return subprocess.check_output(['dpkg-deb', '-f', path, key], text=True).strip()


def sync():
    release = json.loads(fetch(f'{API}/releases/latest'))
    tag = release['tag_name']
    if (not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]{12}', tag)
            or release['draft'] or release['prerelease'] or release['author']['login'] != BOT):
        raise ValueError('Unexpected release')

    installed = [field(PUBLIC / f'{name}_amd64.deb', 'Version') for name in PACKAGES]
    if installed == [tag, tag]:
        print('APT is current:', tag)
        return
    for version in installed:
        subprocess.run(['dpkg', '--compare-versions', tag, 'ge', version], check=True)

    runs = json.loads(fetch(f'{API}/actions/workflows/deb.yml/runs?event=push&branch={tag}'))
    if not any(run['head_branch'] == tag and run['head_sha'].startswith(tag.split('-')[1])
               and run['path'] == '.github/workflows/deb.yml'
               and run['actor']['login'] == run['triggering_actor']['login'] == 'QueenDekim'
               and run['conclusion'] == 'success' for run in runs['workflow_runs']):
        raise ValueError(f'No successful owner release workflow for {tag}')

    assets = {a['name']: a for a in release['assets'] if a['uploader']['login'] == BOT}

    def download(filename):
        asset = assets[filename]
        data = fetch(f'https://github.com/{REPO}/releases/download/{tag}/{filename}')
        if asset['digest'] != 'sha256:' + hashlib.sha256(data).hexdigest():
            raise ValueError(f'Invalid asset digest for {filename}')
        return data

    sums = download('SHA256SUMS').decode('ascii').splitlines()
    with tempfile.TemporaryDirectory() as directory:
        packages = []
        for name in PACKAGES:
            path = Path(directory) / f'{name}_{tag}_amd64.deb'
            data = download(path.name)
            if f'{hashlib.sha256(data).hexdigest()}  {path.name}' not in sums:
                raise ValueError(f'Checksum mismatch for {name}')
            path.write_bytes(data)
            if [field(path, k) for k in ('Package', 'Version', 'Architecture')] != [name, tag, 'amd64']:
                raise ValueError(f'Unexpected package metadata for {name}')
            packages.append(path)
        subprocess.run(['sh', Path(__file__).with_name('publish.sh'), *packages], check=True)


if __name__ == '__main__':
    with (STATE / 'sync.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        sync()
