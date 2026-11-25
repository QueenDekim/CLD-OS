import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, PointerEvent, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, TextInput, Frame as RetroFrame, TitleBar } from './design';
import '@react95/core/GlobalStyle';
import '@react95/core/themes/win95.css';
import { ApiError, errorText, request, rpc } from './api';
import type { Identity, InstalledApp, NativeSize, NativeWindow } from './api';
import { Icon, applicationIcon, fileIcon } from './icons';
import type { IconName } from './icons';
import { Applications, NativePane, PowerPane, RunPane, SystemPane, TerminalPane } from './panes';
import { FilePicker, Files } from './explorer';
import type { Chooser } from './explorer';
import { DesktopTaskbar, taskbarHeight } from './taskbar';
import { DesktopIcons } from './desktop-icons';
import { UiProvider, useUi } from './preferences';
import { SettingsPane } from './settings';
import { ServiceSettings } from './service-settings';
import { StoreFrame, StorePane, supportsMedia } from './store';
import type { DefaultPlayback, MediaFile } from './store';
import { DesktopDialog } from './dialog';
import { shortcutId, useDesktopShortcuts } from './desktop-shortcuts';
import type { ShortcutTarget } from './desktop-shortcuts';
import { ContextMenu } from './context-menu';
import type { MenuState } from './context-menu';
import './style.css';

const shortcuts = {
  files: ['Проводник', 'explorer'], apps: ['Программы', 'apps'], terminal: ['Терминал', 'terminal'],
  system: ['Мой сервер', 'server'], run: ['Выполнить', 'run'], power: ['Завершение работы', 'power'],
  settings: ['Настройки WebGUI', 'settings'],
  service: ['Служба CLD/OS', 'services'],
  store: ['Магазин приложений', 'store'],
} as const;
type Shortcut = keyof typeof shortcuts;
type WindowPosition = { x: number; y: number };
type WindowPositions = Record<string, WindowPosition>;
type WindowLayout = { saved: WindowPositions; live: Record<string, { key: string; slot: number; position: WindowPosition }> };
type MountedMedia = { path: string; name: string };
type DesktopWindow = {
  id: string; title: string; icon: IconName; app: Shortcut | 'native' | 'web';
  x: number; y: number; z: number; positionGroup: string; positionSlot: number; hidden?: boolean; maximized?: boolean;
  native?: NativeWindow; terminal?: string; url?: string; restore?: NativeSize;
  frameSize?: NativeSize; shellSize?: NativeSize; artwork?: string; store?: boolean; playback?: DefaultPlayback; location?: { path: string };
};
type OpenWindow = Pick<DesktopWindow, 'app' | 'x' | 'y' | 'z' | 'hidden' | 'maximized' | 'restore' | 'shellSize' | 'playback' | 'location'>;
type WindowSession = Record<string, OpenWindow>;
const windowSessionKey = 'cld-window-session';

function readWindowSession(workspace: string): WindowSession {
  try {
    const saved = JSON.parse(sessionStorage.getItem(windowSessionKey) || 'null');
    if (saved?.workspace === workspace && saved.windows) return saved.windows;
  } catch { /* The browser can disable session storage. */ }
  return {};
}

const chrome = { width: 14, height: 43 };
const desktopSize = () => ({ width: innerWidth, height: innerHeight - taskbarHeight });
const positionKey = (group: string, slot: number) => JSON.stringify([group, slot]);
const canResizeWindow = (item: DesktopWindow) => item.app !== 'settings' && item.native?.resizable !== false;

function nativePositionGroup(window: NativeWindow) {
  const names = window.wmClass.filter(Boolean).map(name => name.toLowerCase().slice(0, 96));
  const role = (window.modal || window.transientFor || !names.length) ? window.title.slice(0, 96) : '';
  return JSON.stringify(['x11', ...names, role]);
}

function constrainSize(window: NativeWindow, width: number, height: number): NativeSize {
  return { width: Math.max(window.minWidth, Math.min(window.maxWidth, Math.round(width))),
    height: Math.max(window.minHeight, Math.min(window.maxHeight, Math.round(height))) };
}

function Brand() { return <span className="brand"><Icon name="start" size={36}/><span>CLD<span className="brand-slash">/</span>OS</span></span>; }

function Login({ onLogin }: { onLogin: (user: Identity) => void }) {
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
  return <main className="desktop login-desktop">
    <RetroFrame className="login-window window-frame">
      <TitleBar className="title-bar" title={t('Вход в CLD/OS')} icon={<Icon name="computer" size={18}/>}/>
      <div className="login-content">
        <Brand/>
        <form onSubmit={submit}>
          <label htmlFor="username">{t('Пользователь Linux')}</label>
          <TextInput id="username" name="username" autoComplete="username" required autoFocus fullWidth />
          <label htmlFor="password">{t('Пароль')}</label>
          <TextInput id="password" name="password" type="password" autoComplete="current-password" required fullWidth />
          {notice && <div className="status login-notice" role="alert">{t(notice)}</div>}
          <div className="login-actions"><Button type="submit" disabled={pending}>{pending ? t('Вход…') : t('Войти')}</Button></div>
        </form>
      </div>
    </RetroFrame>
  </main>;
}

function Frame({ item, active, viewport, artwork, onFocus, onMove, onMoved, onResize, onShellResize, onAction, onWindowMenu, children }: {
  item: DesktopWindow; active: boolean; onFocus: () => void; onMove: (position: WindowPosition) => void;
  onMoved: (position: WindowPosition) => void;
  viewport: NativeSize; onResize: (size: NativeSize) => void;
  onShellResize: (id: string, size: NativeSize) => void;
  onAction: (action: 'minimize' | 'maximize' | 'close') => void; children: ReactNode;
  artwork?: string; onWindowMenu: (x: number, y: number) => void;
}) {
  const { t } = useUi();
  const frame = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<NativeSize>();
  const drag = useRef<{ pointer: number; start: WindowPosition; shown: WindowPosition; original: WindowPosition }>();
  const resize = useRef<{ x: number; y: number; size: NativeSize; scale: number }>();
  const [draft, setDraft] = useState<NativeSize>();
  const geometry = item.frameSize ?? item.native;
  const scale = geometry ? Math.min(1, Math.max(1, viewport.width - chrome.width) / geometry.width,
    Math.max(1, viewport.height - chrome.height) / geometry.height) : 1;
  const contentWidth = geometry && Math.round(geometry.width * scale);
  const contentHeight = geometry && Math.round(geometry.height * scale);
  const windowWidth = contentWidth === undefined ? measured?.width ?? 115 : contentWidth + chrome.width;
  const visibleHeight = contentHeight === undefined ? measured?.height ?? 86 : contentHeight + chrome.height;
  const fit = ({ x, y }: WindowPosition) => ({ x: Math.max(0, Math.min(Math.round(x), viewport.width - windowWidth)),
    y: Math.max(0, Math.min(Math.round(y), viewport.height - visibleHeight)) });
  const shown = item.maximized ? { x: 0, y: 0 } : fit(item);
  const { x: left, y: top } = shown;
  const measure = !item.native && !item.maximized && !item.hidden;
  useLayoutEffect(() => {
    const element = frame.current;
    if (!measure || !element) return;
    const update = () => {
      const { offsetWidth: width, offsetHeight: height, style } = element;
      if (!width || !height) return;
      setMeasured(previous => previous?.width === width && previous.height === height ? previous : { width, height });
      if (style.width && style.height) onShellResize(item.id, { width: parseFloat(style.width), height: parseFloat(style.height) });
    };
    const observer = new ResizeObserver(update);
    update();
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure, item.id, onShellResize]);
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
  const maximizeLabel = t(item.maximized ? 'Восстановить' : 'Развернуть');
  const title = item.native ? item.title : t(item.title);
  const Maximize = item.maximized ? TitleBar.Restore : TitleBar.Maximize;
  return <RetroFrame ref={frame} role="dialog" aria-label={title} className={`window-frame desk-window ${item.app} ${item.maximized && !item.native ? 'maximized' : ''}`} hidden={item.hidden}
    style={{ left, top, zIndex: item.z, width: contentWidth === undefined ? item.shellSize?.width : contentWidth + chrome.width,
      height: contentHeight === undefined ? item.shellSize?.height : contentHeight + chrome.height }} onPointerDown={onFocus}
    data-native-width={item.native?.width} data-native-height={item.native?.height} data-resizable={item.app === 'settings' ? false : item.native?.resizable}>
    <TitleBar className="title-bar" active={active} title={title} icon={<Icon name={item.icon} source={artwork} size={17}/>}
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
    {item.native?.resizable && !item.maximized && <Button className="native-resize" aria-label={t('Изменить размер окна')}
      onPointerDown={event => {
        if (event.button !== 0 || !item.native) return;
        resize.current = { x: event.clientX, y: event.clientY, size: geometry ?? item.native, scale };
        event.currentTarget.setPointerCapture(event.pointerId);
      }} onPointerMove={event => {
        const start = resize.current;
        if (start && item.native) setDraft(constrainSize(item.native,
          start.size.width + (event.clientX - start.x) / start.scale, start.size.height + (event.clientY - start.y) / start.scale));
      }} onPointerUp={event => {
        const start = resize.current;
        if (start && item.native) {
          onResize(constrainSize(item.native, start.size.width + (event.clientX - start.x) / start.scale,
            start.size.height + (event.clientY - start.y) / start.scale));
        }
      }} onLostPointerCapture={() => { resize.current = undefined; setDraft(undefined); }}
      onKeyDown={event => {
        if (!item.native || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        onResize(constrainSize(item.native, item.native.width + ({ ArrowLeft: -16, ArrowRight: 16 }[event.key] ?? 0),
          item.native.height + ({ ArrowUp: -16, ArrowDown: 16 }[event.key] ?? 0)));
      }}/>}
    {draft && <div className="resize-outline" aria-hidden="true" style={{ left, top,
      width: Math.min(viewport.width - left, Math.round(draft.width * scale) + chrome.width),
      height: Math.min(viewport.height - top, Math.round(draft.height * scale) + chrome.height) }}/>}
  </RetroFrame>;
}

function Desktop({ user, signOut, initialLayout }: { user: Identity; signOut: () => void; initialLayout: WindowLayout }) {
  const { t } = useUi();
  const account = `${user.host}:${user.username}`;
  const [shortcutPicker, setShortcutPicker] = useState<'program' | 'file'>();
  const [savedSession] = useState(() => readWindowSession(user.workspace));
  const [restored, setRestored] = useState({ native: false, terminal: false, web: false });
  const storedSession = useRef('');
  const positions = useRef(initialLayout.saved);
  const restoredPositions = useRef(initialLayout.live);
  const [apps, setApps] = useState<InstalledApp[]>([]);
  const [mounts, setMounts] = useState<MountedMedia[]>([]);
  const [notice, notify] = useState('');
  const desktopShortcuts = useDesktopShortcuts(account, notify);
  const [viewport, setViewport] = useState(desktopSize);
  const [context, setContext] = useState<MenuState>();
  const closeContext = useCallback(() => setContext(undefined), []);
  const fitted = useRef(new Set<number>());
  const previousNative = useRef(new Map<number, NativeWindow>());
  const requestedClose = useRef(new Map<number, number>());
  const mediaAttempt = useRef(0);
  const playingToken = useRef(Object.values(savedSession).find(item => item.playback)?.playback?.token);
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
    const x = Number.isInteger(saved?.x) && saved.x >= 0 && saved.x <= 65535 ? saved.x : Math.min(126 + offset, Math.max(8, innerWidth - 420));
    const y = Number.isInteger(saved?.y) && saved.y >= 0 && saved.y <= 65535 ? saved.y : 64 + offset;
    return { id, title, icon, app, x, y, positionGroup, positionSlot, z: ++order.current };
  }, []);

  const restoreWindow = useCallback((item: DesktopWindow): DesktopWindow => {
    const saved = savedSession[item.id];
    if (saved?.app !== item.app) return item;
    const restored = { ...item, ...saved };
    return item.app === 'settings' ? { ...restored, shellSize: undefined, maximized: false } : restored;
  }, [savedSession]);
  const [windows, setWindows] = useState<DesktopWindow[]>(() => {
    const initial: DesktopWindow[] = [];
    for (const key of Object.keys(shortcuts) as Shortcut[]) {
      if (key === 'terminal' || (key === 'service' && !user.admin) || savedSession[key]?.app !== key) continue;
      const [title, icon] = shortcuts[key];
      initial.push(restoreWindow(makeWindow(initial, key, title, icon, key)));
    }
    return initial;
  });
  const top = windows.reduce<DesktopWindow | undefined>((front, item) => !item.hidden && (!front || item.z > front.z) ? item : front, undefined);

  useLayoutEffect(() => {
    const pending = Object.entries(savedSession).filter(([, { app }]) =>
      (app === 'native' || app === 'terminal' || app === 'web') && !restored[app]);
    const open = new Map<string, OpenWindow>(pending);
    for (const { id, app, x, y, z, hidden, maximized, restore, shellSize, playback, location } of windows) {
      open.set(id, { app, x, y, z, hidden, maximized, restore, shellSize, playback, location });
    }
    const value = JSON.stringify({ workspace: user.workspace, windows: Object.fromEntries(open) });
    if (value === storedSession.current) return;
    try { sessionStorage.setItem(windowSessionKey, value); storedSession.current = value; }
    catch { /* Window positions are still saved to the profile. */ }
  }, [restored, savedSession, user.workspace, windows]);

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

  useEffect(() => {
    let active = true;
    function refreshMounts() {
      if (document.hidden) return;
      void rpc<MountedMedia[]>('mounts').then(result => {
        if (active) setMounts(current => JSON.stringify(current) === JSON.stringify(result) ? current : result);
      }, () => {});
    }
    refreshMounts();
    const timer = setInterval(refreshMounts, 4000);
    document.addEventListener('visibilitychange', refreshMounts);
    return () => { active = false; clearInterval(timer); document.removeEventListener('visibilitychange', refreshMounts); };
  }, []);

  useEffect(() => {
    const resize = () => setViewport(desktopSize());
    addEventListener('resize', resize);
    return () => removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    let active = true;
    let collectedNative = false;
    let collectedWeb = false;
    let next: ReturnType<typeof setTimeout>;
    async function collectApps() {
      if (collectedWeb) { refreshApps(); return; }
      try {
        const available = await rpc<InstalledApp[]>('apps');
        if (!active || collectedWeb) return;
        collectedWeb = true;
        setApps(available);
        setWindows(current => {
          const open = [...current];
          for (const app of available) {
            const id = `web-${app.id}`;
            if (app.url && savedSession[id]?.app === 'web' && !open.some(win => win.id === id)) {
              open.push(restoreWindow({ ...makeWindow(open, id, app.name, applicationIcon(app), 'web'),
                url: app.url, store: app.store, artwork: app.icon }));
            }
          }
          return open;
        });
        setRestored(current => ({ ...current, web: true }));
      } catch (error) { if (active) notify(errorText(error)); }
    }
    void collectApps();
    const appTimer = setInterval(() => { if (!document.hidden) void collectApps(); }, 12000);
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
    async function poll() {
      try {
        const { windows: nativeWindows, choosers: requests } = await rpc<{ windows: NativeWindow[]; choosers: Chooser[] }>('desktop');
        if (!active) return;
        setChoosers(current => current.length || requests.length ? requests : current);
        const mapping = new Map(nativeWindows.map(item => [item.id, item]));
        const closed = [];
        for (const [id, old] of previousNative.current) {
          if (!mapping.has(id)) {
            const expiry = requestedClose.current.get(id) ?? 0;
            if (expiry < Date.now()) closed.push(old.title);
            requestedClose.current.delete(id);
            delete restoredPositions.current[`native-${id}`];
          }
        }
        previousNative.current = mapping;
        if (closed.length) notify(`Закрыто вне оболочки: ${closed.join(', ')}`);
        const first = !collectedNative;
        collectedNative = true;
        setWindows(current => {
          const retained = current.flatMap(win => {
            if (!win.native) return [win];
            const native = mapping.get(win.native.id);
            return native ? [{ ...win, native, title: native.title,
              hidden: win.hidden || native.minimizeSerial > win.native.minimizeSerial }] : [];
          });
          const seen = new Set(retained.map(win => win.native?.id));
          for (const native of nativeWindows) {
            if (seen.has(native.id)) continue;
            const win: DesktopWindow = { ...makeWindow(retained, `native-${native.id}`, native.title, 'application', 'native', nativePositionGroup(native)), native };
            const open = first ? restoreWindow(win) : win;
            retained.push({ ...open, hidden: Boolean(open.hidden || native.minimized) });
          }
          return retained;
        });
        if (first) setRestored(current => ({ ...current, native: true }));
      } catch { /* An expired session is handled centrally. */ }
      if (active) next = setTimeout(poll, document.hidden ? 1600 : 400);
    }
    void poll();
    return () => { active = false; clearTimeout(next); clearInterval(appTimer); };
  }, [makeWindow, refreshApps, restoreWindow, savedSession]);

  useEffect(() => {
    const ids = new Set(windows.flatMap(win => win.native ? [win.native.id] : []));
    for (const id of fitted.current) if (!ids.has(id)) fitted.current.delete(id);
    for (const { native } of windows) {
      if (!native || fitted.current.has(native.id)) continue;
      fitted.current.add(native.id);
      if (native.modal || !native.resizable || (native.width <= viewport.width - chrome.width && native.height <= viewport.height - chrome.height)) continue;
      const size = constrainSize(native, Math.min(native.width, viewport.width - chrome.width),
        Math.min(native.height, viewport.height - chrome.height));
      void rpc('window', { id: native.id, action: 'resize', ...size }).catch(error => notify(errorText(error)));
    }
  }, [windows, viewport]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(''), 9000);
    return () => clearTimeout(timer);
  }, [notice]);

  async function open(app: Shortcut, folder?: string) {
    if (app === 'service' && !user.admin) return;
    const [title, icon] = shortcuts[app];
    if (app === 'terminal') {
      try {
        const terminal = await rpc<string>('terminal', { action: 'open' });
        setWindows(current => [...current, { ...makeWindow(current, `terminal-${terminal}`, title, icon, app, 'terminal'), terminal }]);
      } catch (error) { notify(errorText(error)); }
      return;
    }
    const location = folder ? { path: folder } : undefined;
    setWindows(current => current.some(item => item.id === app)
      ? current.map(item => item.id === app ? { ...item, location: location ?? item.location, hidden: false, z: ++order.current } : item)
      : [...current, { ...makeWindow(current, app, title, icon, app), location }]);
  }

  function focus(id: string) {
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
      hidden: false, z: item.id === top?.id ? item.z : ++order.current } : item));
  }
  function control(item: DesktopWindow, action: 'minimize' | 'maximize' | 'close') {
    if (action === 'maximize' && !canResizeWindow(item)) return;
    if (action === 'maximize' && item.native) {
      const size = item.maximized && item.restore ? item.restore
        : constrainSize(item.native, viewport.width - chrome.width, viewport.height - chrome.height);
      void rpc('window', { id: item.native.id, action: 'resize', ...size }).then(() => {
        setWindows(current => current.map(window => window.id === item.id ? { ...window, maximized: !item.maximized,
          restore: item.maximized || !item.native ? undefined : { width: item.native.width, height: item.native.height } } : window));
      }, error => notify(errorText(error)));
      return;
    }
    if (action === 'close') {
      if (item.playback) {
        if (item.playback.token === playingToken.current) playingToken.current = undefined;
        void rpc('media', { action: 'release', id: item.playback.token }).catch(() => {});
      }
      if (item.native) {
        const id = item.native.id;
        requestedClose.current.set(id, Date.now() + 12000);
        void rpc('window', { id, action: 'close' }).catch(error => {
          requestedClose.current.delete(id); notify(errorText(error));
        });
        return;
      }
      if (item.terminal) {
        delete restoredPositions.current[item.id];
        void rpc('terminal', { id: item.terminal, action: 'close' }).catch(error => notify(errorText(error)));
      }
      setWindows(current => current.filter(window => window.id !== item.id));
      return;
    }
    setWindows(current => current.map(window => window.id === item.id ? { ...window,
      hidden: action === 'minimize', maximized: action === 'maximize' ? !window.maximized : window.maximized } : window));
  }
  function launch(app: InstalledApp, playback?: DefaultPlayback) {
    if (!app.url) { void rpc('launch', { id: app.id }).catch(error => notify(errorText(error))); return; }
    const id = `web-${app.id}`;
    setWindows(current => current.some(win => win.id === id)
      ? current.map(win => win.id === id ? { ...win, url: app.url, playback: playback ?? win.playback, hidden: false, z: ++order.current } : win)
      : [...current, { ...makeWindow(current, id, app.name, applicationIcon(app), 'web'), url: app.url, store: app.store, artwork: app.icon, playback }]);
  }
  async function openFile(path: string) {
    const attempt = ++mediaAttempt.current;
    const target = await rpc<{ app: InstalledApp; file: MediaFile } | null>('media', { action: 'default', path }).catch(() => null);
    if (target && await supportsMedia(target.file)) {
      if (attempt === mediaAttempt.current) {
        if (playingToken.current) void rpc('media', { action: 'release', id: playingToken.current }).catch(() => {});
        playingToken.current = target.file.token;
        launch(target.app, { ...target.file, path });
      } else void rpc('media', { action: 'release', id: target.file.token }).catch(() => {});
      return;
    }
    if (target) void rpc('media', { action: 'release', id: target.file.token }).catch(() => {});
    await rpc('launch', { path });
  }
  function useSystemPlayer(playback: DefaultPlayback) {
    if (playingToken.current !== playback.token) return;
    playingToken.current = undefined;
    setWindows(current => current.filter(win => win.playback?.token !== playback.token));
    void rpc('media', { action: 'release', id: playback.token }).catch(() => {});
    void rpc('launch', { path: playback.path }).catch(error => notify(errorText(error)));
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
      if (shortcut.kind === 'file') { await openFile(shortcut.target); return; }
      const app = apps.find(app => app.id === shortcut.target) ??
        (await rpc<InstalledApp[]>('apps')).find(app => app.id === shortcut.target);
      if (app) launch(app);
      else notify('Программа ярлыка недоступна');
    } catch (error) { notify(errorText(error)); }
  }
  const customIcons = desktopShortcuts.items.map(shortcut => {
    const id = shortcutId(shortcut);
    const app = shortcut.kind === 'program' ? apps.find(app => app.id === shortcut.target) : undefined;
    const label = app?.name ?? shortcut.label;
    const icon = shortcut.kind === 'file' ? fileIcon(shortcut.target) : applicationIcon(app ?? { id: shortcut.target, terminal: false });
    return { id, label, artwork: app?.icon, icon,
      open: () => void openShortcut(shortcut), context: (x: number, y: number) => setContext({ x, y, title: label, commands: [
        { label: 'Открыть', icon: <Icon name={icon} source={app?.icon} size={16}/>, action: () => void openShortcut(shortcut) }, 'divider',
        { label: 'Удалить ярлык', icon: <Icon name="remove" size={16}/>, action: () => {
          void desktopShortcuts.remove(id).catch(error => notify(errorText(error)));
        } },
      ] }) };
  });

  function artwork(item: DesktopWindow) {
    if (item.native?.icon || item.artwork) return item.native?.icon || item.artwork;
    const identities = item.native?.wmClass.map(name => name.toLowerCase());
    return identities && apps.find(app => identities.includes(app.id.replace(/\.desktop$/, '').toLowerCase()) ||
      (app.wmClass && identities.includes(app.wmClass.split('/').at(-1)!.toLowerCase())))?.icon;
  }
  function windowMenu(item: DesktopWindow, x: number, y: number) {
    setContext({ x, y, title: item.title, commands: [
      { label: 'Восстановить', action: () => item.maximized ? control(item, 'maximize') : focus(item.id), disabled: !item.hidden && !item.maximized },
      { label: 'Свернуть', action: () => control(item, 'minimize'), disabled: item.hidden },
      { label: 'Развернуть', action: () => control(item, 'maximize'), disabled: item.maximized || !canResizeWindow(item) },
      'divider', { label: 'Закрыть', action: () => control(item, 'close') },
    ] });
  }
  return <main className="desktop"
    onContextMenu={event => {
      if (event.target !== event.currentTarget && !(event.target as Element).classList.contains('desktop-icons')) return;
      event.preventDefault();
      setContext({ x: event.clientX, y: event.clientY, title: 'Рабочий стол', commands: [
        { label: 'Создать ярлык', icon: <Icon name="shortcut" size={16}/>, children: [
          { label: 'Программа…', icon: <Icon name="application" size={16}/>, action: () => setShortcutPicker('program') },
          { label: 'Файл…', icon: <Icon name="file" size={16}/>, action: () => setShortcutPicker('file') },
        ] }, 'divider',
        ...(['files', 'apps', 'settings'] as const).map(key => ({ label: shortcuts[key][0],
          icon: <Icon name={shortcuts[key][1]} size={16}/>, action: () => void open(key) })),
        'divider', { label: 'Обновить', icon: <Icon name="refresh" size={16}/>, action: refreshApps },
      ] });
    }}>
    <div className="desktop-brand" aria-hidden="true"><Brand/></div>
    <DesktopIcons account={account} viewport={viewport} onDropShortcuts={addShortcuts}
      items={[...(['system', 'files', 'apps', 'terminal'] as const).map(key => ({ id: key, label: t(shortcuts[key][0]),
        icon: shortcuts[key][1], open: () => void open(key) })), ...mounts.map(mount => ({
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
      {item.app === 'files' && <Files home={user.home} location={item.location} onShortcut={addShortcuts} onOpen={openFile}/>}
      {item.app === 'apps' && <Applications apps={apps} onLaunch={launch} onRefresh={refreshApps} onShortcut={target => addShortcuts([target])}/>}
      {item.app === 'terminal' && item.terminal && <TerminalPane id={item.terminal} account={`${user.host}:${user.username}`}/>}
      {item.app === 'system' && <SystemPane user={user}/>}
      {item.app === 'settings' && <SettingsPane/>}
      {item.app === 'service' && user.admin && <ServiceSettings/>}
      {item.app === 'store' && <StorePane launch={launch} changed={refreshApps}/>}
      {item.app === 'power' && <PowerPane onLogout={signOut}/>}
      {item.app === 'run' && <RunPane onLaunch={() => control(item, 'close')}/>}
      {item.url && item.store && <StoreFrame key={item.url} appId={item.id.slice(4)} url={item.url} title={t(item.title)} home={user.home} visible={!item.hidden}
        playback={item.playback} onUnsupported={useSystemPlayer}/>}
      {item.url && !item.store && <iframe className="web-app fill" src={item.url} title={item.title}
        sandbox="allow-scripts allow-forms allow-same-origin allow-downloads" referrerPolicy="no-referrer"/>}
      {item.native && <NativePane window={item.native} active={item.id === top?.id} visible={!item.hidden} onGeometry={size => {
        setWindows(current => {
          const old = current.find(win => win.id === item.id)?.frameSize;
          if (old?.width === size.width && old.height === size.height) return current;
          return current.map(win => win.id === item.id ? { ...win, frameSize: size } : win);
        });
      }}/>}
    </Frame>)}
    {notice && <RetroFrame className="toast" role="alert">{t(notice)}<Button square title={t('Закрыть уведомление')} onClick={() => notify('')}>×</Button></RetroFrame>}
    <DesktopTaskbar active={top?.id} tasks={windows.map(item => ({ id: item.id, title: item.native ? item.title : t(item.title), icon: item.icon,
      source: artwork(item), image: <Icon name={item.icon} source={artwork(item)} size={16}/> }))}
      shortcuts={(['apps', 'store', 'files', 'terminal', 'system', 'settings', 'service', 'run', 'power'] as const)
        .filter(key => key !== 'service' || user.admin).map(key => ({
        label: t(shortcuts[key][0]), image: <Icon name={shortcuts[key][1]} size={24}/>, action: () => void open(key),
      }))}
      restore={id => focus(id)} minimize={id => {
        const item = windows.find(window => window.id === id); if (item) control(item, 'minimize');
      }} context={(id, x, y) => {
        const item = windows.find(window => window.id === id); if (item) windowMenu(item, x, y);
      }} onError={notify}/>
    <ContextMenu menu={context} close={closeContext}/>
    {shortcutPicker === 'program' && <DesktopDialog close={() => setShortcutPicker(undefined)} request={{
      title: 'Ярлык программы', hideActions: true, children: <RetroFrame className="program-shortcut-picker">
        <Applications apps={apps} onRefresh={refreshApps} chooseLabel="Создать ярлык" onLaunch={app => {
          addShortcuts([{ kind: 'program', target: app.id, label: app.name }]);
          setShortcutPicker(undefined);
        }}/>
      </RetroFrame>,
    }}/>}
    {shortcutPicker === 'file' && <FilePicker home={user.home} picker={{ id: 'file-shortcut', title: 'Ярлык файла',
      accept: 'Создать ярлык', multiple: true, cancel: () => setShortcutPicker(undefined), choose: async paths => {
        addShortcuts(paths.map(path => ({ kind: 'file', target: path, label: path.split('/').at(-1) || path })));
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
  </main>;
}

function App() {
  const [user, setUser] = useState<Identity | null>();
  const [layout, setLayout] = useState<{ user: Identity; windows: WindowLayout }>();
  const [notice, setNotice] = useState('');
  useEffect(() => {
    void request<Identity>('/api/me').then(setUser, error => {
      if (!(error instanceof ApiError && error.status === 401)) setNotice(errorText(error));
      setUser(null);
    });
    const expired = () => setUser(null);
    addEventListener('cld-session-expired', expired);
    return () => removeEventListener('cld-session-expired', expired);
  }, []);
  useEffect(() => {
    if (!user) return;
    let active = true;
    void rpc<WindowLayout>('window-positions', { action: 'list' }).then(windows => {
      if (active) setLayout({ user, windows });
    }, error => {
      if (!active) return;
      setNotice(errorText(error));
      setLayout({ user, windows: { saved: {}, live: {} } });
    });
    return () => { active = false; };
  }, [user]);
  const account = user ? `${user.host}:${user.username}` : undefined;
  return <UiProvider key={account ?? 'login'} account={account}>
    {user && layout?.user === user ? <Desktop user={user} initialLayout={layout.windows} signOut={() => {
      void request('/api/logout', {}).then(() => setUser(null), error => setNotice(errorText(error)));
    }}/> : user === null ? <Login onLogin={setUser}/> : <main className="desktop login-desktop"><Brand/></main>}
    {notice && <RetroFrame className="toast" role="alert">{notice}<Button square onClick={() => setNotice('')}>×</Button></RetroFrame>}
  </UiProvider>;
}

createRoot(document.getElementById('root')!).render(<App/>);
