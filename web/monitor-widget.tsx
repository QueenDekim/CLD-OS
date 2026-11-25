import { useEffect, useState } from 'react';
import { Dropdown } from '@react95/core/Dropdown';
import { Button, Frame, TextInput } from './design';
import { errorText, rpc } from './api';
import { useUi } from './preferences';

type Host = { load: number[]; memory: string };
type Probe = { ok: boolean; milliseconds?: number; status?: number; missing?: string };

export function MonitorWidget() {
  const { preferences, t, update } = useUi();
  const { monitor, probeType, probeTarget } = preferences;
  const [host, setHost] = useState<Host>();
  const [probe, setProbe] = useState<Probe>();
  const [problem, setProblem] = useState('');
  const [target, setTarget] = useState(probeTarget);
  useEffect(() => {
    if (!monitor) return;
    let active = true;
    let timer: number | undefined;
    async function updateMonitor() {
      try {
        const result = await rpc<Host>('system', { action: 'info' });
        if (active) setHost(result);
        if (probeTarget && active) {
          const result = await rpc<Probe>('network-probe', { action: probeType, target: probeTarget });
          if (active) setProbe(result);
        }
        if (active) setProblem('');
      } catch (error) { if (active) setProblem(errorText(error)); }
      if (active) timer = window.setTimeout(updateMonitor, 10000);
    }
    void updateMonitor();
    return () => { active = false; window.clearTimeout(timer); };
  }, [monitor, probeType, probeTarget]);
  if (!monitor) return null;
  const memory = host && Object.fromEntries(host.memory.split('\n').map(line => {
    const [key, value] = line.split(':');
    return [key, Number.parseInt(value)];
  }));
  const percent = memory?.MemTotal ? Math.round(100 * (1 - memory.MemAvailable / memory.MemTotal)) : undefined;
  return <Frame className="monitor-widget" bgColor="$material" boxShadow="$out" aria-label={t('Мониторинг сервера')}>
    <Frame className="monitor-heading"><strong>{t('Мониторинг сервера')}</strong>
      <Button square aria-label={t('Закрыть')} onClick={() => update({ monitor: false })}>×</Button></Frame>
    <Frame>{t('Нагрузка')} · {host?.load.map(value => value.toFixed(2)).join(' / ') ?? '—'}</Frame>
    <Frame>{t('Память')} · {percent === undefined ? '—' : `${percent}%`}</Frame>
    <form className="monitor-target" onSubmit={event => { event.preventDefault(); setProbe(undefined); update({ probeTarget: target.trim() }); }}>
      <Dropdown options={['HTTP', 'ICMP']} aria-label={t('Тип проверки')} value={probeType.toUpperCase()}
        onChange={event => { setProbe(undefined); update({ probeTarget: '', probeType: event.currentTarget.value === 'ICMP' ? 'icmp' : 'http' }); }}/>
      <TextInput value={target} onChange={event => setTarget(event.currentTarget.value)} aria-label={t('Адрес проверки')}/>
      <Button type="submit">{t('Проверить')}</Button>
    </form>
    <Frame role="status">{problem ? t(problem) : probe?.missing ? `${t('Не установлен пакет')} ${probe.missing}`
      : probe ? [t(probe.ok ? 'Доступен' : 'Недоступен'), probe.status, probe.milliseconds == null ? null : `${probe.milliseconds} ms`]
        .filter(Boolean).join(' · ') : '—'}</Frame>
  </Frame>;
}
