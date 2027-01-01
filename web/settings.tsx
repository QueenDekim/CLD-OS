/// <reference types="vite/client" />
import { useEffect, useRef, useState } from 'react';
import { RadioButton } from '@react95/core/RadioButton';
import { Range } from '@react95/core/Range';
import { Fieldset } from '@react95/core/Fieldset';
import { Checkbox } from '@react95/core/Checkbox';
import { Tabs } from '@react95/core/Tabs';
import { Tab } from '@react95/core/Tab';
import { Tooltip } from '@react95/core/Tooltip';
import { Dropdown } from '@react95/core/Dropdown';
import { Winhlp324001 } from '@react95/icons/Winhlp324001';
import { screensaverPresets } from '@dekimdev/screensavers/presets';
import type { ScreensaverId } from '@dekimdev/screensavers/presets';
import { Button, Frame, PanelToggle, TextInput } from './design';
import { defaults, minimumStreamBitrate, useUi } from './preferences';
import type { ScreensaverSettings, StreamQuality } from './preferences';
import { errorText, rpc, toBase64 } from './api';
import { shortcuts } from './shortcuts';
import { Icon } from './icons';
import { DesktopDialog, ErrorAlert } from './dialog';
import { FilePicker } from './explorer';
import { useWindowState } from './workspace-state';
import { taskbarHeight } from './viewport';
import { cldVersion } from './version';

const wallpapers = [['default', 'Стандартные'], ['teal', 'Бирюзовые'], ['navy', 'Синие']] as const;
type Graphics = { available: boolean; enabled: boolean };
type ScreensaverPreview = { ready: boolean; problem: string; start: () => void };
const screensaverNames: Record<ScreensaverId, string> = {
  blank: 'Чёрный экран', beziers: 'Кривые Безье', marquee: 'Бегущая строка',
  mystify: 'Сплетение', starfield: 'Звёздное небо',
  'pipes-3d': 'Трёхмерные трубы', 'maze-3d': 'Трёхмерный лабиринт', 'flying-windows': 'Летающие окна',
  'text-3d': 'Трёхмерный текст', 'flying-objects-3d': 'Трёхмерные летающие объекты', 'flower-box-3d': 'Трёхмерный цветок',
  'dangerous-creatures': 'Опасные существа', 'inside-your-computer': 'Внутри компьютера',
  'leonardo-da-vinci': 'Леонардо да Винчи', science: 'Наука', nature: 'Природа',
};
function ScreensaverPane({ ready, problem, start }: ScreensaverPreview) {
  const { preferences, update, t } = useUi();
  const settings = preferences.screensaver;
  const [minutes, setMinutes] = useState(String(settings.minutes));
  const configure = (values: Partial<ScreensaverSettings>) => update({ screensaver: { ...settings, ...values } });
  const entries = screensaverPresets.map(({ id }) => ({ id, name: t(screensaverNames[id]) }));
  const selected = entries.find(entry => entry.id === settings.preset);
  const disabled = !selected;
  return <Fieldset className="screensaver-settings" legend={t('Заставка')}>
    <Frame className="screensaver-fields">
      <label htmlFor="screensaver-kind">{t('Вид заставки')}</label>
      <Dropdown id="screensaver-kind" options={[t('Отключена'), ...entries.map(entry => entry.name)]} value={selected?.name ?? t('Отключена')}
        onChange={event => configure({
          preset: entries.find(entry => entry.name === event.currentTarget.value)?.id ?? null,
        })}/>
      <label htmlFor="screensaver-delay">{t('Ожидание, мин.')}</label>
      <TextInput id="screensaver-delay" type="number" min={1} max={120} value={minutes} disabled={disabled}
        onChange={event => setMinutes(event.currentTarget.value)} onBlur={() => {
          const value = /^\d+$/.test(minutes) ? Math.min(120, Math.max(1, Number(minutes))) : settings.minutes;
          setMinutes(String(value));
          configure({ minutes: value });
        }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/>
      {(settings.preset === 'marquee' || settings.preset === 'text-3d') && <>
        <label htmlFor="screensaver-text">{t('Текст заставки')}</label>
        <TextInput id="screensaver-text" maxLength={80} value={settings.preset === 'marquee' ? settings.text : settings.text3d}
          onChange={event => configure({ [settings.preset === 'marquee' ? 'text' : 'text3d']: event.currentTarget.value })}/>
      </>}
    </Frame>
    <Checkbox label={t('Требовать пароль при выходе из заставки')} disabled={disabled} checked={settings.lock}
      onChange={event => configure({ lock: event.currentTarget.checked })}/>
    <Button disabled={disabled || !ready} onClick={start}>{t('Просмотр')}</Button>
    {!disabled && !ready && !problem && <span role="status">{t('Подготовка заставки…')}</span>}
    {!disabled && problem && <span role="alert">{t(problem)}</span>}
  </Fieldset>;
}

async function wallpaperPicture(file: File) {
  if (file.type === 'image/gif' || /\.gif$/i.test(file.name)) {
    if (file.size > 4 * 1024 * 1024) throw new Error('Слишком большой файл обоев');
    return toBase64(new Uint8Array(await file.arrayBuffer()));
  }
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
      if (picture.length <= 2_000_000) return picture.split(',')[1];
      scale *= .75;
    }
  } finally { image.close(); }
}

const palette = [
  '000000','800000','008000','808000','000080','800080','008080','808080',
  'c0c0c0','ff0000','00ff00','ffff00','0000ff','ff00ff','00ffff','ffffff',
  '400000','804000','004000','004040','000040','400040','400080','273d75',
  'ff8080','ffc080','ffff80','80ff80','80ffff','8080ff','ff80c0','ff80ff',
  '804040','ff8000','808040','408080','0080ff','004080','804080','404040',
  '800040','ff0040','80ff00','00ff80','0080c0','8000ff','c080ff','ff0080',
];

function AccentPicker({ theme, close }: { theme: 'light' | 'dark'; close: () => void }) {
  const { preferences, update, t } = useUi();
  const [color, setColor] = useState(preferences.accent[theme]);
  return <DesktopDialog close={close} request={{
    title: theme === 'light' ? 'Акцент светлой темы' : 'Акцент тёмной темы',
    confirmText: 'OK', confirm: () => update({ accent: { ...preferences.accent, [theme]: color } }),
    children: <>
      <Fieldset legend={t('Основные цвета')}>
        <Frame className="accent-palette">{palette.map(hex =>
          <Button className="accent-chip" key={hex} aria-label={'#' + hex} aria-pressed={color === '#' + hex}
            onClick={() => setColor('#' + hex)}><span style={{ backgroundColor: '#' + hex }}/></Button>)}</Frame>
      </Fieldset>
      <Frame className="accent-channels">
        <Frame className="sample" style={{ backgroundColor: color }}/> <span>{color.toUpperCase()}</span>
        {['Красный', 'Зелёный', 'Синий'].map((name, i) => {
          const index = i * 2 + 1;
          const value = parseInt(color.slice(index, index + 2), 16);
          return <div key={name} style={{ display: 'contents' }}>
            <span>{t(name)}</span><Range aria-label={t(name)} min={0} max={255} step={1} value={value}
              onChange={event => setColor(color.slice(0, index) + Number(event.target.value).toString(16).padStart(2, '0') + color.slice(index + 2))}/>
            <span>{value}</span>
          </div>;
        })}
      </Frame>
    </>,
  }}/>;
}

export function SettingsPane({ home, instance, compact, personalizationRequest, screensaver, showVersion }: {
  home: string; instance?: string; compact: boolean; personalizationRequest?: string; screensaver: ScreensaverPreview;
  showVersion: () => void;
}) {
  const { preferences, update, t } = useUi();
  const quality = preferences.streamQuality;
  const minimumBitrate = minimumStreamBitrate(quality.adaptive);
  const [bitrate, setBitrate] = useState(String(quality.bitrate));
  useEffect(() => setBitrate(String(quality.bitrate)), [quality.bitrate]);
  function updateQuality(next: Partial<StreamQuality>) { update({ streamQuality: { ...quality, ...next } }); }
  function saveBitrate() {
    const value = /^\d+$/.test(bitrate) ? Math.max(minimumBitrate, Math.min(24000, Number(bitrate))) : quality.bitrate;
    setBitrate(String(value));
    if (value !== quality.bitrate) updateQuality({ bitrate: value });
  }
  const [tab, setTab, tabReady] = useWindowState(instance, 'tab', 'Интерфейс');
  const handledRequest = useRef<string>();
  const openPersonalization = personalizationRequest && personalizationRequest !== handledRequest.current;
  useEffect(() => {
    if (openPersonalization && tabReady) {
      handledRequest.current = personalizationRequest;
      setTab('Персонализация');
    }
  }, [personalizationRequest, tabReady]);
  const [pictures, setPictures] = useState<{ id: string; name: string }[]>([]);
  const [problem, setProblem] = useState('');
  const [accentTheme, pickAccent] = useState<'light' | 'dark'>();
  const [picker, setPicker] = useState(false);
  const [removing, setRemoving] = useState<string>();
  const [renaming, setRenaming] = useState<{ id: string; name: string }>();
  const [graphics, setGraphics] = useState<Graphics>();
  const [changingGraphics, setChangingGraphics] = useState(false);
  const [uploading, setUploading] = useState(false);
  useEffect(() => {
    let active = true;
    const failure = (error: unknown) => { if (active) setProblem(errorText(error)); };
    const refresh = () => { void rpc<{ id: string; name: string }[]>('wallpapers', { action: 'list' }).then(items => {
      if (active) setPictures(items);
    }, failure); };
    refresh();
    void rpc<Graphics>('stream-gpu', { action: 'get' }).then(value => { if (active) setGraphics(value); }, failure);
    window.addEventListener('cld-wallpapers', refresh);
    return () => { active = false; window.removeEventListener('cld-wallpapers', refresh); };
  }, []);
  async function configureGraphics(enabled: boolean) {
    setChangingGraphics(true);
    try { setGraphics(await rpc<Graphics>('stream-gpu', { action: 'set', enabled })); }
    catch (error) { setProblem(errorText(error)); }
    finally { setChangingGraphics(false); }
  }
  async function savePicture(data: { image: string } | { path: string }) {
    const wallpaperId = await rpc<string>('wallpapers', { action: 'add', ...data });
    update({ wallpaper: 'custom', wallpaperId });
    window.dispatchEvent(new Event('cld-wallpapers'));
  }
  async function upload(file: File) {
    setUploading(true);
    try { await savePicture({ image: await wallpaperPicture(file) }); }
    catch (error) { setProblem(errorText(error)); }
    finally { setUploading(false); }
  }
  async function remove(id: string) {
    try {
      if (!id) {
        update({ picture: '', ...(preferences.wallpaper === 'custom' && !preferences.wallpaperId ? { wallpaper: 'default' } : {}) });
        return;
      }
      await rpc('wallpapers', { action: 'delete', id });
      if (id === preferences.wallpaperId) update({ wallpaper: 'default', wallpaperId: undefined });
      window.dispatchEvent(new Event('cld-wallpapers'));
    } catch (error) { setProblem(errorText(error)); }
  }
  async function rename(id: string, name: string) {
    try {
      const active = preferences.wallpaper === 'custom' && !preferences.wallpaperId;
      const stored = id || await rpc<string>('wallpapers', { action: 'add', image: preferences.picture.split(',')[1] });
      await rpc('wallpapers', { action: 'rename', id: stored, name });
      if (!id) update({ picture: '', ...(active ? { wallpaperId: stored } : {}) });
      window.dispatchEvent(new Event('cld-wallpapers'));
    } catch (error) { setProblem(errorText(error)); }
  }
  const sections = ['Интерфейс', 'Персонализация', 'Пуск', 'Заставка', 'Стриминг', 'О программе'];
  const height = taskbarHeight(preferences.taskbarHeight, compact);
  return <Frame className="pane settings-pane tab-pane">
    {tabReady && <Tabs className="shell-tabs" key={preferences.language + (personalizationRequest ?? '')}
      defaultActiveTab={t(openPersonalization || tab === 'Обои' ? 'Персонализация' : tab)} aria-label={t('Разделы настроек')}
      onChange={name => setTab(sections.find(section => t(section) === name) ?? sections[0])}>
      <Tab title={t('Интерфейс')}><Frame className="settings-fields">
        <Fieldset legend={t('Язык интерфейса')}>
          <RadioButton name="language" checked={preferences.language === 'ru'} onChange={() => update({ language: 'ru' })}>{t('Русский')}</RadioButton>
          <RadioButton name="language" checked={preferences.language === 'en'} onChange={() => update({ language: 'en' })}>{t('Английский')}</RadioButton>
        </Fieldset>
        <Fieldset legend={t('Тема')}>
          <RadioButton name="theme" checked={preferences.theme === 'light'} onChange={() => update({ theme: 'light' })}>{t('Светлая')}</RadioButton>
          <RadioButton name="theme" checked={preferences.theme === 'dark'} onChange={() => update({ theme: 'dark' })}>{t('Тёмная')}</RadioButton>
        </Fieldset>
        <Fieldset className="settings-scale" legend={t('Масштаб текста')}>
          <Range aria-label={t('Масштаб текста')} value={preferences.text} min={85} max={135} step={5}
            onChange={event => update({ text: Number(event.target.value) })}/><span>{preferences.text}%</span>
        </Fieldset>
        <Fieldset className="settings-scale" legend={t('Масштаб значков')}>
          <Range aria-label={t('Масштаб значков')} value={preferences.icons} min={70} max={150} step={5}
            onChange={event => update({ icons: Number(event.target.value) })}/><span>{preferences.icons}%</span>
        </Fieldset>
      </Frame></Tab>
      <Tab title={t('Персонализация')}><Frame className="wallpaper-panel">
        <Frame className="accent-settings">{(['light', 'dark'] as const).map(theme =>
          <label key={theme}>{t(theme === 'light' ? 'Акцент светлой темы' : 'Акцент тёмной темы')}
            <Button className="accent-chip" aria-label={t(theme === 'light' ? 'Акцент светлой темы' : 'Акцент тёмной темы')}
              onClick={() => pickAccent(theme)}><span style={{ backgroundColor: preferences.accent[theme] }}/></Button></label>)}
          <Button onClick={() => update({ accent: defaults.accent })}>{t('Сбросить')}</Button>
        </Frame>
        <Fieldset className="taskbar-settings" legend={t('Панель задач')}>
          <Checkbox label={t('Только значки')} checked={preferences.taskbarIconsOnly}
            onChange={event => update({ taskbarIconsOnly: event.currentTarget.checked })}/>
          <Frame className="taskbar-height-setting">
            <label htmlFor="taskbar-height">{t('Высота панели задач')}</label>
            <Range id="taskbar-height" value={height} min={28} max={64}
              onChange={event => update({ taskbarHeight: Number(event.currentTarget.value) })}/>
            <span>{height} {t('пикс.')}</span>
          </Frame>
        </Fieldset>
        <Frame className="wallpaper-gallery" aria-label={t('Обои рабочего стола')}>
          {wallpapers.map(([id, label]) => <PanelToggle key={id} className="wallpaper-choice" square={false} title={t(label)}
            active={preferences.wallpaper === id} onClick={() => update({ wallpaper: id })}>
            <span className={`wallpaper-preview wallpaper-${id}`} aria-hidden="true"/><span>{t(label)}</span>
          </PanelToggle>)}
          {[...(preferences.picture ? [{ id: '', name: '' }] : []), ...pictures].map(({ id, name }, index) => <Frame key={id} className="wallpaper-item">
            <PanelToggle className="wallpaper-choice" square={false} title={name || `${t('Свои обои')} ${index + 1}`}
              active={preferences.wallpaper === 'custom' && (preferences.wallpaperId ?? '') === id}
              onClick={() => update({ wallpaper: 'custom', wallpaperId: id || undefined })}>
              <img className="wallpaper-preview" src={id ? `/api/wallpapers/${id}?preview=1` : preferences.picture} alt="" loading="lazy"/>
              <span>{name || `${t('Свои обои')} ${index + 1}`}</span>
            </PanelToggle>
            <Frame className="wallpaper-tools">
              <Tooltip text={t('Переименовать обои')} tabIndex={-1}><Button square aria-label={t('Переименовать обои')}
                onClick={() => setRenaming({ id, name })}><Icon name="rename" size={16}/></Button></Tooltip>
              <Tooltip text={t('Удалить обои')} tabIndex={-1}><Button square aria-label={t('Удалить обои')}
                onClick={() => setRemoving(id)}><Icon name="remove" size={16}/></Button></Tooltip>
            </Frame>
          </Frame>)}
        </Frame>
        <Button onClick={() => setPicker(true)}>{t('Выбрать на сервере…')}</Button>
        <Frame className="upload-drop wallpaper-drop" aria-label={t('Загрузить обои')}
          onDragOver={(event: React.DragEvent) => event.preventDefault()} onDrop={(event: React.DragEvent) => {
            event.preventDefault(); const file = event.dataTransfer.files[0];
            if (file && !uploading) void upload(file);
          }}>{t(uploading ? 'Загрузка…' : 'Перетащите PNG, JPEG, WebP или GIF сюда')}</Frame>
      </Frame></Tab>
      <Tab title={t('Пуск')}><Frame className="start-config">
        <Fieldset legend={t('Программы')}>
          <RadioButton name="programs" checked={preferences.programsMenu} onChange={() => update({ programsMenu: true })}>{t('Подменю')}</RadioButton>
          <RadioButton name="programs" checked={!preferences.programsMenu} onChange={() => update({ programsMenu: false })}>{t('Ярлык')}</RadioButton>
        </Fieldset>
        {preferences.startOrder.map((id, i, order) => <Frame key={id} className="start-setting">
          <Checkbox label={t(shortcuts[id][0])} checked={!preferences.startHidden.includes(id)}
            onChange={event => update({ startHidden: event.currentTarget.checked ? preferences.startHidden.filter(k => k !== id) : [...preferences.startHidden, id] })}/>
          {[-1, 1].map(offset => <Button key={offset} disabled={!order[i + offset]} onClick={() => {
            const next = [...order];
            next.splice(i + offset, 0, ...next.splice(i, 1));
            update({ startOrder: next });
          }}>{t(offset < 0 ? 'Вверх' : 'Вниз')}</Button>)}
        </Frame>)}
        <Button onClick={() => update({ startHidden: [], startOrder: defaults.startOrder, programsMenu: true })}>{t('Сбросить')}</Button>
      </Frame></Tab>
      <Tab title={t('Заставка')}><ScreensaverPane {...screensaver}/></Tab>
      <Tab title={t('Стриминг')}><Frame className="settings-gpu">
        <Frame className="stream-quality-fields">
          <label htmlFor="stream-depth">{t('Битность цвета')}</label>
          <Dropdown id="stream-depth" options={['24', '16', '8']} value={String(quality.depth)}
            onChange={event => updateQuality({ depth: Number(event.currentTarget.value) })}/>
          <label htmlFor="stream-fps">{t('Лимит кадров (FPS)')}</label>
          <Dropdown id="stream-fps" options={Array.from({ length: 56 }, (_, index) => String(5 + index))}
            value={String(quality.fps)} onChange={event => updateQuality({ fps: Number(event.currentTarget.value) })}/>
          <label htmlFor="stream-bitrate">{t('Битрейт (кбит/с)')}</label>
          <TextInput id="stream-bitrate" type="number" min={minimumBitrate} max={24000} value={bitrate} disabled={!quality.adaptive}
            onChange={event => setBitrate(event.currentTarget.value)} onBlur={saveBitrate}
            onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/>
        </Frame>
        <Checkbox label={t('Адаптивный битрейт')} checked={quality.adaptive}
          onChange={event => updateQuality({ adaptive: event.currentTarget.checked })}/>
        <Checkbox label={t('GPU-ускорение стриминга')} checked={graphics?.enabled ?? false} disabled={!graphics?.available || changingGraphics}
          onChange={event => void configureGraphics(event.currentTarget.checked)}/>
        <Checkbox label={t('Отладка стриминга')} checked={preferences.streamDebug}
          onChange={event => update({ streamDebug: event.currentTarget.checked })}/>
      </Frame></Tab>
      <Tab title={t('О программе')}><Frame className="settings-about">
        <Winhlp324001 variant="48x48_4" width={128} height={128} className="settings-about-logo" aria-hidden="true"/>
        <strong className="settings-about-version"><a href="https://github.com/QueenDekim/CLD-OS/tree/main" target="_blank" rel="noreferrer">CLD/OS {cldVersion}</a></strong>
        <div>{t('Разработчик')} · <a href="https://github.com/QueenDekim" target="_blank" rel="noreferrer">Victor Collins (DekimDev)</a></div>
        <div>{t('Компоненты интерфейса')} · <a href="https://github.com/React95/React95" target="_blank" rel="noreferrer">React95</a></div>
        <Button className="settings-about-more" onClick={showVersion}>{t('Подробнее')}</Button>
      </Frame></Tab>
    </Tabs>}
    <Frame className="settings-footer"><Button onClick={() => {
      update({ ...defaults, wallpaperId: undefined });
      if (graphics?.available && !graphics.enabled) void configureGraphics(true);
    }}>{t('Сбросить настройки')}</Button></Frame>
    {picker && <FilePicker home={home} picker={{ id: 'wallpaper', title: 'Выбрать обои', accept: 'Установить как обои',
      filters: [[t('Изображения'), [[1, 'image/*']]]], cancel: () => setPicker(false),
      choose: async ([path]) => { await savePicture({ path }); setPicker(false); } }}/>}
    {accentTheme && <AccentPicker theme={accentTheme} close={() => pickAccent(undefined)}/>}
    <DesktopDialog close={() => setRemoving(undefined)} request={removing !== undefined ? { title: 'Удалить обои',
      message: removing ? 'Удалить эти обои с сервера?' : 'Удалить эти обои?', confirmText: 'Удалить', confirm: () => void remove(removing) } : undefined}/>
    <DesktopDialog close={() => setRenaming(undefined)} request={renaming ? { title: 'Переименовать обои',
      label: 'Название', initial: renaming.name, confirmText: 'Сохранить', confirm: value => void rename(renaming.id, value.trim()) } : undefined}/>
    {problem && <ErrorAlert message={problem} close={() => setProblem('')}/>}
  </Frame>;
}
