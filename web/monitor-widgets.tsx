import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent, ReactNode } from 'react';
import { Cursor } from '@react95/core/Cursor';
import { Dropdown } from '@react95/core/Dropdown';
import { Button, Frame, TextInput, TitleBar } from './design';
import { errorText, rpc } from './api';
import type { NativeSize } from './api';
import { useUi } from './preferences';
import type { DesktopViewport } from './viewport';

export const widgetTitles = { cpu: 'Загрузка процессора', memory: 'Оперативная память', disk: 'Использование диска',
  http: 'Мониторинг HTTP', icmp: 'Мониторинг ICMP' } as const;
type Widget = keyof typeof widgetTitles;
type Position = { x: number; y: number };
type Monitor = { id: string; kind: Widget; target?: string; position?: Position };
type Changes = Partial<Pick<Monitor, 'target' | 'position'>>;
type ChangeMonitor = (changes: Changes) => Promise<boolean>;
type Usage = { total: number; used: number };
type MemoryUsage = Usage & { breakdown?: Record<'used' | 'free' | 'cached' | 'buffers' | 'shared', number> };
type CpuTicks = { total: number; idle: number };
type CoreTicks = CpuTicks & { threads: number[] };
type Metrics = { cpu: CpuTicks & { cores?: CoreTicks[] }; memory: MemoryUsage };
type CoreUsage = { threads: number[]; load: Sample };
type PiePart = { label: string; amount: number; color: string; description?: string };
type DiskIo = { device: string; read: number; written: number; time: number };
type DiskMetrics = { disks: { path: string; size: number; mounts: string[] }[]; usage: Record<string, Usage | null>;
  io: Record<string, DiskIo> };
type Probe = { ok: boolean; milliseconds?: number; status?: number; missing?: string };
type Sample = number | null;
const colors = { cpu: '#82f073', memory: '#67d7ee', disk: '#eaca63', http: '#ec9ed0', icmp: '#9ba8ff' };
const sampleLimit = 48;
const append = (samples: Sample[], value: Sample) => [...samples.slice(1 - sampleLimit), value];
const percent = ({ used, total }: Usage) => total > 0 ? used * 100 / total : 0;
function cpuPercent(current: CpuTicks, previous?: CpuTicks): Sample {
  if (!previous || current.total <= previous.total) return null;
  const total = current.total - previous.total;
  const idle = current.idle - previous.idle;
  return Math.min(100, Math.max(0, (total - idle) * 100 / total));
}
const percentLabel = (load: Sample | undefined) => load == null ? '—' : Math.round(load) + '%';
const gib = (value: number) => (value / 2 ** 30).toFixed(1);
const grid = 8;
const gridFloor = (value: number) => Math.max(0, Math.floor(value / grid) * grid);
const widgetId = () => crypto.randomUUID().replaceAll('-', '');
const widgetWidth = (viewport: NativeSize) => Math.min(256, gridFloor(viewport.width - 2 * grid));
const widgetHeight: Record<Widget, number> = { cpu: 168, memory: 160, disk: 152, http: 136, icmp: 136 };

function snap(position: Position, viewport: NativeSize, kind: Widget): Position {
  const clamp = (value: number, available: number) => Math.min(gridFloor(available), Math.max(0, Math.round(value / grid) * grid));
  return { x: clamp(position.x, viewport.width - widgetWidth(viewport)), y: clamp(position.y, viewport.height - widgetHeight[kind]) };
}

function placeWidgets(items: Monitor[], viewport: NativeSize) {
  const width = widgetWidth(viewport);
  const placed = new Map<string, Position>();
  const occupied: { position: Position; height: number }[] = [];
  const fits = (x: number, y: number, height: number) =>
    occupied.every(({ position: other, height: h }) => x >= other.x + width + grid || x + width + grid <= other.x
      || y >= other.y + h + grid || y + height + grid <= other.y);
  function place(item: Monitor, position: Position) {
    placed.set(item.id, position);
    occupied.push({ position, height: widgetHeight[item.kind] });
  }
  const saved = items.flatMap(item => item.position ? [{ item, position: item.position }] : [])
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
  for (const { item, position } of saved) {
    const { x, y: start } = snap(position, viewport, item.kind);
    const height = widgetHeight[item.kind];
    if (fits(x, start, height)) {
      place(item, { x, y: start });
      continue;
    }
    for (let y = start + grid; y + height <= viewport.height; y += grid) {
      if (fits(x, y, height)) { place(item, { x, y }); break; }
    }
  }
  for (const item of items) {
    if (placed.has(item.id)) continue;
    const height = widgetHeight[item.kind];
    const right = gridFloor(viewport.width - width - grid);
    let free: Position | undefined;
    for (let x = right; x >= 0 && !free; x -= width + grid) {
      for (let y = grid; y + height <= viewport.height; y += grid) {
        if (fits(x, y, height)) {
          free = { x, y };
          break;
        }
      }
    }
    const available = Math.max(1, Math.floor((viewport.height - height) / 24));
    place(item, free ?? { x: right, y: (placed.size % available) * 24 });
  }
  return placed;
}

export function useMonitorWidgets(viewport: DesktopViewport, notify: (message: string) => void) {
  const { preferences } = useUi();
  const [items, setItems] = useState<Monitor[]>([]);
  const current = useRef(items);
  const queue = useRef(Promise.resolve(true));
  const oldSettings = useRef({ widgets: preferences.widgets, probes: preferences.probes, viewport }).current;
  const load = useCallback(async () => {
    const saved = await rpc<Monitor[] | null>('monitor-widgets', { action: 'list' });
    if (saved) return saved;
    const previous = (Object.keys(widgetTitles) as Widget[]).filter(kind => oldSettings.widgets[kind]).map(kind => ({
      id: widgetId(), kind, target: kind === 'disk' ? '/' : kind === 'http' || kind === 'icmp' ? oldSettings.probes[kind] : undefined,
    }));
    const positions = oldSettings.viewport.compact ? undefined : placeWidgets(previous, oldSettings.viewport);
    return previous.length ? rpc<Monitor[]>('monitor-widgets', { action: 'import',
      items: previous.map(item => ({ ...item, position: positions?.get(item.id) })) }) : [];
  }, [oldSettings]);
  useEffect(() => {
    let active = true;
    queue.current = load().then(saved => {
      if (active) { current.current = saved; setItems(saved); }
      return true;
    }, error => {
      if (active) notify(errorText(error));
      return false;
    });
    return () => { active = false; };
  }, [load, notify]);
  function change(request: () => object) {
    const next = queue.current.then(async () => {
      try {
        const updated = await rpc<Monitor[]>('monitor-widgets', request());
        current.current = updated;
        setItems(updated);
        return true;
      } catch (error) { notify(errorText(error)); return false; }
    });
    queue.current = next;
    return next;
  }
  return { items,
    add(kind: Widget) {
      void change(() => {
        const existing = (kind === 'cpu' || kind === 'memory') && current.current.find(item => item.kind === kind);
        if (existing) return { action: 'remove', id: existing.id };
        const item = { id: widgetId(), kind };
        const position = viewport.compact ? undefined : placeWidgets([...current.current, item], viewport).get(item.id);
        return { action: 'add', item: { ...item, position } };
      });
    },
    remove: (id: string) => change(() => ({ action: 'remove', id })),
    update: (id: string, changes: Changes) => change(() => ({ action: 'update', id, ...changes })),
  };
}

function Chart({ data, color, limit, label, secondary }: { data: Sample[]; color: string; limit: number; label: string;
  secondary?: Sample[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const surface = canvas.current!;
    function draw() {
      const scale = devicePixelRatio;
      const width = surface.clientWidth, height = surface.clientHeight;
      if (!width || !height) return;
      surface.width = Math.round(width * scale);
      surface.height = Math.round(height * scale);
      const context = surface.getContext('2d')!;
      context.scale(scale, scale);
      context.fillStyle = '#101d23';
      context.fillRect(0, 0, width, height);
      context.strokeStyle = '#263e45';
      context.beginPath();
      for (let i = 1; i < 8; i++) {
        const x = Math.round(i * width / 8) + .5;
        context.moveTo(x, 0); context.lineTo(x, height);
      }
      for (let i = 1; i < 4; i++) {
        const y = Math.round(i * height / 4) + .5;
        context.moveTo(0, y); context.lineTo(width, y);
      }
      context.stroke();
      const dx = width / (sampleLimit - 1);
      const yAt = (value: number) => 2 + (height - 7) * (1 - Math.min(1, Math.max(0, value / limit)));
      context.lineWidth = 1.6;
      function stroke(points: Sample[], lineColor: string) {
        context.strokeStyle = lineColor;
        context.beginPath();
        points.forEach((value, index) => {
          const x = width - 2 - (points.length - 1 - index) * dx;
          if (value === null) {
            context.fillStyle = '#e59380';
            context.fillRect(x - 1, height - 4, 2, 3);
            return;
          }
          if (points[index - 1] == null) context.moveTo(x - 2, yAt(value));
          context.lineTo(x, yAt(value));
        });
        context.stroke();
      }
      stroke(data, color);
      if (secondary) stroke(secondary, '#efad64');
    }
    const observer = new ResizeObserver(draw);
    observer.observe(surface);
    draw();
    return () => observer.disconnect();
  }, [data, color, limit, secondary]);
  return <canvas ref={canvas} className="monitor-chart" role="img" aria-label={label}/>;
}

function WidgetFrame({ item, position, viewport, raised, raise, update, remove, children }: {
  item: Monitor; position?: Position; viewport: NativeSize; raised: boolean; raise: () => void;
  update: ChangeMonitor; remove: () => void; children: ReactNode;
}) {
  const { t } = useUi();
  const title = [t(widgetTitles[item.kind]), item.kind === 'disk' ? diskDevice(item.target) : item.target].filter(Boolean).join(' · ');
  const drag = useRef<{ pointer: number; start: Position; origin: Position }>();
  const [draft, setDraft] = useState<Position>();
  function moved(event: PointerEvent<HTMLDivElement>, start: NonNullable<typeof drag.current>) {
    return snap({ x: start.origin.x + event.clientX - start.start.x, y: start.origin.y + event.clientY - start.start.y },
      viewport, item.kind);
  }
  const shown = position && (draft ?? position);
  return <Frame className="monitor-widget" bgColor="$material" boxShadow="$out" role="region" aria-label={title}
    style={shown ? { left: shown.x, top: shown.y, width: widgetWidth(viewport), height: widgetHeight[item.kind],
      zIndex: raised ? 1 : 0 } : { height: widgetHeight[item.kind] + 24 }}
    onPointerDown={shown ? raise : undefined} onFocus={shown ? raise : undefined}
    onContextMenu={(event: MouseEvent) => event.preventDefault()}>
    <TitleBar className={shown ? 'monitor-heading ' + Cursor.Move : 'monitor-heading'} title={title}
      tabIndex={shown ? 0 : undefined} aria-label={shown ? t('Переместить виджет') : undefined}
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        if (!shown || event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, start: { x: event.clientX, y: event.clientY }, origin: shown };
      }} onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
        const start = drag.current;
        if (start?.pointer === event.pointerId) setDraft(moved(event, start));
      }} onPointerUp={(event: PointerEvent<HTMLDivElement>) => {
        const start = drag.current;
        if (start?.pointer !== event.pointerId) return;
        drag.current = undefined;
        const next = moved(event, start);
        if (next.x === start.origin.x && next.y === start.origin.y) { setDraft(undefined); return; }
        setDraft(next);
        void update({ position: next }).finally(() => {
          if (!drag.current) setDraft(previous => previous === next ? undefined : previous);
        });
      }} onLostPointerCapture={() => {
        if (drag.current) { drag.current = undefined; setDraft(undefined); }
      }} onKeyDown={event => {
        if (!shown || event.target !== event.currentTarget) return;
        const direction = { ArrowLeft: [-grid, 0], ArrowRight: [grid, 0], ArrowUp: [0, -grid], ArrowDown: [0, grid] }[event.key];
        if (!direction) return;
        event.preventDefault();
        if (!event.repeat) void update({ position: snap({ x: shown.x + direction[0], y: shown.y + direction[1] }, viewport, item.kind) });
      }}>
      <TitleBar.OptionsBox><TitleBar.Close aria-label={t('Удалить виджет')} title={t('Удалить виджет')} onClick={remove}/></TitleBar.OptionsBox>
    </TitleBar>
    <Frame className="monitor-body">{children}</Frame>
  </Frame>;
}

function ProbeWidget({ kind, endpoint, update }: { kind: 'http' | 'icmp'; endpoint: string; update: ChangeMonitor }) {
  const { t } = useUi();
  const [draft, setDraft] = useState(endpoint);
  const [data, setData] = useState<Sample[]>([]);
  const [result, setResult] = useState<Probe>();
  const [error, setError] = useState('');
  useEffect(() => {
    setDraft(endpoint); setData([]); setResult(undefined); setError('');
    if (!endpoint) return;
    let active = true;
    let timer: number | undefined;
    async function probe() {
      try {
        const result = await rpc<Probe>('network-probe', { action: kind, target: endpoint });
        if (!active) return;
        setData(values => append(values, result.ok ? result.milliseconds ?? null : null));
        setResult(result); setError('');
      } catch (error) {
        if (active) { setData(values => append(values, null)); setError(errorText(error)); }
      }
      if (active) timer = window.setTimeout(probe, 7000);
    }
    void probe();
    return () => { active = false; window.clearTimeout(timer); };
  }, [kind, endpoint]);
  const ceiling = Math.max(20, Math.ceil(Math.max(0, ...data.map(value => value ?? 0)) / 20) * 20);
  const status = error ? t(error) : !result ? '—' : result.missing ? t('Не установлен пакет') + ' ' + result.missing
    : [t(result.ok ? 'Доступен' : 'Недоступен'), result.status, result.milliseconds == null ? null : result.milliseconds + ' ms']
        .filter(Boolean).join(' · ');
  return <>
    <Chart data={data} color={colors[kind]} limit={ceiling} label={t('График задержки')}/>
    <Frame className="monitor-values"><output title={status}>{status}</output><span>{ceiling} ms</span></Frame>
    <form className="monitor-target" noValidate onSubmit={event => {
      event.preventDefault();
      const target = draft.trim();
      if (kind === 'http' && target) {
        try {
          const url = new URL(target);
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || /\s/.test(target)) throw new Error();
        } catch { setError('Некорректный адрес проверки'); return; }
      }
      if (kind === 'icmp' && target && !/^[A-Za-z0-9:][A-Za-z0-9.:-]{0,252}$/.test(target)) {
        setError('Некорректный адрес проверки'); return;
      }
      setError('');
      if (target !== endpoint) void update({ target });
    }}>
      <TextInput type={kind === 'http' ? 'url' : 'text'} value={draft} onChange={event => setDraft(event.currentTarget.value)}
        maxLength={kind === 'http' ? 511 : 253} placeholder={kind === 'http' ? 'https://…' : '192.168.1.1'} aria-label={t('Адрес проверки')}/>
      <Button type="submit">{t('Применить')}</Button>
    </form>
  </>;
}

function MonitorPie({ parts, total, label, divide = false }: { parts: PiePart[]; total: number; label: string; divide?: boolean }) {
  const center = { x: 40, y: 17 };
  const radius = { x: 38, y: 15 };
  const depth = 7;
  function point(angle: number, offset = 0) {
    const x = center.x + radius.x * Math.cos(angle);
    const y = center.y + radius.y * Math.sin(angle) + offset;
    return `${x.toFixed(3)} ${y.toFixed(3)}`;
  }
  function arc(start: number, end: number, offset = 0, clockwise = true) {
    return `A ${radius.x} ${radius.y} 0 ${Math.abs(end - start) > Math.PI ? 1 : 0} ${clockwise ? 1 : 0} ${point(end, offset)}`;
  }
  function wall(start: number, end: number) {
    return `M ${point(start)} ${arc(start, end)} L ${point(end, depth)} ${arc(end, start, depth, false)} Z`;
  }
  let angle = -Math.PI / 2;
  const sectors = parts.filter(part => part.amount > 0).map(part => {
    const start = angle;
    angle += 2 * Math.PI * part.amount / total;
    return { ...part, start, end: angle };
  });
  const ellipse = { cx: center.x, cy: center.y, rx: radius.x, ry: radius.y };
  const outline = '#302348';
  return <svg className="monitor-pie" viewBox="0 0 80 41" role="img" aria-label={label}>
    <path d={wall(0, Math.PI)} fill={outline}/>
    {sectors.map(({ label, color, start, end }) => {
      // The front half is visible between the right and left ends of the ellipse.
      const frontStart = Math.max(start, 0), frontEnd = Math.min(end, Math.PI);
      return frontStart < frontEnd &&
        <path key={label} className="monitor-pie-wall" d={wall(frontStart, frontEnd)} fill={color}/>;
    })}
    <path d={`M ${point(Math.PI)} L ${point(Math.PI, depth)} ${arc(Math.PI, 0, depth, false)} L ${point(0)}`}
      fill="none" stroke={outline}/>
    <ellipse {...ellipse} fill={sectors[0]?.color ?? outline}>
      {sectors.length === 1 && sectors[0].description && <title>{sectors[0].description}</title>}
    </ellipse>
    {sectors.length > 1 && sectors.map(({ label, color, description, start, end }) =>
      <path key={label} d={`M ${center.x} ${center.y} L ${point(start)} ${arc(start, end)} Z`} fill={color}
        stroke={divide ? outline : undefined} strokeWidth={divide ? .4 : undefined}>
        {description && divide && <title>{description}</title>}
      </path>)}
    <ellipse {...ellipse} fill="none" stroke={outline}/>
  </svg>;
}

function CapacityLegend({ parts, total, compact = false }: { parts: PiePart[]; total: number; compact?: boolean }) {
  const { t, preferences } = useUi();
  const number = new Intl.NumberFormat(preferences.language, { maximumFractionDigits: 1 });
  return <Frame className="monitor-pie-values">
    {parts.map(({ label, amount: bytes, color, description }) => {
      const mebibytes = compact && bytes < 2 ** 30;
      const amount = compact ? number.format(bytes / (mebibytes ? 2 ** 20 : 2 ** 30)) : gib(bytes);
      const value = amount + '\u00a0' + t(mebibytes ? 'МиБ' : 'ГиБ');
      const portion = number.format(total > 0 ? 100 * bytes / total : 0);
      return <span key={label} title={`${description || label} · ${value} (${portion}%)`}>
        <i aria-hidden="true" style={{ backgroundColor: color }}/>
        <span className="monitor-pie-caption"><span>{label}</span> <span>{value}</span></span>
      </span>;
    })}
  </Frame>;
}

function CpuWidget({ history, cores }: { history: Sample[]; cores: CoreUsage[] }) {
  const { t } = useUi();
  const slices = cores.map(({ threads, load }, index) => {
    const label = t('Ядро №') + (index + 1);
    const level = (load ?? 0) / 100;
    const color = `hsl(137 ${10 + 56 * level}% ${84 - 50 * level}%)`;
    const value = percentLabel(load);
    const description = `${label} · ${value} · ${t('Потоки ЦП')} ${threads.join(', ')}`;
    return { label, amount: 1, color, description, value };
  });
  return <>
    <Frame className="monitor-visuals">
      <Frame className="monitor-activity">
        <Chart data={history} color={colors.cpu} limit={100} label={t('График загрузки процессора')}/>
        <Frame className="monitor-summary">
          <span>{t('Общая загрузка')}</span><output>{percentLabel(history.at(-1))}</output>
        </Frame>
      </Frame>
      {slices.length > 0
        ? <MonitorPie parts={slices} total={slices.length} label={t('Загрузка по ядрам')} divide/>
        : <output className="monitor-pie-empty">—</output>}
    </Frame>
    <Frame className="cpu-legend" boxShadow="$in">
      <Frame className="cpu-legend-title" title={t('Темнее сектор — выше загрузка ядра')}>
        <span>{t('Ядра процессора')}</span><span>{slices.length || '—'}</span>
      </Frame>
      <Frame className="cpu-core-list" role="list" aria-label={t('Загрузка по ядрам')} tabIndex={0}>
        {slices.map(({ label, value, color, description }) =>
          <span key={label} className="cpu-core" role="listitem" title={description}>
            <i aria-hidden="true" style={{ backgroundColor: color }}/><span>{label}</span><span>{value}</span>
          </span>)}
      </Frame>
    </Frame>
  </>;
}

function MemoryWidget({ history, usage }: { history: Sample[]; usage?: MemoryUsage }) {
  const { t, preferences } = useUi();
  const status = percentLabel(history.at(-1));
  const breakdown = usage?.breakdown;
  const parts = breakdown && [
    { label: t('Занято'), amount: breakdown.used, color: '#2020bf' },
    { label: t('Свободно'), amount: breakdown.free, color: '#e567c0' },
    { label: t('Кэш'), amount: breakdown.cached, color: '#248e87', description: t('Файловый кэш и освобождаемый кэш ядра') },
    { label: t('Буферы'), amount: breakdown.buffers, color: '#db981f' },
    { label: t('Разделяемая память'), amount: breakdown.shared, color: '#8250aa', description: t('Разделяемая память и tmpfs') },
  ];
  if (usage && usage.total > 0 && parts) {
    const number = new Intl.NumberFormat(preferences.language, { maximumFractionDigits: 1 });
    const available = number.format(Math.max(0, usage.total - usage.used) / 2 ** 30) + '\u00a0' + t('ГиБ');
    return <>
      <Frame className="monitor-visuals">
        <Frame className="monitor-activity">
          <Frame className="monitor-plot">
            <Chart data={history} color={colors.memory} limit={100} label={t('График использования памяти')}/>
            <output className="memory-percent">{status}</output>
          </Frame>
          <Frame className="monitor-summary" title={t('Доступно памяти') + ' ' + available}>
            <span>{t('Доступно')}</span><span>{available}</span>
          </Frame>
        </Frame>
        <MonitorPie parts={parts} total={usage.total} label={t('Распределение оперативной памяти')}/>
      </Frame>
      <Frame className="memory-legend" boxShadow="$in">
        <CapacityLegend parts={parts} total={usage.total} compact/>
      </Frame>
    </>;
  }
  return <>
    <Chart data={history} color={colors.memory} limit={100} label={t('График использования памяти')}/>
    <Frame className="monitor-values"><output title={status}>{status}</output>
      {usage && <span>{gib(usage.used)} / {gib(usage.total)} {t('ГиБ')}</span>}</Frame>
  </>;
}

function diskDevice(target?: string) {
  return target?.startsWith('/dev/') ? target : '';
}

function DiskWidget({ device, metrics, update }: { device: string; metrics?: DiskMetrics; update: ChangeMonitor }) {
  const { t } = useUi();
  const [rates, setRates] = useState<{ read: Sample[]; written: Sample[] }>({ read: [], written: [] });
  const previous = useRef<DiskIo>();
  const activity = metrics?.io[device];
  useEffect(() => {
    const old = previous.current;
    previous.current = activity;
    if (!old) return;
    if (!activity || activity.device !== old.device || activity.read < old.read || activity.written < old.written) {
      setRates({ read: [], written: [] });
      return;
    }
    if (activity.time <= old.time) return;
    const period = activity.time - old.time;
    setRates(value => ({ read: append(value.read, (activity.read - old.read) / period),
      written: append(value.written, (activity.written - old.written) / period) }));
  }, [activity]);
  const peak = Math.max(1024, ...rates.read.map(value => value ?? 0), ...rates.written.map(value => value ?? 0));
  const speed = (value: Sample | undefined) => value == null ? '—' : value >= 2 ** 20
    ? (value / 2 ** 20).toFixed(1) + ' MiB/s' : Math.round(value / 1024) + ' KiB/s';
  const disk = metrics?.disks.find(candidate => candidate.path === device);
  const usage = metrics?.usage[device];
  const options = metrics?.disks.map(candidate => candidate.path) ?? [];
  const value = device || t(options.length ? 'Выберите диск' : 'Нет доступных дисков');
  const capacityStatus = !metrics ? '—' : device && !disk ? t('Диск недоступен') : disk && !disk.mounts.length
    ? t('Нет смонтированных файловых систем') : usage === null ? t('Нет данных об использовании диска') : '—';
  const details = disk && `${disk.path} · ${gib(disk.size)} ${t('ГиБ')}${disk.mounts.length ? ' · ' + disk.mounts.join(', ') : ''}`;
  const parts = usage && [
    { label: t('Занято'), amount: usage.used, color: '#2020bf' },
    { label: t('Свободно'), amount: Math.max(0, usage.total - usage.used), color: '#e567c0' },
  ];
  return <>
    <Frame className="monitor-visuals">
    <Frame className="disk-activity" title={t('Скорость чтения и записи устройства')}>
      {activity ? <>
        <Chart data={rates.read} secondary={rates.written} color="#73dadd" limit={peak} label={t('Скорость чтения и записи устройства')}/>
        <Frame className="disk-activity-values"><span>{t('Чтение')} {speed(rates.read.at(-1))}</span>
          <span>{t('Запись')} {speed(rates.written.at(-1))}</span></Frame>
      </> : <span className="monitor-pie-empty">{t('Нет данных о чтении и записи')}</span>}
    </Frame>
    {usage && usage.total > 0 && parts ? <Frame className="disk-pie-panel">
      <MonitorPie parts={parts} total={usage.total} label={t('Занято на диске') + ' ' + Math.round(percent(usage)) + '%'}/>
      <CapacityLegend parts={parts} total={usage.total}/>
    </Frame> : <output className="monitor-pie-empty">{capacityStatus}</output>}
    </Frame>
    <Frame className="monitor-target disk-target" title={details}>
      <Dropdown options={options.includes(value) ? options : [value, ...options]} value={value}
        disabled={!options.length} aria-label={t('Блочное устройство')}
        onChange={event => {
          const target = event.currentTarget.value;
          if (options.includes(target)) void update({ target });
        }}/>
    </Frame>
  </>;
}

export function MonitorWidgets({ layout, viewport, compactOpen, closeCompact }: {
  layout: ReturnType<typeof useMonitorWidgets>; viewport: DesktopViewport; compactOpen: boolean; closeCompact: () => void;
}) {
  const { t } = useUi();
  const { items } = layout;
  const enabled = items.some(item => item.kind === 'cpu' || item.kind === 'memory');
  const diskDevices = JSON.stringify([...new Set(items.filter(item => item.kind === 'disk').map(item => diskDevice(item.target)))].sort());
  const [raised, setRaised] = useState('');
  const [disks, setDisks] = useState<DiskMetrics>();
  const [history, setHistory] = useState<{ cpu: Sample[]; memory: Sample[] }>({ cpu: [], memory: [] });
  const [cores, setCores] = useState<CoreUsage[]>([]);
  const [memory, setMemory] = useState<MemoryUsage>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: number | undefined;
    let previous: Metrics['cpu'] | undefined;
    async function poll() {
      try {
        const current = await rpc<Metrics>('system', { action: 'metrics' });
        if (!active) return;
        const oldCores = new Map(previous?.cores?.map(core => [core.threads.join(','), core]));
        setCores((current.cpu.cores ?? []).map(core =>
          ({ threads: core.threads, load: cpuPercent(core, oldCores.get(core.threads.join(','))) })));
        setMemory(current.memory);
        const cpu = cpuPercent(current.cpu, previous);
        setHistory(values => ({ cpu: append(values.cpu, cpu),
          memory: append(values.memory, percent(current.memory)) }));
        previous = current.cpu;
      } catch { if (active) { setMemory(undefined); setCores([]); } }
      if (active) timer = window.setTimeout(poll, 2000);
    }
    void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [enabled]);
  useEffect(() => {
    const devices: string[] = JSON.parse(diskDevices);
    if (!devices.length) { setDisks(undefined); return; }
    let active = true;
    let timer: number | undefined;
    async function poll(delay: number) {
      try {
        const metrics = await rpc<DiskMetrics>('system', { action: 'disk-metrics', devices: devices.filter(Boolean) });
        if (active) setDisks(metrics);
      } catch { if (active) setDisks(undefined); }
      if (active) timer = window.setTimeout(() => void poll(3000), delay);
    }
    void poll(350);
    return () => { active = false; window.clearTimeout(timer); };
  }, [diskDevices]);
  if (!items.length) return null;
  const positions = viewport.compact ? undefined : placeWidgets(items, viewport);
  const widgets = items.map(item => {
    const { id, kind, target } = item;
    const update: ChangeMonitor = changes => layout.update(id, changes);
    return <WidgetFrame key={id} item={item} position={positions?.get(id)} viewport={viewport}
      raised={raised === id} raise={() => setRaised(id)} update={update} remove={() => void layout.remove(id)}>
      {kind === 'http' || kind === 'icmp' ? <ProbeWidget kind={kind} endpoint={target ?? ''} update={update}/>
        : kind === 'disk' ? <DiskWidget key={target} device={diskDevice(target)} metrics={disks} update={update}/>
        : kind === 'cpu' ? <CpuWidget cores={cores} history={history.cpu}/>
        : <MemoryWidget history={history.memory} usage={memory}/>}
    </WidgetFrame>;
  });
  if (viewport.compact) return <Frame id="cld-compact-widgets" className="compact-monitors" role="region" hidden={!compactOpen}
    bgColor="$material" aria-label={t('Виджеты рабочего стола')}>
    <TitleBar title={t('Виджеты')}>
      <TitleBar.OptionsBox><TitleBar.Close aria-label={t('Скрыть виджеты')} onClick={closeCompact}/></TitleBar.OptionsBox>
    </TitleBar>
    <div className="compact-monitors-scroll">
      <div className="compact-monitors-list">{widgets}</div>
    </div>
  </Frame>;
  return <aside className="monitor-widgets" aria-label={t('Виджеты рабочего стола')}>{widgets}</aside>;
}
