"""Original screen savers verified with the browser's Win32 emulator."""

from pathlib import Path


FILES = Path('/usr/local/share/cld-os/screensavers')
RUNTIME = FILES / 'runtime'
NAMES = {
    'scrnsave.scr': 'Blank',
    'ssbezier.scr': 'Beziers',
    'ssmarque.scr': 'Marquee',
    'ssmyst.scr': 'Mystify',
    'ssstars.scr': 'Starfield',
}


def executable(name):
    if name not in NAMES:
        return None
    path = FILES / name
    return path if path.is_file() and not path.is_symlink() else None


def catalog():
    available = (RUNTIME / 'index.html').is_file()
    return {'available': available, 'entries': [
        {'id': name, 'name': title} for name, title in NAMES.items() if executable(name)
    ] if available else []}
