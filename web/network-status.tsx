import { useEffect, useState } from 'react';
import { Frame } from './design';
import { Icon } from './icons';
import { useUi } from './preferences';

export function NetworkStatus() {
  const { t } = useUi();
  const [status, setStatus] = useState('');
  useEffect(() => {
    let timer: number | undefined;
    const lifecycle = new AbortController();
    const failures: boolean[] = [];
    let previous: number | undefined;
    async function probe() {
      if (lifecycle.signal.aborted) return;
      if (!navigator.onLine) offline();
      else if (!document.hidden) {
        const start = performance.now();
        let failed = false;
        try {
          const response = await fetch('/health', {
            cache: 'no-store', signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(3000)]),
          });
          const check = await response.json();
          if (!response.ok || check.gateway !== 'ok') throw new Error();
          const latency = performance.now() - start;
          failed = latency > 1200 || (previous !== undefined && Math.abs(latency - previous) > 650);
          previous = latency;
        } catch { failed = true; }
        if (lifecycle.signal.aborted) return;
        failures.push(failed);
        if (failures.length > 4) failures.shift();
        if (failures.filter(Boolean).length >= 2) setStatus('Нестабильное соединение с сервером');
        else if (failures.slice(-2).length === 2 && failures.slice(-2).every(value => !value)) setStatus('');
      }
      timer = window.setTimeout(() => void probe(), 4000);
    }
    function offline() { setStatus('Сетевое соединение потеряно'); }
    window.addEventListener('offline', offline);
    void probe();
    return () => {
      lifecycle.abort();
      window.clearTimeout(timer);
      window.removeEventListener('offline', offline);
    };
  }, []);
  if (!status) return null;
  return <Frame className="toast network-notice" role="status"><Icon name="network" size={16}/>{t(status)}</Frame>;
}
