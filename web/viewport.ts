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

export function taskbarHeight(height: number | null, compact: boolean) {
  return height ?? (compact ? 36 : 28);
}

function desktopViewport(height: number, compact: boolean, panelHeight: number | null): DesktopViewport {
  return { width: innerWidth, height: Math.max(1, height - taskbarHeight(panelHeight, compact)), compact };
}

export function useDesktopViewport(panelHeight: number | null): DesktopViewport {
  const [viewport, setViewport] = useState(() => desktopViewport(visibleHeight(), isCompactViewport(), panelHeight));
  useLayoutEffect(() => {
    const media = matchMedia(compactQuery);
    const root = document.documentElement;
    const update = () => {
      const height = visibleHeight();
      root.style.setProperty('--viewport-height', `${height}px`);
      root.style.setProperty('--viewport-bottom', `${Math.max(0, innerHeight - height)}px`);
      root.style.setProperty('--taskbar-height', `${taskbarHeight(panelHeight, media.matches)}px`);
      const next = desktopViewport(height, media.matches, panelHeight);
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
      root.style.removeProperty('--taskbar-height');
    };
  }, [panelHeight]);
  return viewport;
}
