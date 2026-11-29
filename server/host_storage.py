"""Disk inventory, health data and per-device traffic counters for Disk Monitor."""

import json
import math
from pathlib import Path
import re
import shutil
import time


def disk_kind(device, smart=None):
    smart = smart or {}
    transport = str(device.get('tran') or '').lower()
    form = (smart.get('form_factor') or {}).get('name')
    if device.get('rota') or smart.get('rotation_rate', 0):
        return 'Hard drive'
    if transport == 'nvme' or device['name'].startswith('/dev/nvme') or 'nvme_smart_health_information_log' in smart:
        return 'M.2 NVMe SSD' if form == 'M.2' else 'NVMe SSD'
    if form == 'M.2':
        return 'M.2 SATA SSD' if transport == 'sata' else 'M.2 SSD'
    return {'sata': 'SATA SSD', 'ata': 'ATA SSD', 'sas': 'SAS SSD', 'usb': 'USB storage',
            'mmc': 'Flash storage'}.get(transport, 'Solid-state storage')


def smart_health(data):
    status = (data.get('smart_status') or {}).get('passed')
    nvme = data.get('nvme_smart_health_information_log') or {}
    used = nvme.get('percentage_used')
    endurance = (data.get('endurance_used') or {}).get('current_percent')
    if type(used) is not int:
        used = endurance
    if status is False or nvme.get('critical_warning', 0):
        return 0
    if type(used) is int:
        return min(100, max(0, 100 - used))
    attributes = (data.get('ata_smart_attributes') or {}).get('table', [])
    if data.get('rotation_rate', 0):
        sectors = {item.get('id'): item.get('raw', {}).get('value') for item in attributes}
        if all(type(sectors.get(key)) is int for key in (5, 197, 198)):
            # Pending and uncorrectable counts can describe the same sectors.
            faults = sectors[5] + max(sectors[197], sectors[198])
            return max(1, 100 - round(8 * math.log2(1 + max(0, faults))))
    for item in attributes:
        bx500 = item.get('id') == 202 and re.fullmatch(r'CT\d+BX500SSD1', data.get('model_name') or '')
        if bx500 or item.get('name') in ('SSD_Life_Left', 'Percent_Lifetime_Remain', 'Media_Wearout_Indicator'):
            remaining = item.get('value')
            if type(remaining) is int and 0 <= remaining <= 100:
                return remaining
    return None


def disk_action(payload, execute):
    action = payload['action']
    if action == 'list':
        devices = json.loads(execute('lsblk', '-e', '7', '-l', '-J', '-p',
                                     '-o', 'NAME,TYPE,SIZE,FSTYPE,FSUSE%,MOUNTPOINTS,MODEL,ROTA,TRAN'))['blockdevices']
        return {'rows': [{'id': row['name'], 'values': [row[key] or '' for key in ('name', 'type', 'size', 'fstype', 'fsuse%')]
                          + [', '.join(value for value in row['mountpoints'] or [] if value),
                             row['model'] or '', disk_kind(row) if row['type'] == 'disk' else '']}
                         for row in devices][:150]}
    device = payload.get('target')
    if not isinstance(device, str) or not re.fullmatch(r'/dev/[A-Za-z][A-Za-z0-9_-]{0,63}', device):
        raise ValueError('Select a physical disk')
    kernel = Path(device).name
    node = Path('/sys/block') / kernel
    if kernel.startswith(('loop', 'ram', 'zram')) or not node.exists() or not Path(device).is_block_device():
        raise ValueError('Select a physical disk')
    if action == 'activity':
        fields = list(map(int, (node / 'stat').read_text().split()))
        return {'sample': {'read': fields[2] * 512, 'write': fields[6] * 512, 'time': time.monotonic()}}
    if action == 'smart':
        tool = shutil.which('smartctl')
        if not tool:
            return {'missing': 'smartmontools'}
        data = json.loads(execute(tool, '-a', '--json=o', device, allow_failure=True))
        nvme = data.get('nvme_smart_health_information_log') or {}
        sensors = {key: value for key, value in nvme.items() if key.startswith('temperature_sensor_') and type(value) is int}
        temperature = (data.get('temperature') or {}).get('current', nvme.get('temperature'))
        if type(temperature) is int:
            sensors = {'temperature': temperature, **sensors}
        for name, item in (data.get('scsi_environmental_reporting') or {}).items():
            if isinstance(item, dict) and type(item.get('temperature')) is int:
                sensors[name] = item['temperature']
        details = json.loads(execute('lsblk', '-d', '-J', '-p', '-o', 'NAME,ROTA,TRAN', device))['blockdevices'][0]
        attributes = (data.get('ata_smart_attributes') or {}).get('table', [])
        defects = {str(item['id']): item['raw']['value'] for item in attributes if item.get('id') in (5, 197, 198)
                   and type(item.get('raw', {}).get('value')) is int} if details.get('rota') else {}
        report = '\n'.join((data.get('smartctl') or {}).get('output', []))[-15000:]
        return {'health': smart_health(data), 'passed': (data.get('smart_status') or {}).get('passed'),
                'kind': disk_kind(details, data), 'sensors': sensors, 'defects': defects,
                'hours': (data.get('power_on_time') or {}).get('hours', nvme.get('power_on_hours')),
                'report': report, 'text': report}
    raise ValueError('Unsupported disk operation')
