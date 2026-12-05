import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useUi } from './preferences';
import { errorText } from './api';
import { AppLoading } from './app-loading';

const activity = ['pointerdown', 'pointermove', 'wheel', 'keydown', 'focusin'] as const;

export function useScreensaverIdle(enabled: boolean, delay: number, start: () => void) {
  const callback = useRef(start);
  callback.current = start;
  useEffect(() => {
    if (!enabled) return;
    const reset = () => { lastActivity = performance.now(); };
    let lastActivity = performance.now();
    const timer = window.setInterval(() => {
      // Input inside a cross-origin frame cannot be observed by the desktop.
      if (document.hidden || document.activeElement instanceof HTMLIFrameElement) return reset();
      if (performance.now() - lastActivity >= delay) { reset(); callback.current(); }
    }, 500);
    for (const event of activity) document.addEventListener(event, reset, { capture: true, passive: true });
    document.addEventListener('visibilitychange', reset);
    return () => {
      window.clearInterval(timer);
      for (const event of activity) document.removeEventListener(event, reset, true);
      document.removeEventListener('visibilitychange', reset);
    };
  }, [enabled, delay]);
}

export function Screensaver({ file, active, dismiss, onReady, onError }: {
  file: string; active: boolean; dismiss: () => void;
  onReady: (ready: boolean) => void; onError: (message: string) => void;
}) {
  const { t } = useUi();
  const frame = useRef<HTMLIFrameElement>(null);
  const callbacks = useRef({ dismiss, onReady, onError });
  callbacks.current = { dismiss, onReady, onError };
  const [painted, setPainted] = useState(false);
  const running = useRef(false);

  useEffect(() => {
    callbacks.current.onReady(false);
    const controller = new AbortController();
    const payload = fetch(`/api/screensavers/${encodeURIComponent(file)}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(await response.text());
        return response.arrayBuffer();
      });
    let sent = false;
    function fail(message: string) {
      callbacks.current.onReady(false);
      callbacks.current.onError(message);
    }
    void payload.catch(error => { if (!controller.signal.aborted) fail(errorText(error)); });
    const timeout = window.setTimeout(() => fail('Не удалось запустить заставку'), 20_000);
    const message = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== 'null') return;
      if (event.data?.screensaver === 'ready' && !sent) {
        sent = true;
        void payload.then(bytes => {
          if (!controller.signal.aborted) frame.current?.contentWindow?.postMessage({ screensaver: 'prepare', file, bytes }, '*', [bytes]);
        }).catch(() => {});
      } else if (event.data?.screensaver === 'prepared') {
        window.clearTimeout(timeout);
        callbacks.current.onReady(true);
      } else if (event.data?.screensaver === 'started') {
        setPainted(true);
      } else if (event.data?.screensaver === 'error') {
        window.clearTimeout(timeout);
        fail('Не удалось запустить заставку');
      }
    };
    window.addEventListener('message', message);
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
      window.removeEventListener('message', message);
    };
  }, [file]);

  useEffect(() => {
    if (!active) {
      if (running.current) {
        running.current = false;
        callbacks.current.onReady(false);
        frame.current?.contentWindow?.postMessage({ screensaver: 'stop' }, '*');
      }
      setPainted(false);
      return;
    }
    running.current = true;
    if (document.fullscreenElement && !document.fullscreenElement.contains(frame.current)) {
      void document.exitFullscreen().catch(() => {});
    }
    frame.current?.contentWindow?.postMessage({ screensaver: 'start' }, '*');
    const started = performance.now();
    const wake = (event: Event) => {
      if (performance.now() - started < 300 && event.type === 'pointermove') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      callbacks.current.dismiss();
    };
    const events = ['pointerup', 'pointermove', 'keydown', 'wheel'];
    for (const event of events) window.addEventListener(event, wake, { capture: true, passive: false });
    return () => { for (const event of events) window.removeEventListener(event, wake, true); };
  }, [active]);

  return createPortal(<div className={`screensaver${active ? '' : ' screensaver-preload'}`} aria-hidden={!active}>
    {active && !painted && <AppLoading message="Запуск заставки…"/>}
    <iframe ref={frame} sandbox="allow-scripts" title={t('Заставка')} tabIndex={-1} src="/screensaver-runtime/index.html"/>
  </div>, document.body);
}
