import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ProgressBar } from '@react95/core/ProgressBar';
import { Tree } from '@react95/core/Tree';
import type { TreeProps } from '@react95/core/Tree';
import { Tooltip } from '@react95/core/Tooltip';
import { useId } from 'react';
import type { Dispatch, DragEvent, MouseEvent, PointerEvent, SetStateAction } from 'react';
import { errorText, rpc, uploadFile } from './api';
import type { FileEntry } from './api';
import { ContextMenu } from './context-menu';
import type { MenuItem, MenuState } from './context-menu';
import { Button, Frame, TextInput } from './design';
import { DesktopDialog, ErrorAlert } from './dialog';
import type { DialogRequest } from './dialog';
import { Icon, fileIcon } from './icons';
import { useUi } from './preferences';
import { selectionModifier, useSelection } from './selection';
import { beginShortcutDrag, draggedShortcuts } from './desktop-shortcuts';
import type { ShortcutTarget } from './desktop-shortcuts';
import { useWindowState } from './workspace-state';
import { useVirtualRows, VirtualRows } from './system-virtual';

const parent = (path: string) => path.replace(/\/*$/, '').replace(/\/[^/]+$/, '') || '/';
const fileDrag = 'application/x-cld-explorer';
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
  const refresh = () => setRevision(value => value + 1);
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
    if (target === path) return;
    setPrevious(items => [...items.slice(-49), path]);
    showDirectory(target, focus);
  }
  function back() {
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
  function upload() {
    setDialog({ title: 'Загрузка файла', children: <Frame className="upload-drop"
      onDragOver={(event: DragEvent<HTMLDivElement>) => event.preventDefault()}
      onDrop={(event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        const file = event.dataTransfer.files[0];
        if (!file) return;
        setDialog(undefined);
        if (!file.name || ['.', '..'].includes(file.name) || file.name.includes('/')) { setNotice('Недопустимое имя файла'); return; }
        void sendFile(file);
      }}>{t('Перетащите файл сюда')}</Frame> });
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
  function permissions(entry: FileEntry) {
    setDialog({ title: 'Свойства', message: `${entry.name} · ${entry.directory ? 'Папка' : formatSize(entry.size)} · ${entry.mode}`,
      label: 'Режим доступа', initial: [...entry.mode.slice(1, 10).matchAll(/.../g)].map(([triad]) =>
        (Number(triad[0] === 'r') * 4 + Number(triad[1] === 'w') * 2 + Number(triad[2] !== '-')).toString()).join(''),
      confirm: mode => void mutate('chmod', entry.path, { mode }) });
  }

  const create: MenuItem = { label: 'Новая папка', icon: <Icon name="folder" size={16}/>,
    action: () => requestName('Новая папка', '', name => void mutate('mkdir', join(name))) };
  const pasteHere: MenuItem = { label: 'Вставить', icon: <Icon name="paste" size={16}/>, disabled: !clipboard, action: () => paste() };
  const uploadFileMenu: MenuItem = { label: 'Загрузить файл', icon: <Icon name="upload" size={16}/>, action: upload };
  const views: MenuItem[] = [
    { label: 'Крупные значки', disabled: !details, action: () => setDetails(false) },
    { label: 'Таблица', disabled: details, action: () => setDetails(true) },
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
    return { id: directoryIds.current.get(directory)!, label, className: path === directory ? 'current-path' : undefined,
      icon: <Icon name={path === directory ? 'folderOpen' : 'folder'} size={16}/>, onClick: () => navigate(directory),
      children: children.size && depth < 24 ? [...children].slice(0, 256)
        .map(([child, name]) => treeNode(child, name, depth + 1)) : undefined };
  }
  const rootFolders = new Map((directories.current.get('/') ?? []).map(entry => [entry.path, entry.name]));
  if (ancestors[0]) rootFolders.set(ancestors[0], ancestors[0].slice(1));
  const treeData = [...rootFolders].slice(0, 256).map(([directory, name]) => treeNode(directory, name, 0));

  return <Frame className={`pane explorer${picker ? ' picker-explorer' : ''}`} onKeyDown={(event: React.KeyboardEvent) => {
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement;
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
      {!picker && <>
      <Button onClick={event => openMenu(event, 'Файл', [
        { label: 'Новое окно', icon: <Icon name="explorer" size={16}/>, action: () => onOpenFolder?.(path) }, create, uploadFileMenu,
        ...(selected.length === 1 ? entryMenu(selected).slice(0, 2) : [])])}>{t('Файл')}</Button>
      <Button onClick={event => openMenu(event, 'Правка', [
        ...clipboardCommands(selected), pasteHere, 'divider',
        { label: 'Выделить всё', disabled: !entries.length, action: () => selection.replace(entries.map(entry => entry.path)) },
      ])}>{t('Правка')}</Button>
      </>}
      <Button onClick={event => openMenu(event, 'Вид', views)}>{t('Вид')}</Button>
    </Frame>
    <form className="explorer-address" onSubmit={event => { event.preventDefault(); navigate(address); }}>
      <Tooltip text={t('Назад')} tabIndex={-1}><Button square aria-label={t('Назад')} disabled={!previous.length} onClick={back}>
        <Icon name="back" size={16}/></Button></Tooltip>
      <Tooltip text={t('Вверх')} tabIndex={-1}><Button square aria-label={t('Вверх')} disabled={path === '/'}
        onClick={() => navigate(parent(path), path)}><Icon name="up" size={16}/></Button></Tooltip>
      <label htmlFor={addressId}>{t('Адрес')}</label>
      <TextInput id={addressId} value={address} onChange={event => setAddress(event.target.value)} fullWidth />
    </form>
    <Frame className="explorer-body fill">
      <Frame className="inset explorer-tree" aria-label={t('Папки')}>
        <Tree aria-label={t('Папки')} root={{ id: 0, label: t('Мой компьютер'), icon: <Icon name="computer" size={16}/>,
          onClick: () => navigate('/') }} data={[
          { id: -1, label: t('Домашняя папка'), icon: <Icon name="folderOpen" size={16}/>, onClick: () => navigate(home) },
          ...treeData,
        ]}/>
      </Frame>
      <Frame ref={listingBox} className={`inset fill scroll ${details ? 'explorer-details' : 'explorer-grid'}`} aria-label={t('Содержимое папки')}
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
        {details && <Frame className="explorer-columns"><span>{t('Имя')}</span><span>{t('Размер')}</span><span>{t('Тип')}</span></Frame>}
        <VirtualRows rows={visible} rowKey={fileKey} columns={fileColumns} items={virtualFiles}
          size={fileRows.getTotalSize()} offset={headerHeight} render={entry => <Button className="explorer-item" data-selection-id={entry.path}
          draggable={Boolean(onShortcut)} onDragStart={event => {
            if (onShortcut) {
              beginShortcutDrag(event.dataTransfer, shortcuts(selection.selected.has(entry.path) ? selected : [entry]));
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
          <span className="explorer-name"><Icon name={fileIcon(entry.name, entry.directory)} size={details ? 17 : 32}/><span>{entry.name}</span></span>
          {details && <><span>{entry.directory ? '' : formatSize(entry.size)}</span><span>{t(entry.directory ? 'Папка' : 'Файл')}</span></>}
        </Button>}/>
        {selection.marquee}
      </Frame>
    </Frame>
    <Frame className="status explorer-status" role="status"><span>{t(`Объектов: ${visible.length}`)}</span>
      {selected.length > 0 && <span>{selected.length > 1 ? selectedTitle(selected) : selected[0].directory ? selected[0].name : formatSize(selected[0].size)}</span>}</Frame>
    <ContextMenu menu={menu} close={closeMenu}/>
    <DesktopDialog request={dialog} close={() => setDialog(undefined)}/>
    {notice && <ErrorAlert message={notice} close={() => setNotice('')}/>}
    {picker && <Frame className="picker-actions">
      {picker.save && <label>{t('Имя файла')} <TextInput value={fileName} onChange={event => {
        setFileName(event.target.value); selection.replace([]);
      }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); pick(); } }}/></label>}
      {!!picker.filters?.length && <label>{t('Тип файла')}
        <Button onClick={event => openMenu(event, 'Тип файла', picker.filters!.map(([name], index) => ({ label: name,
          disabled: index === filterIndex, action: () => { setFilter(index); selection.replace([]); } })))}>
          {picker.filters[filterIndex]?.[0]} ▾</Button></label>}
      <Frame className="dialog-actions">
        <Button disabled={choosing || (picker.save && !listed)} onClick={() => pick()}>{t(picker.accept || (picker.save ? 'Сохранить' : 'Открыть'))}</Button>
        <Button disabled={choosing} onClick={picker.cancel}>{t('Отмена')}</Button>
      </Frame>
    </Frame>}
    {transfer && <DesktopDialog close={closeTransfer} request={{ title: 'Загрузка файла',
      dismissText: transfer.stage === 'done' || transfer.stage === 'error' ? 'Закрыть' : 'Отмена',
      children: <>
        <span className="transfer-name">{transfer.name}</span>
        <ProgressBar w="100%" percent={transferPercent} role="progressbar" aria-label={t('Загрузка')}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={transferPercent}/>
        <span role="status">{t(transfer.error || ({ sending: `${formatSize(Math.round(transfer.total * transfer.fraction))} ${t('из')} ${formatSize(transfer.total)}`,
          writing: 'Ожидание записи на сервер…', done: 'Файл загружен', error: 'Ошибка загрузки' })[transfer.stage])}</span>
      </> }}/>}
  </Frame>;
}
