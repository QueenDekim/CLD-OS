import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { screensaverPresets } from '@dekimdev/screensavers/presets';
import type { ScreensaverId } from '@dekimdev/screensavers/presets';
import { translate } from './locale';
import { darkTheme, night } from './theme';

export type StreamQuality = { fps: number; depth: number; bitrate: number; adaptive: boolean };
export type ScreensaverSettings = { preset: ScreensaverId | null; minutes: number; lock: boolean; text: string; text3d: string };
const previousScreensavers: Record<string, ScreensaverId> = {
  stars: 'starfield', orbit: 'starfield', ribbons: 'beziers', prism: 'mystify', message: 'marquee',
  'scrnsave.scr': 'blank', 'ssbezier.scr': 'beziers', 'ssmyst.scr': 'mystify',
  'ssmarque.scr': 'marquee', 'ssstars.scr': 'starfield',
  'sspipes.scr': 'pipes-3d', pipes: 'pipes-3d', circuits: 'pipes-3d',
  'ssmaze.scr': 'maze-3d',
};

function readScreensaverPreset(saved: { preset?: unknown; file?: unknown; kind?: unknown } | undefined): ScreensaverId | null {
  const value = saved?.preset !== undefined ? saved.preset : saved?.file !== undefined ? saved.file : saved?.kind;
  return screensaverPresets.find(item => item.id === value)?.id ??
    (typeof value === 'string' && Object.hasOwn(previousScreensavers, value) ? previousScreensavers[value] : null);
}
export const minimumStreamBitrate = (adaptive: boolean) => adaptive ? 1000 : 256;

function normalizeStreamQuality(quality: StreamQuality): StreamQuality {
  return { ...quality, bitrate: Math.max(minimumStreamBitrate(quality.adaptive), quality.bitrate) };
}

export const startKeys = ['system', 'apps', 'files', 'terminal', 'store', 'studio', 'settings', 'service', 'run', 'power'] as const;
export type StartKey = typeof startKeys[number];
export type Preferences = {
  startOrder: StartKey[];
  startHidden: StartKey[];
  programsMenu: boolean;
  accent: Record<'light' | 'dark', string>;
  language: 'ru' | 'en'; theme: 'light' | 'dark'; text: number; icons: number;
  wallpaper: 'default' | 'teal' | 'navy' | 'custom'; picture: string; wallpaperId?: string; explorer: 'icons' | 'details'; explorerPreview: boolean;
  streamDebug: boolean;
  streamQuality: StreamQuality;
  taskbarIconsOnly: boolean;
  taskbarHeight: number | null;
  screensaver: ScreensaverSettings;
  widgets: { cpu: boolean; memory: boolean; disk: boolean; http: boolean; icmp: boolean };
  probes: { http: string; icmp: string };
};

export const defaults: Preferences = {
  startOrder: [...startKeys], startHidden: [], programsMenu: true,
  accent: { light: '#000080', dark: night.headerBackground },
  language: 'ru', theme: 'light', text: 100, icons: 100, wallpaper: 'default', picture: '', explorer: 'icons', explorerPreview: false, streamDebug: false,
  streamQuality: { fps: 30, depth: 24, bitrate: 6000, adaptive: false },
  taskbarIconsOnly: false, taskbarHeight: null,
  screensaver: { preset: null, minutes: 5, lock: true, text: 'Windows NT 5.0', text3d: 'OpenGL' },
  widgets: { cpu: false, memory: false, disk: false, http: false, icmp: false },
  probes: { http: '', icmp: '' },
};
const Ui = createContext({ preferences: defaults, t: (text: string) => text, update: (_values: Partial<Preferences>): boolean => true });
export const useUi = () => useContext(Ui);

function read(key: string): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    return { ...defaults, ...saved,
      startOrder: [...new Set<StartKey>([...(saved.startOrder ?? []).filter((id: StartKey) => startKeys.includes(id)), ...startKeys])],
      startHidden: startKeys.filter(id => saved.startHidden?.includes(id)),
      accent: { ...defaults.accent, ...saved.accent,
        ...(saved.accent?.dark === '#273d75' && !saved.accentVersion ? { dark: defaults.accent.dark } : {}) },
      widgets: { ...defaults.widgets, ...saved.widgets },
      probes: { ...defaults.probes, ...(typeof saved.probeTarget === 'string'
        ? { [saved.probeType === 'icmp' ? 'icmp' : 'http']: saved.probeTarget } : {}), ...saved.probes },
      streamQuality: normalizeStreamQuality({ ...defaults.streamQuality, ...saved.streamQuality }),
      screensaver: {
        preset: readScreensaverPreset(saved.screensaver),
        minutes: Math.max(1, Math.min(120, Math.round(Number(saved.screensaver?.minutes)) || defaults.screensaver.minutes)),
        lock: saved.screensaver?.lock !== false,
        text: typeof saved.screensaver?.text === 'string' ? saved.screensaver.text.slice(0, 80) : defaults.screensaver.text,
        text3d: typeof saved.screensaver?.text3d === 'string' ? saved.screensaver.text3d.slice(0, 80) : defaults.screensaver.text3d,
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
      localStorage.setItem(key, JSON.stringify({ ...next, accentVersion: 2 }));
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
    const color = preferences.accent[preferences.theme];
    if (/^#[0-9a-f]{6}$/i.test(color)) {
      style.setProperty('--cld-accent', color);
      const [r, g, b] = color.slice(1).match(/../g)!.map(x => parseInt(x, 16));
      const linear = (v: number) => v <= 10 ? v / 3294.6 : ((v / 255 + .055) / 1.055) ** 2.4;
      const luminance = .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
      style.setProperty('--cld-caption', luminance > .179 ? '#000' : '#fff');
    }
  }, [preferences.theme, preferences.accent]);
  return <Ui.Provider value={{ preferences, update, t: text => translate(preferences.language, text) }}>{children}</Ui.Provider>;
}
