import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useUi } from './preferences';
import type { ScreensaverSettings } from './preferences';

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

const stars = (ctx: CanvasRenderingContext2D) => {
  const points = Array.from({ length: 170 }, () => ({ x: Math.random() * 2 - 1, y: Math.random() * 2 - 1, z: Math.random() + .04 }));
  return (width: number, height: number, time: number) => {
    for (const star of points) {
      star.z -= time * .24;
      const x = width / 2 + star.x * width * .45 / star.z;
      const y = height / 2 + star.y * height * .45 / star.z;
      if (star.z <= .04 || x < 0 || y < 0 || x >= width || y >= height) {
        Object.assign(star, { x: Math.random() * 2 - 1, y: Math.random() * 2 - 1, z: 1 });
        continue;
      }
      ctx.fillStyle = `rgba(211,232,255,${Math.max(.15, 1 - star.z)})`;
      const size = Math.min(4, 1 / star.z);
      ctx.fillRect(x, y, size, size);
    }
  };
};

function pipes(ctx: CanvasRenderingContext2D) {
  const colors = [190, 325, 45, 122, 264];
  const joints: { x: number; y: number; hue: number; fromX: number; fromY: number }[] = [];
  let x = 5, y = 4, step = 0, clock = 0, direction = 0;
  return (width: number, height: number, time: number) => {
    const gap = Math.max(20, Math.min(width, height) / 13);
    const cols = Math.max(3, Math.floor(width / gap) - 1), rows = Math.max(3, Math.floor(height / gap) - 1);
    clock += time;
    if (!joints.length || clock >= .13) {
      clock = 0;
      const next = [[1, 0], [0, 1], [-1, 0], [0, -1]];
      const available = next.map(([dx, dy], index) => ({ dx, dy, index })).filter(({ dx, dy, index }) =>
        index !== (direction + 2) % 4 && x + dx >= 1 && x + dx <= cols && y + dy >= 1 && y + dy <= rows);
      const move = available[Math.floor(Math.random() * available.length)];
      if (!move || step >= 64) { x = Math.ceil(cols / 2); y = Math.ceil(rows / 2); joints.length = 0; step = 0; }
      else {
        joints.push({ fromX: x, fromY: y, x: x + move.dx, y: y + move.dy, hue: colors[Math.floor(step / 13) % colors.length] });
        x += move.dx; y += move.dy; direction = move.index; step++;
      }
    }
    ctx.lineCap = 'round';
    for (const joint of joints) {
      const { x, y, fromX, fromY, hue } = joint;
      for (const [radius, contrast] of [[.33, 26], [.24, 49], [.09, 74]]) {
        ctx.strokeStyle = `hsl(${hue} 72% ${contrast}%)`;
        ctx.lineWidth = gap * radius;
        ctx.beginPath(); ctx.moveTo(fromX * gap, fromY * gap); ctx.lineTo(x * gap, y * gap); ctx.stroke();
      }
    }
  };
}

export function Screensaver({ settings, dismiss }: { settings: ScreensaverSettings; dismiss: () => void }) {
  const { t } = useUi();
  const canvas = useRef<HTMLCanvasElement>(null);
  const onDismiss = useRef(dismiss);
  onDismiss.current = dismiss;
  useEffect(() => {
    const wake = (event: Event) => {
      if (performance.now() - started < 300 && event.type === 'pointermove') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onDismiss.current();
    };
    const started = performance.now();
    const wakeEvents = ['pointerup', 'pointermove', 'keydown', 'wheel'];
    for (const event of wakeEvents) window.addEventListener(event, wake, { capture: true, passive: false });
    return () => { for (const event of wakeEvents) window.removeEventListener(event, wake, true); };
  }, []);
  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext('2d');
    if (!element || !ctx || settings.kind === 'blank') return;
    const draw = settings.kind === 'stars' ? stars(ctx) : settings.kind === 'pipes' ? pipes(ctx) : undefined;
    let last = 0, position = 0, frame = 0;
    const update = (now: number) => {
      const width = Math.max(1, element.clientWidth), height = Math.max(1, element.clientHeight);
      if (width !== element.width || height !== element.height) { element.width = width; element.height = height; }
      const delta = last ? Math.min((now - last) / 1000, .05) : 0;
      last = now;
      ctx.clearRect(0, 0, width, height);
      if (draw) draw(width, height, delta);
      else {
        ctx.font = `bold ${Math.max(28, Math.min(108, height / 8))}px Tahoma, sans-serif`;
        ctx.fillStyle = '#57f0e2';
        ctx.textBaseline = 'middle';
        const text = settings.text || 'CLD/OS';
        const span = width + ctx.measureText(text).width;
        position = (position + delta * Math.max(80, width * .15)) % span;
        ctx.fillText(text, width - position, height / 2);
      }
      frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [settings.kind, settings.text]);
  return createPortal(<div className="screensaver" role="img" aria-label={t('Заставка')}><canvas ref={canvas}/></div>,
    document.fullscreenElement instanceof HTMLElement && !(document.fullscreenElement instanceof HTMLIFrameElement)
      ? document.fullscreenElement : document.body);
}
