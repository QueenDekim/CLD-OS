import { createContext, useEffect, useState } from 'react';
import { Tabs } from '@react95/core/Tabs';
import { Tab } from '@react95/core/Tab';
import { Checkbox } from '@react95/core/Checkbox';
import { Fieldset } from '@react95/core/Fieldset';
import { Dropdown } from '@react95/core/Dropdown';
import { Button, Frame, PanelToggle, TextInput } from './design';
import { errorText, rpc } from './api';
import type { FileEntry } from './api';
import { Icon, fileIcon } from './icons';
import type { IconName } from './icons';
import { useUi } from './preferences';
import { association } from './associations';
import type { Association } from './associations';

export const PropertyLauncher = createContext<(entry: FileEntry) => void>(() => {});

type Stats = { size: number; disk: number; files?: number; folders?: number; partial?: boolean };
type Info = Stats & { verifier?: string; owner: string; group: string; host: string; mode: number; permissions: string;
  modified: number; accessed: number; created: number; editable: boolean; mime: string; description: string;
  links: number; inode: number; link?: string; icon?: IconName; shares?: string[] };
const icons = ['folder', 'image', 'audio', 'video', 'text', 'archive', 'script', 'apps', 'web'] as const;

export function FileProperties({ entry, refresh, close }: { entry: FileEntry; refresh: () => void; close: () => void }) {
  const { t, preferences } = useUi();
  const tr = (ru: string, en: string) => preferences.language === 'ru' ? ru : en;
  const [info, setInfo] = useState<Info>();
  const [stats, setStats] = useState<Stats>();
  const [name, setName] = useState(entry.name);
  const [icon, setIcon] = useState<IconName>('folder');
  const [mode, setMode] = useState(0);
  const [handlers, setHandlers] = useState<Association>();
  const [handler, setHandler] = useState('');
  const [share, setShare] = useState(entry.name);
  const [users, setUsers] = useState(0);
  const [error, setError] = useState('');
  const [verification, setVerification] = useState('');
  const [busy, setBusy] = useState(false);
  const folder = entry.path.slice(0, entry.path.lastIndexOf('/') + 1);
  const [path, setPath] = useState(entry.path);
  const request = <T,>(action: string, values = {}) => rpc<T>('files', { action, path, ...values });
  useEffect(() => {
    let alive = true;
    void request<Info>('properties').then(data => {
      if (!alive) return;
      setInfo(data); setMode(data.mode & 511); setIcon(data.icon ?? 'folder');
      if (data.icon) void request<Stats>('totals').then(value => alive && setStats(value), e => alive && setError(errorText(e)));
      else {
        setStats(data);
        if (!data.link && data.mime) void association({ action: 'get', mime: data.mime }).then(value => {
          if (alive) { setHandlers(value); setHandler(value.current?.id ?? ''); }
        }, () => {});
      }
    }, e => alive && setError(errorText(e)));
    return () => { alive = false; };
  }, [path]);
  if (!info) return <Frame className="status">{t(error || 'Загрузка…')}</Frame>;
  const dirty = name !== path.split('/').pop() || mode !== (info.mode & 511) || (info.icon && icon !== info.icon) || handler !== (handlers?.current?.id ?? '');
  const date = (value: number) => new Date(value * 1000).toLocaleString(preferences.language);
  const bytes = (value: number) => value.toLocaleString(preferences.language) + tr(' байт', ' bytes');
  const roles = [tr('Владелец', 'Owner') + ' · ' + info.owner, tr('Группа', 'Group') + ' · ' + info.group, tr('Остальные', 'Others')];
  // Dropdown uses its labels as values. Keep identically named entries distinct.
  const options = handlers?.apps.map((app, index, list) =>
    app.name + '\u200b'.repeat(list.slice(0, index).filter(other => other.name === app.name).length)) ?? [];
  async function apply(exit: boolean) {
    if (!info || busy) return;
    setBusy(true); setError('');
    try {
      if (!name || ['.', '..'].includes(name) || name.includes('/')) throw Error(t('Недопустимое имя'));
      if (info.icon && icon !== info.icon) await request('folder-icon', { icon });
      if (mode !== (info.mode & 511)) await request('chmod', { mode: mode.toString(8).padStart(3, '0') });
      if (handler && handler !== handlers?.current?.id) setHandlers(await association({ action: 'set', mime: info.mime, desktopId: handler }));
      if (folder + name !== path) {
        await request('rename', { destination: folder + name });
        setPath(folder + name);
      }
      setInfo({ ...info, mode, icon: info.icon && icon });
      if (exit) close();
    } catch (e) { setError(errorText(e)); }
    finally { refresh(); setBusy(false); }
  }
  async function toggleShare(existing?: string) {
    setBusy(true); setError('');
    try {
      await request(existing ? 'unshare' : 'share', { name: existing ?? share });
      const value = await request<Info>('properties');
      setInfo(value);
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  const fields = [
    [tr('Имя', 'Name'), path.split('/').pop()], [tr('Тип', 'Type'), info.description],
    ['MIME', info.mime], [tr('Расположение', 'Location'), folder], [tr('Ссылка', 'Link'), info.link],
    [tr('Размер', 'Size'), stats && bytes(stats.size)], [tr('На диске', 'On disk'), stats && bytes(stats.disk)],
    [tr('Создан', 'Created'), info.created ? date(info.created) : undefined],
    [tr('Изменён', 'Modified'), date(info.modified)], [tr('Открыт', 'Accessed'), date(info.accessed)],
    [tr('Владелец', 'Owner'), info.owner], [tr('Группа', 'Group'), info.group], ['Inode', info.inode],
    [tr('Жёсткие ссылки', 'Hard links'), info.links], [tr('Компьютер', 'Computer'), info.host],
  ];
  return <Frame className="file-properties" tabIndex={-1} ref={focusPanel}>
    <Tabs className="shell-tabs" defaultActiveTab={t('Общие')}>{[
      <Tab key="0" title={t('Общие')}><Frame className="prop-page">
        <Frame className="prop-name"><Icon name={info.icon ? icon : fileIcon(entry.name)} size={32}/>
          <TextInput value={name} disabled={!!info.shares?.length} onChange={event => setName(event.currentTarget.value)}/></Frame>
        <hr/>
        <dl>{fields.slice(1, 2).map(([key, value]) => <Row key={key} label={key} value={value}/>)}
          {!!options.length && <Row label={tr('Приложение', 'Application')} value={<Dropdown options={options}
            value={options[handlers!.apps.findIndex(app => app.id === handler)] ?? ''}
            onChange={event => setHandler(handlers!.apps[event.currentTarget.selectedIndex].id)}/>}/>}
          {fields.slice(3, 7).filter(([,v]) => v != null).map(([key, value]) => <Row key={key} label={key} value={value}/>)}
          {info.icon && <Row label={tr('Содержит', 'Contains')} value={stats ? tr(`Файлов ${stats.files}, папок ${stats.folders}`, `${stats.files} files, ${stats.folders} folders`) + (stats.partial ? tr(' (частично)', ' (partial)') : '') : t('Загрузка…')}/>}
        </dl><hr/>
        <dl>{fields.slice(7, 10).filter(([,v]) => v).map(([key, value]) => <Row key={key} label={key} value={value}/>)}</dl>
        <hr/><Checkbox label={tr('Только чтение', 'Read only')} disabled={!info.editable}
          checked={!(mode & 146)} onChange={e => setMode(e.currentTarget.checked ? mode & ~146 : mode | 128)}/>
        <Checkbox label={tr('Скрытый', 'Hidden')} disabled={!!info.shares?.length} checked={name.startsWith('.')}
          onChange={e => setName(e.currentTarget.checked ? '.' + name : name.replace(/^\.+/, ''))}/>
      </Frame></Tab>,
      info.verifier && <Tab key="sign" title={tr('Цифровые подписи', 'Digital signatures')}>
        <Frame className="prop-page">
          <Button disabled={busy} onClick={() => {
            setBusy(true);
            void request<string>('verify-signature').then(setVerification, e => setError(errorText(e))).finally(() => setBusy(false));
          }}>{tr('Проверить подпись', 'Verify signature')} · {info.verifier}</Button>
          <pre style={{ whiteSpace: 'pre-wrap', userSelect: 'text' }}>{verification}</pre>
        </Frame>
      </Tab>,
      info.shares && <Tab key="1" title={tr('Доступ', 'Sharing')}><Frame className="prop-page">
        <Fieldset legend={tr('Общий доступ SMB', 'SMB sharing')}>
          {info.shares.map(item => <p key={item}>smb://{info.host}/{item} <Button disabled={busy} onClick={() => void toggleShare(item)}>{tr('Закрыть доступ', 'Stop sharing')}</Button></p>)}
          <p>{tr('Только чтение для всех пользователей Samba с паролем. Права Linux сохраняются.', 'Read access for authenticated Samba users. Linux permissions still apply.')}</p>
          <TextInput value={share} onChange={e => setShare(e.target.value)}/>
          <Button disabled={busy || !info.editable || !share} onClick={() => void toggleShare()}>{tr('Открыть доступ', 'Share')}</Button>
        </Fieldset>
      </Frame></Tab>,
      <Tab key="2" title={tr('Безопасность', 'Security')}><Frame className="prop-page">
        <p>{path}</p>
        <Frame bgColor="$inputBackground" color="$materialText" boxShadow="$in" className="prop-users">{roles.map((role, i) =>
          <Button key={role} aria-pressed={i === users} onClick={() => setUsers(i)}><Icon name="user" size={16}/>{role}</Button>)}</Frame>
        <Fieldset legend={roles[users]}>{[tr('Чтение', 'Read'), tr('Запись', 'Write'), info.icon ? tr('Вход в папку', 'Traverse') : tr('Выполнение', 'Execute')].map((label, i) => {
          const bit = 1 << (8 - users * 3 - i);
          return <Checkbox key={bit} label={label} disabled={!info.editable} checked={!!(mode & bit)} onChange={() => setMode(mode ^ bit)}/>;
        })}</Fieldset>
        <p>{info.permissions[0]}{[...'rwxrwxrwx'].map((char, i) => mode & (256 >> i) ? char : '-').join('')} · {mode.toString(8).padStart(3, '0')}</p>
      </Frame></Tab>,
      <Tab key="3" title={tr('Подробно', 'Details')}><Frame className="prop-page prop-details-page">
        <Frame className="prop-details" tabIndex={0} role="region" aria-label={tr('Подробно', 'Details')} bgColor="$inputBackground" color="$materialText" boxShadow="$in">
          <dl><dt>{tr('Свойство', 'Property')}</dt><dd>{tr('Значение', 'Value')}</dd>{fields.filter(([,v]) => v != null).map(([key, value]) => <Row key={key} label={key} value={value}/>)}</dl></Frame>
      </Frame></Tab>,
      info.icon && <Tab key="4" title={tr('Настройка', 'Customize')}><Frame className="prop-page">
        <Fieldset legend={tr('Значок папки', 'Folder icon')}>{icons.map(id => <PanelToggle key={id} title={id} active={icon === id} onClick={() => setIcon(id)}><Icon name={id} size={32}/></PanelToggle>)}</Fieldset>
      </Frame></Tab>,
    ].filter((tab): tab is React.JSX.Element => !!tab)}</Tabs>
    {error && <div role="alert">{t(error)}</div>}
    <Frame className="dialog-actions"><Button disabled={busy} onClick={() => void apply(true)}>OK</Button><Button disabled={busy} onClick={close}>{t('Отмена')}</Button>
      <Button disabled={busy || !dirty} onClick={() => void apply(false)}>{t('Применить')}</Button></Frame>
  </Frame>;
}

function focusPanel(node: HTMLDivElement | null) { node?.focus(); }

function Row({ label, value }: { label: React.ReactNode; value: React.ReactNode }) {
  return <><dt>{label}</dt><dd>{value}</dd></>;
}
