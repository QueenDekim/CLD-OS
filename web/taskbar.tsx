import { ModalEvents, useModal } from '@react95/core';
import { List } from '@react95/core/List';
import { TaskBar } from '@react95/core/TaskBar';
import { Avatar } from '@react95/core/Avatar';
import { Cursor } from '@react95/core/Cursor';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactElement } from 'react';
import { Button, Frame } from './design';
import { NativeTray } from './native-overlays';
import { SessionSound } from './session-sound';
import { useUi } from './preferences';
import { escapeKeyboard } from './pointer-lock';
import { watchKeyboardLayout } from './keyboard-layout';
import type { KeyboardLayout } from './keyboard-layout';
import type { Identity } from './api';

type Task = { id: string; title: string; icon: string; source?: string; image: ReactElement };
type Start = { label: string; image: ReactElement; action: () => void };

export function DesktopTaskbar({ user, tasks, active, shortcuts, restore, minimize, context, editProfile, onError, compact }: {
  user: Identity; tasks: Task[]; active?: string; shortcuts: Start[]; restore: (id: string) => void; minimize: (id: string) => void;
    context: (id: string, x: number, y: number) => void; editProfile: () => void;
  onError: (message: string) => void; compact: boolean;
}) {
  const { t } = useUi();
  const bar = useRef<HTMLDivElement>(null);
  const tray = useRef<HTMLDivElement>(null);
  const registered = useRef(new Map<string, Task>());
  const handlers = useRef({ restore, minimize });
  handlers.current = { restore, minimize };
  const current = useRef({ tasks, active });
  current.current = { tasks, active };
  const [layout, setLayout] = useState<KeyboardLayout | null>(null);
  const [trayOpen, setTrayOpen] = useState(false);
  const { add, remove, focus, subscribe } = useModal();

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

  useEffect(() => {
    const stop = watchKeyboardLayout(setLayout);
    const frameLayout = (event: Event) => setLayout((event as CustomEvent<KeyboardLayout | null>).detail);
    window.addEventListener('cld:keyboard-layout', frameLayout);
    return () => { window.removeEventListener('cld:keyboard-layout', frameLayout); stop(); };
  }, []);

  useEffect(() => {
    const offRestore = subscribe(ModalEvents.RestoreModal, ({ id }) => { if (id) handlers.current.restore(id); });
    const offMinimize = subscribe(ModalEvents.MinimizeModal, ({ id }) => { if (id) handlers.current.minimize(id); });
    const records = registered.current;
    return () => {
      offRestore(); offMinimize();
      for (const id of records.keys()) remove(id);
      records.clear();
    };
  }, [remove, subscribe]);

  useEffect(() => {
    const next = new Set(tasks.map(task => task.id));
    for (const id of registered.current.keys()) {
      if (!next.has(id)) { remove(id); registered.current.delete(id); }
    }
    for (const task of tasks) {
      const previous = registered.current.get(task.id);
      if (!previous || previous.title !== task.title || previous.icon !== task.icon || previous.source !== task.source) {
        registered.current.set(task.id, task);
        add({ id: task.id, title: task.title, icon: task.image, hasButton: true });
      }
    }
  }, [add, remove, tasks]);

  useEffect(() => { focus(active ?? ''); }, [active, focus]);

  useEffect(() => {
    const keyboard = escapeKeyboard();
    const sync = () => {
      if (document.fullscreenElement) {
        void keyboard?.lock(['Escape', 'MetaLeft', 'MetaRight', 'AltLeft', 'AltRight', 'Tab']).catch(() => {});
      } else keyboard?.unlock();
    };
    const shortcut = (event: KeyboardEvent) => {
      if (!document.fullscreenElement) return;
      const start = event.key === 'Meta' || event.code === 'MetaLeft' || event.code === 'MetaRight';
      if (!start && !(event.altKey && event.code === 'Tab')) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== 'keydown' || event.repeat) return;
      if (start) {
        bar.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.click();
        return;
      }
      const { tasks, active } = current.current;
      if (tasks.length) {
        const index = tasks.findIndex(task => task.id === active);
        const next = index < 0 ? 0 : (index + (event.shiftKey ? -1 : 1) + tasks.length) % tasks.length;
        handlers.current.restore(tasks[next].id);
      }
    };
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('keydown', shortcut, true);
    document.addEventListener('keyup', shortcut, true);
    sync();
    return () => {
      keyboard?.unlock();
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
    if (!shell || !icons || !clock) return;
    const layout = () => {
      const width = icons.getBoundingClientRect().width;
      shell.style.setProperty('--tray-space', `${width}px`);
      icons.style.right = `${clock.getBoundingClientRect().width + 2}px`;
    };
    const observer = new ResizeObserver(layout);
    observer.observe(clock);
    observer.observe(icons);
    layout();
    return () => observer.disconnect();
  }, []);

  return <Frame className="desktop-taskbar" onContextMenu={(event: React.MouseEvent) => {
    const shell = bar.current;
    const target = (event.target as HTMLElement).closest('button');
    if (!shell || !target) return;
    const strip = shell.children.item(shell.children.length - 2);
    const position = strip ? Array.from(strip.children).indexOf(target) : -1;
    const id = [...registered.current.keys()][position];
    if (id) { event.preventDefault(); context(id, event.clientX, event.clientY); }
  }}>
    <TaskBar ref={bar} className="shell-taskbar" list={<Frame className="desktop-start-menu" bgColor="$material" boxShadow="$out">
      <Frame className="start-os" bgColor="$headerBackground" color="$headerText">{user.os || 'Linux'}</Frame>
      <Frame className="start-menu-content">
        <Button className="start-profile" aria-label={t('Профиль пользователя')} onClick={editProfile}>
          <Avatar src={user.avatar || undefined} alt={user.username} width="34px" height="34px">
            {user.avatar ? undefined : (user.displayName || user.username).slice(0, 2).toUpperCase()}
          </Avatar>
          <span className="start-profile-name">{user.displayName || user.username}</span>
        </Button>
        <List className="desktop-start-list" aria-label={t('Пуск')}>
      {shortcuts.map(({ label, image, action }) => <List.Item key={label} className={Cursor.Pointer} icon={image} onClick={action}>
        {label}</List.Item>)}
        </List>
      </Frame>
    </Frame>}/>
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
