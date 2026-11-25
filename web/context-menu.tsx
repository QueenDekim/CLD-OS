import { List } from '@react95/core/List';
import { Cursor } from '@react95/core/Cursor';
import { createPortal } from 'react-dom';
import { useLayoutEffect, useRef } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { useUi } from './preferences';

export type MenuItem = { label: string; action?: () => void; icon?: ReactNode; disabled?: boolean; children?: MenuState['commands'] };
export type MenuState = { x: number; y: number; title: string; commands: Array<MenuItem | 'divider'> };

export function ContextMenu({ menu, close }: { menu?: MenuState; close: () => void }) {
  const { t } = useUi();
  const box = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (!menu || !box.current) return;
    const element = box.current;
    const rect = element.getBoundingClientRect();
    element.style.left = Math.max(0, Math.min(menu.x, innerWidth - rect.width - 2)) + 'px';
    element.style.top = Math.max(0, Math.min(menu.y, innerHeight - rect.height - 2)) + 'px';
    element.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus({ preventScroll: true });
    const click = (event: PointerEvent) => { if (!element.contains(event.target as Node)) close(); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close(); } };
    document.addEventListener('pointerdown', click);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', click);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
    };
  }, [menu, close]);

  function render(commands: MenuState['commands']) {
    return commands.map((command, index) => command === 'divider' ? <List.Divider key={index}/> :
      <List.Item key={index} icon={command.icon} className={command.disabled ? Cursor.NotAllowed : Cursor.Pointer}
        aria-disabled={command.disabled || undefined} onClick={(event: MouseEvent) => {
        event.stopPropagation();
        if (!command.disabled && command.action && !command.children?.length) { close(); command.action(); }
      }}>{t(command.label)}{!!command.children?.length && <List>{render(command.children)}</List>}</List.Item>);
  }
  return menu && createPortal(<List ref={box} className="context-menu" aria-label={t(menu.title)}
    onContextMenu={event => event.preventDefault()}>
    {render(menu.commands)}
  </List>, document.body);
}
