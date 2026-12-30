import { useContext, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Dropdown } from '@react95/core/Dropdown';
import { ProgressBar } from '@react95/core/ProgressBar';
import { Tree } from '@react95/core/Tree';
import type { TreeProps } from '@react95/core/Tree';
import { Tooltip } from '@react95/core/Tooltip';
import { useId } from 'react';
import type { Dispatch, DragEvent, MouseEvent, PointerEvent, SetStateAction } from 'react';
import { errorText, rpc, uploadFile } from './api';
import { PropertyLauncher } from './file-properties';
import type { FileEntry } from './api';
import { ContextMenu } from './context-menu';
import type { MenuItem, MenuState } from './context-menu';
import { Button, Frame, PanelToggle, TextInput } from './design';
import { DesktopDialog, ErrorAlert } from './dialog';
import type { DialogRequest } from './dialog';
import { Icon, fileIcon } from './icons';
import { useUi } from './preferences';
import { selectionModifier, useSelection } from './selection';
import { beginShortcutDrag, draggedShortcuts } from './desktop-shortcuts';
import type { ShortcutTarget } from './desktop-shortcuts';
import { useWindowState } from './workspace-state';
import { useVirtualRows, VirtualRows } from './system-virtual';

// Virtual rows are transformed and clipped. Promote the React95 tip to the
// browser's top layer while keeping its content and delay controlled by React95.
function ItemTip({ name, children }: { name: string; children: React.ReactNode }) {
  const pointer = useRef<{ x: number; y: number }>();
  const observer = useRef<MutationObserver>();
  const position = (wrapper: HTMLDivElement) => {
    const tip = wrapper.querySelector<HTMLElement>('[role="tooltip"]');
    if (!tip?.isConnected || !tip.showPopover) return;
    if (!tip.matches(':popover-open')) {
      tip.popover = 'manual';
      tip.showPopover();
    }
    const rect = pointer.current ? undefined : wrapper.querySelector('button')?.getBoundingClientRect();
    const x = pointer.current?.x ?? rect?.left ?? 4;
    const y = pointer.current?.y ?? rect?.bottom ?? 4;
    const below = y + (pointer.current ? 18 : 4);
    const top = below + tip.offsetHeight <= innerHeight - 4
      ? below : (rect?.top ?? y) - tip.offsetHeight - 6;
    tip.style.left = Math.max(4, Math.min(x, innerWidth - tip.offsetWidth - 4)) + 'px';
    tip.style.top = Math.max(4, top) + 'px';
  };
  const watch = (wrapper: HTMLDivElement) => {
    observer.current?.disconnect();
    observer.current = new MutationObserver(() => position(wrapper));
    observer.current.observe(wrapper, { childList: true });
    position(wrapper);
  };
  const move = (event: React.MouseEvent<HTMLDivElement>) => {
    pointer.current = { x: event.clientX, y: event.clientY };
    position(event.currentTarget);
  };
  useEffect(() => () => observer.current?.disconnect(), []);
  return <Tooltip className="explorer-tip" tabIndex={-1} delay={450} text={name}
    onMouseEnter={event => { move(event); watch(event.currentTarget); }} onMouseMove={move}
    onMouseLeave={() => { pointer.current = undefined; observer.current?.disconnect(); }}
    onFocus={event => watch(event.currentTarget)}>{children}</Tooltip>;
}

type NetworkItem = { name: string; service: string; path?: string; storage?: boolean; token?: string; address?: string };
type ShareRoot = { server: NetworkItem; shares: string[] };
type ShareResult = { auth?: boolean; error?: string; path?: string; shares?: string[] };

function NetworkPlaces({ navigate, root, setRoot }: {
  navigate: (path: string) => void; root?: ShareRoot; setRoot: (value?: ShareRoot) => void;
}) {
  const { t } = useUi();
  const [items, setItems] = useState<NetworkItem[]>();
  const [selected, setSelected] = useState<NetworkItem>();
  const [target, setTarget] = useState<NetworkItem>();
  const [share, selectShare] = useState('');
  const [folder, setFolder] = useState('');
  const [username, setUsername] = useState('');
  const [domain, setDomain] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef(0);
  const close = () => {
    attempt.current++;
    setBusy(false); setTarget(undefined); selectShare(''); setFolder('');
    setUsername(''); setPassword(''); setDomain(''); setError('');
  };
  async function connect(item: NetworkItem, location: string) {
    if (busy) return;
    if (item.path) { navigate(item.path); return; }
    if (!item.storage) return;
    setTarget(item); setError(''); setFolder(location);
    if (!item.token) { setError(t('Обновите список сетевых ресурсов')); return; }
    const current = ++attempt.current;
    setBusy(true);
    try {
      const result = await rpc<ShareResult>('files', { action: 'connect-share', token: item.token,
        folder: location, username, password, domain });
      if (current !== attempt.current) return;
      if (result.path) { close(); navigate(result.path); return; }
      if (result.shares) {
        close();
        setRoot({ server: item, shares: result.shares });
        return;
      }
      setError(result.auth ? (username ? t('Проверьте имя пользователя и пароль') : '') : result.error || '');
      if (result.error) setPassword('');
    } catch (reason) {
      if (current === attempt.current) { setError(errorText(reason)); setPassword(''); }
    } finally { if (current === attempt.current) setBusy(false); }
  }
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    rpc<NetworkItem[]>('files', { action: 'network', path: '/' }).then(
      result => { if (active) setItems(result); },
      reason => { if (active) setError(errorText(reason).includes('Неизвестная файловая операция')
        ? t('Для просмотра сети выйдите через Пуск и войдите снова') : errorText(reason)); });
    return () => { active = false; attempt.current++; };
  }, []);
  const groups = [
    ['Подключённые ресурсы', items?.filter(item => item.path)],
    ['Сетевые хранилища', items?.filter(item => !item.path && item.storage)],
    ['Сетевые устройства', items?.filter(item => !item.path && !item.storage)],
  ] as const;
  return <Frame className="network-places inset fill scroll">
    {!root && ((!target && error) || (!items ? t('Загрузка…') : !items.length ? t('Нет обнаруженных устройств') : null))}
    {root ? <section>
      <Frame className="network-heading">
        <b>{root.server.name}</b>
        <Button onClick={() => { setTarget(root.server); setFolder(''); setError(''); }}>{t('Войти под другим именем')}</Button>
      </Frame>
      {!root.shares.length && <p>{t('Сервер не показал доступных общих папок. Можно войти под другим именем.')}</p>}
      <Frame className="explorer-grid network-grid">
        {root.shares.map(name => <ItemTip key={name} name={name}><Button className="explorer-item"
          aria-pressed={name === share} onClick={() => selectShare(name)}
          onDoubleClick={() => void connect(root.server, name)}>
          <span className="explorer-name"><Icon name="folder" size={32}/><span>{name}</span></span>
        </Button></ItemTip>)}
      </Frame>
    </section> : groups.map(([label, rows]) => !!rows?.length && <section key={label}>
      <Frame className="network-heading"><b>{t(label)}</b></Frame>
      <Frame className="explorer-grid network-grid">
        {rows.map(item => <ItemTip key={item.path || item.token || item.service + item.name}
          name={[item.name, item.service, item.address || item.path].filter(Boolean).join(' · ')}>
          <Button className="explorer-item" aria-pressed={item === selected}
          onClick={() => setSelected(item)} onDoubleClick={() => void connect(item, '')}>
          <span className="explorer-name">
            <Icon name={item.path ? 'disk' : item.storage ? 'server' : 'computer'} size={32}/>
            <span>{item.name}</span><small>{item.service}</small>
          </span>
        </Button></ItemTip>)}
      </Frame>
    </section>)}
    <DesktopDialog close={close} request={target && { title: 'Подключение сетевого ресурса', hideActions: true,
      children: <form className="dialog-form share-dialog" onSubmit={event => {
        event.preventDefault(); event.stopPropagation(); void connect(target, folder);
      }}>
        <b>{target.name}{folder && ' / ' + folder} · {target.service} · {target.address}</b>
        {busy ? <span role="status">{t('Подключение…')}</span> : <>
          {error && <span role="alert">{error}</span>}
          {target.token && <>
            <span>{t(folder ? 'Введите учётные данные для доступа к папке' : 'Войдите на сервер для просмотра общих папок')}</span>
            <label>{t('Имя пользователя')}<TextInput fullWidth required autoFocus autoComplete="username" value={username}
              onChange={event => setUsername(event.target.value)}/></label>
            <label>{t('Пароль')}<TextInput fullWidth type="password" autoComplete="current-password" value={password}
              onChange={event => setPassword(event.target.value)}/></label>
            {target.service === 'SMB' && <details><summary>{t('Дополнительно')}</summary>
              <label>{t('Домен (необязательно)')}<TextInput fullWidth autoComplete="off" value={domain}
                onChange={event => setDomain(event.target.value)}/></label></details>}
            <Frame className="dialog-actions">
              <Button type="submit">{t('Подключить')}</Button>
              <Button type="button" onClick={close}>{t('Отмена')}</Button>
            </Frame>
          </>}
        </>}
      </form> }}/>
  </Frame>;
}

const FilePreview = lazy(() => import('./file-preview'));
const parent = (path: string) => path.replace(/\/*$/, '').replace(/\/[^/]+$/, '') || '/';
const fileDrag = 'application/x-cld-explorer';
// Only paths from a live Explorer drag may be read by another desktop window.
let draggedEntries: FileEntry[] = [];
export function explorerDrop(data: DataTransfer) {
  return data.types.includes(fileDrag) ? draggedEntries : [];
}
const changed = 'cld-explorer-files-changed';
const fileKey = (row: FileEntry) => row.path;
const emptyEntries: FileEntry[] = [];
type TransferEntry = Pick<FileEntry, 'path' | 'name'>;
export type ExplorerClipboard = { files: TransferEntry[]; cut: boolean };
type Transfer = { name: string; total: number; fraction: number; stage: 'sending' | 'writing' | 'done' | 'error'; error?: string };
export type Chooser = { id: string; title: string; folder?: string; directory?: boolean; multiple?: boolean; save?: boolean;
  name?: string; accept?: string; filters?: [string, [number, string][]][]; filterIndex?: number; media?: boolean };
type Picker = Chooser & { choose: (paths: string[], filterIndex: number, replace: boolean) => Promise<void>; cancel: () => void };

export function FilePicker({ home, picker }: { home: string; picker: Picker }) {
  return <DesktopDialog close={picker.cancel} request={{ title: picker.title || 'Открыть файл', hideActions: true,
    children: <Files key={picker.id} home={home} picker={picker}/> }}/>;
}

function filterPattern(pattern: string) {
  const source = pattern.split(/([*?])/).map(part => part === '*' ? '.*' : part === '?' ? '.' :
    part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('');
  return new RegExp(`^${source}$`, 'i');
}

const places = [
  ['DESKTOP', 'Desktop', 'Рабочий стол', 'computer'],
  ['DOCUMENTS', 'Documents', 'Документы', 'explorer'],
  ['DOWNLOAD', 'Downloads', 'Загрузки', 'download'],
  ['PICTURES', 'Pictures', 'Изображения', 'image'],
  ['MUSIC', 'Music', 'Музыка', 'audio'],
  ['VIDEOS', 'Videos', 'Видео', 'video'],
  ['TEMPLATES', 'Templates', 'Шаблоны', 'text'],
  ['PUBLICSHARE', 'Public', 'Общедоступные', 'network'],
] as const;

// XDG user-dirs.dirs is shell syntax. Accept only literal absolute and $HOME paths.
function userDirectories(home: string, text: string) {
  const paths = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = line.match(/^\s*XDG_([A-Z]+)_DIR\s*=\s*"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/);
    if (!match) continue;
    const value = match[2].replace(/^\$HOME(?=\/|$)/, () => home).replace(/\\(["\\`$])/g, '$1');
    if (value.startsWith('/')) paths.set(match[1], value.replace(/\/+$/, '') || '/');
  }
  return paths;
}

export function Files({ home, picker, onShortcut, onOpen, onOpenWith, location, onNavigate, onWallpaper, instance,
  onOpenFolder, clipboard, setClipboard }: {
  home: string; picker?: Picker; onShortcut?: (targets: ShortcutTarget[]) => void; onOpen?: (path: string) => Promise<void>;
  onOpenWith?: (path: string) => void;
  location?: { path: string }; onNavigate?: (path: string) => void; onWallpaper?: (path: string) => void; instance?: string;
  onOpenFolder?: (path: string) => void; clipboard?: ExplorerClipboard;
  setClipboard?: Dispatch<SetStateAction<ExplorerClipboard | undefined>>;
}) {
  const { t, preferences, update } = useUi();
  const addressId = useId();
  const sizeFormat = useMemo(() => new Intl.NumberFormat(preferences.language), [preferences.language]);
  const formatSize = (size: number) => `${sizeFormat.format(size)} ${t('байт')}`;
  const [path, setPath] = useState(location?.path ?? picker?.folder ?? home);
  const [address, setAddress] = useState(path);
  const [previous, setPrevious] = useWindowState<string[]>(instance, 'history', []);
  const directories = useRef(new Map<string, FileEntry[]>());
  const [network, setNetwork] = useState(false);
  const [shareRoot, setShareRoot] = useState<ShareRoot>();
  const preview = !network && preferences.explorerPreview;
  const setPreview = (value: boolean) => update({ explorerPreview: value });
  const [previewWidth, setPreviewWidth] = useWindowState(instance, 'preview-width', 270);
  const [treeWidth, setTreeWidth] = useWindowState(instance, 'tree-width', 178);
  const [xdg, setXdg] = useState(new Map<string, string>());
  const [homeDirs, setHomeDirs] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    void rpc<string>('files', { action: 'read', path: home + '/.config/user-dirs.dirs' }).then(data => {
      if (active && typeof data === 'string') setXdg(userDirectories(home,
        new TextDecoder().decode(Uint8Array.from(atob(data), c => c.charCodeAt(0)))));
    }).catch(() => {}); // Minimal installations can lack xdg-user-dirs.
    if (path !== home) void rpc<FileEntry[]>('files', { action: 'list', path: home }).then(entries => {
      if (active) setHomeDirs(entries.filter(entry => entry.directory).map(entry => entry.name));
    }).catch(() => {});
    return () => { active = false; };
  }, [home]);
  const directoryIds = useRef(new Map<string, number>());
  const rememberedFocus = useRef(new Map<string, string>());
  const restoreFocus = useRef<string>();
  const [focusAfterLoad, setFocusAfterLoad] = useState<string>();
  const listingBox = useRef<HTMLDivElement>(null);
  const [revision, setRevision] = useState(0);
  const [listing, setListing] = useState<{ path: string; revision: number; entries: FileEntry[] }>();
  const listed = listing?.path === path && listing.revision === revision;
  const entries = listed ? listing.entries : emptyEntries;
  const [filterIndex, setFilter] = useState(picker?.filterIndex ?? 0);
  const [fileName, setFileName] = useState(picker?.name ?? '');
  const [choosing, setChoosing] = useState(false);
  const filters = picker?.filters;
  const onlyFolders = picker?.directory === true;
  const onlyMedia = picker?.media === true;
  const visible = useMemo(() => {
    const rules = filters?.[filterIndex]?.[1].map(([type, pattern]) => [type, filterPattern(pattern)] as const);
    if (!onlyFolders && !onlyMedia && !rules?.length) return entries;
    return entries.filter(entry => entry.directory || (!onlyFolders &&
      (!onlyMedia || /^(audio|video)\//.test(entry.mime ?? '')) && (!rules?.length || rules.some(([type, pattern]) =>
        pattern.test(type === 1 ? entry.mime ?? '' : entry.name)))));
  }, [entries, filters, filterIndex, onlyFolders, onlyMedia]);
  const order = useMemo(() => visible.map(fileKey), [visible]);
  const selection = useSelection(order);
  const { replace } = selection;
  const selected = useMemo(() => visible.filter(entry => selection.selected.has(entry.path)), [visible, selection.selected]);
  const shortcuts = (files: FileEntry[]): ShortcutTarget[] => files
    .map(file => ({ kind: file.directory ? 'folder' : 'file', target: file.path, label: file.name }));
  const [notice, setNotice] = useState('');
  const details = preferences.explorer === 'details';
  const headerHeight = details ? 25 : 0;
  const { list: fileRows, columns: fileColumns } = useVirtualRows(listingBox, visible, fileKey,
    details ? 25 : 74, details ? undefined : 84, headerHeight);
  const virtualFiles = fileRows.getVirtualItems();
  useLayoutEffect(() => {
    if (!focusAfterLoad || !listed) return;
    const index = order.indexOf(focusAfterLoad);
    if (index >= 0) fileRows.scrollToIndex(Math.floor(index / fileColumns));
    else setFocusAfterLoad(undefined);
  }, [focusAfterLoad, fileColumns, fileRows, listed, order]);
  useEffect(() => {
    if (!focusAfterLoad) return;
    const element = Array.from(listingBox.current?.querySelectorAll<HTMLElement>('[data-selection-id]') ?? [])
      .find(item => item.dataset.selectionId === focusAfterLoad);
    if (element) {
      element.focus({ preventScroll: true });
      setFocusAfterLoad(undefined);
    }
  }, [focusAfterLoad, virtualFiles]);
  const setDetails = (value: boolean) => update({ explorer: value ? 'details' : 'icons' });
  const [menu, setMenu] = useState<MenuState>();
  const [dialog, setDialog] = useState<DialogRequest>();
  const [transfer, setTransfer] = useState<Transfer>();
  const transferPercent = Math.round((transfer?.fraction ?? 0) * 100);
  const controller = useRef<AbortController>();
  const runningBatch = useRef(false);
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const refresh = () => { setShareRoot(undefined); setRevision(value => value + 1); };
  useEffect(() => {
    const refreshIfChanged = (event: Event) => {
      const current = path.replace(/\/+$/, '') || '/';
      if ((event as CustomEvent<string[]>).detail.includes(current)) refresh();
    };
    window.addEventListener(changed, refreshIfChanged);
    return () => window.removeEventListener(changed, refreshIfChanged);
  }, [path]);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { if (location && location.path !== path) navigate(location.path); }, [location]);

  useEffect(() => {
    let active = true;
    replace([]);
    rpc<FileEntry[]>('files', { action: 'list', path, picker: Boolean(picker) }).then(result => {
      if (!active) return;
      directories.current.set(path, result.filter(entry => entry.directory));
      if (path === home) setHomeDirs(result.filter(entry => entry.directory).map(entry => entry.name));
      setListing({ path, revision, entries: result });
      const select = restoreFocus.current;
      restoreFocus.current = undefined;
      if (select && result.some(entry => entry.path === select)) {
        replace([select]);
        setFocusAfterLoad(select);
      }
    }, error => { if (active) setNotice(errorText(error)); });
    return () => { active = false; };
  }, [path, revision, replace]);

  function rememberFocus() {
    const item = selected.find(entry => entry.directory);
    if (item) rememberedFocus.current.set(path, item.path);
  }
  function showDirectory(target: string, focus?: string) {
    rememberFocus();
    restoreFocus.current = focus ?? rememberedFocus.current.get(target);
    setNotice('');
    setPath(target);
    setAddress(target);
    onNavigate?.(target);
  }
  function navigate(target: string, focus?: string) {
    setShareRoot(undefined);
    setNetwork(false);
    setAddress(path);
    if (target === path) return;
    setPrevious(items => [...items.slice(-49), path]);
    showDirectory(target, focus);
  }
  function back() {
    if (shareRoot) { setShareRoot(undefined); return; }
    if (network) { navigate(path); return; }
    const last = previous.at(-1);
    if (!last) return;
    setPrevious(previous.slice(0, -1));
    showDirectory(last, parent(path) === last ? path : undefined);
  }
  const join = (name: string) => `${path.replace(/\/$/, '')}/${name}`;
  async function mutate(action: string, target: string, args: object = {}) {
    setNotice('');
    try { await rpc('files', { action, path: target, ...args }); refresh(); return true; }
    catch (error) { setNotice(errorText(error)); return false; }
  }
  async function download(entry: FileEntry) {
    try {
      const data = await rpc<string>('files', { action: 'read', path: entry.path });
      const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), char => char.charCodeAt(0))]));
      const link = document.createElement('a');
      link.href = url; link.download = entry.name; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setNotice(errorText(error)); }
  }
  function open(entry: FileEntry) {
    if (entry.directory) navigate(entry.path);
    else if (picker) pick([entry]);
    else void onOpen?.(entry.path).catch(error => setNotice(errorText(error)));
  }
  function pick(files = selected) {
    if (!picker || choosing || (picker.save && !listed)) return;
    let targets = files.filter(entry => Boolean(picker.directory) === entry.directory).map(entry => entry.path);
    if (picker.directory && !targets.length) targets = [path];
    if (picker.save) {
      const name = files.length === 1 && !files[0].directory ? files[0].name : fileName;
      if (!name || name === '.' || name === '..' || /[\/\0]/.test(name)) { setNotice('Недопустимое имя'); return; }
      targets = [join(name)];
      if (entries.some(entry => entry.name === name)) {
        setDialog({ title: 'Сохранение файла', message: `${t('Заменить существующий файл?')} ${name}`, confirmText: 'Заменить',
          confirm: () => void commit(targets, true) });
        return;
      }
    }
    if (!targets.length) { setNotice('Выберите файл или папку'); return; }
    void commit(picker.multiple ? targets : targets.slice(0, 1));
  }
  async function commit(targets: string[], replace = false) {
    setChoosing(true);
    try { await picker?.choose(targets, filterIndex, replace); }
    catch (error) { setNotice(errorText(error)); if (picker?.save) refresh(); }
    finally { setChoosing(false); }
  }
  function requestName(title: string, initial: string, applyName: (name: string) => void) {
    setDialog({ title, label: 'Имя', initial, confirm: name => {
      if (!name || name === '.' || name === '..' || name.includes('/')) setNotice('Недопустимое имя');
      else applyName(name);
    } });
  }
  const uploadInput = useRef<HTMLInputElement>(null);
  function acceptUpload(file?: File) {
    if (!file) return;
    setDialog(undefined);
    if (!file.name || ['.', '..'].includes(file.name) || file.name.includes('/')) {
      setNotice('Недопустимое имя файла');
      return;
    }
    void sendFile(file);
  }
  function upload() {
    setDialog({ title: 'Загрузка файла', dismissText: 'Отмена', children: <Frame className="upload-drop"
      onDragOver={(event: DragEvent<HTMLDivElement>) => event.preventDefault()}
      onDrop={(event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        acceptUpload(event.dataTransfer.files[0]);
      }}>
      <Icon name="upload" size={32}/>
      {t('Перетащите файл сюда')}
      <input hidden ref={uploadInput} type="file" onChange={event => acceptUpload(event.target.files?.[0])}/>
      <Button type="button" onClick={() => uploadInput.current?.click()}>{t('Выбрать файл…')}</Button>
    </Frame> });
  }
  async function sendFile(file: File) {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setTransfer({ name: file.name, total: file.size, fraction: 0, stage: 'sending' });
    function update(change: Partial<Transfer>) {
      if (controller.current === current) setTransfer(transfer => transfer && { ...transfer, ...change });
    }
    try {
      await uploadFile(join(file.name), file, fraction => update({ fraction, stage: fraction === 1 ? 'writing' : 'sending' }), current.signal);
      update({ stage: 'done', fraction: 1 });
      refresh();
    } catch (error) {
      if (!current.signal.aborted) update({ stage: 'error', error: errorText(error) });
    }
  }
  function closeTransfer() {
    controller.current?.abort();
    controller.current = undefined;
    setTransfer(undefined);
  }
  async function applyFiles<T extends TransferEntry>(files: T[], operation: (entry: T) => Promise<unknown>,
    finished?: (failed: T[]) => void, refreshOnSuccess = true) {
    if (runningBatch.current) return;
    runningBatch.current = true;
    setNotice('');
    const failures: T[] = [];
    let firstError = '';
    try {
      for (const entry of files) {
        try { await operation(entry); }
        catch (error) {
          failures.push(entry);
          if (!firstError) firstError = `${entry.name}: ${errorText(error)}`;
        }
      }
      finished?.(failures);
      if (refreshOnSuccess && failures.length < files.length) refresh();
      if (failures.length) setNotice(files.length === 1 ? firstError : `${t('Не удалось обработать:')} ${failures.length}/${files.length}. ${firstError}`);
    } finally { runningBatch.current = false; }
  }
  function transferFiles(files: TransferEntry[], directory: string, move: boolean, finished?: (failed: TransferEntry[]) => void) {
    const directories = new Set<string>();
    void applyFiles(files, async entry => {
      const destination = `${directory.replace(/\/+$/, '')}/${entry.path.split('/').at(-1)}`;
      if (destination === entry.path) return;
      await rpc('files', { action: move ? 'move' : 'copy', path: entry.path, destination });
      directories.add(directory.replace(/\/+$/, '') || '/');
      if (move) directories.add(parent(entry.path));
    }, failed => {
      if (directories.size) window.dispatchEvent(new CustomEvent(changed, { detail: [...directories] }));
      finished?.(failed);
    }, false);
  }
  function paste(directory = path) {
    if (!clipboard) return;
    transferFiles(clipboard.files, directory, clipboard.cut, failed => {
      if (clipboard.cut) setClipboard?.(current => current === clipboard ? (failed.length ? { ...clipboard, files: failed } : undefined) : current);
    });
  }
  function acceptFileDrag(event: DragEvent) {
    if (picker || !event.dataTransfer.types.includes(fileDrag)) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  function dropFiles(event: DragEvent) {
    if (!acceptFileDrag(event)) return;
    const target = (event.target as Element).closest<HTMLElement>('.explorer-item')?.dataset.selectionId;
    const destination = entries.find(entry => entry.directory && entry.path === target)?.path ?? path;
    const files = draggedShortcuts(event.dataTransfer).filter(entry => entry.kind === 'file' || entry.kind === 'folder')
      .map(entry => ({ path: entry.target, name: entry.target.split('/').at(-1)! }));
    transferFiles(files, destination, event.dataTransfer.dropEffect !== 'copy' && !event.ctrlKey && !event.metaKey);
  }
  function rename(entry: FileEntry) {
    requestName('Переименовать', entry.name, name => {
      if (name !== entry.name) void mutate('rename', entry.path, { destination: join(name) });
    });
  }
  function remove(files: FileEntry[]) {
    const question = files.length === 1 ? t(`Удалить «${files[0].name}»?`) : `${t('Удалить выбранные элементы?')} (${files.length})`;
    setDialog({ title: 'Удаление', message: files.some(entry => entry.directory)
      ? `${question} ${t('Содержимое папок тоже будет удалено.')}` : question,
      confirmText: 'Удалить', confirm: () => void applyFiles(files, entry => rpc('files', { action: 'delete', path: entry.path, recursive: entry.directory })) });
  }
  const permissions = useContext(PropertyLauncher);

  function newFile(label: string, icon: import('./icons').IconName, suffix = ''): MenuItem {
    return { label, icon: <Icon name={icon} size={16}/>, action: () => requestName(label, '', name => {
      const file = suffix && !name.toLowerCase().endsWith(suffix) ? name + suffix : name;
      let content = '';
      if (suffix === '.png') {
        const canvas = document.createElement('canvas');
        canvas.width = 800; canvas.height = 600;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = 'white'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        content = canvas.toDataURL('image/png').split(',')[1];
      }
      void mutate('write', join(file), { content });
    }) };
  }
  const create: MenuItem = { label: 'Создать', children: [
    { label: 'Новая папка', icon: <Icon name="folder" size={16}/>,
      action: () => requestName('Новая папка', '', name => void mutate('mkdir', join(name))) },
    newFile('Текстовый документ', 'text', '.txt'), newFile('Изображение PNG', 'image', '.png'), newFile('Файл', 'file'),
  ] };
  const pasteHere: MenuItem = { label: 'Вставить', icon: <Icon name="paste" size={16}/>, disabled: !clipboard, action: () => paste() };
  const uploadFileMenu: MenuItem = { label: 'Загрузить файл', icon: <Icon name="upload" size={16}/>, action: upload };
  const views: MenuState['commands'] = [
    { label: 'Крупные значки', disabled: !details, action: () => setDetails(false) },
    { label: 'Таблица', disabled: details, action: () => setDetails(true) },
    'divider',
    { label: preview ? 'Скрыть предпросмотр' : 'Предпросмотр', icon: <Icon name="image" size={16}/>, action: () => setPreview(!preview) },
    { label: 'Обновить', icon: <Icon name="refresh" size={16}/>, action: refresh },
  ];
  const canCopy = (files: FileEntry[]) => !!files.length;
  const clipboardCommands = (files: FileEntry[]): MenuItem[] => [
    { label: 'Вырезать', icon: <Icon name="cut" size={16}/>, disabled: !files.length, action: () => setClipboard?.({ files, cut: true }) },
    { label: 'Копировать', icon: <Icon name="copy" size={16}/>, disabled: !canCopy(files), action: () => setClipboard?.({ files, cut: false }) },
  ];
  const selectedTitle = (files: FileEntry[]) => files.length > 1 ? `${t('Выбрано:')} ${files.length}` : files[0]?.name || 'Папка';
  function entryMenu(files: FileEntry[]): MenuState['commands'] {
    if (!files.length) return [create, uploadFileMenu, pasteHere, 'divider', ...views];
    const entry = files[0];
    const targets = shortcuts(files);
    const shortcut = onShortcut && targets.length ? [{ label: 'Создать ярлык на рабочем столе', icon: <Icon name="shortcut" size={16}/>,
      action: () => onShortcut(targets) }] : [];
    const removeEntry = { label: 'Удалить', icon: <Icon name="remove" size={16}/>, action: () => remove(files) };
    if (files.length > 1) return [...clipboardCommands(files), ...shortcut, 'divider', removeEntry];
    return [
      { label: 'Открыть', action: () => open(entry), icon: <Icon name={entry.directory ? 'folderOpen' : fileIcon(entry.name)} size={16}/> },
      ...(entry.directory && onOpenFolder ? [{ label: 'Открыть в новом окне', icon: <Icon name="explorer" size={16}/>,
        action: () => onOpenFolder(entry.path) }] : []),
      ...(!entry.directory && onOpenWith ? [{ label: 'Открыть с помощью…', icon: <Icon name="apps" size={16}/>,
        action: () => onOpenWith(entry.path) }] : []),
      { label: 'Скачать', icon: <Icon name="download" size={16}/>, disabled: entry.directory, action: () => void download(entry) },
      ...shortcut,
      ...(!entry.directory && onWallpaper && (entry.mime?.startsWith('image/') || fileIcon(entry.name) === 'image')
        ? [{ label: 'Установить как обои', icon: <Icon name="image" size={16}/>, action: () => onWallpaper(entry.path) }] : []),
      'divider',
      ...clipboardCommands(files),
      { ...pasteHere, disabled: !clipboard || !entry.directory, action: () => paste(entry.path) },
      'divider',
      removeEntry,
      { label: 'Переименовать', icon: <Icon name="rename" size={16}/>, action: () => rename(entry) },
      { label: 'Свойства', icon: <Icon name="properties" size={16}/>, action: () => permissions(entry) },
    ];
  }
  function contextSelection(entry?: FileEntry) {
    if (entry && selection.selected.has(entry.path)) return selected;
    selection.replace(entry ? [entry.path] : []);
    return entry ? [entry] : [];
  }
  function context(event: MouseEvent, entry?: FileEntry) {
    event.preventDefault(); event.stopPropagation();
    const files = contextSelection(entry);
    setMenu({ x: event.clientX, y: event.clientY, title: selectedTitle(files), commands: entryMenu(files) });
  }
  function openMenu(event: MouseEvent, title: string, commands: MenuState['commands']) {
    const bounds = event.currentTarget.getBoundingClientRect();
    setMenu({ x: bounds.left, y: bounds.bottom, title, commands });
  }
  const ancestors: string[] = [];
  for (let item = path; item !== '/' && ancestors.length < 24; item = parent(item)) ancestors.unshift(item);
  function treeNode(directory: string, label: string, depth: number): NonNullable<TreeProps['data']>[number] {
    if (!directoryIds.current.has(directory)) directoryIds.current.set(directory, directoryIds.current.size + 1);
    const children = new Map((directories.current.get(directory) ?? []).map(entry => [entry.path, entry.name]));
    const next = ancestors.find(ancestor => parent(ancestor) === directory);
    if (next) children.set(next, next.split('/').at(-1)!);
    return { id: directoryIds.current.get(directory)!, label, className: !network && path === directory ? 'current-path' : undefined,
      icon: <Icon name={path === directory ? 'folderOpen' : 'folder'} size={16}/>, onClick: () => navigate(directory),
      children: children.size && depth < 24 ? [...children].slice(0, 256)
        .map(([child, name]) => treeNode(child, name, depth + 1)) : undefined };
  }
  const rootFolders = new Map((directories.current.get('/') ?? []).map(entry => [entry.path, entry.name]));
  if (ancestors[0]) rootFolders.set(ancestors[0], ancestors[0].slice(1));
  const linked = new Set([home]);
  const links = places.flatMap(([key, name, label, icon], index) => {
    const fallback = [name, label].find(folder => homeDirs.includes(folder));
    const directory = xdg.get(key) ?? (fallback && home + '/' + fallback);
    if (!directory || linked.has(directory)) return [];
    linked.add(directory);
    return [{ id: -2 - index, label: t(label), title: directory, icon: <Icon name={icon} size={16}/>,
      className: !network && path === directory ? 'current-path' : undefined, onClick: () => navigate(directory) }];
  });
  const treeData = [...rootFolders].slice(0, 256).map(([directory, name]) => treeNode(directory, name, 0));

  return <Frame className={`pane explorer${picker ? ' picker-explorer' : ''}`} onKeyDown={(event: React.KeyboardEvent) => {
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    if (!network && event.altKey && event.code === 'KeyP') {
      event.preventDefault(); event.stopPropagation(); setPreview(!preview); return;
    }
    if (event.key === 'F5' && target.closest('.explorer') && !target.matches('input')) {
      event.preventDefault(); setNotice(''); refresh();
    }
    if (!target.closest('.explorer-grid, .explorer-details')) return;
    if (!picker || picker.multiple || event.key === 'Escape') selection.keydown(event);
    if (picker) return;
    if (event.key === 'F2' && selected.length === 1) { event.preventDefault(); rename(selected[0]); }
    if (event.key === 'Delete' && !event.repeat && selected.length && !dialog && !notice) { event.preventDefault(); remove(selected); }
    if (event.ctrlKey || event.metaKey) {
      const key = event.code.startsWith('Key') ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
      if ((key === 'c' && canCopy(selected)) || (key === 'x' && selected.length)) {
        event.preventDefault(); setClipboard?.({ files: selected, cut: key === 'x' });
      } else if (key === 'v' && clipboard) { event.preventDefault(); paste(); }
    }
    if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
      event.preventDefault(); const box = target.getBoundingClientRect();
      const entry = entries.find(entry => entry.path === target.dataset.selectionId);
      const files = entry ? contextSelection(entry) : selected;
      setMenu({ x: box.left + 8, y: box.bottom, title: selectedTitle(files), commands: entryMenu(files) });
    }
  }}>
    <Frame className="explorer-menubar" aria-label={t('Меню проводника')}>
      {!network && !picker && <>
      <Button onClick={event => openMenu(event, 'Файл', [
        { label: 'Новое окно', icon: <Icon name="explorer" size={16}/>, action: () => onOpenFolder?.(path) }, create, uploadFileMenu,
        ...(selected.length === 1 ? entryMenu(selected).slice(0, 2) : [])])}>{t('Файл')}</Button>
      <Button onClick={event => openMenu(event, 'Правка', [
        ...clipboardCommands(selected), pasteHere, 'divider',
        { label: 'Выделить всё', disabled: !entries.length, action: () => selection.replace(entries.map(entry => entry.path)) },
      ])}>{t('Правка')}</Button>
      </>}
      <Button onClick={event => openMenu(event, 'Вид', network ? views.slice(-1) : views)}>{t('Вид')}</Button>
    </Frame>
    <form className="explorer-address" onSubmit={event => { event.preventDefault(); navigate(address); }}>
      <Tooltip text={t('Назад')} tabIndex={-1}><Button square aria-label={t('Назад')} disabled={!network && !previous.length} onClick={back}>
        <Icon name="back" size={16}/></Button></Tooltip>
      <Tooltip text={t('Вверх')} tabIndex={-1}><Button square aria-label={t('Вверх')} disabled={!network && path === '/'}
        onClick={() => network ? back() : navigate(parent(path), path)}><Icon name="up" size={16}/></Button></Tooltip>
      <label htmlFor={addressId}>{t('Адрес')}</label>
      <TextInput id={addressId} value={shareRoot ? '//' + shareRoot.server.name : network ? t('Сеть') : address} readOnly={network} onChange={event => setAddress(event.target.value)} fullWidth />
      <PanelToggle disabled={network} active={preview} aria-label={t('Предпросмотр')}
        title={t('Предпросмотр') + ' (Alt+P)'} onClick={() => setPreview(!preview)}><Icon name="image" size={16}/></PanelToggle>
    </form>
    <Frame className={`explorer-body fill${preview ? ' with-preview' : ''}`} style={{ '--tree-size': treeWidth + 'px', '--preview-size': previewWidth + 'px' } as React.CSSProperties}>
      <Frame className="inset explorer-tree" aria-label={t('Папки')}>
        <Tree aria-label={t('Домашняя папка')} root={{ id: -1, label: t('Домашняя папка'),
          className: !network && path === home ? 'current-path' : undefined,
          icon: <Icon name="folderOpen" size={16}/>, onClick: () => navigate(home) }} data={links}/>
        <Tree aria-label={t('Мой компьютер')} root={{ id: 0, label: t('Мой компьютер'),
          icon: <Icon name="computer" size={16}/>, onClick: () => navigate('/') }} data={treeData}/>
        <Tree aria-label={t('Сеть')} root={{ id: -20, label: t('Сеть'), icon: <Icon name="network" size={16}/>,
          className: network ? 'current-path' : undefined,
          onClick: () => { replace([]); setShareRoot(undefined); setNetwork(true); refresh(); } }} data={[]}/>
      </Frame>
      <Frame role="separator" aria-orientation="vertical" aria-label={t('Ширина дерева')} tabIndex={0}
        className="explorer-split" aria-valuenow={treeWidth} aria-valuemin={110}
        onDoubleClick={() => setTreeWidth(178)}
        onKeyDown={(event: React.KeyboardEvent<HTMLElement>) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const max = event.currentTarget.parentElement!.clientWidth - 180;
          const current = event.currentTarget.previousElementSibling!.getBoundingClientRect().width;
          const next = event.key === 'Home' ? 110 : event.key === 'End' ? max : current + (event.key === 'ArrowLeft' ? -10 : 10);
          setTreeWidth(Math.max(110, Math.min(max, Math.round(next))));
        }}
        onPointerDown={(event: PointerEvent<HTMLElement>) => {
          if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event: PointerEvent<HTMLElement>) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const body = event.currentTarget.parentElement!;
          const rect = body.getBoundingClientRect();
          const next = (event.clientX - rect.left) * body.clientWidth / rect.width - 3;
          setTreeWidth(Math.max(110, Math.min(body.clientWidth - 180, Math.round(next))));
        }}/>
      {network && <NetworkPlaces key={revision} navigate={navigate} root={shareRoot} setRoot={setShareRoot}/>}
      <Frame style={network ? { display: 'none' } : undefined} ref={listingBox} className={`inset fill scroll ${details ? 'explorer-details' : 'explorer-grid'}`} aria-label={t('Содержимое папки')}
        tabIndex={0} onPointerDown={(event: PointerEvent<HTMLElement>) => {
          if (!(event.target as HTMLElement).closest('.explorer-item, .explorer-columns')) {
            if (!picker || picker.multiple) selection.start(event);
            else selection.replace([]);
          }
        }}
        onPointerMove={selection.move} onPointerUp={selection.finish} onLostPointerCapture={selection.finish}
        onDragOver={(event: DragEvent) => { if (acceptFileDrag(event)) event.dataTransfer.dropEffect = event.ctrlKey || event.metaKey ? 'copy' : 'move'; }}
        onDrop={dropFiles}
        onContextMenu={(event: MouseEvent) => picker ? event.preventDefault() : context(event)}>
        {details && <Frame className="explorer-columns"><span>{t('Имя')}</span><span>{t('Размер')}</span><span>{t('Тип')}</span><span>{t('Права')}</span></Frame>}
        <VirtualRows rows={visible} rowKey={fileKey} columns={fileColumns} items={virtualFiles}
          size={fileRows.getTotalSize()} offset={headerHeight} render={entry => <ItemTip name={entry.name}><Button className="explorer-item" data-selection-id={entry.path}
          draggable={Boolean(onShortcut)} onDragEnd={() => { draggedEntries = []; }} onDragStart={event => {
            if (onShortcut) {
              draggedEntries = selection.selected.has(entry.path) ? selected : [entry];
              beginShortcutDrag(event.dataTransfer, shortcuts(draggedEntries));
              event.dataTransfer.setData(fileDrag, '1');
              event.dataTransfer.effectAllowed = 'all';
            }
          }}
          aria-pressed={selection.selected.has(entry.path)} onClick={event => {
            if (!picker || picker.multiple) selection.choose(entry.path, event);
            else selection.replace([entry.path]);
            if (picker?.save && !entry.directory) setFileName(entry.name);
          }}
          onDoubleClick={event => { if (!selectionModifier(event)) open(entry); }}
          onContextMenu={event => picker ? event.preventDefault() : context(event, entry)} onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); open(entry); }
          }}>
          <span className="explorer-name"><Icon name={entry.folderIcon || fileIcon(entry.name, entry.directory)} size={details ? 17 : 32}/><span>{entry.name}</span></span>
          {details && <><span>{entry.directory ? '' : formatSize(entry.size)}</span><span>{t(entry.directory ? 'Папка' : 'Файл')}</span><code>{entry.mode}</code></>}
        </Button></ItemTip>}/>
        {selection.marquee}
      </Frame>
      {preview && <Suspense fallback={<Frame>{t('Загрузка…')}</Frame>}>
        <FilePreview entries={selected} width={previewWidth} resize={setPreviewWidth} close={() => setPreview(false)}/>
      </Suspense>}
    </Frame>
    <Frame className="status explorer-status" role="status"><span>{network ? t('Сеть') : t(`Объектов: ${visible.length}`)}</span>
      {selected.length > 0 && <span>{selected.length > 1 ? selectedTitle(selected) : selected[0].directory ? selected[0].name : formatSize(selected[0].size)}</span>}</Frame>
    <ContextMenu menu={menu} close={closeMenu}/>
    <DesktopDialog request={dialog} close={() => setDialog(undefined)}/>
    {notice && <ErrorAlert message={notice} close={() => setNotice('')}/>}
    {picker && <Frame className="picker-actions">
      {picker.save && <label>{t('Имя файла')} <TextInput value={fileName} onChange={event => {
        setFileName(event.target.value); selection.replace([]);
      }} onKeyDown={event => { if (!network && event.key === 'Enter') { event.preventDefault(); pick(); } }}/></label>}
      {!!picker.filters?.length && <label className="picker-type">{t('Тип файла')}
        <Dropdown aria-label={t('Тип файла')} options={picker.filters.map(([name]) => name)}
          value={picker.filters[filterIndex]?.[0]} onChange={event => {
            setFilter(event.currentTarget.selectedIndex); selection.replace([]);
          }}/>
      </label>}
      <Frame className="dialog-actions">
        <Button disabled={network || choosing || (picker.save && !listed)} onClick={() => pick()}>{t(picker.accept || (picker.save ? 'Сохранить' : 'Открыть'))}</Button>
        <Button disabled={choosing} onClick={picker.cancel}>{t('Отмена')}</Button>
      </Frame>
    </Frame>}
    {transfer && <DesktopDialog close={closeTransfer} request={{ title: 'Загрузка файла',
      dismissText: transfer.stage === 'done' || transfer.stage === 'error' ? 'Закрыть' : 'Отмена',
      children: <>
        <span className="transfer-name">{transfer.name}</span>
        <ProgressBar className="upload-progress" width="100cqw" percent={transferPercent} role="progressbar" aria-label={t('Загрузка')}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={transferPercent}/>
        <span role="status">{t(transfer.error || ({ sending: `${formatSize(Math.round(transfer.total * transfer.fraction))} ${t('из')} ${formatSize(transfer.total)}`,
          writing: 'Ожидание записи на сервер…', done: 'Файл загружен', error: 'Ошибка загрузки' })[transfer.stage])}</span>
      </> }}/>}
  </Frame>;
}
