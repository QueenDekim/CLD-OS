import { List } from '@react95/core/List';
import { TaskBar } from '@react95/core/TaskBar';
import { Avatar } from '@react95/core/Avatar';
import { Lock } from '@react95/icons/Lock';
import { Tooltip } from '@react95/core/Tooltip';
import { Cursor } from '@react95/core/Cursor';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DragEvent, MouseEvent, ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { Button, Frame } from './design';
import { NativeTray } from './native-overlays';
import { SessionSound } from './session-sound';
import { useUi } from './preferences';
import { escapeKeyboard } from './pointer-lock';
import { watchKeyboardLayout } from './keyboard-layout';
import type { KeyboardLayout } from './keyboard-layout';
import { programGroups } from './program-groups';
import { Icon, applicationIcon } from './icons';
import type { Identity, InstalledApp } from './api';
import { beginShortcutDrag, draggedShortcuts, shortcutMime } from './desktop-shortcuts';
import type { ShortcutTarget } from './desktop-shortcuts';
import { TaskPreview } from './taskbar-preview';
import type { PreviewImage } from './taskbar-preview';
import { taskbarHeight } from './viewport';

export type TaskWindow = { id: string; title: string; image: ReactElement };
export type TaskGroup = { id: string; title: string; image: ReactElement; windows: TaskWindow[]; pinned?: boolean;
  shortcut?: ShortcutTarget; launch?: () => void };
type Start = { key: string; label: string; image: ReactElement; action: () => void };
type Popup = { id: string; anchor: HTMLElement; hold: boolean };

export function DesktopTaskbar({ apps, launch, user, groups, windowOrder, active, shortcuts, restore, minimize, context, panelContext, editProfile, lockSession, onError, compact, onPin }: {
  apps: InstalledApp[]; launch: (app: InstalledApp) => void; user: Identity; groups: TaskGroup[]; windowOrder: string[]; active?: string; shortcuts: Start[];
  restore: (id: string) => void; minimize: (id: string) => void;
  context: (group: TaskGroup, x: number, y: number, windowId?: string) => void; editProfile: () => void;
  lockSession: () => void;
  panelContext: (x: number, y: number) => void;
  onError: (message: string) => void; compact: boolean; onPin: (entries: ShortcutTarget[]) => void;
}) {
  const { t, preferences } = useUi();
  const bar = useRef<HTMLDivElement>(null);
  const tray = useRef<HTMLDivElement>(null);
  const current = useRef({ windowOrder, active, restore });
  current.current = { windowOrder, active, restore };
  const [layout, setLayout] = useState<KeyboardLayout | null>(null);
  const [trayOpen, setTrayOpen] = useState(false);
  const [slot, setSlot] = useState<HTMLElement>();
  const [width, setWidth] = useState(0);
  const [popup, setPopup] = useState<Popup>();
  const popupBox = useRef<HTMLDivElement>(null);
  const popupTimer = useRef<number>();
  const previewCache = useRef(new Map<string, PreviewImage>()).current;
  const panelHeight = taskbarHeight(preferences.taskbarHeight, compact);
  const iconWidth = Math.max(25, panelHeight - 5);
  const itemWidth = preferences.taskbarIconsOnly ? iconWidth : compact ? 76 : 108;
  const widths = groups.map(group => group.pinned || !group.windows.length ? iconWidth : itemWidth);
  let remaining = width - widths.reduce((total, size) => total + size + 2, 0) < 0 ? width - iconWidth - 2 : width;
  const firstHidden = widths.findIndex(size => (remaining -= size + 2) < 0);
  const visible = firstHidden < 0 ? groups : groups.slice(0, firstHidden);
  const overflow = firstHidden < 0 ? [] : groups.slice(firstHidden);
  const openedGroup = groups.find(group => group.id === popup?.id && group.windows.length > 1);
  const overflowOpen = popup?.id === 'overflow' && overflow.length > 0;
  const showPopup = openedGroup || overflowOpen ? popup : undefined;

  function cancelPopupTimer() {
    clearTimeout(popupTimer.current);
  }

  function hoverPopup(group: TaskGroup, anchor: HTMLElement) {
    cancelPopupTimer();
    if (group.windows.length < 2) {
      setPopup(current => current?.hold ? current : undefined);
      return;
    }
    popupTimer.current = window.setTimeout(() => setPopup(current => current?.hold ? current
      : { id: group.id, anchor, hold: false }), 240);
  }

  function leavePopup() {
    cancelPopupTimer();
    popupTimer.current = window.setTimeout(() => setPopup(current => current?.hold ? current : undefined), 220);
  }

  function activate(group: TaskGroup, anchor: HTMLElement) {
    cancelPopupTimer();
    if (group.windows.length > 1) {
      setPopup(current => current?.id === group.id && current.hold ? undefined : { id: group.id, anchor, hold: true });
      return;
    }
    setPopup(undefined);
    const task = group.windows[0];
    if (task) (task.id === active ? minimize : restore)(task.id);
    else group.launch?.();
  }

  function showContext(group: TaskGroup, x: number, y: number, windowId?: string) {
    cancelPopupTimer();
    setPopup(undefined);
    context(group, x, y, windowId);
  }

  useEffect(() => () => clearTimeout(popupTimer.current), []);
  useEffect(() => {
    const alive = new Set(windowOrder);
    for (const id of previewCache.keys()) if (!alive.has(id)) previewCache.delete(id);
  }, [windowOrder, previewCache]);

  useLayoutEffect(() => {
    if (!showPopup || !popupBox.current) return;
    const box = popupBox.current;
    const place = () => {
      if (!showPopup.anchor.isConnected) { setPopup(undefined); return; }
      const anchor = showPopup.anchor.getBoundingClientRect();
      box.style.left = `${Math.max(2, Math.min(anchor.left, innerWidth - box.offsetWidth - 2))}px`;
    };
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !box.contains(event.target) && !showPopup.anchor.contains(event.target)) setPopup(undefined);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setPopup(undefined); showPopup.anchor.focus({ preventScroll: true }); }
    };
    place();
    if (showPopup.hold) box.querySelector<HTMLElement>('button, [role="menuitem"]')?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', key);
    };
  }, [showPopup, openedGroup?.windows.length, overflow.length]);

  useEffect(() => {
    if (!compact || !trayOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || tray.current?.contains(event.target) ||
          event.target.closest('.native-popup,.context-menu')) return;
      setTrayOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setTrayOpen(false); };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('keydown', escape);
    };
  }, [compact, trayOpen]);

  useEffect(() => watchKeyboardLayout(setLayout), []);

  useEffect(() => {
    const keyboard = escapeKeyboard();
    let startPending = false;
    const cancelStart = () => { startPending = false; };
    const sync = () => {
      cancelStart();
      if (document.fullscreenElement) {
        void keyboard?.lock(['Escape', 'MetaLeft', 'MetaRight', 'AltLeft', 'AltRight', 'Tab']).catch(() => {});
      } else keyboard?.unlock();
    };
    const shortcut = (event: KeyboardEvent) => {
      if (!document.fullscreenElement) return;
      const start = event.key === 'Meta' || event.code === 'MetaLeft' || event.code === 'MetaRight';
      // A modifier chord must not toggle Start when Meta is released.
      if (start) {
        event.preventDefault();
        event.stopPropagation();
        if (event.type === 'keydown') {
          if (!event.repeat) startPending = !event.altKey && !event.ctrlKey && !event.shiftKey;
        } else {
          if (startPending) bar.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.click();
          cancelStart();
        }
        return;
      }
      cancelStart();
      if (!(event.altKey && event.code === 'Tab')) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== 'keydown' || event.repeat) return;
      const { windowOrder, active, restore } = current.current;
      if (windowOrder.length) {
        const index = windowOrder.indexOf(active ?? '');
        const next = index < 0 ? 0 : (index + (event.shiftKey ? -1 : 1) + windowOrder.length) % windowOrder.length;
        restore(windowOrder[next]);
      }
    };
    window.addEventListener('blur', cancelStart);
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('keydown', shortcut, true);
    document.addEventListener('keyup', shortcut, true);
    sync();
    return () => {
      keyboard?.unlock();
      window.removeEventListener('blur', cancelStart);
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('keydown', shortcut, true);
      document.removeEventListener('keyup', shortcut, true);
    };
  }, []);

  useEffect(() => {
    const openStart = () => bar.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"][aria-expanded="true"]');
    const dismissOutside = (event: Event) => {
      const start = openStart();
      if (!start || !(event.target instanceof Node)) return;
      const menu = bar.current?.querySelector('.desktop-start-menu');
      if (!start.contains(event.target) && !menu?.contains(event.target)) start.click();
    };
    const dismissOnBlur = () => openStart()?.click();
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('click', dismissOutside, true);
    window.addEventListener('blur', dismissOnBlur);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('click', dismissOutside, true);
      window.removeEventListener('blur', dismissOnBlur);
    };
  }, []);

  useLayoutEffect(() => {
    const shell = bar.current, icons = tray.current;
    const clock = shell?.lastElementChild;
    const strip = clock?.previousElementSibling;
    if (!shell || !icons || !clock || !(strip instanceof HTMLElement)) return;
    // React95 owns Start and the clock. Use its empty window strip for grouped application buttons.
    setSlot(strip);
    const layout = () => {
      const width = icons.getBoundingClientRect().width;
      shell.style.setProperty('--tray-space', `${width}px`);
      icons.style.right = `${clock.getBoundingClientRect().width + 2}px`;
      setWidth(strip.clientWidth);
    };
    const observer = new ResizeObserver(layout);
    observer.observe(clock);
    observer.observe(icons);
    observer.observe(strip);
    layout();
    return () => observer.disconnect();
  }, []);

  return <Frame className="desktop-taskbar" onContextMenu={(event: MouseEvent) => {
    if (event.isPropagationStopped()) return;
    event.preventDefault();
    cancelPopupTimer();
    setPopup(undefined);
    panelContext(event.clientX, event.clientY);
  }} onDragOver={(event: DragEvent) => {
    if (!event.dataTransfer.types.includes(shortcutMime)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'link';
  }} onDrop={(event: DragEvent) => {
    if (!event.dataTransfer.types.includes(shortcutMime)) return;
    event.preventDefault();
    const pins = draggedShortcuts(event.dataTransfer).filter(shortcut => shortcut.kind === 'program');
    if (pins.length) onPin(pins);
  }}>
    <TaskBar ref={bar} className="shell-taskbar" list={<Frame className="desktop-start-menu" bgColor="$material" boxShadow="$out">
      <Frame className="start-os" bgColor="$headerBackground" color="$headerText">{user.os || 'Linux'}</Frame>
      <Frame className="start-menu-content">
        <Frame className="start-profile-row"><Button className="start-profile" aria-label={t('Профиль пользователя')} onClick={editProfile}>
          <Avatar src={user.avatar || undefined} alt={user.username} width="34px" height="34px">
            {user.avatar ? undefined : (user.displayName || user.username).slice(0, 2).toUpperCase()}
          </Avatar>
          <span className="start-profile-name">{user.displayName || user.username}</span>
        </Button>
        <Tooltip text={t('Заблокировать сеанс')} tabIndex={-1}>
          <Button className="start-lock" square aria-label={t('Заблокировать сеанс')} onClick={() => {
            bar.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"][aria-expanded="true"]')?.click();
            lockSession();
          }}><Lock variant="16x16_4" aria-hidden="true"/></Button>
        </Tooltip></Frame>
        <StartItems shortcuts={shortcuts} apps={apps} launch={launch}/>
      </Frame>
    </Frame>}/>
    {slot && createPortal(<Frame className="taskbar-buttons" aria-label={t('Панель задач')}>
      {visible.map(group => {
        const label = group.windows.length === 1 ? group.windows[0].title : group.title;
        const iconsOnly = group.pinned || preferences.taskbarIconsOnly;
        return <Button key={group.id} className={`taskbar-app${iconsOnly ? ' taskbar-icon-only' : ''}`}
          style={{ width: iconsOnly ? iconWidth : undefined, minWidth: iconsOnly ? iconWidth : itemWidth }}
          aria-label={label} title={label} data-task-group={group.id} data-window-count={group.windows.length}
          aria-expanded={group.windows.length > 1 ? popup?.id === group.id : undefined}
          active={group.windows.some(task => task.id === active)} onClick={event => activate(group, event.currentTarget)}
          onPointerEnter={event => { if (event.pointerType === 'mouse') hoverPopup(group, event.currentTarget); }}
          onPointerLeave={leavePopup} draggable={Boolean(group.shortcut)} onDragStart={event => {
            if (group.shortcut) beginShortcutDrag(event.dataTransfer, [group.shortcut]);
            cancelPopupTimer();
            setPopup(undefined);
          }} onContextMenu={event => {
            event.preventDefault(); event.stopPropagation(); showContext(group, event.clientX, event.clientY);
          }} onKeyDown={event => {
            if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
              event.preventDefault();
              const bounds = event.currentTarget.getBoundingClientRect();
              showContext(group, bounds.left, bounds.top);
            }
          }}>
          {group.image}
          {!iconsOnly && <span className="taskbar-label">{label}</span>}
          {group.windows.length > 1 && <span className="taskbar-count" aria-hidden="true">{group.windows.length}</span>}
        </Button>;
      })}
      {!!overflow.length && <Button className="taskbar-overflow" square style={{ width: iconWidth, minWidth: iconWidth }}
        aria-label={t('Остальные приложения')} title={t('Остальные приложения')} aria-expanded={Boolean(overflowOpen)}
        onClick={event => {
          cancelPopupTimer();
          const anchor = event.currentTarget;
          setPopup(current => current?.id === 'overflow' ? undefined : { id: 'overflow', anchor, hold: true });
        }}><span className="taskbar-overflow-icon" aria-hidden="true"/></Button>}
    </Frame>, slot)}
    {showPopup && createPortal(<Frame ref={popupBox} className="taskbar-popup" boxShadow="$out"
      aria-label={openedGroup?.title ?? t('Остальные приложения')} onPointerEnter={cancelPopupTimer} onPointerLeave={leavePopup}>
      {openedGroup ? <Frame className="taskbar-previews">
        {openedGroup.windows.map(task => <Button key={task.id} className="taskbar-preview" aria-label={task.title}
          title={task.title} active={task.id === active} onClick={() => { setPopup(undefined); restore(task.id); }}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation(); showContext(openedGroup, event.clientX, event.clientY, task.id); }}>
          <span className="taskbar-preview-title">{task.image}<span>{task.title}</span></span>
          <TaskPreview id={task.id} icon={task.image} cache={previewCache}/>
        </Button>)}
      </Frame> : <List aria-label={t('Остальные приложения')}>
        {overflow.map(group => <List.Item key={group.id} icon={group.image} className={Cursor.Pointer}
          onClick={() => activate(group, showPopup.anchor)}
          onContextMenu={(event: MouseEvent) => { event.preventDefault(); event.stopPropagation(); showContext(group, event.clientX, event.clientY); }}>
          {group.title}{group.windows.length > 1 && ` (${group.windows.length})`}
        </List.Item>)}
      </List>}
    </Frame>, document.body)}
    <Frame ref={tray} className="taskbar-tray" aria-label={t('Область уведомлений')}>
      {compact && <Button square className="tray-toggle" aria-expanded={trayOpen} aria-controls="cld-tray-controls"
        aria-label={t('Область уведомлений')} active={trayOpen} onClick={() => setTrayOpen(open => !open)}>▴</Button>}
      <Frame id="cld-tray-controls" className="tray-controls" hidden={compact && !trayOpen}>
        <NativeTray/><SessionSound onError={onError}/>
      </Frame>
      <span className="keyboard-layout"
        title={t(layout ? 'Раскладка клавиатуры' : 'Раскладка появится после нажатия буквы')}>{layout ?? '—'}</span>
    </Frame>
  </Frame>;
}

function StartItems({ shortcuts, apps, launch }: { shortcuts: Start[]; apps: InstalledApp[]; launch: (app: InstalledApp) => void }) {
  const { t, preferences } = useUi();
  const [branch, setBranch] = useState<string>();
  const [anchor, setAnchor] = useState(0);
  const [category, setCategory] = useState(0);
  const groups = branch ? programGroups(apps) : [];
  const group = groups.find(item => item.id === branch);
  const narrow = innerWidth < 740;
  function show(event: MouseEvent, id?: string) {
    event.stopPropagation();
    setBranch(id);
  }
  function position(top: number) {
    return (node: HTMLUListElement | null) => {
      if (!node || narrow || !top) return;
      node.style.bottom = 'auto';
      node.style.top = Math.max(0, Math.min(top - 2, innerHeight - node.offsetHeight - 36)) + 'px';
    };
  }
  return <>
    <List className="desktop-start-list" aria-label={t('Пуск')}>
      {shortcuts.map(({ key, label, image, action }) => {
        const submenu = key === 'apps' && preferences.programsMenu;
        return <List.Item key={key} className={Cursor.Pointer} icon={image}
          onMouseEnter={(event: MouseEvent) => {
            setAnchor(event.currentTarget.getBoundingClientRect().top);
            setBranch(submenu ? 'groups' : undefined);
          }}
          onClick={(event: MouseEvent) => submenu ? show(event, 'groups') : action()}>{label}{submenu && <span className="start-arrow">▸</span>}</List.Item>;
      })}
    </List>
    {branch && <List ref={position(anchor)} className="start-cascade" aria-label={t('Программы')}>
      {narrow && <List.Item onClick={(event: MouseEvent) => show(event)}>{t('Назад')}</List.Item>}
      {groups.map(item => <List.Item key={item.id} icon={<Icon name="folder" size={16}/>}
        onMouseEnter={(event: MouseEvent) => {
          setCategory(event.currentTarget.getBoundingClientRect().top);
          setBranch(item.id);
        }} onClick={(event: MouseEvent) => show(event, item.id)}>
        {t(item.label)}<span className="start-arrow">▸</span></List.Item>)}
      <List.Divider/>
      <List.Item icon={<Icon name="apps" size={16}/>} onClick={shortcuts.find(item => item.key === 'apps')?.action}>{t('Открыть в новом окне')}</List.Item>
    </List>}
    {group && <List key={group.id} ref={position(category)} className="start-cascade start-programs" aria-label={t(group.label)}>
      {narrow && <List.Item onClick={(event: MouseEvent) => show(event, 'groups')}>{t('Назад')}</List.Item>}
      {group.entries.map(app => <List.Item key={app.id} title={app.name}
        icon={<Icon name={applicationIcon(app)} source={app.icon} size={16}/>} onClick={() => launch(app)}>
        <span className="start-program-name">{app.name}</span></List.Item>)}
    </List>}
  </>;
}
