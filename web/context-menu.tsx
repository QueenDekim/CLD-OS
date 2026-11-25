import { List } from '@react95/core/List';
import { Cursor } from '@react95/core/Cursor';
import { createPortal } from 'react-dom';
import { useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent, ReactNode } from 'react';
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
    const x = Number.isFinite(menu.x) ? menu.x : innerWidth / 2;
    const y = Number.isFinite(menu.y) ? menu.y : innerHeight / 2;
    element.style.left = Math.max(0, Math.min(x, innerWidth - rect.width - 2)) + 'px';
    element.style.top = Math.max(0, Math.min(y, innerHeight - rect.height - 2)) + 'px';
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

  function placeSubmenu(item: HTMLElement) {
    requestAnimationFrame(() => {
      const submenu = item.querySelector<HTMLElement>(':scope > ul');
      if (!submenu?.offsetWidth) return;
      const bounds = item.getBoundingClientRect();
      const width = submenu.offsetWidth;
      const right = bounds.right - 3;
      const left = bounds.left - width + 3;
      const x = right + width < innerWidth ? right : left >= 2 ? left : Math.max(2, innerWidth - width - 2);
      const y = Math.max(2, Math.min(bounds.top - 2, innerHeight - submenu.offsetHeight - 2));
      submenu.style.left = `${x - bounds.left}px`;
      submenu.style.top = `${y - bounds.top}px`;
    });
  }

  function render(commands: MenuState['commands']) {
    return commands.map((command, index) => command === 'divider' ? <List.Divider key={index}/> :
      <List.Item key={index} icon={command.icon} className={command.disabled ? Cursor.NotAllowed : Cursor.Pointer}
        aria-disabled={command.disabled || undefined}
        onMouseEnter={(event: MouseEvent<HTMLElement>) => { if (command.children?.length) placeSubmenu(event.currentTarget); }}
        onKeyDown={(event: ReactKeyboardEvent<HTMLElement>) => { if (command.children?.length) placeSubmenu(event.currentTarget); }}
        onClick={(event: MouseEvent) => {
        event.stopPropagation();
          if (command.disabled) return;
          if (command.children?.length) {
            event.currentTarget.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          } else if (command.action) { close(); command.action(); }
      }}>{t(command.label)}{!!command.children?.length && <List>{render(command.children)}</List>}</List.Item>);
  }
  return menu && createPortal(<List ref={box} className="context-menu" aria-label={t(menu.title)}
    onContextMenu={event => event.preventDefault()}>
    {render(menu.commands)}
  </List>, document.body);
}
