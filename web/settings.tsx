/// <reference types="vite/client" />
import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { RadioButton } from '@react95/core/RadioButton';
import { Range } from '@react95/core/Range';
import { Fieldset } from '@react95/core/Fieldset';
import { Checkbox } from '@react95/core/Checkbox';
import { Button, Frame } from './design';
import { defaults, useUi } from './preferences';
import type { Preferences } from './preferences';
import { errorText, rpc } from './api';
import { version as sourceVersion } from '../package.json';
const version = import.meta.env.VITE_CLD_VERSION || sourceVersion;

const wallpapers = [['default', 'Стандартные'], ['teal', 'Бирюзовые'], ['navy', 'Синие'], ['custom', 'Свои обои']] as const;
type Graphics = { available: boolean; enabled: boolean };

async function wallpaperPicture(file: File) {
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d')!;
    let scale = Math.min(1, 2560 / Math.max(image.width, image.height));
    for (;;) {
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const picture = canvas.toDataURL('image/webp', .88);
      if (picture.length <= 2_000_000) return picture;
      scale *= .75;
    }
  } finally { image.close(); }
}

export function SettingsPane() {
  const { preferences, update, t } = useUi();
  const [status, setStatus] = useState('');
  const [graphics, setGraphics] = useState<Graphics>();
  const [changingGraphics, setChangingGraphics] = useState(false);
  const latest = useRef({ update, t });
  latest.current = { update, t };
  const upload = useRef(0);
  useEffect(() => () => { upload.current++; }, []);
  useEffect(() => {
    let active = true;
    void rpc<Graphics>('stream-gpu', { action: 'get' }).then(result => {
      if (active) setGraphics(result);
    }, error => { if (active) setStatus(errorText(error)); });
    return () => { active = false; };
  }, []);
  async function configureGraphics(enabled: boolean) {
    if (!graphics?.available || changingGraphics) return;
    setChangingGraphics(true);
    setStatus('');
    try {
      setGraphics(await rpc<Graphics>('stream-gpu', { action: 'set', enabled }));
    } catch (error) { setStatus(errorText(error)); }
    finally { setChangingGraphics(false); }
  }
  function save(values: Partial<Preferences>) { if (!update(values)) setStatus(t('Не удалось сохранить обои')); }
  async function wallpaper(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (!file) return;
    const attempt = ++upload.current;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) && (file.type || !/\.(png|jpe?g|webp)$/i.test(file.name))) {
      setStatus(t('Допустимы изображения PNG, JPEG и WebP'));
      return;
    }
    setStatus('');
    try {
      const picture = await wallpaperPicture(file);
      if (upload.current !== attempt) return;
      const applied = latest.current.update({ wallpaper: 'custom', picture });
      setStatus(latest.current.t(applied ? 'Обои загружены' : 'Не удалось сохранить обои'));
    } catch (error) {
      if (upload.current === attempt) setStatus(errorText(error));
    }
  }
  return <Frame className="pane scroll settings-pane">
    <Fieldset legend={t('Язык интерфейса')}>
      <RadioButton name="language" checked={preferences.language === 'ru'} onChange={() => save({ language: 'ru' })}>{t('Русский')}</RadioButton>
      <RadioButton name="language" checked={preferences.language === 'en'} onChange={() => save({ language: 'en' })}>{t('Английский')}</RadioButton>
    </Fieldset>
    <Fieldset legend={t('Тема')}>
      <RadioButton name="theme" checked={preferences.theme === 'light'} onChange={() => save({ theme: 'light' })}>{t('Светлая')}</RadioButton>
      <RadioButton name="theme" checked={preferences.theme === 'dark'} onChange={() => save({ theme: 'dark' })}>{t('Тёмная')}</RadioButton>
    </Fieldset>
    <Fieldset className="settings-scale" legend={t('Масштаб текста')}>
      <Range aria-label={t('Масштаб текста')} value={preferences.text} min={85} max={135} step={5}
        onChange={event => save({ text: Number(event.target.value) })}/><span>{preferences.text}%</span>
    </Fieldset>
    <Fieldset className="settings-scale" legend={t('Масштаб значков')}>
      <Range aria-label={t('Масштаб значков')} value={preferences.icons} min={70} max={150} step={5}
        onChange={event => save({ icons: Number(event.target.value) })}/><span>{preferences.icons}%</span>
    </Fieldset>
    <Frame className="settings-wide settings-gpu" title={graphics?.available ? undefined : t(graphics ? 'Аппаратный кодировщик GPU недоступен' : 'Загрузка…')}>
      <Checkbox label={t('GPU-ускорение стриминга')} checked={graphics?.enabled ?? false} disabled={!graphics?.available || changingGraphics}
        onChange={event => void configureGraphics(event.currentTarget.checked)}/>
    </Frame>
    <Fieldset className="settings-wide" legend={t('Обои рабочего стола')}>
      {wallpapers.map(([id, label]) => <RadioButton key={id} name="wallpaper" checked={preferences.wallpaper === id}
        disabled={id === 'custom' && !preferences.picture} onChange={() => save({ wallpaper: id })}>{t(label)}</RadioButton>)}
      <Frame className="upload-drop wallpaper-drop" aria-label={t('Загрузить обои')}
        onDragOver={(event: DragEvent<HTMLDivElement>) => event.preventDefault()} onDrop={wallpaper}>
        {t('Перетащите PNG, JPEG или WebP сюда')}
      </Frame>
    </Fieldset>
    <Fieldset className="settings-wide" legend={t('О программе')}>
      <strong>CLD/OS {version}</strong>
      <div>{t('Разработчик')} · Victor Collins (DekimDev)</div>
      <div>{t('Компоненты интерфейса')} · <a href="https://github.com/React95/React95" target="_blank" rel="noreferrer">React95</a></div>
    </Fieldset>
    <Frame className="settings-wide settings-footer"><span role="status">{status}</span><Button onClick={() => {
      upload.current++; setStatus(''); save(defaults);
      if (graphics?.available && !graphics.enabled) void configureGraphics(true);
    }}>{t('Сбросить настройки')}</Button></Frame>
  </Frame>;
}
