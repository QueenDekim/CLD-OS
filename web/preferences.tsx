import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { translate } from './locale';
import { darkTheme } from './theme';

export type StreamQuality = { fps: number; depth: number; bitrate: number; adaptive: boolean };
export const screensaverNames = { off: 'Отключена', stars: 'Звёздное поле', pipes: 'Трубы', marquee: 'Бегущая строка', blank: 'Чёрный экран' } as const;
export type ScreensaverKind = keyof typeof screensaverNames;
export type ScreensaverSettings = { kind: ScreensaverKind; minutes: number; lock: boolean; text: string };
export const minimumStreamBitrate = (adaptive: boolean) => adaptive ? 1000 : 256;

function normalizeStreamQuality(quality: StreamQuality): StreamQuality {
  return { ...quality, bitrate: Math.max(minimumStreamBitrate(quality.adaptive), quality.bitrate) };
}

export type Preferences = {
  language: 'ru' | 'en'; theme: 'light' | 'dark'; text: number; icons: number;
  wallpaper: 'default' | 'teal' | 'navy' | 'custom'; picture: string; wallpaperId?: string; explorer: 'icons' | 'details';
  streamDebug: boolean;
  streamQuality: StreamQuality;
  taskbarIconsOnly: boolean;
  taskbarHeight: number | null;
  screensaver: ScreensaverSettings;
  widgets: { cpu: boolean; memory: boolean; disk: boolean; http: boolean; icmp: boolean };
  probes: { http: string; icmp: string };
};

export const defaults: Preferences = {
  language: 'ru', theme: 'light', text: 100, icons: 100, wallpaper: 'default', picture: '', explorer: 'icons', streamDebug: false,
  streamQuality: { fps: 30, depth: 24, bitrate: 6000, adaptive: false },
  taskbarIconsOnly: false, taskbarHeight: null,
  screensaver: { kind: 'off', minutes: 5, lock: true, text: 'CLD/OS' },
  widgets: { cpu: false, memory: false, disk: false, http: false, icmp: false },
  probes: { http: '', icmp: '' },
};
const Ui = createContext({ preferences: defaults, t: (text: string) => text, update: (_values: Partial<Preferences>): boolean => true });
export const useUi = () => useContext(Ui);

function read(key: string): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    return { ...defaults, ...saved,
      widgets: { ...defaults.widgets, ...saved.widgets },
      probes: { ...defaults.probes, ...(typeof saved.probeTarget === 'string'
        ? { [saved.probeType === 'icmp' ? 'icmp' : 'http']: saved.probeTarget } : {}), ...saved.probes },
      streamQuality: normalizeStreamQuality({ ...defaults.streamQuality, ...saved.streamQuality }),
      screensaver: {
        kind: Object.hasOwn(screensaverNames, saved.screensaver?.kind) ? saved.screensaver.kind : 'off',
        minutes: Math.max(1, Math.min(120, Math.round(Number(saved.screensaver?.minutes)) || defaults.screensaver.minutes)),
        lock: saved.screensaver?.lock !== false,
        text: typeof saved.screensaver?.text === 'string' ? saved.screensaver.text.slice(0, 80) : defaults.screensaver.text,
      },
      taskbarIconsOnly: saved.taskbarIconsOnly === true,
      taskbarHeight: typeof saved.taskbarHeight === 'number' && Number.isFinite(saved.taskbarHeight)
        ? Math.max(28, Math.min(64, Math.round(saved.taskbarHeight))) : null,
      text: Math.max(85, Math.min(135, Number(saved.text) || 100)), icons: Math.max(70, Math.min(150, Number(saved.icons) || 100)) };
  } catch { return defaults; }
}

export function UiProvider({ account, children }: { account?: string; children: ReactNode }) {
  const key = `cld-ui:${account ?? 'login'}`;
  const [preferences, setPreferences] = useState(() => read(key));
  const current = useRef(preferences);
  const update = useCallback((values: Partial<Preferences>) => {
    const next = { ...current.current, ...values };
    if (values.streamQuality) next.streamQuality = normalizeStreamQuality(values.streamQuality);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      if (values.language) localStorage.setItem('cld-ui:login', JSON.stringify({ language: values.language }));
    } catch { return false; }
    current.current = next;
    setPreferences(next);
    return true;
  }, [key]);
  useEffect(() => {
    const root = document.documentElement;
    root.lang = preferences.language;
    root.dataset.theme = preferences.theme;
    root.dataset.wallpaper = preferences.wallpaper;
    root.style.setProperty('--text-scale', String(preferences.text / 100));
    const url = preferences.wallpaperId && /^[a-f0-9]{32}$/.test(preferences.wallpaperId)
      ? `/api/wallpapers/${preferences.wallpaperId}`
      : /^data:image\/(?:png|jpeg|webp);base64,[\w+/=]+$/.test(preferences.picture) ? preferences.picture : '';
    root.style.setProperty('--wallpaper-picture', preferences.wallpaper === 'custom' && url ? `url("${url}")` : 'none');
  }, [preferences]);
  useEffect(() => {
    const style = document.documentElement.style;
    for (const [name, value] of Object.entries(darkTheme)) {
      if (preferences.theme === 'dark') style.setProperty(name, value);
      else style.removeProperty(name);
    }
  }, [preferences.theme]);
  return <Ui.Provider value={{ preferences, update, t: text => translate(preferences.language, text) }}>{children}</Ui.Provider>;
}
