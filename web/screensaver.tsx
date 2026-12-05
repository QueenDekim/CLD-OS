import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useUi } from './preferences';
import { errorText, request, rpc } from './api';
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

export const startScreensaver = (name: string) => rpc<string>('screensaver', { action: 'start', name });

export function Screensaver({ token, dismiss, onError }: { token: string; dismiss: () => void; onError: (message: string) => void }) {
  const { t } = useUi();
  const frame = useRef<HTMLImageElement>(null);
  const [ready, setReady] = useState(false);
  const callbacks = useRef({ dismiss, onError });
  callbacks.current = { dismiss, onError };
  useEffect(() => {
    const wake = (event: Event) => {
      if (performance.now() - started < 300 && event.type === 'pointermove') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      callbacks.current.dismiss();
    };
    const started = performance.now();
    const events = ['pointerup', 'pointermove', 'keydown', 'wheel'];
    for (const event of events) window.addEventListener(event, wake, { capture: true, passive: false });
    return () => { for (const event of events) window.removeEventListener(event, wake, true); };
  }, []);
  useEffect(() => {
    const source = `/api/screensaver/${encodeURIComponent(token)}`;
    const requestFrame = new AbortController();
    let timer: number | undefined, image: string | undefined;
    const tick = async () => {
      try {
        const response = await fetch(source, { signal: requestFrame.signal, cache: 'no-store' });
        if (!response.ok) throw new Error(await response.text());
        if (response.status === 204) {
          timer = window.setTimeout(tick, 500);
          return;
        }
        const picture = await response.blob();
        if (!frame.current || requestFrame.signal.aborted) return;
        if (image) URL.revokeObjectURL(image);
        image = URL.createObjectURL(picture);
        frame.current.src = image;
        setReady(true);
        timer = window.setTimeout(tick, 100);
      } catch (error) {
        if (!requestFrame.signal.aborted) {
          callbacks.current.onError(errorText(error));
          callbacks.current.dismiss();
        }
      }
    };
    void tick();
    return () => {
      requestFrame.abort();
      window.clearTimeout(timer);
      if (image) URL.revokeObjectURL(image);
      void request(source, {}, true).catch(() => {});
    };
  }, [token]);
  return createPortal(<div className="screensaver" aria-label={t('Заставка')}>
    {!ready && <AppLoading message="Запуск заставки…"/>}
    <img ref={frame} alt="" hidden={!ready}/>
  </div>,
    document.fullscreenElement instanceof HTMLElement && !(document.fullscreenElement instanceof HTMLIFrameElement)
      ? document.fullscreenElement : document.body);
}
