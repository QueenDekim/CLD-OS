import { List } from '@react95/core/List';
import { Cursor } from '@react95/core/Cursor';
import { createPortal } from 'react-dom';
import { useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent, ReactNode } from 'react';
import { useUi } from './preferences';
import { Icon } from './icons';
import { isCompactViewport, visibleHeight } from './viewport';

export type MenuItem = { label: string; action?: () => void; icon?: ReactNode; disabled?: boolean; children?: MenuState['commands'] };
export type MenuState = { x: number; y: number; title: string; commands: Array<MenuItem | 'divider'> };
const rootBranch: MenuItem[] = [];

export function ContextMenu({ menu, close }: { menu?: MenuState; close: () => void }) {
  const { t } = useUi();
  const box = useRef<HTMLUListElement>(null);
  const [navigation, setNavigation] = useState<{ menu: MenuState; branch: MenuItem[] }>();
  const compact = isCompactViewport();
  const branch = compact && navigation?.menu === menu ? navigation?.branch ?? rootBranch : rootBranch;
  const commands = branch.at(-1)?.children ?? menu?.commands ?? [];
  useLayoutEffect(() => {
    if (!menu || !box.current) return;
    const element = box.current;
    const rect = element.getBoundingClientRect();
    const x = Number.isFinite(menu.x) ? menu.x : innerWidth / 2;
    const height = visibleHeight();
    const y = Number.isFinite(menu.y) ? menu.y : height / 2;
    element.style.left = Math.max(0, Math.min(x, innerWidth - rect.width - 2)) + 'px';
    element.style.top = Math.max(0, Math.min(y, height - rect.height - 2)) + 'px';
    element.scrollTop = 0;
    element.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus({ preventScroll: true });
    const click = (event: PointerEvent) => { if (!element.contains(event.target as Node)) close(); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close(); } };
    document.addEventListener('pointerdown', click);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    window.visualViewport?.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', click);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
      window.visualViewport?.removeEventListener('resize', close);
    };
  }, [menu, close, branch]);

  function placeSubmenu(item: HTMLElement) {
    requestAnimationFrame(() => {
      const submenu = item.querySelector<HTMLElement>(':scope > ul');
      if (!submenu?.offsetWidth) return;
      const bounds = item.getBoundingClientRect();
      const width = submenu.offsetWidth;
      const right = bounds.right - 3;
      const left = bounds.left - width + 3;
      const x = right + width < innerWidth ? right : left >= 2 ? left : Math.max(2, innerWidth - width - 2);
      const y = Math.max(2, Math.min(bounds.top - 2, visibleHeight() - submenu.offsetHeight - 2));
      submenu.style.left = `${x - bounds.left}px`;
      submenu.style.top = `${y - bounds.top}px`;
    });
  }

  function render(commands: MenuState['commands']) {
    return commands.map((command, index) => command === 'divider' ? <List.Divider key={index}/> :
      <List.Item key={index} icon={command.icon ?? <svg aria-hidden="true" width="16" height="16"/>} className={command.disabled ? Cursor.NotAllowed : Cursor.Pointer}
        aria-disabled={command.disabled || undefined}
        onMouseEnter={(event: MouseEvent<HTMLElement>) => { if (!compact && command.children?.length) placeSubmenu(event.currentTarget); }}
        onKeyDown={(event: ReactKeyboardEvent<HTMLElement>) => {
          if (!compact && command.children?.length) placeSubmenu(event.currentTarget);
          if (compact && menu && event.key === 'ArrowRight' && command.children?.length && !command.disabled) {
            event.preventDefault();
            setNavigation({ menu, branch: [...branch, command] });
          }
        }}
        onClick={(event: MouseEvent) => {
        event.stopPropagation();
          if (command.disabled) return;
          if (command.children?.length) {
            if (compact && menu) setNavigation({ menu, branch: [...branch, command] });
            else event.currentTarget.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          } else if (command.action) { close(); command.action(); }
      }}>{t(command.label)}{compact && command.children?.length ? <span aria-hidden="true"> ▸</span> : null}
        {!compact && !!command.children?.length && <List>{render(command.children)}</List>}</List.Item>);
  }
  return menu && createPortal(<List ref={box} className="context-menu" aria-label={t(branch.at(-1)?.label ?? menu.title)}
    onContextMenu={event => event.preventDefault()}>
    {!!branch.length && <List.Item icon={<Icon name="back" size={16}/>} className={Cursor.Pointer}
      onClick={() => setNavigation({ menu, branch: branch.slice(0, -1) })}>{t('Назад')}</List.Item>}
    {render(commands)}
  </List>, document.body);
}
