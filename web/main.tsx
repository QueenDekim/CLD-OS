import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, FormEvent, PointerEvent, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { Cursor } from '@react95/core/Cursor';
import { Tooltip } from '@react95/core/Tooltip';
import { Button, TextInput, Frame as RetroFrame, TitleBar } from './design';
import '@react95/core/GlobalStyle';
import '@react95/core/themes/win95.css';
import { ApiError, errorText, request, rpc, subscribe } from './api';
import type { Identity, InstalledApp, NativeSize, NativeWindow } from './api';
import { AccountProfileDialog } from './account-profile';
import { AppLoading } from './app-loading';
import { Icon, applicationIcon, fileIcon } from './icons';
import type { IconName } from './icons';
import { Applications, RemovalPane, NativePane, OpenWithDialog, PowerPane, RunPane, TerminalPane } from './panes';
import { SystemPane } from './system-pane';
import { FilePicker, Files } from './explorer';
import type { Chooser, ExplorerClipboard } from './explorer';
import { DesktopTaskbar } from './taskbar';
import type { TaskGroup } from './taskbar';
import { useDesktopViewport } from './viewport';
import type { DesktopViewport } from './viewport';
import { DesktopIcons } from './desktop-icons';
import { UiProvider, useUi } from './preferences';
import { SettingsPane } from './settings';
import { WinVer } from './winver';
import { ServiceSettings } from './service-settings';
import { MediaLocked } from './private-media';
import { StoreFrame, StorePane, supportsMedia } from './store';
import type { DefaultPlayback, MediaFile } from './store';
import { FileProperties, PropertyLauncher } from './file-properties';
import { DesktopDialog, DialogStack, ErrorAlert } from './dialog';
import type { DialogRequest } from './dialog';
import { shortcutId, useDesktopShortcuts } from './desktop-shortcuts';
import type { ShortcutTarget } from './desktop-shortcuts';
import { ContextMenu } from './context-menu';
import type { MenuState } from './context-menu';
import { WebSessionFrame } from './workspace-state';
import { NetworkStatus } from './network-status';
import { MonitorWidgets, useMonitorWidgets, widgetTitles } from './monitor-widgets';
import { escapeKeyboard } from './pointer-lock';
import { Lock } from '@react95/icons/Lock';
import { captureSaverDesktop, Screensaver, useScreensaverIdle, useScreensaverRenderer } from './screensaver';
import '../store/web-apps-sdk/src/controls.css';
import './style.css';

const Studio = lazy(() => import('./studio'));
import { shortcuts } from './shortcuts';
type Shortcut = keyof typeof shortcuts;
const shellPin = (key: Shortcut): ShortcutTarget => ({ kind: 'program', target: `shell:${key}`, label: shortcuts[key][0] });
type WindowPosition = { x: number; y: number };
type WindowPositions = Record<string, WindowPosition>;
type WindowLayout = { saved: WindowPositions; live: Record<string, { key: string; slot: number; position: WindowPosition }> };
type MountedMedia = { path: string; name: string };
type Launch = { id: string; title: string; window?: number; error?: string; retryXWayland?: boolean };
type Closing = { title: string; started: number };
type DesktopEvent = { windows: NativeWindow[]; choosers: Chooser[]; launches: Launch[]; closing?: [number, Closing][] };
type DesktopWindow = {
  id: string; title: string; icon: IconName; app: Shortcut | 'native' | 'web' | 'starting' | 'debugger' | 'properties' | 'uninstall';
  removal?: InstalledApp;
  property?: import('./api').FileEntry;
  x: number; y: number; z: number; positionGroup: string; positionSlot: number; hidden?: boolean; maximized?: boolean;
  native?: NativeWindow; terminal?: string; url?: string; restore?: NativeSize;
  frameSize?: NativeSize; shellSize?: NativeSize; artwork?: string; launchApp?: string; retryXWayland?: boolean;
  store?: boolean; documentPath?: string; playback?: DefaultPlayback;
  location?: { path: string };
  personalizationRequest?: string;
  runtime?: string;
};
type OpenWindow = Pick<DesktopWindow, 'app' | 'x' | 'y' | 'z' | 'hidden' | 'maximized' | 'restore' | 'shellSize' | 'playback' | 'location' | 'runtime'>;
type WindowSession = Record<string, OpenWindow>;
type SessionLayout = { updated?: number; windows?: WindowSession };

const chrome = { width: 14, height: 43 };
const positionKey = (group: string, slot: number) => JSON.stringify([group, slot]);
const windowGroup = (id: string) => id.replace(/:instance:[a-f0-9-]{36}$/, '');
const windowId = (current: DesktopWindow[], group: string) => current.some(item => item.id === group)
  ? `${group}:instance:${crypto.randomUUID()}` : group;
const canResizeWindow = (item: DesktopWindow) => !['starting', 'settings', 'winver', 'uninstall'].includes(item.app) && item.native?.resizable !== false;

function nativePositionGroup(window: NativeWindow) {
  const names = window.wmClass.filter(Boolean).map(name => name.toLowerCase().slice(0, 96));
  const role = (window.modal || window.transientFor || !names.length) ? window.title.slice(0, 96) : '';
  return JSON.stringify(['x11', ...names, role]);
}

function constrainSize(window: NativeWindow, width: number, height: number): NativeSize {
  return { width: Math.max(window.minWidth, Math.min(window.maxWidth, Math.round(width))),
    height: Math.max(window.minHeight, Math.min(window.maxHeight, Math.round(height))) };
}

function nativeFrameScale(geometry: NativeSize, viewport: NativeSize) {
  return Math.min(1, Math.max(1, viewport.width - chrome.width) / geometry.width,
    Math.max(1, viewport.height - chrome.height) / geometry.height);
}

function nativeViewportSize(window: NativeWindow, viewport: DesktopViewport): NativeSize {
  const width = Math.max(1, viewport.width - chrome.width);
  const height = Math.max(1, viewport.height - chrome.height);
  // If the app enforces a minimum size, render a larger window with the same
  // aspect ratio and let the canvas scale it uniformly into the viewport.
  const minimumScale = viewport.compact ? Math.max(1, window.minWidth / width, window.minHeight / height) : 1;
  const scale = Math.min(minimumScale, window.maxWidth / width, window.maxHeight / height);
  return constrainSize(window, width * scale, height * scale);
}

function Brand() { return <span className="brand"><Icon name="start" size={36}/><span>CLD<span className="brand-slash">/</span>OS</span></span>; }

function Login({ onLogin, lockedUser }: { onLogin: (user: Identity) => void; lockedUser?: Identity }) {
  useDesktopViewport(null);
  const { t } = useUi();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setNotice('');
    try { onLogin(await request<Identity>('/api/login', { username: data.get('username'), password: data.get('password') })); }
    catch (error) { setNotice(errorText(error)); }
    finally { setPending(false); }
  }
  return <main className={`desktop login-desktop ${Cursor.Auto}`}>
    <RetroFrame className="login-window window-frame">
      <TitleBar className="title-bar" title={t(lockedUser ? 'Сеанс заблокирован' : 'Вход в CLD/OS')}
        icon={lockedUser ? <Lock variant="16x16_4"/> : <Icon name="computer" size={18}/>}/>
      <div className="login-content">
        <Brand/>
        <form onSubmit={submit}>
          <label htmlFor="username">{t('Пользователь Linux')}</label>
          <TextInput id="username" name="username" autoComplete="username" value={lockedUser?.username}
            readOnly={!!lockedUser} required autoFocus={!lockedUser} fullWidth/>
          <label htmlFor="password">{t('Пароль')}</label>
          <TextInput id="password" name="password" type="password" autoComplete="current-password" required
            autoFocus={!!lockedUser} fullWidth/>
          {notice && <div className="status login-notice" role="alert">{t(notice)}</div>}
          <div className="login-actions"><Button type="submit" disabled={pending}>
            {t(pending ? 'Вход…' : lockedUser ? 'Разблокировать' : 'Войти')}
          </Button></div>
        </form>
      </div>
    </RetroFrame>
  </main>;
}

function Frame({ item, active, viewport, artwork, onFocus, onMove, onMoved, onResize, onShellResize, onAction, onWindowMenu, children }: {
  item: DesktopWindow; active: boolean; onFocus: () => void; onMove: (position: WindowPosition) => void;
  onMoved: (position: WindowPosition) => void;
  viewport: DesktopViewport; onResize: (size: NativeSize) => void;
  onShellResize: (id: string, size: NativeSize) => void;
  onAction: (action: 'minimize' | 'maximize' | 'close') => void; children: ReactNode;
  artwork?: string; onWindowMenu: (x: number, y: number) => void;
}) {
  const { t } = useUi();
  const frame = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<NativeSize>();
  const drag = useRef<{ pointer: number; start: WindowPosition; shown: WindowPosition; original: WindowPosition }>();
  const resize = useRef<{ pointer: number; x: number; y: number; size: NativeSize;
    sizeAt: (dx: number, dy: number) => NativeSize }>();
  const requestResize = useRef(onResize);
  requestResize.current = onResize;
  const [draft, setDraft] = useState<NativeSize>();
  const geometry = item.frameSize ?? item.native;
  const scale = geometry ? nativeFrameScale(geometry, viewport) : 1;
  const contentWidth = geometry && Math.round(geometry.width * scale);
  const contentHeight = geometry && Math.round(geometry.height * scale);
  const windowWidth = contentWidth === undefined ? measured?.width ?? (viewport.compact ? viewport.width : 115) : contentWidth + chrome.width;
  const visibleHeight = contentHeight === undefined ? measured?.height ?? (viewport.compact ? viewport.height : 86) : contentHeight + chrome.height;
  const fit = ({ x, y }: WindowPosition, width = windowWidth, height = visibleHeight) => viewport.compact
    ? { x: Math.max(0, Math.min(Math.round(x), viewport.width - width)),
        y: Math.max(0, Math.min(Math.round(y), viewport.height - height)) }
    : { x: Math.max(62 - width, Math.min(Math.round(x), viewport.width - 62)),
        y: Math.max(-6, Math.min(Math.round(y), viewport.height - Math.min(26, height))) };
  const shown = item.maximized ? { x: 0, y: 0 } : fit(item);
  const { x: left, y: top } = shown;
  const measure = !item.native && !item.maximized && !item.hidden;
  const maximize = item.native?.resizable && item.maximized && !item.hidden && active
    ? nativeViewportSize(item.native, viewport) : undefined;
  const resizeWidth = maximize?.width;
  const resizeHeight = maximize?.height;
  useEffect(() => {
    if (resizeWidth === undefined || resizeHeight === undefined) return;
    const timer = setTimeout(() => {
      if (!document.hidden) requestResize.current({ width: resizeWidth, height: resizeHeight });
    }, 180);
    return () => clearTimeout(timer);
  }, [resizeWidth, resizeHeight]);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!measure || !element) return;
    const update = () => {
      const { offsetWidth: width, offsetHeight: height } = element;
      if (!width || !height) return;
      setMeasured(previous => previous?.width === width && previous.height === height ? previous : { width, height });
    };
    const observer = new ResizeObserver(update);
    update();
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure, item.id]);
  const locked = !canResizeWindow(item);
  const beginDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (item.maximized || event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointer: event.pointerId, start: { x: event.clientX, y: event.clientY }, shown,
      original: { x: item.x, y: item.y } };
  };
  function dragPosition(event: PointerEvent<HTMLDivElement>, start: NonNullable<typeof drag.current>) {
    const next = fit({ x: start.shown.x + event.clientX - start.start.x, y: start.shown.y + event.clientY - start.start.y });
    return { x: next.x === start.shown.x ? start.original.x : next.x, y: next.y === start.shown.y ? start.original.y : next.y };
  }
  function resizeGesture() {
    const native = item.native;
    if (native) {
      const size = geometry ?? native;
      return { size, sizeAt: (dx: number, dy: number) =>
        constrainSize(native, size.width + dx / scale, size.height + dy / scale) };
    }
    const element = frame.current;
    if (!element) return;
    const size = { width: element.offsetWidth, height: element.offsetHeight };
    const style = getComputedStyle(element);
    const minWidth = Math.min(size.width, parseFloat(style.minWidth) || 62);
    const minHeight = Math.min(size.height, parseFloat(style.minHeight) || 46);
    const maxWidth = Math.max(minWidth, viewport.width);
    const maxHeight = Math.max(minHeight, viewport.height);
    return { size, sizeAt: (dx: number, dy: number) => ({
      width: Math.min(maxWidth, Math.max(minWidth, size.width + Math.round(dx))),
      height: Math.min(maxHeight, Math.max(minHeight, size.height + Math.round(dy)))
    }) };
  }
  const commitResize = (size: NativeSize, previous: NativeSize) => {
    if (size.width === previous.width && size.height === previous.height) return;
    if (item.native) onResize(size);
    else onShellResize(item.id, size);
  };
  const outlinePosition = draft && !item.native ? fit(item, draft.width, draft.height) : shown;
  const outline = draft && (item.native ? {
    left, top,
    width: Math.min(viewport.width - left, Math.round(draft.width * scale) + chrome.width),
    height: Math.min(viewport.height - top, Math.round(draft.height * scale) + chrome.height)
  } : {
    left: outlinePosition.x, top: outlinePosition.y, ...draft
  });
  const maximizeLabel = t(item.maximized ? 'Восстановить' : 'Развернуть');
  const title = item.native ? item.title : t(item.title);
  const Maximize = item.maximized ? TitleBar.Restore : TitleBar.Maximize;
  return <RetroFrame ref={frame} id={`cld-window-${item.id}`} role="dialog" aria-label={title} className={`window-frame desk-window ${item.app} ${item.maximized ? 'maximized' : ''}`} hidden={item.hidden}
    data-store-app={item.store ? windowGroup(item.id).slice('web-store:'.length) : undefined}
    style={{ '--window-x': `${left}px`, '--window-y': `${top}px`, '--window-width': `${windowWidth}px`,
      '--window-height': `${visibleHeight}px`, zIndex: item.z, width: contentWidth === undefined ? item.shellSize?.width : contentWidth + chrome.width,
      height: contentHeight === undefined ? item.shellSize?.height : contentHeight + chrome.height } as CSSProperties} onPointerDown={(event: PointerEvent<HTMLElement>) => {
        if (event.currentTarget.contains(event.target as Node)) onFocus();
      }}
    data-native-width={item.native?.width} data-native-height={item.native?.height} data-resizable={!locked}>
    <TitleBar className={`title-bar ${Cursor.Move}`} active={active} title={title} icon={<Icon name={item.icon} source={artwork} size={17}/>}
      onContextMenu={(event: React.MouseEvent) => { event.preventDefault(); onWindowMenu(event.clientX, event.clientY); }}
      onPointerDown={beginDrag} onPointerMove={event => {
      const start = drag.current;
      if (start?.pointer === event.pointerId) onMove(dragPosition(event, start));
    }} onPointerUp={event => {
      const start = drag.current;
      if (start?.pointer !== event.pointerId) return;
      drag.current = undefined;
      const position = dragPosition(event, start);
      if (position.x !== item.x || position.y !== item.y) onMove(position);
      if (position.x !== start.original.x || position.y !== start.original.y) onMoved(position);
    }} onLostPointerCapture={event => {
      if (drag.current?.pointer !== event.pointerId) return;
      onMove(drag.current.original);
      drag.current = undefined;
    }} onDoubleClick={event => {
      if (!locked && !(event.target as HTMLElement).closest('button')) onAction('maximize');
    }}>
      <TitleBar.OptionsBox className="caption-controls">
        <TitleBar.Minimize aria-label={t('Свернуть')} title={t('Свернуть')} onClick={() => onAction('minimize')}/>
        <Maximize aria-label={maximizeLabel} title={locked ? t(item.native ? 'Размер задан приложением' : 'Фиксированный размер') : maximizeLabel}
          disabled={locked} onClick={() => onAction('maximize')}/>
        <TitleBar.Close aria-label={t('Закрыть')} title={t('Закрыть')} onClick={() => onAction('close')}/>
      </TitleBar.OptionsBox>
    </TitleBar>
    <div className="window-content">{children}</div>
    {!locked && !item.maximized && <Button className={`window-resize ${Cursor.NwseResize}`} aria-label={t('Изменить размер окна')}
      onPointerDown={event => {
        if (event.button !== 0 || resize.current) return;
        const gesture = resizeGesture();
        if (!gesture) return;
        resize.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, ...gesture };
        event.currentTarget.setPointerCapture(event.pointerId);
        setDraft(gesture.size);
      }} onPointerMove={event => {
        const start = resize.current;
        if (start?.pointer === event.pointerId) setDraft(start.sizeAt(event.clientX - start.x, event.clientY - start.y));
      }} onPointerUp={event => {
        const start = resize.current;
        if (start?.pointer !== event.pointerId) return;
        resize.current = undefined;
        setDraft(undefined);
        commitResize(start.sizeAt(event.clientX - start.x, event.clientY - start.y), start.size);
      }} onLostPointerCapture={event => {
        if (resize.current?.pointer !== event.pointerId) return;
        resize.current = undefined;
        setDraft(undefined);
      }}
      onKeyDown={event => {
        if (resize.current || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        const gesture = resizeGesture();
        if (!gesture) return;
        event.preventDefault();
        const step = item.native ? 16 * scale : 16;
        commitResize(gesture.sizeAt(({ ArrowLeft: -step, ArrowRight: step }[event.key] ?? 0),
          ({ ArrowUp: -step, ArrowDown: step }[event.key] ?? 0)), gesture.size);
      }}/>}
    {outline && createPortal(<div className={`resize-shield ${Cursor.NwseResize}`} aria-hidden="true">
      <div className="resize-outline" style={outline}/>
    </div>, document.body)}
  </RetroFrame>;
}

function Desktop({ user, signOut, lock, locked, setSaverVisible, initialLayout, initialSession }: {
  user: Identity; signOut: () => void; lock: () => Promise<void>; locked: boolean;
  setSaverVisible: (visible: boolean) => void;
  initialLayout: WindowLayout; initialSession: SessionLayout;
}) {
  const { t, update, preferences } = useUi();
  const viewport = useDesktopViewport(preferences.taskbarHeight);
  const account = `${user.host}:${user.username}`;
  const [profile, setProfile] = useState({ displayName: user.displayName || user.username,
    avatar: user.avatar ?? null, customAvatar: !!user.customAvatar });
  const [editingProfile, setEditingProfile] = useState(false);
  const [shortcutPicker, setShortcutPicker] = useState<'program' | 'file' | 'folder' | 'pin'>();
  const [dialog, setDialog] = useState<DialogRequest>();
  const [explorerClipboard, setExplorerClipboard] = useState<ExplorerClipboard>();
  const [openWith, setOpenWith] = useState<string>();
  const [problem, setProblem] = useState('');
  const [savedLayout] = useState(initialSession);
  const savedSession = useRef(savedLayout.windows ?? {}).current;
  const [restored, setRestored] = useState({ native: false, terminal: false, web: false });
  const storedSession = useRef('');
  const sessionSave = useRef<{ updated: number; windows: WindowSession }>();
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  const locking = useRef(false);
  const saverPreset = preferences.screensaver.preset;
  const { prepared: preparedSaver, problem: saverProblem } = useScreensaverRenderer(saverPreset, locked);
  const [saver, setSaver] = useState<typeof preparedSaver>();
  const saverCurrent = useRef(preparedSaver);
  saverCurrent.current = preparedSaver;
  const saverPending = useRef(false);
  const saverLock = useRef<Promise<void>>();
  const desktopRef = useRef<HTMLElement>(null);
  async function lockWorkspace() {
    if (locked || locking.current) return;
    locking.current = true;
    try {
      clearTimeout(saveTimer.current);
      if (sessionSave.current) await rpc('window-session', { action: 'save', ...sessionSave.current }).catch(() => {});
      await lock();
    } catch (error) { notify(errorText(error)); }
    finally { locking.current = false; }
  }
  async function startSaver(automatic = false) {
    if (!preparedSaver || saverPending.current) return;
    saverPending.current = true;
    try {
      let prepared = preparedSaver;
      if (prepared.preset === 'science' && desktopRef.current) {
        const desktop = await captureSaverDesktop(desktopRef.current);
        if (saverCurrent.current !== preparedSaver) return;
        prepared = { ...prepared, assets: { images: {}, desktop } };
      }
      setSaver(prepared);
      setSaverVisible(true);
      saverLock.current = automatic && preferences.screensaver.lock ? lockWorkspace() : undefined;
    } catch { notify('Не удалось запустить заставку'); }
    finally { saverPending.current = false; }
  }
  async function dismissSaver() {
    await saverLock.current;
    saverLock.current = undefined;
    setSaver(undefined);
    setSaverVisible(false);
  }
  useScreensaverIdle(!locked && !saver && !!preparedSaver, preferences.screensaver.minutes * 60_000, () => {
    void startSaver(true);
  });
  const positions = useRef(initialLayout.saved);
  const restoredPositions = useRef(initialLayout.live);
  const [apps, setApps] = useState<InstalledApp[]>([]);
  const [debugTarget, setDebugTarget] = useState<HTMLDivElement | null>(null);
  const dockDebugger = useRef<() => void>();
  const studioClose = useRef<((close: () => void) => void)>();
  const [mounts, setMounts] = useState<MountedMedia[]>([]);
  const [notice, notify] = useState('');
  const desktopShortcuts = useDesktopShortcuts(account, notify);
  const taskbarPins = useDesktopShortcuts(account, notify, 'taskbar-pins');
  const monitors = useMonitorWidgets(viewport, notify);
  const [context, setContext] = useState<MenuState>();
  const closeContext = useCallback(() => setContext(undefined), []);
  const fitted = useRef(new Set<number>());
  const previousNative = useRef(new Map<number, NativeWindow>());
  const requestedClose = useRef(new Map<number, Closing>());
  const [closing, setClosing] = useState<[number, Closing][]>([]);
  const dismissedLaunches = useRef(new Set<string>());
  const pendingLaunches = useRef(new Set<string>());
  const mediaAttempt = useRef(0);
  const playingToken = useRef(Object.values(savedSession).find(item => item.playback && !item.playback.manual)?.playback?.token);
  const [choosers, setChoosers] = useState<Chooser[]>([]);
  const order = useRef(Math.max(1, ...Object.values(savedSession).map(item => item.z)));
  const refreshApps = useCallback(() => { void rpc<InstalledApp[]>('apps').then(setApps, error => notify(errorText(error))); }, []);

  const makeWindow = useCallback((current: DesktopWindow[], id: string, title: string, icon: IconName,
    app: DesktopWindow['app'], positionGroup = id) => {
    const occupied = new Set(current.filter(window => window.positionGroup === positionGroup).map(window => window.positionSlot));
    const restored = restoredPositions.current[id];
    for (const [instance, entry] of Object.entries(restoredPositions.current)) {
      if (instance !== id && entry.key === positionKey(positionGroup, entry.slot)) occupied.add(entry.slot);
    }
    let positionSlot = 0;
    while (occupied.has(positionSlot)) positionSlot++;
    const matchesInstance = restored && restored.key === positionKey(positionGroup, restored.slot) && !occupied.has(restored.slot);
    if (matchesInstance) positionSlot = restored.slot;
    const saved = matchesInstance ? restored.position : positions.current[positionKey(positionGroup, positionSlot)];
    const offset = (current.length % 8) * 24;
    const x = Number.isInteger(saved?.x) && Math.abs(saved.x) <= 65535 ? saved.x : Math.min(126 + offset, Math.max(8, innerWidth - 420));
    const y = Number.isInteger(saved?.y) && Math.abs(saved.y) <= 65535 ? saved.y : 64 + offset;
    return { id, title, icon, app, x, y, positionGroup, positionSlot, z: ++order.current,
      runtime: app === 'native' || app === 'starting' || app === 'terminal' ? undefined : crypto.randomUUID() };
  }, []);

  const restoreWindow = useCallback((item: DesktopWindow): DesktopWindow => {
    const saved = savedSession[item.id];
    if (saved?.app !== item.app) return item;
    const restored = { ...item, ...saved };
    return item.app === 'settings' ? { ...restored, shellSize: undefined, maximized: false } : restored;
  }, [savedSession]);
  const [windows, setWindows] = useState<DesktopWindow[]>(() => {
    const initial: DesktopWindow[] = [];
    for (const [id, saved] of Object.entries(savedSession)) {
      const key = windowGroup(id) as Shortcut;
      if (key === 'terminal' || (key === 'service' && !user.admin) || saved.app !== key || !Object.hasOwn(shortcuts, key)) continue;
      const [title, icon] = shortcuts[key];
      initial.push(restoreWindow(makeWindow(initial, id, title, icon, key, key)));
    }
    return initial;
  });
  useLayoutEffect(() => {
    if (!locked) return;
    mediaAttempt.current++;
    playingToken.current = undefined;
    setWindows(items => items.map(item => item.playback ? { ...item, playback: undefined } : item));
  }, [locked]);
  const [blurredWindow, setBlurredWindow] = useState<string>();
  const front = windows.reduce<DesktopWindow | undefined>((current, item) => !item.hidden && (!current || item.z > current.z) ? item : current, undefined);
  const top = front?.id === blurredWindow ? undefined : front;
  const pointerWindow = windows.reduce<DesktopWindow | undefined>((current, item) =>
    item.native && !item.hidden && (!current || item.z > current.z) ? item : current, undefined);
  useLayoutEffect(() => {
    if (innerWidth && innerHeight) void rpc('viewport', { width: innerWidth, height: innerHeight }).catch(() => {});
  }, [viewport]);

  useLayoutEffect(() => {
    const pending = Object.entries(savedSession).filter(([, { app }]) =>
      (app === 'native' || app === 'terminal' || app === 'web') && !restored[app]);
    const open = new Map<string, OpenWindow>(pending);
    for (const { id, app, x, y, z, hidden, maximized, restore, shellSize, playback, location, runtime } of windows) {
      if (app === 'starting' || app === 'debugger' || app === 'properties' || app === 'uninstall') continue;
      open.set(id, { app, x, y, z, hidden, maximized, restore, shellSize, playback, location, runtime });
    }
    const value = JSON.stringify(Object.fromEntries(open));
    if (value === storedSession.current) return;
    storedSession.current = value;
    const current = { updated: Math.max(Date.now(), (sessionSave.current?.updated ?? savedLayout.updated ?? 0) + 1), windows: Object.fromEntries(open) };
    sessionSave.current = current;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void rpc('window-session', { action: 'save', ...current }).catch(() => {}), 150);
  }, [restored, savedSession, savedLayout, windows]);

  useEffect(() => {
    const flush = () => {
      if (sessionSave.current) void rpc('window-session', { action: 'save', ...sessionSave.current }, true).catch(() => {});
    };
    addEventListener('pagehide', flush);
    return () => { clearTimeout(saveTimer.current); removeEventListener('pagehide', flush); };
  }, []);

  const resizeShell = useCallback((id: string, size: NativeSize) => {
    if (!(size.width > 0 && size.height > 0)) return;
    setWindows(current => {
      const item = current.find(window => window.id === id);
      if (!item || (item.shellSize?.width === size.width && item.shellSize.height === size.height)) return current;
      return current.map(window => window.id === id ? { ...window, shellSize: size } : window);
    });
  }, []);

  function savePosition(item: DesktopWindow, position: WindowPosition) {
    const key = positionKey(item.positionGroup, item.positionSlot);
    positions.current[key] = position;
    void rpc('window-positions', { action: 'save', key, instance: item.id, slot: item.positionSlot, ...position }, true)
      .catch(error => notify(errorText(error)));
  }

  useEffect(() => subscribe<MountedMedia[]>('mounts', setMounts), []);


  useEffect(() => {
    let active = true;
    let collectedNative = false;
    let collectedWeb = false;
    const launchAssignments = new Map<number, string>();
    const unsubscribeApps = subscribe<InstalledApp[]>('apps', available => {
        if (!active) return;
        setApps(available);
        if (collectedWeb) return;
        collectedWeb = true;
        setWindows(current => {
          const open = [...current];
          const byGroup = new Map(available.map(app => [`web-${app.id}`, app]));
          for (const [id, saved] of Object.entries(savedSession)) {
            const group = windowGroup(id);
            const app = byGroup.get(group);
            if (saved.app === 'web' && app?.url && !open.some(win => win.id === id)) {
              open.push(restoreWindow({ ...makeWindow(open, id, app.name, applicationIcon(app), 'web', group),
                url: app.url, store: app.store, artwork: app.icon }));
            }
          }
          return open;
        });
        setRestored(current => ({ ...current, web: true }));
    }, notify);
    void rpc<string[]>('terminal', { action: 'list' }).then(ids => {
      if (!active) return;
      setWindows(current => {
        const restored = [...current];
        for (const terminal of ids) {
          if (!restored.some(win => win.terminal === terminal)) restored.push(restoreWindow({
            ...makeWindow(restored, `terminal-${terminal}`, 'Терминал', 'terminal', 'terminal', 'terminal'), terminal,
          }));
        }
        return restored;
      });
      setRestored(current => ({ ...current, terminal: true }));
    }, () => {});
    const unsubscribe = subscribe<DesktopEvent>('desktop', ({ windows: nativeWindows, choosers: requests, launches = [], closing = [] }) => {
        if (!active) return;
        setChoosers(current => current.length || requests.length ? requests : current);
        const mapping = new Map(nativeWindows.map(item => [item.id, item]));
        for (const [id, item] of closing) requestedClose.current.set(id, item);
        const closed = [];
        for (const [id, old] of previousNative.current) {
          if (!mapping.has(id)) {
            if (!requestedClose.current.has(id)) closed.push(old.title);
            delete restoredPositions.current[`native-${id}`];
            launchAssignments.delete(id);
          }
        }
        previousNative.current = mapping;
        for (const id of requestedClose.current.keys()) if (!mapping.has(id)) requestedClose.current.delete(id);
        setClosing([...requestedClose.current.entries()]);
        if (closed.length) notify(`Закрыто вне оболочки: ${closed.join(', ')}`);
        const launchesById = new Map(launches.map(launch => [launch.id, launch]));
        const consumed = new Set(launchAssignments.values());
        for (const launch of launches) {
          if (consumed.has(launch.id) || dismissedLaunches.current.has(launch.id)) continue;
          if (launch.error) {
            setProblem(launch.error);
            dismissedLaunches.current.add(launch.id);
            void rpc('launch-status', { id: launch.id }).catch(() => {});
            continue;
          }
          const match = launch.window === undefined ? undefined : mapping.get(launch.window);
          if (!match) continue;
          launchAssignments.set(match.id, launch.id);
          consumed.add(launch.id);
          void rpc('launch-status', { id: launch.id }).catch(() => {});
        }
        const first = !collectedNative;
        collectedNative = true;
        setWindows(current => {
          const retained = current.flatMap(win => {
            if (win.app === 'starting') {
              const id = win.id.slice('starting-'.length);
              const launch = launchesById.get(id);
              return !consumed.has(id) && !dismissedLaunches.current.has(id) &&
                (launch || pendingLaunches.current.has(id)) ? [{ ...win, retryXWayland: launch?.retryXWayland }] : [];
            }
            if (!win.native) return [win];
            const native = mapping.get(win.native.id);
            if (!native || requestedClose.current.has(native.id)) return [];
            const start = current.find(item => item.id === `starting-${launchAssignments.get(native.id)}`);
            return [{ ...win, native, title: native.title, z: start?.z ?? win.z,
              hidden: start ? Boolean(start.hidden || native.minimized) : win.hidden || native.minimizeSerial > win.native.minimizeSerial }];
          });
          const seen = new Set(retained.map(win => win.native?.id));
          for (const native of nativeWindows) {
            if (seen.has(native.id) || requestedClose.current.has(native.id)) continue;
            const start = current.find(item => item.id === `starting-${launchAssignments.get(native.id)}`);
            const win: DesktopWindow = { ...makeWindow(retained, `native-${native.id}`, native.title, 'application', 'native', nativePositionGroup(native)),
              native, launchApp: start?.launchApp };
            const saved = positions.current[positionKey(win.positionGroup, win.positionSlot)];
            const open = first ? restoreWindow(win) : start ? { ...win, ...(saved ? {} : { x: start.x, y: start.y }), z: start.z, hidden: start.hidden,
              artwork: start.artwork, icon: start.icon } : win;
            retained.push({ ...open, hidden: Boolean(open.hidden || native.minimized) });
          }
          for (const launch of launches) {
            const id = `starting-${launch.id}`;
            if (launch.error || consumed.has(launch.id) || dismissedLaunches.current.has(launch.id) || retained.some(item => item.id === id)) continue;
            retained.push({ ...makeWindow(retained, id, launch.title, 'application', 'starting'), retryXWayland: launch.retryXWayland });
          }
          return retained;
        });
        if (first) setRestored(current => ({ ...current, native: true }));
    }, notify);
    return () => { active = false; unsubscribe(); unsubscribeApps(); };
  }, [makeWindow, restoreWindow, savedSession]);

  useEffect(() => {
    const ids = new Set(windows.flatMap(win => win.native ? [win.native.id] : []));
    for (const id of fitted.current) if (!ids.has(id)) fitted.current.delete(id);
    for (const { native, maximized } of windows) {
      if (!native || fitted.current.has(native.id)) continue;
      fitted.current.add(native.id);
      if (maximized || native.dialog || native.modal || !native.resizable) continue;
      const bounds = nativeViewportSize(native, viewport);
      if (native.width <= bounds.width && native.height <= bounds.height) continue;
      const size = constrainSize(native, Math.min(native.width, bounds.width), Math.min(native.height, bounds.height));
      void rpc('window', { id: native.id, action: 'resize', ...size }).catch(error => notify(errorText(error)));
    }
  }, [windows, viewport]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(''), 9000);
    return () => clearTimeout(timer);
  }, [notice]);

  async function open(app: Shortcut, folder?: string, personalizationRequest?: string) {
    if (app === 'service' && !user.admin) return;
    if (app === 'apps') refreshApps();
    const [title, icon] = shortcuts[app];
    if (app === 'terminal') {
      try {
        const terminal = await rpc<string>('terminal', { action: 'open' });
        setWindows(current => [...current, { ...makeWindow(current, `terminal-${terminal}`, title, icon, app, 'terminal'), terminal }]);
      } catch (error) { notify(errorText(error)); }
      return;
    }
    const location = folder ? { path: folder } : undefined;
    if (app === 'files') {
      setWindows(current => [...current, { ...makeWindow(current, windowId(current, app), title, icon, app, app), location }]);
      return;
    }
    setWindows(current => current.some(item => item.id === app)
      ? current.map(item => item.id === app ? { ...item, location: location ?? item.location, hidden: false,
        personalizationRequest: personalizationRequest ?? item.personalizationRequest, z: ++order.current } : item)
      : [...current, { ...makeWindow(current, app, title, icon, app), location, personalizationRequest,
        ...(app === 'studio' && { maximized: true }) }]);
  }

  function focus(id: string) {
    setBlurredWindow(undefined);
    let target = windows.find(item => item.id === id);
    const visited = new Set<number>();
    while (target?.native && !visited.has(target.native.id)) {
      const owner = target.native.id;
      visited.add(owner);
      const child = windows.find(item => !item.hidden && item.native?.transientFor === owner && item.native.modal);
      if (!child) break;
      target = child;
    }
    id = target?.id ?? id;
    if (target?.hidden && target.native) void rpc('window', { id: target.native.id, action: 'restore' }).catch(error => notify(errorText(error)));
    setWindows(current => current.map(item => item.id === id ? { ...item,
      hidden: false, z: item.z === order.current ? item.z : ++order.current } : item));
  }
  function control(item: DesktopWindow, action: 'minimize' | 'maximize' | 'close') {
    if (action === 'maximize' && !canResizeWindow(item)) return;
    if (action === 'maximize' && item.native) {
      const native = item.native;
      if (item.maximized && item.restore) void rpc('window', { id: native.id, action: 'resize', ...item.restore }).catch(error => notify(errorText(error)));
      setWindows(current => current.map(window => window.id === item.id ? { ...window, maximized: !item.maximized,
        restore: item.maximized ? undefined : { width: native.width, height: native.height } } : window));
      return;
    }
    if (action === 'close') {
      if (item.app === 'debugger') { dockDebugger.current?.(); return; }
      if (item.app === 'studio' && studioClose.current) {
        studioClose.current(() => setWindows(current => current.filter(win => win.id !== item.id && win.app !== 'debugger')));
        return;
      }
      if (item.playback) {
        if (item.playback.token === playingToken.current) playingToken.current = undefined;
        void rpc('media', { action: 'release', id: item.playback.token }).catch(() => {});
      }
      if (item.native) {
        const id = item.native.id;
        requestedClose.current.set(id, { title: item.title, started: Date.now() });
        setClosing([...requestedClose.current.entries()]);
        setWindows(current => current.filter(window => window.id !== item.id));
        void rpc('window', { id, action: 'close' }).catch(error => {
          if (!requestedClose.current.delete(id)) return;
          setClosing([...requestedClose.current.entries()]);
          if (previousNative.current.has(id)) setWindows(current => [...current, item]);
          notify(errorText(error));
        });
        return;
      }
      if (item.app === 'starting') {
        const id = item.id.slice('starting-'.length);
        dismissedLaunches.current.add(id);
        void rpc('launch-status', { id }).catch(() => {});
      }
      if (item.terminal) {
        void rpc('terminal', { id: item.terminal, action: 'close' }).catch(error => notify(errorText(error)));
        void rpc('app-state', { action: 'drop', instance: item.id }).catch(() => {});
      }
      delete restoredPositions.current[item.id];
      if (item.runtime) void rpc('app-state', { action: 'drop', instance: item.runtime }).catch(() => {});
      setWindows(current => current.filter(window => window.id !== item.id));
      return;
    }
    setWindows(current => current.map(window => window.id === item.id ? { ...window,
      hidden: action === 'minimize', maximized: action === 'maximize' ? !window.maximized : window.maximized } : window));
  }
  async function startNative(title: string, icon: IconName, data: { id?: string; path?: string; sudo?: boolean }, artwork?: string, password?: string) {
    const launchId = crypto.randomUUID().replaceAll('-', '');
    const id = `starting-${launchId}`;
    pendingLaunches.current.add(launchId);
    setWindows(current => [...current, { ...makeWindow(current, id, title, icon, 'starting'), artwork, launchApp: data.id }]);
    try {
      const result = await rpc<{ passwordRequired?: boolean; chooseApplication?: boolean } | null>('launch', { ...data, launchId, password });
      if (result?.chooseApplication && data.path) {
        setWindows(current => current.filter(item => item.id !== id));
        setOpenWith(data.path);
      } else if (result?.passwordRequired) {
        setWindows(current => current.filter(item => item.id !== id));
        setDialog({ title: 'Запуск с правами sudo', message: title, label: 'Пароль sudo', inputType: 'password',
          confirmText: 'Запустить', confirm: value => void startNative(title, icon, data, artwork, value) });
      }
    } catch (error) {
      setWindows(current => current.filter(item => item.id !== id));
      setProblem(errorText(error));
    } finally {
      pendingLaunches.current.delete(launchId);
      if (dismissedLaunches.current.delete(launchId)) void rpc('launch-status', { id: launchId }).catch(() => {});
    }
  }
  function launch(app: InstalledApp, playback?: DefaultPlayback, documentPath?: string) {
    if (!app.url) { void startNative(app.name, applicationIcon(app), { id: app.id }, app.icon); return; }
    const group = `web-${app.id}`;
    setWindows(current => {
      const player = playback && current.find(win => win.positionGroup === group && win.playback && !win.playback.manual);
      if (player) return current.map(win => win.id === player.id ? { ...win, url: app.url, playback, hidden: false, z: ++order.current } : win);
      return [...current, { ...makeWindow(current, windowId(current, group), app.name, applicationIcon(app), 'web', group),
        url: app.url, store: app.store, artwork: app.icon, playback, documentPath }];
    });
  }
  async function openFile(path: string, explicit?: InstalledApp) {
    const attempt = ++mediaAttempt.current;
    const id = explicit?.id ?? await rpc<string | null>('associations', { action: 'resolve', path }).catch(() => null);
    const handler = explicit ?? apps.find(app => app.id === id);
    if (handler && !handler.url) {
      await startNative(handler.name, applicationIcon(handler), { path, id: handler.id }, handler.icon);
      return;
    }
    if (handler?.store && handler.permissions?.includes('documents') && !handler.mediaHandler) {
      launch(handler, undefined, path);
      return;
    }
    const target = handler?.mediaHandler
      ? await rpc<MediaFile>('media', { action: 'open', path }).then(file => ({ app: handler, file }), () => null)
      : await rpc<{ app: InstalledApp; file: MediaFile } | null>('media', { action: 'default', path }).catch(() => null);
    if (target && await supportsMedia(target.file)) {
      if (attempt === mediaAttempt.current) {
        await rpc('media', { action: 'retain', id: target.file.token });
        if (playingToken.current) void rpc('media', { action: 'release', id: playingToken.current }).catch(() => {});
        playingToken.current = target.file.token;
        launch(target.app, { ...target.file, path, mediaId: crypto.randomUUID() });
      } else void rpc('media', { action: 'release', id: target.file.token }).catch(() => {});
      return;
    }
    if (target) void rpc('media', { action: 'release', id: target.file.token }).catch(() => {});
    if (handler?.mediaHandler) { notify(t('Неподдерживаемый формат')); return; }
    await startNative(path.split('/').at(-1) || path, fileIcon(path), { path });
  }
  function useSystemPlayer(playback: DefaultPlayback) {
    if (playingToken.current !== playback.token) return;
    playingToken.current = undefined;
    setWindows(current => current.filter(win => win.playback?.token !== playback.token));
    void rpc('media', { action: 'release', id: playback.token }).catch(() => {});
    void startNative(playback.path.split('/').at(-1) || playback.path, fileIcon(playback.path), { path: playback.path });
  }
  function useMediaFile(item: DesktopWindow, playback: DefaultPlayback) {
    const previous = item.playback?.token;
    if (previous && previous !== playback.token) void rpc('media', { action: 'release', id: previous }).catch(() => {});
    if (previous === playingToken.current) playingToken.current = undefined;
    setWindows(current => current.map(window => window.id === item.id ? { ...window, playback } : window));
  }
  async function addShortcuts(targets: ShortcutTarget[]) {
    if (!targets.length) return [];
    try {
      const added = await desktopShortcuts.add(targets);
      notify(added.length ? 'Ярлыки добавлены на рабочий стол' : 'Ярлык уже есть на рабочем столе');
      return added;
    } catch (error) { notify(errorText(error)); return []; }
  }
  async function openShortcut(shortcut: ShortcutTarget) {
    try {
      if (shortcut.kind === 'folder') { await open('files', shortcut.target); return; }
      if (shortcut.kind === 'file') { await openFile(shortcut.target); return; }
      const matches = (app: InstalledApp) => shortcut.kind === 'web' ? app.url === shortcut.target : app.id === shortcut.target;
      const app = apps.find(matches) ?? (await rpc<InstalledApp[]>('apps')).find(matches);
      if (app) launch(app);
      else notify('Программа ярлыка недоступна');
    } catch (error) { notify(errorText(error)); }
  }
  async function openPin(shortcut: ShortcutTarget) {
    const key = shortcut.target.startsWith('shell:') ? shortcut.target.slice(6) : '';
    if (key && Object.hasOwn(shortcuts, key)) { await open(key as Shortcut); return; }
    await openShortcut(shortcut);
  }
  function pinPrograms(entries: ShortcutTarget[]) {
    void taskbarPins.add(entries).catch(error => notify(errorText(error)));
  }
  function createWebShortcut() {
    let name = '';
    setDialog({ title: 'Ярлык веб-приложения', label: 'HTTPS-адрес', initial: 'https://', confirmText: 'Создать',
      children: <label>{t('Название')}<TextInput fullWidth onChange={event => { name = event.currentTarget.value; }}/></label>,
      confirm(value) {
        try {
          const address = new URL(value.trim());
          if (address.protocol !== 'https:' || address.origin === location.origin || address.username || address.password) throw new Error();
          void addShortcuts([{ kind: 'web', target: address.href, label: name.trim() || address.hostname }]);
        } catch { setProblem('Укажите HTTPS-адрес веб-приложения'); }
      },
    });
  }
  function removeShortcuts(ids: string[]) {
    const items = desktopShortcuts.items.filter(item => ids.includes(shortcutId(item)));
    if (!items.length) return;
    setDialog({ title: 'Удаление ярлыков', message: items.length === 1 ? `${t('Удалить ярлык')} «${items[0].label}»?`
      : `${t('Удалить выбранные элементы?')} (${items.length})`, confirmText: 'Удалить',
      confirm: () => void desktopShortcuts.remove(items.map(shortcutId)).catch(error => setProblem(errorText(error))) });
  }
  function setWallpaper(path: string) {
    void rpc<string>('wallpapers', { action: 'add', path }).then(wallpaperId => {
      update({ wallpaper: 'custom', wallpaperId });
      window.dispatchEvent(new Event('cld-wallpapers'));
    }, error => setProblem(errorText(error)));
  }
  function launchSudo(app: InstalledApp) {
    void startNative(app.name, applicationIcon(app), { id: app.id, sudo: true }, app.icon);
  }
  const customIcons = desktopShortcuts.items.map(shortcut => {
    const id = shortcutId(shortcut);
    const app = shortcut.kind === 'program' ? apps.find(app => app.id === shortcut.target) :
      shortcut.kind === 'web' ? apps.find(app => app.url === shortcut.target) : undefined;
    const label = app?.name ?? shortcut.label;
    const icon = shortcut.kind === 'web' ? 'network' : shortcut.kind !== 'program'
      ? fileIcon(shortcut.target, shortcut.kind === 'folder') : app ? applicationIcon(app) : 'application';
    return { id, label, artwork: app?.icon, icon,
      pin: app ? { kind: 'program' as const, label: app.name, target: app.id } : undefined,
      open: () => void openShortcut(shortcut), context: (x: number, y: number) => setContext({ x, y, title: label, commands: [
        { label: 'Открыть', icon: <Icon name={icon} source={app?.icon} size={16}/>, action: () => void openShortcut(shortcut) },
        ...(shortcut.kind === 'file' ? [{ label: 'Открыть с помощью…', icon: <Icon name="apps" size={16}/>,
          action: () => setOpenWith(shortcut.target) }] : []),
        ...(app && !app.url && !app.terminal ? [{ label: 'Запуск с правами sudo', action: () => launchSudo(app) }] : []),
        ...(shortcut.kind === 'file' && icon === 'image' ? [{ label: 'Установить как обои',
          icon: <Icon name="image" size={16}/>, action: () => setWallpaper(shortcut.target) }] : []),
        'divider', { label: 'Удалить ярлык', icon: <Icon name="remove" size={16}/>, action: () => removeShortcuts([id]) },
      ] }) };
  });

  const byAppId = new Map(apps.map(app => [app.id, app]));
  const byWindowClass = new Map<string, InstalledApp>();
  for (const app of apps) {
    for (const identity of [app.id.replace(/\.desktop$/, ''), app.wmClass?.split('/').at(-1)]) {
      const key = identity?.toLowerCase();
      if (key && !byWindowClass.has(key)) byWindowClass.set(key, app);
    }
  }
  function windowApp(item: DesktopWindow) {
    const known = item.launchApp ?? (item.app === 'web' ? windowGroup(item.id).slice(4) : undefined);
    const app = known && byAppId.get(known);
    if (app) return app;
    for (const name of [...(item.native?.wmClass ?? [])].reverse()) {
      const match = byWindowClass.get(name.toLowerCase());
      if (match) return match;
    }
  }
  function artwork(item: DesktopWindow) {
    return item.native?.icon || item.artwork || windowApp(item)?.icon;
  }
  function windowCommands(item: DesktopWindow): MenuState['commands'] {
    return [
      { label: 'Восстановить', action: () => item.maximized ? control(item, 'maximize') : focus(item.id), disabled: !item.hidden && !item.maximized },
      { label: 'Свернуть', action: () => control(item, 'minimize'), disabled: item.hidden },
      { label: 'Развернуть', action: () => control(item, 'maximize'), disabled: item.maximized || !canResizeWindow(item) },
      { label: 'Сбросить положение и размер окна', icon: <Icon name="refresh" size={16}/>, action: () => resetWindow(item) },
      'divider', { label: 'Закрыть', action: () => control(item, 'close') },
    ];
  }
  function windowMenu(item: DesktopWindow, x: number, y: number) {
    setContext({ x, y, title: item.title, commands: windowCommands(item) });
  }
  function taskbarMenu(group: TaskGroup, x: number, y: number, windowId?: string) {
    const shortcut = group.shortcut;
    const members = group.windows.filter(task => !windowId || task.id === windowId);
    const commands = members.flatMap(task => {
      const item = windows.find(win => win.id === task.id);
      if (!item) return [];
      return members.length === 1 ? windowCommands(item) : [{ label: task.title, icon: task.image, children: windowCommands(item) }];
    });
    if (shortcut) {
      if (commands.length) commands.push('divider');
      commands.push({ label: group.windows.length ? 'Открыть новое окно' : 'Открыть', icon: group.image, action: group.launch },
        { label: group.pinned ? 'Открепить от панели задач' : 'Закрепить на панели задач',
          icon: <Icon name="shortcut" size={16}/>, action: () => {
            if (group.pinned) void taskbarPins.remove([shortcutId(shortcut)]).catch(error => notify(errorText(error)));
            else pinPrograms([shortcut]);
          } });
    }
    if (commands.length) setContext({ x, y, title: group.title, commands: [...panelCommands(), 'divider', ...commands] });
  }
  function panelCommands(): MenuState['commands'] {
    return [
      { label: 'Мой сервер', icon: <Icon name="server" size={16}/>, action: () => void open('system') },
      { label: 'Настройки панели', icon: <Icon name="settings" size={16}/>, action: () => void open('settings', undefined, crypto.randomUUID()) },
      { label: 'Добавить ярлык', icon: <Icon name="shortcut" size={16}/>, action: () => setShortcutPicker('pin') },
    ];
  }
  const taskGroups = new Map<string, TaskGroup>();
  function launcher(shortcut: ShortcutTarget, pinned = false): TaskGroup {
    const key = shortcut.target.startsWith('shell:') ? shortcut.target.slice(6) as Shortcut : undefined;
    const shell = key && Object.hasOwn(shortcuts, key) ? shortcuts[key] : undefined;
    const app = byAppId.get(shortcut.target);
    return { id: shortcutId(shortcut), title: shell ? t(shell[0]) : app?.name ?? shortcut.label,
      image: <Icon name={shell?.[1] ?? (app ? applicationIcon(app) : 'application')} source={app?.icon} size={16}/>,
      pinned, shortcut, launch: () => void openPin(shortcut), windows: [] };
  }
  for (const pin of taskbarPins.items) {
    const group = launcher(pin, true);
    taskGroups.set(group.id, group);
  }
  const nativeWindows = new Map(windows.flatMap(item => item.native ? [[item.native.id, item] as const] : []));
  for (const item of windows) {
    const related = nativeWindows.get(item.native?.transientFor ?? -1);
    const identity = related ?? item;
    const app = windowApp(identity);
    const title = item.native ? item.title : t(item.title);
    const folder = item.app === 'files' && item.location?.path;
    const taskTitle = folder ? `${folder.split('/').filter(Boolean).at(-1) ?? '/'} — ${title}` : title;
    const image = <Icon name={item.icon} source={artwork(item)} size={16}/>;
    const target = app ? { kind: 'program' as const, target: app.id, label: app.name } :
      item.app !== 'native' && item.app !== 'starting' && item.app !== 'web' && item.app !== 'winver' && item.app !== 'debugger' && item.app !== 'properties' && item.app !== 'uninstall' ? shellPin(item.app) : undefined;
    const wmClass = identity.native?.wmClass.filter(Boolean).at(-1);
    const id = target ? shortcutId(target) : identity.app === 'web' ? windowGroup(identity.id) :
      wmClass ? `native:${wmClass.toLowerCase()}` : identity.native?.pid ? `native:pid:${identity.native.pid}` : identity.id;
    let group = taskGroups.get(id);
    if (!group) {
      group = target ? launcher(target) : { id, title: wmClass || title, image, windows: [] };
      if (group.shortcut && app && !app.icon && artwork(item)) group.image = image;
      taskGroups.set(id, group);
    }
    group.windows.push({ id: item.id, title: taskTitle, image });
  }
  function resetWindow(item: DesktopWindow) {
    const frame = document.getElementById(`cld-window-${item.id}`);
    const source = item.restore ?? item.native;
    const bounds = item.native && nativeViewportSize(item.native, viewport);
    const native = source && item.native && bounds && constrainSize(item.native,
      item.native.resizable ? Math.min(bounds.width, 800, source.width) : source.width,
      item.native.resizable ? Math.min(bounds.height, 560, source.height) : source.height);
    const fixed = !canResizeWindow(item);
    const displayed = native;
    const scale = displayed ? nativeFrameScale(displayed, viewport) : 1;
    const width = Math.min(viewport.width, displayed ? Math.round(displayed.width * scale) + chrome.width : fixed ? frame?.offsetWidth || 610 : 690);
    const height = Math.min(viewport.height, displayed ? Math.round(displayed.height * scale) + chrome.height : fixed ? frame?.offsetHeight || 500 : 485);
    const position = { x: Math.round((viewport.width - width) / 2), y: Math.round((viewport.height - height) / 2) };
    if (native && item.native?.resizable) void rpc('window', { id: item.native.id, action: 'resize', ...native }).catch(error => notify(errorText(error)));
    if (item.hidden && item.native) void rpc('window', { id: item.native.id, action: 'restore' }).catch(error => notify(errorText(error)));
    setWindows(current => current.map(window => window.id === item.id ? { ...window, ...position, z: ++order.current,
      hidden: false, maximized: false, restore: undefined, shellSize: fixed || native ? undefined : { width, height } } : window));
    savePosition(item, position);
  }
  function forceClose(id: number, title: string) {
    setDialog({ title: 'Принудительное закрытие', message: `${t('Принудительно закрыть программу? Несохранённые данные будут потеряны.')} «${title}»`,
      confirmText: 'Закрыть', confirm: () => void rpc('window', { id, action: 'force-close' }).catch(error => setProblem(errorText(error))) });
  }
  const widgets = monitors.items.length > 0 ? <MonitorWidgets layout={monitors} viewport={viewport}/> : undefined;
  return <DialogStack.Provider value={order}><PropertyLauncher.Provider value={entry => {
    setWindows(items => [...items, {
      ...makeWindow(items, windowId(items, 'properties'), t('Свойства') + ' · ' + entry.name, 'properties', 'properties', 'properties'),
      property: entry,
    }]);
  }}><main ref={desktopRef} className={`desktop ${Cursor.Auto}`}
    onContextMenu={event => {
      if (event.target !== event.currentTarget && !(event.target as Element).classList.contains('desktop-icons')) return;
      event.preventDefault();
      setContext({ x: event.clientX, y: event.clientY, title: 'Рабочий стол', commands: [
        { label: 'Создать ярлык', icon: <Icon name="shortcut" size={16}/>, children: [
          { label: 'Программа…', icon: <Icon name="application" size={16}/>, action: () => setShortcutPicker('program') },
          { label: 'Файл…', icon: <Icon name="file" size={16}/>, action: () => setShortcutPicker('file') },
          { label: 'Папка…', icon: <Icon name="folder" size={16}/>, action: () => setShortcutPicker('folder') },
          { label: 'Веб-приложение…', icon: <Icon name="network" size={16}/>, action: createWebShortcut },
        ] }, 'divider',
        ...(['files', 'apps', 'settings'] as const).map(key => ({ label: shortcuts[key][0],
          icon: <Icon name={shortcuts[key][1]} size={16}/>, action: () => void open(key) })),
        { label: 'Виджеты', icon: <Icon name="processes" size={16}/>,
          children: [
            ...(['cpu', 'memory'] as const).map(kind => ({ label: widgetTitles[kind],
              ...(monitors.items.some(item => item.kind === kind) ? { icon: <Icon name="info" size={16}/> } : {}),
              action: () => monitors.add(kind) })),
            'divider',
            ...([['disk', 'Добавить виджет диска'], ['http', 'Добавить проверку HTTP'], ['icmp', 'Добавить проверку ICMP']] as const)
              .map(([kind, label]) => ({ label, action: () => monitors.add(kind) })),
          ] },
        ...(document.fullscreenEnabled && escapeKeyboard() ? [{
          label: document.fullscreenElement ? 'Выйти из полноэкранного режима' : 'Полноэкранный режим',
          icon: <Icon name="computer" size={16}/>,
          action: () => {
            const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
            void change.catch(error => notify(errorText(error)));
          },
        }] : []),
        'divider', { label: 'Обновить', icon: <Icon name="refresh" size={16}/>, action: refreshApps },
      ] });
    }}>
    <div className="desktop-brand" aria-hidden="true"><Brand/></div>
    <DesktopIcons account={account} viewport={viewport} onDropShortcuts={addShortcuts} onDelete={removeShortcuts} onPin={pinPrograms}
      belowIcons={viewport.compact ? widgets : undefined}
      items={[...(['system', 'files', 'apps', 'terminal', 'store'] as const).map(key => ({ id: key, label: t(shortcuts[key][0]),
        icon: shortcuts[key][1], pin: shellPin(key), open: () => void open(key),
        context: (x: number, y: number) => setContext({ x, y, title: shortcuts[key][0], commands: [
          { label: 'Открыть', icon: <Icon name={shortcuts[key][1]} size={16}/>, action: () => void open(key) },
        ] }),
      })), ...mounts.map(mount => ({
          id: `mount:${mount.path}`, label: mount.name, icon: 'disk' as const, open: () => void open('files', mount.path),
          context: (x: number, y: number) => setContext({ x, y, title: mount.path, commands: [
            { label: 'Открыть', icon: <Icon name="explorer" size={16}/>, action: () => void open('files', mount.path) },
          ] }),
        })), ...customIcons]}/>
    {windows.map(item => <Frame key={item.id} item={item} active={item.id === top?.id} viewport={viewport} artwork={artwork(item)} onFocus={() => focus(item.id)}
      onWindowMenu={(x, y) => windowMenu(item, x, y)}
      onMove={position => setWindows(current => current.map(window => window.id === item.id ? { ...window, ...position } : window))}
      onMoved={position => savePosition(item, position)}
      onShellResize={resizeShell}
      onResize={size => void rpc('window', { id: item.native?.id, action: 'resize', ...size }).catch(error => notify(errorText(error)))}
      onAction={action => control(item, action)}>
      {item.property && <FileProperties entry={item.property} close={() => control(item, 'close')}
        refresh={() => window.dispatchEvent(new CustomEvent('cld-explorer-files-changed', {
          detail: [item.property!.path.slice(0, item.property!.path.lastIndexOf('/')) || '/'],
        }))}/>}
      {item.app === 'files' && <Files home={user.home} location={item.location} onShortcut={addShortcuts} onOpen={openFile}
        onOpenWith={setOpenWith} instance={item.runtime} onOpenFolder={path => void open('files', path)}
        clipboard={explorerClipboard} setClipboard={setExplorerClipboard}
        onWallpaper={setWallpaper} onNavigate={path => setWindows(current => current.map(window =>
          window.id === item.id ? { ...window, location: { path } } : window))}/>}
      {item.removal && <RemovalPane app={item.removal} onRefresh={refreshApps} close={() => control(item, 'close')}/>}
      {item.app === 'apps' && <Applications apps={apps} onRemove={app => {
        const id = 'uninstall-' + app.id;
        setWindows(items => items.some(win => win.id === id)
          ? items.map(win => win.id === id ? { ...win, hidden: false, z: ++order.current } : win)
          : [...items, { ...makeWindow(items, id, t('Удалить') + ' · ' + app.name, 'remove', 'uninstall'), removal: app }]);
      }} onLaunch={launch} onRefresh={refreshApps} onSudo={launchSudo} instance={item.runtime}
        onShortcut={target => addShortcuts([target])}/>}
      {item.app === 'terminal' && item.terminal && <TerminalPane id={item.terminal} account={`${user.host}:${user.username}`}/>}
      {item.app === 'system' && <SystemPane user={{ ...user, ...profile }} instance={item.runtime} onProfile={setProfile}/>}
      {item.app === 'settings' && <SettingsPane home={user.home} instance={item.runtime} compact={viewport.compact}
        personalizationRequest={item.personalizationRequest} showVersion={() => void open('winver')} screensaver={{
          ready: !!preparedSaver, problem: saverProblem, start: () => { void startSaver(); },
        }}/>}
      {item.app === 'winver' && <WinVer user={user} close={() => control(item, 'close')}/>}
      {item.app === 'starting' && <AppLoading message="Запуск программы…"
        retry={item.retryXWayland ? () => rpc<void>('launch-retry-xwayland', { id: item.id.slice('starting-'.length) })
          .catch(error => setProblem(errorText(error))) : undefined}/>}
      {item.app === 'service' && user.admin && <ServiceSettings/>}
      {item.app === 'store' && <StorePane launch={launch} changed={refreshApps}/>}
      {item.app === 'debugger' && <div className="studio-debug-window" ref={setDebugTarget}/>}
      {item.app === 'studio' && <Suspense fallback={<AppLoading message="Загрузка…"/>}>
        <Studio launch={launch} refresh={refreshApps} username={user.username} home={user.home} closeHandler={studioClose}
          debuggerWindow={{ target: debugTarget, dock: dockDebugger,
            focus: () => focus('studio-debug'),
            close: () => {
              setWindows(items => items.filter(win => win.app !== 'debugger'));
              focus(item.id);
            },
            open: width => setWindows(items => {
              if (items.some(win => win.app === 'debugger')) return items;
              const size = { width: Math.min(viewport.width, Math.max(420, width + 16)), height: Math.min(viewport.height, 620) };
              return [...items, { ...makeWindow(items, 'studio-debug', t('Отладка') + ' — CLD/OS Studio', 'script', 'debugger'),
                x: Math.max(0, viewport.width - size.width - 18), y: Math.max(0, (viewport.height - size.height) / 2),
                shellSize: size }];
            }) }}/>
      </Suspense>}
      {item.app === 'power' && <PowerPane onLogout={signOut}/>}
      {item.app === 'run' && <RunPane instance={item.runtime} onLaunch={() => control(item, 'close')}
        run={command => /^studio$/i.test(command.trim()) ? open('studio')
          : /^winver(?:\.exe)?$/i.test(command.trim()) ? open('winver') : rpc<void>('run', { command })}/>}
      {item.url && item.runtime && item.store && <StoreFrame key={item.url} instance={item.runtime} appId={windowGroup(item.id).slice(4)} url={item.url}
        title={t(item.title)} home={user.home} visible={!item.hidden} active={item.id === top?.id} maximized={!!item.maximized}
        documentPath={item.documentPath} playback={item.playback} displayName={profile.displayName}
        onPlayback={file => useMediaFile(item, file)} onUnsupported={useSystemPlayer}/>}
      {item.url && item.runtime && !item.store && <WebSessionFrame instance={item.runtime} url={item.url} title={item.title}
        active={item.id === top?.id} maximized={!!item.maximized}/>}
      {item.native && <NativePane window={item.native} active={item.id === top?.id} visible={!item.hidden} trackDesktopPointer={item.id === pointerWindow?.id}
        onFocusWindow={() => focus(item.id)} onReleaseFocus={() => setBlurredWindow(item.id)} onGeometry={size => {
        setWindows(current => {
          const old = current.find(win => win.id === item.id)?.frameSize;
          if (old?.width === size.width && old.height === size.height) return current;
          return current.map(win => win.id === item.id ? { ...win, frameSize: size } : win);
        });
      }}/>}
    </Frame>)}
    {!viewport.compact && widgets}
    <NetworkStatus/>
    {notice && <RetroFrame className="toast" role="alert">{t(notice)}<Button square title={t('Закрыть уведомление')} onClick={() => notify('')}>×</Button></RetroFrame>}
    {!!closing.length && <RetroFrame className="closing-notices">
      {closing.map(([id, item]) => <RetroFrame key={id} className="closing-notice" role="status">
        <span>{t('Закрытие программы')} {item.title}…</span>
        <Tooltip text={t('Принудительно закрыть')} tabIndex={-1}><Button square aria-label={t('Принудительно закрыть')}
          onClick={() => forceClose(id, item.title)}><Icon name="remove" size={16}/></Button></Tooltip>
      </RetroFrame>)}
    </RetroFrame>}
    <DesktopTaskbar user={{ ...user, ...profile }} compact={viewport.compact} editProfile={() => setEditingProfile(true)}
      lockSession={() => void lockWorkspace()} active={top?.id}
      groups={[...taskGroups.values()]} windowOrder={windows.map(item => item.id)} onPin={pinPrograms}
      apps={apps} launch={launch}
      shortcuts={preferences.startOrder
        .filter(key => !preferences.startHidden.includes(key) && (key !== 'service' || user.admin)).map(key => ({
        key,
        label: t(shortcuts[key][0]), image: <Icon name={shortcuts[key][1]} size={24}/>, action: () => void open(key),
      }))}
      restore={id => focus(id)} minimize={id => {
        const item = windows.find(window => window.id === id); if (item) control(item, 'minimize');
      }} context={taskbarMenu} panelContext={(x, y) => setContext({ x, y, title: 'Панель задач', commands: panelCommands() })} onError={notify}/>
    <ContextMenu menu={context} close={closeContext}/>
    {editingProfile && <AccountProfileDialog username={user.username} home={user.home} profile={profile}
      changed={setProfile} close={() => setEditingProfile(false)}/>}
    <DesktopDialog request={dialog} close={() => setDialog(undefined)}/>
    {openWith && <OpenWithDialog key={openWith} path={openWith} close={() => setOpenWith(undefined)} choose={app => {
      setOpenWith(undefined);
      void openFile(openWith, app);
    }}/>}
    {problem && <ErrorAlert message={problem} close={() => setProblem('')}/>}
    {(shortcutPicker === 'program' || shortcutPicker === 'pin') && <DesktopDialog close={() => setShortcutPicker(undefined)} request={{
      title: shortcutPicker === 'pin' ? 'Добавить ярлык' : 'Ярлык программы', hideActions: true, children: <RetroFrame className="program-shortcut-picker">
        <Applications apps={apps} onRefresh={refreshApps} chooseLabel={shortcutPicker === 'pin' ? 'Закрепить на панели задач' : 'Создать ярлык'} onLaunch={app => {
          const entries = [{ kind: 'program' as const, target: app.id, label: app.name }];
          if (shortcutPicker === 'pin') pinPrograms(entries);
          else void addShortcuts(entries);
          setShortcutPicker(undefined);
        }}/>
      </RetroFrame>,
    }}/>}
    {(shortcutPicker === 'file' || shortcutPicker === 'folder') && <FilePicker home={user.home} picker={{
      id: 'file-shortcut', title: shortcutPicker === 'folder' ? 'Ярлык папки' : 'Ярлык файла', directory: shortcutPicker === 'folder',
      accept: 'Создать ярлык', multiple: true, cancel: () => setShortcutPicker(undefined), choose: async paths => {
        await addShortcuts(paths.map(path => ({ kind: shortcutPicker, target: path, label: path.split('/').at(-1) || path })));
        setShortcutPicker(undefined);
      } }}/>}
    {choosers[0] && <FilePicker key={choosers[0].id} home={user.home} picker={{ ...choosers[0],
      choose: async (paths, filterIndex) => {
        const id = choosers[0].id;
        await rpc('chooser', { action: 'select', id, paths, filterIndex });
        setChoosers(current => current.filter(request => request.id !== id));
      }, cancel: () => {
        const id = choosers[0].id;
        void rpc('chooser', { action: 'cancel', id }).then(() => setChoosers(current => current.filter(request => request.id !== id)),
          error => notify(errorText(error)));
      } }}/>}
    {saver && <Screensaver {...saver} text={saver.preset === 'text-3d' ? preferences.screensaver.text3d : preferences.screensaver.text}
      dismiss={() => void dismissSaver()} onError={() => { void dismissSaver(); notify('Не удалось запустить заставку'); }}/>}
  </main></PropertyLauncher.Provider></DialogStack.Provider>;
}

function App() {
  const [user, setUser] = useState<Identity | null>();
  const [locked, setLocked] = useState(false);
  const [saverVisible, setSaverVisible] = useState(false);
  const [layout, setLayout] = useState<{ user: Identity; windows: WindowLayout; session: SessionLayout }>();
  const [notice, setNotice] = useState('');
  const sessionRevision = useRef(0);
  useEffect(() => {
    let active = true;
    void request<Identity>('/api/me').then(identity => {
      if (!active) return;
      setLocked(!!identity.locked);
      setUser(identity);
    }, error => {
      if (!active) return;
      if (!(error instanceof ApiError && error.status === 401)) setNotice(errorText(error));
      setUser(null);
    });
    const verifySession = () => {
      const revision = sessionRevision.current;
      const current = () => active && revision === sessionRevision.current;
      void request<Identity>('/api/me').then(identity => {
        if (current() && identity.locked) setLocked(true);
      }, error => {
        if (!current() || !(error instanceof ApiError && error.status === 401)) return;
        sessionRevision.current++;
        setUser(null);
        setLocked(false);
        setSaverVisible(false);
      });
    };
    addEventListener('cld-session-expired', verifySession);
    addEventListener('cld-session-locked', verifySession);
    return () => {
      active = false;
      removeEventListener('cld-session-expired', verifySession);
      removeEventListener('cld-session-locked', verifySession);
    };
  }, []);
  useEffect(() => {
    if (!user || user.locked || locked) return;
    if (layout?.user === user) return;
    let active = true;
    void Promise.allSettled([rpc<WindowLayout>('window-positions', { action: 'list' }),
      rpc<SessionLayout>('window-session', { action: 'list' })]).then(([positions, session]) => {
      if (!active) return;
      if (positions.status === 'rejected') setNotice(errorText(positions.reason));
      setLayout({ user, windows: positions.status === 'fulfilled' ? positions.value : { saved: {}, live: {} },
        session: session.status === 'fulfilled' ? session.value : {} });
    });
    return () => { active = false; };
  }, [user, locked, layout?.user]);
  useEffect(() => {
    if (!locked) return;
    if (document.pointerLockElement) document.exitPointerLock();
    if (document.fullscreenElement && document.fullscreenElement !== document.documentElement)
      void document.exitFullscreen().catch(() => {});
  }, [locked]);
  const account = user ? `${user.host}:${user.username}` : undefined;
  return <UiProvider key={account ?? 'login'} account={account}>
    {user && layout?.user === user && <div hidden={locked}><MediaLocked.Provider value={locked}><Desktop user={user} locked={locked} setSaverVisible={setSaverVisible} initialLayout={layout.windows}
      initialSession={layout.session} lock={async () => { await request('/api/lock', {}); setLocked(true); }} signOut={() => {
        void request('/api/logout', {}).then(() => {
          sessionRevision.current++;
          setUser(null);
        }, error => setNotice(errorText(error)));
      }}/></MediaLocked.Provider></div>}
    {(user === null || (user && locked && !saverVisible)) && <Login key={locked ? 'unlock' : 'login'} lockedUser={locked ? user ?? undefined : undefined}
      onLogin={identity => {
        sessionRevision.current++;
        setUser(current => current && !current.locked && current.workspace === identity.workspace ? current : identity);
        setLocked(false);
      }}/>}
    {user !== null && !locked && (!user || layout?.user !== user) && <main className="desktop login-desktop"><Brand/></main>}
    {notice && <RetroFrame className="toast" role="alert">{notice}<Button square onClick={() => setNotice('')}>×</Button></RetroFrame>}
  </UiProvider>;
}

document.addEventListener('contextmenu', event => event.preventDefault());
createRoot(document.getElementById('root')!).render(<App/>);
