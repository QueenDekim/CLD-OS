"""Read CPU time for the host and group logical processors by physical core."""

from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=8)
def core_groups(cpus):
    groups = {}
    for cpu in cpus:
        topology = Path(f'/sys/devices/system/cpu/cpu{cpu}/topology/core_cpus_list')
        try:
            siblings = topology.read_text().strip() or str(cpu)
        except OSError:
            siblings = str(cpu)
        groups.setdefault(siblings, []).append(cpu)
    return tuple(tuple(group) for group in groups.values())


def counters(fields):
    ticks = [int(value) for value in fields[:8]]
    return {'total': sum(ticks), 'idle': sum(ticks[3:5])}


def cpu_snapshot():
    logical = {}
    with Path('/proc/stat').open() as source:
        aggregate = counters(next(source).split()[1:])
        for line in source:
            name, *fields = line.split()
            if not name.startswith('cpu') or not name[3:].isdecimal():
                break
            logical[int(name[3:])] = counters(fields)
    aggregate['cores'] = [
        {'threads': threads, 'total': sum(logical[cpu]['total'] for cpu in threads),
         'idle': sum(logical[cpu]['idle'] for cpu in threads)}
        for threads in core_groups(tuple(logical))
    ]
    return aggregate
