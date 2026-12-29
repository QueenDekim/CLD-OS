import { createPortal } from 'react-dom';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Frame, TitleBar } from './design';
import { rpc } from './api';
import { StoreFrame } from './store';
import { useUi } from './preferences';

export type Preview = { id: string; js: string; css: string; documents: boolean; module?: boolean };
type Trace = { id: number; level: string; message: string; time: string };
type Sample = { cpu: number; heap?: number };

export class LogBuffer {
  private serial = 0;
  private lines: Trace[] = [];
  private listeners = new Set<() => void>();
  snapshot = () => this.lines;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  clear = () => {
    this.lines = [];
    this.listeners.forEach(fn => fn());
  };
  push(level: string, message: string) {
    const time = new Date().toLocaleTimeString('en-GB');
    this.lines = [...this.lines.slice(-299), { id: ++this.serial, level, message, time }];
    this.listeners.forEach(fn => fn());
  }
  call = (kind: string) => this.push('sdk', kind);
}

export function StudioOutput({ feed, failed, calls = false }: { feed: LogBuffer; failed?: boolean; calls?: boolean }) {
  const { t } = useUi();
  const lines = useSyncExternalStore(feed.subscribe, feed.snapshot);
  const output = useRef<HTMLDivElement>(null);
  const [following, follow] = useState(true);
  useLayoutEffect(() => {
    if (output.current && following) output.current.scrollTop = output.current.scrollHeight;
  }, [lines, following]);
  return <div className="studio-log-view">
    <Frame className="studio-output inset" ref={output} role={failed ? 'alert' : 'log'}
      onScroll={(event: React.UIEvent<HTMLElement>) => {
        const el = event.currentTarget;
        follow(el.scrollHeight - el.scrollTop - el.clientHeight < 4);
      }}>
      {lines.map(line => <div key={line.id} data-level={line.level}><time>{line.time}</time>{calls && <span className="studio-call-number"> #{line.id}</span>} {calls ? '' : '[' + line.level + '] '}{line.message}</div>)}
    </Frame>
    {!following && <Button onClick={() => follow(true)}>{t('В конец')}</Button>}
  </div>;
}

function Graph({ title, unit, points, hint }: { title: string; unit: string; points: (number | undefined)[]; hint: string }) {
  const max = unit === '%' ? 100 : Math.max(1, ...points.map(n => n ?? 0)) * 1.15;
  const last = points.at(-1);
  const path = points.map((n, i) => n === undefined ? '' :
    ((points[i - 1] === undefined ? 'M' : 'L') + (60 - points.length + i) + ' ' + (98 - 96 * n / max))).join(' ');
  return <div className="studio-graph" title={hint}>
    <div><b>{title}</b> {last === undefined ? '—' : last.toFixed(1) + unit}</div>
    <svg viewBox="0 0 59 100" preserveAspectRatio="none" aria-hidden="true">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>
    </svg>
  </div>;
}

export type DebugWindow = {
  target: HTMLDivElement | null;
  dock: { current?: () => void };
  focus: () => void;
  open: (width: number) => void;
  close: () => void;
};

type DebugProps = {
  feed: LogBuffer; preview: Preview; home: string; username: string; restart: () => void; stop: () => void;
};

export function DebugDock({ window: floating, ...props }: DebugProps & { window: DebugWindow; sidebar: boolean }) {
  const { preferences } = useUi();
  const ru = preferences.language === 'ru';
  const slot = useRef<HTMLDivElement>(null);
  const [mount] = useState(() => document.createElement('div'));
  const [revision, reset] = useState(0);
  const [requested, resize] = useState<number>();
  const [minimum, setMinimum] = useState(300);
  const [bounds, setBounds] = useState({ width: 0, tree: 0 });
  const drag = useRef<{ start: number; width: number }>();
  const detached = !!floating.target;
  const max = Math.max(0, bounds.width - bounds.tree - 209);
  const min = Math.min(minimum, max);
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
  const width = clamp(requested ?? bounds.width * (bounds.tree ? .38 : .42));

  // Moving the portal host atomically keeps the sandbox, debugger and live ports connected.
  function move(target: HTMLElement) {
    if (mount.parentElement === target) return;
    if (mount.isConnected && 'moveBefore' in target) {
      (target as HTMLElement & { moveBefore(node: Node, child: Node | null): void }).moveBefore(mount, null);
    } else {
      if (mount.isConnected) reset(n => n + 1);
      target.appendChild(mount);
    }
  }
  function dock() {
    if (slot.current) move(slot.current);
    floating.close();
  }
  useLayoutEffect(() => {
    floating.dock.current = dock;
    return () => { floating.dock.current = undefined; };
  });
  useLayoutEffect(() => {
    mount.className = 'studio-debug-host';
    move(floating.target ?? slot.current!);
  }, [floating.target]);
  useLayoutEffect(() => () => mount.remove(), [mount]);
  useLayoutEffect(() => {
    const layout = slot.current!.closest<HTMLElement>('.studio-layout')!;
    const side = layout.querySelector<HTMLElement>('.studio-side');
    const measure = () => setBounds({ width: layout.clientWidth, tree: side ? side.offsetWidth + 6 : 0 });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layout);
    if (side) observer.observe(side);
    return () => observer.disconnect();
  }, [detached, props.sidebar]);
  useLayoutEffect(() => {
    const frame = floating.target?.closest<HTMLElement>('.desk-window');
    if (frame) frame.style.minWidth = 'min(100vw, ' + (minimum + 16) + 'px)';
  }, [minimum, floating.target]);
  useLayoutEffect(() => setMinimum(300), [props.preview.id]);
  const toggleLabel = detached ? (ru ? 'Вернуть в Studio' : 'Dock in Studio') : (ru ? 'В отдельное окно' : 'Open in separate window');
  return <>
    <div className="studio-debug-slot" hidden={detached} style={{ width }}>
      <div className="studio-split studio-debug-split" role="separator" aria-orientation="vertical"
        aria-label={ru ? 'Ширина отладчика' : 'Debugger width'} tabIndex={0}
        aria-valuenow={width} aria-valuemin={min} aria-valuemax={max}
        onDoubleClick={() => resize(undefined)}
        onKeyDown={event => {
          const value = { ArrowLeft: width + 10, ArrowRight: width - 10, Home: min, End: max }[event.key];
          if (value !== undefined) { event.preventDefault(); resize(clamp(value)); }
        }}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { start: event.clientX, width };
        }}
        onPointerMove={event => {
          if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId))
            resize(clamp(drag.current.width + drag.current.start - event.clientX));
        }}
        onLostPointerCapture={() => { drag.current = undefined; }}/>
      <div ref={slot} className="studio-debug-anchor"/>
    </div>
    {createPortal(<div className="studio-debug-wrapper" onPointerDown={event => {
      if (detached) { event.stopPropagation(); floating.focus(); }
    }}>
      <DebugPanel key={props.preview.id + revision} {...props} minimum={setMinimum} detached={detached}
        toggleLabel={toggleLabel} toggle={() => detached ? dock() : floating.open(Math.max(minimum, mount.offsetWidth))}/>
    </div>, mount)}
  </>;
}

function DebugPanel({ preview, home, username, restart, stop, feed, minimum, detached, toggleLabel, toggle }: DebugProps & {
  minimum: (value: number) => void; detached: boolean; toggleLabel: string; toggle: () => void;
}) {
  const { preferences } = useUi();
  const tr = (ru: string, en: string) => preferences.language === 'ru' ? ru : en;
  const panel = useRef<HTMLDivElement>(null);
  const media = useRef<string>();
  function releaseMedia() {
    if (media.current) void rpc('media', { action: 'release', id: media.current }).catch(() => {});
    media.current = undefined;
  }
  useEffect(() => releaseMedia, []);
  const [collapsed, setCollapsed] = useState(false);
  const Toggle = collapsed ? TitleBar.Restore : TitleBar.Minimize;
  const [calls] = useState(() => new LogBuffer());
  const [samples, setSamples] = useState<Sample[]>([]);
  useEffect(() => {
    let next = 0;
    function trace(event: MessageEvent) {
      const frame = panel.current?.querySelector('iframe')?.contentWindow;
      if (!frame || event.origin !== 'null' || event.source !== frame) return;
      if (event.data?.kind === 'studio:minimum' && Number.isFinite(event.data.width))
        minimum(Math.min(4096, Math.max(300, Math.ceil(event.data.width))));
      if (event.data?.kind === 'studio:sample') {
        const { cpu, heap } = event.data;
        if (performance.now() < next || !Number.isFinite(cpu) || cpu < 0 || cpu > 100) return;
        next = performance.now() + 500;
        const sample = { cpu, heap: Number.isFinite(heap) && heap >= 0 ? heap / 1048576 : undefined };
        setSamples(previous => [...previous.slice(-59), sample]);
      }
      if (event.data?.kind !== 'studio:trace') return;
      const { level, message } = event.data;
      if (['debug','info','log','warn','error'].includes(level) && typeof message === 'string')
        feed.push(level, message.slice(0, 4096));
    }
    addEventListener('message', trace);
    return () => removeEventListener('message', trace);
  }, [feed, minimum]);
  const ToggleDock = detached ? TitleBar.Restore : TitleBar.Maximize;
  return <Frame ref={panel} className="studio-debug">
    <Frame className="control-strip"><b>{tr('Отладка', 'Debug')}</b>
      <Button onClick={restart}>{tr('Перезапуск', 'Restart')}</Button>
      <Button onClick={stop}>{tr('Остановить', 'Stop')}</Button>
      <Frame className="studio-spacer"/>
      <ToggleDock title={toggleLabel} aria-label={toggleLabel} onClick={toggle}/>
      {!detached && <TitleBar.Close onClick={stop}/>}
    </Frame>
    <StoreFrame onSystemCall={calls.call} instance={preview.id} preview={preview} appId="studio:preview" url="" title="Studio Debug" home={home}
      visible active maximized={false} displayName={username} onPlayback={file => { releaseMedia(); media.current = file.token; }} onUnsupported={() => {}}/>
    {!collapsed && <div className="studio-graphs">
      <Graph title="CPU ≈" points={samples.map(s => s.cpu)} unit="%"
        hint={tr('Доля времени в обработчиках JS приложения за секунду', 'Time spent in app JS callbacks per second')}/>
      <Graph title="JS heap" points={samples.map(s => s.heap)} unit=" MiB"
        hint={tr('Оценка браузера, может включать соседние фреймы. Прочерк — нет данных.', 'Browser estimate, possibly shared between frames. Dash means unavailable.')}/>
    </div>}
    <Frame className="control-strip">
      <b>{collapsed ? tr('Диагностика', 'Diagnostics') : tr('Системные вызовы SDK', 'SDK system calls')}</b>
      <Frame className="studio-spacer"/>
      {!collapsed && <Button onClick={calls.clear}>{tr('Очистить', 'Clear')}</Button>}
      <Toggle aria-label={collapsed ? tr('Развернуть диагностику', 'Expand diagnostics') : tr('Свернуть диагностику', 'Collapse diagnostics')}
        onClick={() => setCollapsed(!collapsed)}/>
    </Frame>
    {!collapsed && <StudioOutput feed={calls} calls/>}
  </Frame>;
}
