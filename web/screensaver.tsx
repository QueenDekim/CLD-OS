import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ScreenSaver, ScreenSaverAssets, ScreensaverId } from '@dekimdev/screensavers';
import { useUi } from './preferences';

const activity = ['pointerdown', 'pointermove', 'wheel', 'keydown', 'focusin'] as const;
let rendererImport: Promise<typeof import('@dekimdev/screensavers')> | undefined;
let desktopCapture: Promise<typeof import('html2canvas')> | undefined;
type PreparedSaver = { preset: ScreensaverId; Renderer: typeof ScreenSaver; assets?: ScreenSaverAssets };

function preloadDesktopCapture() {
  return desktopCapture ??= import('html2canvas').catch(error => {
    desktopCapture = undefined;
    throw error;
  });
}

export async function captureSaverDesktop(desktop: HTMLElement) {
  const { default: capture } = await preloadDesktopCapture();
  const styles = new Map<string, string>();
  for (const sheet of document.styleSheets) {
    if (!sheet.href || sheet.disabled || !(sheet.ownerNode instanceof HTMLLinkElement)) continue;
    try { styles.set(sheet.href, Array.from(sheet.cssRules, rule => rule.cssText).join('\n')); }
    catch { /* Cross-origin styles are handled by the browser. */ }
  }
  return capture(desktop, {
    logging: false,
    scale: Math.min(devicePixelRatio, 2, 1920 / desktop.clientWidth, 1080 / desktop.clientHeight),
    useCORS: true,
    onclone(clone) {
      for (const link of clone.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
        const css = styles.get(link.href);
        if (css === undefined) continue;
        const style = clone.createElement('style');
        style.media = link.media;
        style.textContent = css;
        link.replaceWith(style);
      }
    },
  });
}

export function useScreensaverRenderer(preset: ScreensaverId | null, locked: boolean) {
  const [prepared, setPrepared] = useState<PreparedSaver>();
  const [failure, setFailure] = useState<{ preset: ScreensaverId; message: string }>();
  useEffect(() => {
    if (!preset || locked || prepared?.preset === preset) return;
    let active = true;
    setFailure(undefined);
    rendererImport ??= import('@dekimdev/screensavers').catch(error => {
      rendererImport = undefined;
      throw error;
    });
    void Promise.all([rendererImport, preset === 'science' ? preloadDesktopCapture() : undefined]).then(
      ([module]) => { if (active) setPrepared({ preset, Renderer: module.ScreenSaver }); },
      () => {
        if (active) setFailure({ preset, message: 'Не удалось запустить заставку' });
      },
    );
    return () => { active = false; };
  }, [preset, locked, prepared?.preset]);
  return { prepared: prepared?.preset === preset ? prepared : undefined, problem: failure?.preset === preset ? failure.message : '' };
}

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

export function Screensaver({ Renderer, preset, text, dismiss, assets, onError }: PreparedSaver & {
  text: string; dismiss: () => void; onError: () => void;
}) {
  const { t } = useUi();
  const overlay = useRef<HTMLDivElement>(null);
  const wakeUp = useRef(dismiss);
  wakeUp.current = dismiss;

  useEffect(() => {
    overlay.current?.focus({ preventScroll: true });
    if (document.fullscreenElement && !document.fullscreenElement.contains(overlay.current)) {
      void document.exitFullscreen().catch(() => {});
    }
    let waking = false;
    let location: [number, number] | undefined;
    const wake = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (waking || !event.isTrusted) return;
      if (event instanceof PointerEvent && event.type === 'pointermove') {
        const moved = location
          ? location[0] !== event.screenX || location[1] !== event.screenY
          : event.movementX !== 0 || event.movementY !== 0;
        location = [event.screenX, event.screenY];
        if (!moved) return;
      }
      if (event.type === 'pointerdown') return;
      waking = true;
      wakeUp.current();
    };
    const events = ['pointerdown', 'pointerup', 'pointermove', 'keydown', 'wheel'];
    for (const event of events) window.addEventListener(event, wake, { capture: true, passive: false });
    return () => { for (const event of events) window.removeEventListener(event, wake, true); };
  }, []);

  return createPortal(<div ref={overlay} className="screensaver" tabIndex={-1}>
    <Renderer preset={preset} text={text} assets={assets} label={t('Заставка')} onError={onError}/>
  </div>, document.body);
}
