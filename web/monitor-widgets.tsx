import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, Frame, TextInput, TitleBar } from './design';
import { errorText, rpc } from './api';
import { useUi } from './preferences';

export const widgetTitles = { cpu: 'Загрузка процессора', memory: 'Оперативная память', disk: 'Использование диска',
  http: 'Мониторинг HTTP', icmp: 'Мониторинг ICMP' } as const;
export type Widget = keyof typeof widgetTitles;
type Metrics = { cpu: { total: number; idle: number }; memory: Usage; disk: Usage };
type Usage = { total: number; used: number };
type Probe = { ok: boolean; milliseconds?: number; status?: number; missing?: string };
type Sample = number | null;
const colors = { cpu: '#82f073', memory: '#67d7ee', disk: '#eaca63', http: '#ec9ed0', icmp: '#9ba8ff' };
const sampleLimit = 48;
const append = (samples: Sample[], value: Sample) => [...samples.slice(1 - sampleLimit), value];
const percent = ({ used, total }: Usage) => total > 0 ? used * 100 / total : 0;
const gib = (value: number) => (value / 2 ** 30).toFixed(1);

function Chart({ data, color, limit, label }: { data: Sample[]; color: string; limit: number; label: string }) {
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
      context.strokeStyle = color;
      context.beginPath();
      data.forEach((value, index) => {
        const x = width - 2 - (data.length - 1 - index) * dx;
        if (value === null) {
          context.fillStyle = '#e59380';
          context.fillRect(x - 1, height - 4, 2, 3);
          return;
        }
        if (data[index - 1] == null) context.moveTo(x - 2, yAt(value));
        context.lineTo(x, yAt(value));
      });
      context.stroke();
    }
    const observer = new ResizeObserver(draw);
    observer.observe(surface);
    draw();
    return () => observer.disconnect();
  }, [data, color, limit]);
  return <canvas ref={canvas} className="monitor-chart" role="img" aria-label={label}/>;
}

function WidgetFrame({ kind, children }: { kind: Widget; children: ReactNode }) {
  const { preferences, t, update } = useUi();
  const title = t(widgetTitles[kind]);
  return <Frame className="monitor-widget" bgColor="$material" boxShadow="$out" role="region" aria-label={title}>
    <TitleBar className="monitor-heading" title={title}>
      <TitleBar.OptionsBox><TitleBar.Close aria-label={`${t('Скрыть')} ${title}`}
        onClick={() => update({ widgets: { ...preferences.widgets, [kind]: false } })}/></TitleBar.OptionsBox>
    </TitleBar>
    <Frame className="monitor-body">{children}</Frame>
  </Frame>;
}

function ProbeWidget({ kind }: { kind: 'http' | 'icmp' }) {
  const { preferences, update, t } = useUi();
  const endpoint = preferences.probes[kind];
  const [draft, setDraft] = useState(endpoint);
  const [data, setData] = useState<Sample[]>([]);
  const [status, setStatus] = useState('');
  useEffect(() => {
    setData([]); setStatus('');
    if (!endpoint) return;
    let active = true;
    let timer: number | undefined;
    async function probe() {
      try {
        const result = await rpc<Probe>('network-probe', { action: kind, target: endpoint });
        if (!active) return;
        setData(values => append(values, result.ok ? result.milliseconds ?? null : null));
        setStatus(result.missing ? `${t('Не установлен пакет')} ${result.missing}`
          : [t(result.ok ? 'Доступен' : 'Недоступен'), result.status, result.milliseconds == null ? null : `${result.milliseconds} ms`]
              .filter(Boolean).join(' · '));
      } catch (error) {
        if (active) { setData(values => append(values, null)); setStatus(t(errorText(error))); }
      }
      if (active) timer = window.setTimeout(probe, 7000);
    }
    void probe();
    return () => { active = false; window.clearTimeout(timer); };
  }, [kind, endpoint, preferences.language]);
  const ceiling = Math.max(20, Math.ceil(Math.max(0, ...data.map(value => value ?? 0)) / 20) * 20);
  return <WidgetFrame kind={kind}>
    <Chart data={data} color={colors[kind]} limit={ceiling} label={t('График задержки')}/>
    <Frame className="monitor-values"><output>{status || '—'}</output><span>{ceiling} ms</span></Frame>
    <form className="monitor-target" onSubmit={event => {
      event.preventDefault(); update({ probes: { ...preferences.probes, [kind]: draft.trim() } });
    }}>
      <TextInput type={kind === 'http' ? 'url' : 'text'} value={draft} onChange={event => setDraft(event.currentTarget.value)}
        placeholder={kind === 'http' ? 'https://…' : '192.168.1.1'} aria-label={t('Адрес проверки')}/>
      <Button type="submit">{t('Применить')}</Button>
    </form>
  </WidgetFrame>;
}

export function MonitorWidgets() {
  const { preferences, t } = useUi();
  const widgets = preferences.widgets;
  const enabled = widgets.cpu || widgets.memory || widgets.disk;
  const [history, setHistory] = useState<{ cpu: Sample[]; memory: Sample[]; disk: Sample[] }>({ cpu: [], memory: [], disk: [] });
  const [metrics, setMetrics] = useState<Metrics>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: number | undefined;
    let previous: Metrics['cpu'] | undefined;
    async function poll() {
      try {
        const current = await rpc<Metrics>('system', { action: 'metrics' });
        if (!active) return;
        const total = current.cpu.total - (previous?.total ?? current.cpu.total);
        const idle = current.cpu.idle - (previous?.idle ?? current.cpu.idle);
        setMetrics(current);
        setHistory(values => ({ cpu: append(values.cpu, total > 0 ? (total - idle) * 100 / total : null),
          memory: append(values.memory, percent(current.memory)), disk: append(values.disk, percent(current.disk)) }));
        previous = current.cpu;
      } catch { if (active) setMetrics(undefined); }
      if (active) timer = window.setTimeout(poll, 2000);
    }
    void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [enabled]);
  return <aside className="monitor-widgets" aria-label={t('Виджеты рабочего стола')}>
    {(['cpu', 'memory', 'disk'] as const).filter(kind => widgets[kind]).map(kind => {
      const value = metrics && history[kind].at(-1);
      const usage = kind !== 'cpu' && metrics?.[kind];
      return <WidgetFrame key={kind} kind={kind}>
        <Chart data={history[kind]} color={colors[kind]} limit={100} label={t('График использования')}/>
        <Frame className="monitor-values"><output>{value == null ? '—' : `${Math.round(value)}%`}</output>
          {usage && <span>{gib(usage.used)} / {gib(usage.total)} {t('ГиБ')}</span>}</Frame>
      </WidgetFrame>;
    })}
    {widgets.http && <ProbeWidget kind="http"/>}
    {widgets.icmp && <ProbeWidget kind="icmp"/>}
  </aside>;
}
