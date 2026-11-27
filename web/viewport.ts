import { useLayoutEffect, useState } from 'react';
import type { NativeSize } from './api';

const compactQuery = '(max-width: 700px), (max-height: 500px) and (pointer: coarse)';
export const isCompactViewport = () => matchMedia(compactQuery).matches;
export type DesktopViewport = NativeSize & { compact: boolean };

export function visibleHeight() {
  const visual = window.visualViewport;
  // Browser zoom is user-controlled. Only use the visual viewport for browser chrome and the keyboard.
  const height = visual && Math.abs(visual.scale - 1) < .01 ? Math.min(innerHeight, visual.height) : innerHeight;
  return Math.max(1, Math.floor(height));
}

function desktopViewport(height: number, compact: boolean): DesktopViewport {
  const taskbar = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--taskbar-height'), 10) || 28;
  return { width: innerWidth, height: Math.max(1, height - taskbar), compact };
}

export function useDesktopViewport(): DesktopViewport {
  const [viewport, setViewport] = useState(() => desktopViewport(visibleHeight(), isCompactViewport()));
  useLayoutEffect(() => {
    const media = matchMedia(compactQuery);
    const root = document.documentElement;
    const update = () => {
      const height = visibleHeight();
      root.style.setProperty('--viewport-height', `${height}px`);
      root.style.setProperty('--viewport-bottom', `${Math.max(0, innerHeight - height)}px`);
      const next = desktopViewport(height, media.matches);
      setViewport(previous => previous.width === next.width && previous.height === next.height && previous.compact === next.compact
        ? previous : next);
    };
    update();
    addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    media.addEventListener('change', update);
    return () => {
      removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
      media.removeEventListener('change', update);
    };
  }, []);
  return viewport;
}
