import { useEffect, useState } from 'react';
import { Button, Frame, TextInput } from './design';
import { errorText, rpc } from './api';
import { useUi } from './preferences';

export type HostFont = { id: string; family: string; style: string; mono: boolean };
const loaded = new Map<string, Promise<string>>();

export function loadHostFont(font: HostFont) {
  const existing = loaded.get(font.id);
  if (existing) return existing;
  const name = `CLD-${font.id}`;
  const promise = new FontFace(name, `url(/api/font/${font.id})`).load().then(face => {
    document.fonts.add(face);
    return name;
  }, error => { loaded.delete(font.id); throw error; });
  loaded.set(font.id, promise);
  return promise;
}

export function TerminalFontPicker({ selected, choose }: { selected?: string; choose: (font: HostFont) => Promise<void> }) {
  const { t } = useUi();
  const [fonts, setFonts] = useState<HostFont[]>([]);
  const [filter, setFilter] = useState('');
  const [notice, setNotice] = useState('Загрузка списка шрифтов…');
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    let active = true;
    void rpc<HostFont[]>('fonts', { action: 'list' }).then(available => {
      if (active) { setFonts(available); setNotice(''); }
    }, error => { if (active) setNotice(errorText(error)); });
    return () => { active = false; };
  }, []);
  const matching = fonts.filter(font => `${font.family} ${font.style}`.toLowerCase().includes(filter.trim().toLowerCase()));
  return <Frame className="terminal-font-picker">
    <TextInput aria-label={t('Поиск шрифта')} placeholder={t('Найти шрифт')} value={filter} onChange={event => setFilter(event.target.value)} fullWidth/>
    <Frame className="inset scroll terminal-fonts" aria-label={t('Шрифты хоста')}>
      {matching.map(font => <Button key={font.id} disabled={picking} active={selected === font.id} onClick={() => {
        setPicking(true); setNotice('Загрузка шрифта…');
        void choose(font).catch(error => { setNotice(errorText(error)); setPicking(false); });
      }}>{font.family}{font.style ? ` · ${font.style}` : ''}</Button>)}
    </Frame>
    <span role="status">{t(notice || `Шрифтов: ${matching.length}`)}</span>
  </Frame>;
}
