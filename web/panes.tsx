import { terminalThemes } from './theme';
import { Button, Frame, TextInput } from './design';
import { Checkbox } from '@react95/core/Checkbox';
import { RadioButton } from '@react95/core/RadioButton';
import { Tabs } from '@react95/core/Tabs';
import { Tab } from '@react95/core/Tab';
import { Cursor } from '@react95/core/Cursor';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SerializeAddon } from '@xterm/addon-serialize';
import '@xterm/xterm/css/xterm.css';
import { inputKey } from './keyboard-layout';
import { webHandlers } from './associations';
import { errorText, request, rpc, stream, toBase64 } from './api';
import type { InstalledApp, NativeSize, NativeWindow, PopupSurface } from './api';
import { Icon, applicationIcon } from './icons';
import { DesktopDialog } from './dialog';
import type { DialogRequest } from './dialog';
import { NativeOverlay } from './native-overlays';
import { ContextMenu } from './context-menu';
import type { MenuState } from './context-menu';
import { loadHostFont, TerminalFontPicker } from './terminal-fonts';
import type { HostFont } from './terminal-fonts';
import { useUi } from './preferences';
import { beginShortcutDrag } from './desktop-shortcuts';
import type { ShortcutTarget } from './desktop-shortcuts';
import { useNativePointerLock } from './pointer-lock';
import { useTouchContacts } from './touch-pointer';
import { useStreamKeyboard } from './native-keyboard';
import { isVideoPacket, StreamVideo } from './stream-video';
import { loadWorkspaceState, saveWorkspaceState, useWindowState } from './workspace-state';
import { VirtualSystemList } from './system-virtual';

function surfaceView(canvas: HTMLCanvasElement) {
  const bounds = canvas.getBoundingClientRect();
  const scale = Math.min(bounds.width / canvas.width, bounds.height / canvas.height);
  return { scale, left: bounds.left + (bounds.width - canvas.width * scale) / 2,
    top: bounds.top + (bounds.height - canvas.height * scale) / 2 };
}


import { programGroups } from './program-groups';

export function RemovalPane({ app, onRefresh, close }: {
  app: InstalledApp; onRefresh: () => void; close: () => void;
}) {
  const { t } = useUi();
  const [plan, setPlan] = useState<{ source: string; portable: boolean; confirmText: string; remove: () => Promise<unknown> }>();
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    async function resolve() {
      let source: string;
      let portable = false;
      let confirmText = 'Удалить';
      let remove: () => Promise<unknown>;
      if (app.id.startsWith('store:')) {
        source = t('Магазин приложений');
        remove = () => request('/api/store', { action: 'remove', id: app.id.slice(6) });
      } else if (app.id.startsWith('studio:')) {
        source = 'CLD/OS Studio';
        const id = app.id.slice(7);
        const { revision } = await request<{ revision: number }>('/api/studio', { action: 'open', id });
        remove = () => request('/api/studio', { action: 'uninstall', id, revision });
      } else if (app.id.startsWith('web:personal:')) {
        source = t('Ярлык');
        remove = async () => {
          await rpc('desktop-shortcuts', { action: 'remove', id: 'shortcut:web:' + app.url });
          window.dispatchEvent(new Event('cld-shortcuts-updated'));
        };
      } else {
        const pkg = await rpc<{ source: string; target: string; removals?: string[] }>('program-package', { id: app.id });
        source = pkg.source + ' · ' + (pkg.removals?.join(', ') || pkg.target);
        if (pkg.source === 'portable' || pkg.source === 'AppImage') {
          portable = pkg.source === 'portable';
          source = (portable ? t('Папка приложения вместе с данными') : 'AppImage') + ' → ' + t('Корзина') + '\n' + pkg.target;
          confirmText = 'В корзину';
        } else if (pkg.source === 'launcher') {
          source = t('Будет удалён только ярлык. Файлы программы останутся на диске.') + '\n' + pkg.target;
          confirmText = 'Удалить ярлык';
        } else if (pkg.source === 'steam' || pkg.source === 'wine') {
          source = t('Откроется штатный деинсталлятор') + ' · ' + pkg.source;
          confirmText = 'Продолжить';
        }
        remove = async () => {
          const result = await rpc<{ job?: string; missing?: string }>('program-package', { id: app.id, action: 'remove', package: pkg });
          if (result.missing) throw Error(result.missing);
          if (!result.job) return;
          for (let i = 0; i < 90; i++) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            const status = await rpc<{ state: string; text: string }>('host-admin', {
              payload: { section: 'packages', action: 'job', target: result.job } });
            if (status.state === 'failed') throw Error(status.text.slice(-550));
            if (status.state === 'inactive') return;
          }
          throw Error(result.job);
        };
      }
      if (!cancelled) setPlan({ source, portable, confirmText, remove });
    }
    void resolve().catch(error => { if (!cancelled) setFailure(errorText(error)); });
    return () => { cancelled = true; };
  }, [app]);
  const [accepted, accept] = useState(false);
  return <Frame className="removal-pane">
    <div role="status">{failure || (busy ? t('Удаление…') : plan
      ? (plan.confirmText === 'Удалить' ? t('Удалить') + ' «' + app.name + '»?' : app.name) + '\n' + plan.source : t('Определение источника установки…'))}</div>
    {plan?.portable && !busy && !failure && <Checkbox label={t('Переместить всё содержимое папки')}
      checked={accepted} onChange={event => accept(event.currentTarget.checked)}/>}
    <Frame className="dialog-actions">
      {plan && !busy && !failure && <Button disabled={plan.portable && !accepted} onClick={() => {
        setBusy(true);
        void plan.remove().then(() => { onRefresh(); close(); }, error => setFailure(errorText(error)));
      }}>{t(plan.confirmText)}</Button>}
      <Button onClick={close}>{t(failure || busy ? 'Закрыть' : 'Отмена')}</Button>
    </Frame>
  </Frame>;
}

export function Applications({ apps, onLaunch, onRefresh, onRemove, onShortcut, onSudo, chooseLabel, onCancel, instance }: {
  apps: InstalledApp[]; onLaunch: (app: InstalledApp) => void; onRefresh: () => void;
  onRemove?: (app: InstalledApp) => void; onShortcut?: (target: ShortcutTarget) => void; onSudo?: (app: InstalledApp) => void; chooseLabel?: string;
  onCancel?: () => void; instance?: string;
}) {
  const { t } = useUi();
  const [search, setSearch] = useWindowState(instance, 'search', '');
  const [selection, select] = useWindowState<string | null>(instance, 'selection', null);
  const [group, setGroup, groupReady] = useWindowState(instance, 'group', 'all');
  const [menu, setMenu] = useState<MenuState>();
  const close = useCallback(() => setMenu(undefined), []);
  const groups = programGroups(apps);
  const active = groups.find(({ id }) => id === group) ?? groups[0];
  const filtered = active.entries.filter(app =>
    `${app.name} ${app.id}`.toLowerCase().includes(search.trim().toLowerCase()));
  const chosen = chooseLabel && filtered.find(app => app.id === selection);
  function listing() {
    return <VirtualSystemList key={active.id + '|' + search} className="app-list" label={t('Программы')} rows={filtered}
      rowKey={app => app.id} rowHeight={52} columnWidth={220} empty={t(search ? 'Ничего не найдено' : 'Установленные приложения появятся здесь')}
      render={app => {
        const shortcut: ShortcutTarget = { kind: 'program', target: app.id, label: app.name };
        return <Button key={app.id} title={app.description || app.id} aria-pressed={selection === app.id}
        draggable={Boolean(onShortcut)} onDragStart={event => beginShortcutDrag(event.dataTransfer, [shortcut])}
        onClick={() => select(app.id)} onDoubleClick={() => onLaunch(app)} onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); onLaunch(app); }
        }} onContextMenu={event => {
          event.preventDefault(); select(app.id);
          setMenu({ x: event.clientX, y: event.clientY, title: app.name, commands: [
            { label: chooseLabel || 'Открыть', icon: <Icon name={applicationIcon(app)} source={app.icon} size={16}/>, action: () => onLaunch(app) },
            ...(onSudo && !app.url && !app.terminal ? [{ label: 'Запуск с правами sudo', icon: <Icon name="groups" size={16}/>,
              action: () => onSudo(app) }] : []),
            ...(onShortcut ? [{ label: 'Создать ярлык на рабочем столе', icon: <Icon name="shortcut" size={16}/>,
              action: () => onShortcut(shortcut) }] : []),
            ...(!chooseLabel && (!app.url || app.store || app.id.startsWith('web:personal:')) ? [{
              label: 'Удалить', icon: <Icon name="remove" size={16}/>, action: () => onRemove?.(app),
            }] : []),
          ] });
        }}><Icon name={applicationIcon(app)} source={app.icon} size={30}/><span><strong>{app.name}</strong><small>{app.description || app.id}</small></span></Button>;
      }}/>;
  }
  return <section className="pane tab-pane">
    <div className="control-strip"><TextInput aria-label={t('Поиск программ')} placeholder={t('Найти программу')} value={search}
      onChange={event => setSearch(event.target.value)} fullWidth/><Button onClick={onRefresh}>{t('Обновить')}</Button></div>
    {groupReady && <Tabs key={groups.map(({ label }) => t(label)).join('|')} className="shell-tabs" aria-label={t('Группы программ')} defaultActiveTab={t(active.label)}
      onChange={label => { setGroup(groups.find(item => t(item.label) === label)?.id ?? 'all'); select(null); }}>
      {groups.map(({ id, label: title }) => <Tab key={id} title={t(title)}>{id === active.id && listing()}</Tab>)}
    </Tabs>}
    <div className="status">{t(`Программ: ${filtered.length}`)}</div>
    {chooseLabel && <Frame className="dialog-actions"><Button disabled={!chosen} onClick={() => { if (chosen) onLaunch(chosen); }}>
      {t(chooseLabel)}</Button>{onCancel && <Button onClick={onCancel}>{t('Отмена')}</Button>}</Frame>}
    <ContextMenu menu={menu} close={close}/>
  </section>;
}

export function OpenWithDialog({ path, close, choose }: {
  path: string; close: () => void; choose: (app: InstalledApp) => void;
}) {
  const { t } = useUi();
  const [result, setResult] = useState<InstalledApp[]>();
  const [notice, setNotice] = useState('');
  const [revision, reload] = useState(0);
  useEffect(() => {
    let current = true;
    setNotice('');
    void Promise.all([rpc<InstalledApp[]>('open-with', { path }), webHandlers()]).then(([apps, web]) => {
      if (current) setResult([...web, ...apps]);
    }, error => {
      if (current) setNotice(errorText(error));
    });
    return () => { current = false; };
  }, [path, revision]);
  return <DesktopDialog request={{ title: 'Открыть с помощью…', hideActions: true, children:
    <Frame className="program-shortcut-picker open-with-picker">
      <div className="open-with-path" title={path}>{t('Открыть файл')} <strong>{path.split('/').at(-1) || path}</strong></div>
      {notice && <div role="status" className="status">{t(notice)}</div>}
      {result ? <Applications apps={result} onRefresh={() => reload(value => value + 1)}
        chooseLabel="Открыть" onLaunch={choose} onCancel={close}/>
        : <div className="status" role="status">{!notice && t('Загрузка списка программ…')}
          {notice && <Button onClick={() => reload(value => value + 1)}>{t('Обновить')}</Button>}</div>}
    </Frame>,
  }} close={close}/>;
}

export function TerminalPane({ id, account }: { id: string; account: string }) {
  const [following, setFollowing] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const { t, preferences } = useUi();
  const terminalRef = useRef<Terminal>();
  const resizeRef = useRef<() => void>();
  const pasteRef = useRef<(text: string) => void>();
  const [notice, setNotice] = useState('Подключение…');
  const [menu, setMenu] = useState<MenuState>();
  const [picker, setPicker] = useState(false);
  const storageKey = `cld-terminal-font:${account}`;
  const [selected, setSelected] = useState<HostFont | undefined>(() => {
    try { return JSON.parse(localStorage.getItem(storageKey) || 'null') ?? undefined; }
    catch { return undefined; }
  });
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const closePicker = useCallback(() => setPicker(false), []);
  async function copy() {
    try { if (terminalRef.current?.hasSelection()) await navigator.clipboard.writeText(terminalRef.current.getSelection()); }
    catch (error) { setNotice(errorText(error)); }
  }
  async function paste() {
    try { const text = await navigator.clipboard.readText(); terminalRef.current?.focus(); pasteRef.current?.(text); }
    catch (error) { setNotice(errorText(error)); }
  }
  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.options.fontSize = Math.round(14 * preferences.text / 100);
      resizeRef.current?.();
    }
  }, [preferences.text]);
  useEffect(() => {
    if (terminalRef.current) terminalRef.current.options.theme = terminalThemes[preferences.theme];
  }, [preferences.theme]);
  useEffect(() => {
    const element = box.current!;
    const terminal = new Terminal({ fontFamily: 'Consolas, monospace', fontSize: Math.round(14 * preferences.text / 100), cursorBlink: true,
      theme: terminalThemes[preferences.theme] });
    const fit = new FitAddon();
    const serializer = new SerializeAddon();
    terminal.loadAddon(fit);
    terminal.loadAddon(serializer);
    terminal.open(element);
    terminalRef.current = terminal;
    const position = terminal.onScroll(() => setFollowing(terminal.buffer.active.viewportY >= terminal.buffer.active.baseY));
    let connection: WebSocket | undefined;
    let disposed = false;
    let ended = false;
    let offset = 0;
    let nextOffset = 0;
    let lastSnapshot = 0;
    let pendingWrites = 0;
    let saving = false;
    let retry: ReturnType<typeof setTimeout>;
    let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
    const instance = `terminal-${id}`;
    type TerminalSnapshot = { contents: string; offset: number; cols: number; rows: number };
    function saveScreen() {
      if (disposed || pendingWrites || saving || offset === lastSnapshot) return;
      saving = true;
      const screen: TerminalSnapshot = { contents: serializer.serialize({ scrollback: 1000 }),
        offset, cols: terminal.cols, rows: terminal.rows };
      void saveWorkspaceState(instance, 'screen', screen).then(() => { lastSnapshot = screen.offset; },
        () => {}).finally(() => { saving = false; });
    }
    const send = (data: object) => { if (connection?.readyState === WebSocket.OPEN) connection.send(JSON.stringify(data)); };
    const resize = () => {
      if (!element.clientWidth || !element.clientHeight) return;
      fit.fit(); send({ action: 'resize', cols: terminal.cols, rows: terminal.rows });
    };
    resizeRef.current = resize;
    if (selected) void loadHostFont(selected).then(font => {
      if (!disposed) { terminal.options.fontFamily = `"${font}", monospace`; resize(); }
    }, error => { if (!disposed) setNotice(errorText(error)); });
    const keys = terminal.onData(data => send({ action: 'write', data: toBase64(new TextEncoder().encode(data)) }));
    pasteRef.current = text => terminal.paste(text);
    terminal.attachCustomKeyEventHandler(event => {
      const key = inputKey(event);
      if (key !== event.key) {
        event.preventDefault();
        if (event.type === 'keydown') terminal.input(key, true);
        return false;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return true;
      if (event.code === 'KeyC' && (terminal.hasSelection() || event.shiftKey || event.metaKey)) {
        if (event.type === 'keydown' && !event.repeat) { event.preventDefault(); void copy(); }
        return false;
      }
      if (event.code === 'KeyV') {
        if (event.type === 'keydown' && event.shiftKey) { event.preventDefault(); void paste(); }
        // Normal Ctrl+V reaches the textarea as a trusted paste event.
        return false;
      }
      return true;
    });
    const clipboard = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData('text/plain');
      if (text === undefined) return;
      event.preventDefault(); event.stopImmediatePropagation(); terminal.paste(text);
    };
    element.addEventListener('paste', clipboard, true);
    const observer = new ResizeObserver(() => { if (element.clientWidth && element.clientHeight) resize(); });
    observer.observe(element);
    function connect() {
      connection = stream('terminal', id, { history: '1', offset: String(offset) });
      connection.onopen = () => { resize(); setNotice('Подключено'); };
      connection.onmessage = ({ data }) => {
        if (typeof data !== 'string') {
          const complete = nextOffset;
          pendingWrites++;
          terminal.write(new Uint8Array(data), () => {
            pendingWrites--;
            offset = complete;
            if (!snapshotTimer) snapshotTimer = setTimeout(() => { snapshotTimer = undefined; saveScreen(); }, 600);
          });
          return;
        }
        const result = JSON.parse(data);
        if (typeof result.offset === 'number') { nextOffset = result.offset; return; }
        ended = true;
        setNotice(result.closed ? 'Терминал завершён' : result.error);
      };
      connection.onclose = () => {
        if (ended || disposed) return;
        setNotice('Восстановление подключения…');
        retry = setTimeout(connect, 800);
      };
    }
    void loadWorkspaceState<TerminalSnapshot>(instance, 'screen').then(snapshot => {
      if (disposed) return;
      if (!snapshot) { connect(); return; }
      lastSnapshot = offset = nextOffset = snapshot.offset;
      terminal.resize(snapshot.cols, snapshot.rows);
      terminal.write(snapshot.contents, () => { if (!disposed) connect(); });
    }, () => { if (!disposed) connect(); });
    addEventListener('pagehide', saveScreen);
    return () => { disposed = true; clearTimeout(retry); clearTimeout(snapshotTimer); observer.disconnect(); keys.dispose(); position.dispose(); connection?.close();
      removeEventListener('pagehide', saveScreen);
      element.removeEventListener('paste', clipboard, true); pasteRef.current = undefined; terminal.dispose();
      terminalRef.current = undefined; resizeRef.current = undefined; };
  }, [id]);
  async function choose(font: HostFont) {
    const name = await loadHostFont(font);
    if (terminalRef.current) terminalRef.current.options.fontFamily = `"${name}", monospace`;
    resizeRef.current?.();
    setSelected(font);
    try { localStorage.setItem(storageKey, JSON.stringify(font)); } catch { /* The current terminal still uses the font. */ }
    closePicker();
    terminalRef.current?.focus();
  }
  return <section className="pane"><div className="terminal fill" ref={box} onContextMenu={event => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, title: 'Терминал', commands: [
      { label: 'Копировать', icon: <Icon name="copy" size={16}/>, disabled: !terminalRef.current?.hasSelection(), action: () => void copy() },
      { label: 'Вставить', icon: <Icon name="paste" size={16}/>, action: () => void paste() },
      'divider',
      { label: 'Шрифт…', action: () => setPicker(true) },
      { label: 'Стандартный шрифт', disabled: !selected, action: () => {
        setSelected(undefined);
        try { localStorage.removeItem(storageKey); } catch { /* Leave storage unchanged if unavailable. */ }
        if (terminalRef.current) terminalRef.current.options.fontFamily = 'Consolas, monospace';
        resizeRef.current?.(); terminalRef.current?.focus();
      } },
    ] });
  }}/><div className="status terminal-status">{t(notice)}{selected && <span className="terminal-active-font">{selected.family}</span>}
    {!following && <Button onClick={() => { terminalRef.current?.scrollToBottom(); terminalRef.current?.focus(); }}>{t('В конец')}</Button>}</div>
    <ContextMenu menu={menu} close={closeMenu}/>
    {picker && <DesktopDialog close={closePicker} request={{ title: 'Шрифт терминала',
      children: <TerminalFontPicker selected={selected?.id} choose={choose}/> }}/>}
  </section>;
}

export function NativePane({ window, active, visible, trackDesktopPointer, onGeometry, onFocusWindow, onReleaseFocus }: {
  window: NativeWindow; active: boolean; visible: boolean; onGeometry: (size: NativeSize) => void;
  trackDesktopPointer: boolean;
  onFocusWindow: () => void; onReleaseFocus: () => void;
}) {
  const { t, preferences } = useUi();
  const canvas = useRef<HTMLCanvasElement>(null);
  const wire = useRef<WebSocket>();
  const foreground = useRef(active);
  const trackPointer = useRef(trackDesktopPointer);
  trackPointer.current = trackDesktopPointer;
  const lastPlacement = useRef('');
  const geometry = useRef(onGeometry);
  geometry.current = onGeometry;
  const pointer = useRef<{ x: number; y: number; viewWidth: number; viewHeight: number }>();
  const pointerTick = useRef<ReturnType<typeof setTimeout>>();
  const pointerSent = useRef(0);
  const queued = useRef<{ at: number; data: { action: string; button?: number } }[]>([]);
  const [status, setStatus] = useState('Подключение к окну…');
  const [touchMode, setTouchMode] = useState(() => matchMedia('(pointer: coarse)').matches);
  const [popups, setPopups] = useState<PopupSurface[]>([]);
  const debug = useRef(false);
  const quality = useRef(preferences.streamQuality);
  const paintedFrames = useRef(0);
  const idleFrame = useRef(0);
  const receivedBytes = useRef(0);
  const [frameRate, setFrameRate] = useState(0);
  const [debugCursor, setDebugCursor] = useState<{ x: number; y: number } | null>(null);
  const [debugBitrate, setDebugBitrate] = useState<number>();
  const [receivedBitrate, setReceivedBitrate] = useState(0);
  const [idle, setIdle] = useState(false);
  const touchTap = useRef<{ id: number; x: number; y: number }>();
  function send<T extends { action: string; button?: number }>(data: T) {
    if (wire.current?.readyState === WebSocket.OPEN) wire.current.send(JSON.stringify(data));
    else if (visible && data.action === 'paste') {
      if (queued.current.length >= 32) queued.current.shift();
      queued.current.push({ at: performance.now(), data });
    }
  }

  const keyboard = useStreamKeyboard(send, active && visible && touchMode && !status, t('Ввод в приложение'));
  const touch = useTouchContacts<HTMLCanvasElement>(contacts => {
    if (!canvas.current) return;
    const target = canvas.current;
    const { scale, left, top } = surfaceView(target);
    if (!scale) return;
    clearPointer();
    send({ action: 'touch', viewWidth: target.width, viewHeight: target.height, contacts: contacts.map(contact => ({
      ...contact, x: Math.floor((contact.x - left) / scale), y: Math.floor((contact.y - top) / scale),
    })) });
  });

  const lock = useNativePointerLock(canvas, {
    active: active && visible && !touchMode, requested: !!window.pointerGrab,
    onAcquire: () => { clearPointer(); send({ action: 'focus' }); },
    onRelease: () => { clearPointer(); send({ action: 'capture-end' }); },
    onShortcutExit: () => {
      foreground.current = false;
      clearPointer();
      send({ action: 'capture-end' });
      onReleaseFocus();
    },
    onMove: (dx, dy) => send({ action: 'relative-pointer', dx, dy }),
  });

  function syncPlacement(force = false) {
    const target = canvas.current;
    if (!visible || !target || wire.current?.readyState !== WebSocket.OPEN) return;
    const view = surfaceView(target);
    if (!view.scale) return;
    const bounds = { left: Math.round(view.left), top: Math.round(view.top), viewportWidth: innerWidth, viewportHeight: innerHeight };
    const key = JSON.stringify(bounds);
    if (force || lastPlacement.current !== key) {
      lastPlacement.current = key;
      send({ action: 'place', ...bounds });
    }
  }
  useLayoutEffect(() => { syncPlacement(); });

  useEffect(() => {
    if (!visible) return;
    setStatus('Подключение к окну…');
    let disposed = false;
    let retry: ReturnType<typeof setTimeout>;
    let videoAllowed = typeof VideoDecoder === 'function';
    let stopConnection: (() => void) | undefined;
    const isPatch = (data: ArrayBuffer) => data.byteLength > 8 && new DataView(data).getUint32(0) === 0x434c4431;
    function decode(image: Promise<ImageBitmap | VideoFrame>) {
      return new Promise<ImageBitmap | VideoFrame>((resolve, reject) => {
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; reject(new Error('Декодирование кадра не завершилось')); }, 2500);
        void image.then(frame => {
          clearTimeout(timer);
          if (timedOut) frame.close();
          else resolve(frame);
        }, error => {
          clearTimeout(timer);
          reject(error);
        });
      });
    }
    function connect() {
      const connection = stream('frame', window.id, { patch: '1', ack: '1', heartbeat: '1', idle: '1', video: videoAllowed ? '1' : '0' });
      const pending: { data: ArrayBuffer; sequence: number }[] = [];
      const video = new StreamVideo();
      let received = 0;
      let acknowledged = 0;
      let painted = 0;
      let needsFrame = true;
      let epoch = 0;
      let decoding = false;
      let failures = 0;
      let lastMessage = performance.now();
      const current = () => !disposed && wire.current === connection && connection.readyState === WebSocket.OPEN;
      wire.current = connection;
      const watchdog = setInterval(() => {
        if (!document.hidden && performance.now() - lastMessage > 13000) connection.close();
      }, 1000);
      stopConnection = () => { clearInterval(watchdog); video.close(); connection.close(); };

      function acknowledge(sequence: number) {
        if (current() && sequence > acknowledged) {
          acknowledged = sequence;
          connection.send(JSON.stringify({ action: 'ack', sequence, painted }));
        }
      }
      function requestFrame() {
        pending.length = 0;
        needsFrame = true;
        epoch++;
        acknowledge(received);
        if (current()) connection.send(JSON.stringify({ action: 'keyframe' }));
      }
      const resume = () => {
        if (!document.hidden && current()) {
          lastMessage = performance.now();
          requestFrame();
        }
      };
      document.addEventListener('visibilitychange', resume);
      const stop = stopConnection;
      stopConnection = () => { document.removeEventListener('visibilitychange', resume); stop(); };
      connection.onopen = () => {
        lastMessage = performance.now();
        syncPlacement(true);
        send({ action: 'priority', active: foreground.current });
        send({ action: 'quality', ...quality.current });
        if (debug.current) send({ action: 'debug', enabled: true });
        for (const entry of queued.current.splice(0)) {
          if (performance.now() - entry.at < 1750) connection.send(JSON.stringify(entry.data));
        }
      };
      connection.onmessage = ({ data }) => {
        if (!current()) return;
        lastMessage = performance.now();
        if (typeof data === 'string') {
          const message = JSON.parse(data);
          if (typeof message.textFocus === 'number') keyboard.focusResult(message.textFocus, message.editable === true);
          else if (message.popups) setPopups(message.popups);
          else if (message.error) setStatus(message.error);
          else if (message.idle && !needsFrame && !decoding && canvas.current) {
            const target = canvas.current;
            target.getContext('2d')?.drawImage(target, 0, 0, 1, 1, 0, 0, 1, 1);
            if (debug.current) idleFrame.current++;
          }
          else if (debug.current && 'cursor' in message) {
            const cursor = message.cursor;
            setDebugCursor(current => current?.x === cursor?.x && current?.y === cursor?.y ? current : cursor);
            if (typeof message.bitrate === 'number') setDebugBitrate(message.bitrate);
          }
          return;
        }
        if (debug.current) receivedBytes.current += data.byteLength;
        const sequence = ++received;
        if (!videoAllowed && isVideoPacket(data)) { acknowledge(sequence); return; }
        if (!isPatch(data)) { pending.length = 0; needsFrame = false; }
        else if (needsFrame) { acknowledge(sequence); return; }
        if (pending.length >= 5) {
          requestFrame();
          return;
        }
        pending.push({ data, sequence });
        if (!decoding) void paint();
      };
      connection.onclose = () => {
        if (disposed || wire.current !== connection) return;
        keyboard.blur();
        touch.cancel();
        clearPointer();
        stopConnection?.();
        queued.current = [];
        lock.release();
        setPopups([]);
        setDebugCursor(null);
        setDebugBitrate(undefined);
        setStatus('Восстановление подключения…');
        retry = setTimeout(connect, 700);
      };
      async function paint() {
        decoding = true;
        while (pending.length && current()) {
          const { data, sequence } = pending.shift()!;
          const generation = epoch;
          const patch = isPatch(data);
          const encodedVideo = isVideoPacket(data);
          const kind = patch && new DataView(data).getUint8(8) === 0x89 ? 'image/png' : 'image/jpeg';
          try {
            const frame = await decode(encodedVideo ? video.decode(data) :
              createImageBitmap(new Blob([patch ? data.slice(8) : data], { type: kind })));
            try {
              const target = canvas.current;
              if (!target || !current() || generation !== epoch) continue;
              const context = target.getContext('2d');
              if (patch) {
                const header = new DataView(data);
                context?.drawImage(frame, header.getUint16(4), header.getUint16(6));
              } else {
                const header = new DataView(data);
                const width = frame instanceof ImageBitmap ? frame.width : header.getUint16(4);
                const height = frame instanceof ImageBitmap ? frame.height : header.getUint16(6);
                if (target.width !== width || target.height !== height) {
                  target.width = width;
                  target.height = height;
                  geometry.current({ width, height });
                }
                context?.drawImage(frame, 0, 0, width, height, 0, 0, width, height);
              }
              if (context) {
                painted++;
                if (debug.current) paintedFrames.current++;
              }
              acknowledge(sequence);
              failures = 0;
              setStatus('');
            } finally { frame.close(); }
          } catch {
            if (current()) {
              if (encodedVideo) {
                videoAllowed = false;
                video.close();
                connection.send(JSON.stringify({ action: 'video-fallback' }));
                requestFrame();
              } else if (++failures >= 2) connection.close();
              else requestFrame();
            }
          }
        }
        decoding = false;
      }
    }
    connect();
    const release = () => { touch.cancel(); clearPointer(); queued.current = []; send({ action: 'blur' }); };
    const hidden = () => { if (document.hidden) { release(); lock.release(); } };
    const movePointer = (event: globalThis.PointerEvent) => {
      if (event.pointerType === 'touch' || touch.inProgress()) return;
      const target = event.target instanceof Element ? event.target : undefined;
      const element = canvas.current;
      const hovered = target?.closest('.native-surface canvas');
      if (!element || document.pointerLockElement || lock.paused() ||
          target?.closest('.native-popup,.tray-icon') || (hovered ? hovered !== element : !trackPointer.current)) {
        clearPointer();
        return;
      }
      queuePointer(position(event.clientX, event.clientY));
    };
    const releasePointer = (event: globalThis.PointerEvent) => {
      const element = canvas.current;
      if (!foreground.current || !element || element.contains(event.target as Node) ||
          (event.target instanceof Element && event.target.closest('.native-popup,.tray-icon'))) return;
      if (document.activeElement === element || document.pointerLockElement === element) release();
    };
    addEventListener('blur', release);
    addEventListener('pointermove', movePointer, true);
    addEventListener('pointerup', releasePointer, true);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      touch.cancel();
      disposed = true; clearTimeout(retry); stopConnection?.();
      clearPointer(); queued.current = []; setPopups([]);
      removeEventListener('blur', release);
      removeEventListener('pointermove', movePointer, true);
      removeEventListener('pointerup', releasePointer, true);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [window.id, visible]);

  useEffect(() => {
    quality.current = preferences.streamQuality;
    send({ action: 'quality', ...quality.current });
  }, [preferences.streamQuality]);

  useEffect(() => {
    debug.current = visible && preferences.streamDebug;
    send({ action: 'debug', enabled: debug.current });
    setFrameRate(0);
    setIdle(false);
    setDebugCursor(null);
    setDebugBitrate(undefined);
    setReceivedBitrate(0);
    paintedFrames.current = 0;
    idleFrame.current = 0;
    receivedBytes.current = 0;
    if (!debug.current) return;
    let measured = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const staticFrame = !paintedFrames.current && idleFrame.current > 0;
      setIdle(staticFrame);
      setFrameRate(Math.round((paintedFrames.current || idleFrame.current) * 1000 / (now - measured)));
      setReceivedBitrate(Math.round(receivedBytes.current * 8 / (now - measured)));
      idleFrame.current = 0;
      paintedFrames.current = 0;
      receivedBytes.current = 0;
      measured = now;
    }, 1000);
    return () => clearInterval(timer);
  }, [preferences.streamDebug, visible]);

  useEffect(() => {
    foreground.current = active;
    send({ action: 'priority', active });
    if (!active) { touch.cancel(); send({ action: 'dismiss' }); send({ action: 'blur' }); }
  }, [active]);
  function queuePointer(cursor: NonNullable<typeof pointer.current>) {
    pointer.current = cursor;
    const emit = () => {
      if (pointer.current) send({ action: 'desktop-pointer', ...pointer.current });
      pointerSent.current = performance.now();
      clearPointer();
    };
    const delay = 16 - (performance.now() - pointerSent.current);
    if (delay <= 0) emit();
    else pointerTick.current ??= globalThis.setTimeout(emit, delay);
  }
  function clearPointer() {
    if (pointerTick.current !== undefined) clearTimeout(pointerTick.current);
    pointerTick.current = undefined;
    pointer.current = undefined;
  }
  function copy() {
    if (!navigator.clipboard) return;
    const contents = rpc<string>('window', { id: window.id, action: 'copy', capture: true });
    const transfer = typeof ClipboardItem === 'undefined' ? contents.then(text => navigator.clipboard.writeText(text))
      : navigator.clipboard.write([new ClipboardItem({ 'text/plain': contents.then(text => new Blob([text], { type: 'text/plain' })) })]);
    void transfer.catch(error => setStatus(errorText(error)));
  }
  function paste(text: string) {
    send({ action: 'blur' });
    send({ action: 'paste', text });
  }
  function position(clientX: number, clientY: number) {
    const target = canvas.current!;
    const { scale, left, top } = surfaceView(target);
    return { x: Math.floor((clientX - left) / (scale || 1)), y: Math.floor((clientY - top) / (scale || 1)),
      viewWidth: target.width, viewHeight: target.height };
  }
  const view = canvas.current && surfaceView(canvas.current);
  function clickPosition(clientX: number, clientY: number) {
    return document.pointerLockElement === canvas.current
      ? { action: 'relative-pointer' } : { action: 'pointer', ...position(clientX, clientY) };
  }
  return <div className="native-surface fill">
    <canvas ref={canvas} className={Cursor.Auto} aria-label={window.title} tabIndex={0} onContextMenu={event => event.preventDefault()}
      onFocus={() => { onFocusWindow(); send({ action: 'focus' }); }} onBlur={event => {
        if (event.relatedTarget === keyboard.input.current) return;
        touch.cancel();
        if (document.pointerLockElement === canvas.current) lock.release();
        else send({ action: 'blur' });
      }}
      onPointerDown={event => {
        clearPointer();
        if (event.pointerType === 'touch') {
          event.preventDefault();
          setTouchMode(true);
          if (status) return;
          const { x, y, viewWidth, viewHeight } = position(event.clientX, event.clientY);
          if (x < 0 || y < 0 || x >= viewWidth || y >= viewHeight) return;
          touchTap.current = touch.inProgress() ? undefined : { id: event.pointerId, x: event.clientX, y: event.clientY };
          if (document.activeElement !== keyboard.input.current) event.currentTarget.focus({ preventScroll: true });
          touch.start(event);
          return;
        }
        if (touch.inProgress()) return;
        setTouchMode(false);
        event.currentTarget.focus();
        if (document.pointerLockElement !== canvas.current) event.currentTarget.setPointerCapture(event.pointerId);
        send({ ...clickPosition(event.clientX, event.clientY), button: event.button + 1, down: true });
        if (event.button === 0) lock.gesture();
      }} onPointerMove={event => {
        if (touchTap.current?.id === event.pointerId &&
            Math.hypot(event.clientX - touchTap.current.x, event.clientY - touchTap.current.y) > 8) touchTap.current = undefined;
        if (event.pointerType === 'touch') touch.move(event);
      }} onPointerUp={event => {
        if (event.pointerType === 'touch') {
          touch.end(event);
          if (touchTap.current?.id === event.pointerId) keyboard.tapped();
          touchTap.current = undefined;
          return;
        }
        if (touch.inProgress()) return;
        clearPointer();
        send({ ...clickPosition(event.clientX, event.clientY), button: event.button + 1, down: false });
      }}
      onPointerCancel={event => {
        touchTap.current = undefined;
        if (event.pointerType === 'touch') touch.cancel(event.pointerId);
        else if (document.pointerLockElement !== canvas.current) send({ action: 'blur' });
      }}
      onLostPointerCapture={event => {
        if (event.pointerType === 'touch') touch.cancel(event.pointerId);
        else if (event.buttons && document.pointerLockElement !== canvas.current) send({ action: 'blur' });
      }}
      onWheel={event => {
        if (!foreground.current) return;
        const point = clickPosition(event.clientX, event.clientY); const button = event.deltaY < 0 ? 4 : 5;
        send({ ...point, button, down: true }); send({ ...point, button, down: false });
      }} onKeyDown={event => {
        if (event.metaKey && event.code === 'Space') {
          return;
        }
        if ((event.ctrlKey || event.metaKey) && event.code === 'KeyV') {
          return;
        }
        if ((event.ctrlKey || event.metaKey) && event.code === 'KeyC' && navigator.clipboard) {
          event.preventDefault();
          if (!event.repeat) copy();
          return;
        }
        if (!['Alt', 'Shift', 'Control', 'Meta'].includes(event.key)) event.preventDefault();
        send({ action: 'key', key: inputKey(event.nativeEvent), code: event.code, down: true });
      }} onKeyUp={event => {
        if (event.metaKey && event.code === 'Space') return;
        if (!['Alt', 'Shift', 'Control', 'Meta'].includes(event.key)) event.preventDefault();
        send({ action: 'key', key: inputKey(event.nativeEvent), code: event.code, down: false });
      }}
      onCopy={event => { if (navigator.clipboard) { event.preventDefault(); copy(); } }}
      onPaste={event => { event.preventDefault(); paste(event.clipboardData.getData('text/plain')); }}/>
    {keyboard.bridge}
    {active && visible && touchMode && !status && <Button square className="native-keyboard-button"
      aria-label={t('Открыть клавиатуру')} title={t('Открыть клавиатуру')} onClick={() => keyboard.show(true)}>
      <Icon name="keyboard" size={18}/></Button>}
    {status && <div className="native-status" role="status">{t(status)}</div>}
    {visible && preferences.streamDebug && <Frame className="native-debug" aria-label={t('Отладка стриминга')}>
      {frameRate} FPS · X {debugCursor?.x ?? '—'} · Y {debugCursor?.y ?? '—'}
      {` · ${receivedBitrate} ${t('кбит/с')}`}
      {preferences.streamQuality.adaptive && debugBitrate !== undefined && ` · ${t('Цель')}: ${debugBitrate} ${t('кбит/с')}`}
      {idle && ` · ${t('Простой')}`}
    </Frame>}
    {active && !status && !touchMode && (lock.locked || window.pointerGrab) && <Frame className="native-pointer-lock">
      {lock.locked ? <span role="status">{t('Освободить мышь: Ctrl+Alt+M')}</span> :
        <Button onClick={lock.request} title={lock.denied ? t('Браузер не разрешил захват мыши') : undefined}>{t('Захватить мышь')}</Button>}
    </Frame>}
    {active && visible && view && <NativeOverlay popups={popups} origin={{ x: view.left, y: view.top }} scale={view.scale}
      anchor={canvas.current} send={data => send({ action: 'contacts' in data ? 'touch' : 'pointer', ...data })}
      dismiss={() => send({ action: 'dismiss' })}/>}
  </div>;
}

export function PowerPane({ onLogout }: { onLogout: () => void }) {
  const { t } = useUi();
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<DialogRequest>();
  function action(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const verb = new FormData(event.currentTarget).get('verb');
    if (verb === 'logout') { onLogout(); return; }
    setDialog({ title: 'Подтверждение', message: verb === 'reboot' ? 'Перезагрузить сервер?' : 'Выключить сервер?',
      confirm: () => void rpc('system', { action: 'power', verb }).catch(error => setError(errorText(error))) });
  }
  return <form className="pane power" onSubmit={action}>
    <p>{t('Выберите действие для текущего сеанса или сервера.')}</p>
    <RadioButton name="verb" value="logout" defaultChecked>{t('Выйти из сеанса')}</RadioButton>
    <RadioButton name="verb" value="reboot">{t('Перезагрузить сервер')}</RadioButton>
    <RadioButton name="verb" value="poweroff">{t('Выключить сервер')}</RadioButton>
    <DesktopDialog request={dialog} close={() => setDialog(undefined)}/>
    <div className="status" role="status">{t(error)}</div><Button type="submit">{t('Подтвердить')}</Button>
  </form>;
}

export function RunPane({ run, onLaunch, instance }: { run: (command: string) => Promise<void>; onLaunch: () => void; instance?: string }) {
  const { t } = useUi();
  const [command, setCommand] = useWindowState(instance, 'command', '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <form className="pane power" onSubmit={async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { await run(command); onLaunch(); }
    catch (problem) { setError(errorText(problem)); }
    finally { setBusy(false); }
  }}>
    <label htmlFor="run-command">{t('Имя программы или путь к исполняемому файлу')}</label>
    <TextInput id="run-command" value={command} onChange={event => setCommand(event.target.value)} fullWidth autoFocus />
    <div className="status" role="status">{t(error)}</div>
    <Button type="submit" disabled={busy || !command.trim()}>{t('Запустить')}</Button>
  </form>;
}
