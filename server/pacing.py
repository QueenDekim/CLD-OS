"""Frame pacing for the native renderer and browser stream."""

from pathlib import Path

FPS_LIMIT = 30


def application_pacing():
    if not Path('/usr/bin/mangohud').is_file():
        return {}
    return {
        'MANGOHUD': '1',
        'MANGOHUD_CONFIG': f'fps_limit={FPS_LIMIT},no_display',
        # Debian's loader expands $LIB to the launching executable's architecture.
        'LD_PRELOAD': '/usr/$LIB/mangohud/libMangoHud.so',
    }
