"""Probe hardware streaming without relying on physical GPU device names."""

from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
import gpu


listing = '\n'.join(' V..... ' + name for name in (
    'libx264', 'libx264rgb', 'h264_nvenc', 'h264_vaapi', 'h264_qsv', 'h264_amf', 'h264_v4l2m2m'))
with TemporaryDirectory() as home, patch('gpu.subprocess.check_output', return_value=listing), \
        patch('gpu.Path.glob', return_value=[]), patch('gpu.VideoEncoder') as encoder:
    configs = list(gpu.candidates())
    assert configs[0] == gpu.NVENC
    assert [c.outputs[c.outputs.index('-c:v') + 1] for c in configs] == [
        'h264_nvenc', 'h264_vaapi', 'h264_qsv', 'h264_amf', 'h264_v4l2m2m']
    encoder.return_value.encode.side_effect = [OSError(), TimeoutError(), b'frame']
    settings = gpu.StreamSettings(home)
    assert settings.get() == {'available': True, 'enabled': True}
    assert settings.encoder() == configs[2]
    assert encoder.return_value.close.call_count == 3
    settings.set(False)
    assert settings.encoder() is gpu.SOFTWARE
    encoder.return_value.encode.side_effect = OSError()
    settings = gpu.StreamSettings(home)
    assert settings.get() == {'available': False, 'enabled': False}
    assert settings.encoder() is gpu.SOFTWARE

with patch('gpu.subprocess.check_output', side_effect=FileNotFoundError()):
    assert not list(gpu.candidates())
