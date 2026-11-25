import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { tokens as dark } from '@react95/core/themes/tokens/modernDark';
import { translate } from './locale';

export type Preferences = {
  language: 'ru' | 'en'; theme: 'light' | 'dark'; text: number; icons: number;
  wallpaper: 'default' | 'teal' | 'navy' | 'custom'; picture: string; explorer: 'icons' | 'details';
};

export const defaults: Preferences = {
  language: 'ru', theme: 'light', text: 100, icons: 100, wallpaper: 'default', picture: '', explorer: 'icons',
};
const Ui = createContext({ preferences: defaults, t: (text: string) => text, update: (_values: Partial<Preferences>): boolean => true });
export const useUi = () => useContext(Ui);

function read(key: string): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    return { ...defaults, ...saved,
      text: Math.max(85, Math.min(135, Number(saved.text) || 100)), icons: Math.max(70, Math.min(150, Number(saved.icons) || 100)) };
  } catch { return defaults; }
}

export function UiProvider({ account, children }: { account?: string; children: ReactNode }) {
  const key = `cld-ui:${account ?? 'login'}`;
  const [preferences, setPreferences] = useState(() => read(key));
  function update(values: Partial<Preferences>) {
    const next = { ...preferences, ...values };
    try {
      localStorage.setItem(key, JSON.stringify(next));
      if (values.language) localStorage.setItem('cld-ui:login', JSON.stringify({ language: values.language }));
    } catch { return false; }
    setPreferences(next);
    return true;
  }
  useEffect(() => {
    const root = document.documentElement;
    root.lang = preferences.language;
    root.dataset.theme = preferences.theme;
    root.dataset.wallpaper = preferences.wallpaper;
    root.style.setProperty('--text-scale', String(preferences.text / 100));
    root.style.setProperty('--wallpaper-picture', preferences.wallpaper === 'custom' && /^data:image\/(?:png|jpeg|webp);base64,[\w+/=]+$/.test(preferences.picture)
      ? `url("${preferences.picture}")` : 'none');
    const darkColors = { ...dark.colors, headerText: '#f5f5f6', headerNotActiveText: '#c5c7cf' };
    for (const [group, values] of [['color', darkColors], ['shadow', dark.shadows]] as const) {
      for (const [name, value] of Object.entries(values)) {
        const variable = `--r95-${group}-${name}`;
        if (preferences.theme === 'dark') root.style.setProperty(variable, String(value));
        else root.style.removeProperty(variable);
      }
    }
  }, [preferences]);
  return <Ui.Provider value={{ preferences, update, t: text => translate(preferences.language, text) }}>{children}</Ui.Provider>;
}
