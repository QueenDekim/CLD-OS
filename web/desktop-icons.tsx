import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Cursor } from '@react95/core/Cursor';
import { Button } from './design';
import { Icon } from './icons';
import type { IconName } from './icons';
import type { DesktopViewport } from './viewport';
import { useUi } from './preferences';
import { selectionModifier, useSelection } from './selection';
import { draggedShortcuts, shortcutMime } from './desktop-shortcuts';
import type { ShortcutTarget } from './desktop-shortcuts';

type Cell = { column: number; row: number };
type Position = { x: number; y: number };
type Shortcut = { id: string; label: string; icon: IconName; artwork?: string; pin?: ShortcutTarget;
  open: () => void; context: (x: number, y: number) => void };
const occupied = (a: Cell, b: Cell) => a.column === b.column && a.row === b.row;

export function DesktopIcons({ items, viewport, account, onDropShortcuts, onDelete, onPin, belowIcons }: {
  items: Shortcut[]; viewport: DesktopViewport; account: string; onDropShortcuts: (targets: ShortcutTarget[]) => Promise<string[]>;
  onDelete: (ids: string[]) => void;
  onPin: (entries: ShortcutTarget[]) => void; belowIcons?: ReactNode;
}) {
  const { t } = useUi();
  const key = `cld-icons:${account}`;
  const [saved, setSaved] = useState<Record<string, Cell>>(() => {
    try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; }
    catch { return {}; }
  });
  const surface = useRef<HTMLDivElement>(null);
  const [floating, float] = useState<{ ids: string[]; delta: Position }>();
  const motion = useRef<{ id: string; ids: string[]; start: Position; moved: boolean }>();
  const suppressClick = useRef<string>();
  const lastDrag = useRef(-Infinity);
  const stride = viewport.compact ? { x: 83, y: 76 } : { x: 100, y: 84 };
  const margin = viewport.compact ? { x: 7, y: 8 } : { x: 12, y: 14 };
  const point = (cell: Cell): Position => ({ x: margin.x + cell.column * stride.x, y: margin.y + cell.row * stride.y });
  const columns = Math.max(1, Math.floor((viewport.width - margin.x) / stride.x));
  const visibleRows = Math.max(1, Math.floor((viewport.height - margin.y) / stride.y));
  const rows = viewport.compact ? Math.max(visibleRows, Math.ceil(items.length / columns)) : visibleRows;
  const clampCell = (cell: Cell): Cell => ({ column: Math.max(0, Math.min(Math.round(cell.column), columns - 1)),
    row: Math.max(0, Math.min(Math.round(cell.row), rows - 1)) });
  const available = Array.from({ length: columns * rows }, (_, index) => viewport.compact
    ? { column: index % columns, row: Math.floor(index / columns) }
    : { column: Math.floor(index / rows), row: index % rows });
  const layout: Record<string, Cell> = {};
  for (const [index, item] of items.entries()) {
    const desired = saved[item.id];
    const cell = Number.isFinite(desired?.column) && Number.isFinite(desired?.row) ? clampCell(desired) : available[index % available.length];
    layout[item.id] = Object.values(layout).some(used => occupied(used, cell))
      ? available.find(candidate => !Object.values(layout).some(used => occupied(used, candidate))) ?? cell : cell;
  }
  const order = Object.keys(layout).sort((a, b) => layout[a].column - layout[b].column || layout[a].row - layout[b].row);
  const shortcutRows = Math.max(0, ...Object.values(layout).map(cell => cell.row + 1));
  const selection = useSelection(order);
  const { selected, replace } = selection;

  useEffect(() => {
    const reset = (event: globalThis.PointerEvent) => {
      if (!surface.current?.contains(event.target as Node) ||
          (event.target instanceof Element && event.target.closest('.desktop-below-icons'))) replace([]);
    };
    document.addEventListener('pointerdown', reset);
    return () => document.removeEventListener('pointerdown', reset);
  }, [replace]);

  function moveGroup(ids: string[], delta: Position) {
    const cells = ids.map(id => layout[id]);
    const shift = (axis: keyof Cell, distance: number, max: number) => Math.max(-Math.min(...cells.map(cell => cell[axis])),
      Math.min(Math.round(distance), max - Math.max(...cells.map(cell => cell[axis]))));
    const column = shift('column', delta.x / stride.x, columns - 1);
    const row = shift('row', delta.y / stride.y, rows - 1);
    if (!column && !row) return;
    const destinations = cells.map(cell => ({ column: cell.column + column, row: cell.row + row }));
    const freed = cells.filter(cell => !destinations.some(target => occupied(cell, target)));
    const next = { ...layout };
    for (const id of order) {
      if (!ids.includes(id) && destinations.some(target => occupied(target, layout[id]))) next[id] = freed.shift() ?? layout[id];
    }
    ids.forEach((id, index) => { next[id] = destinations[index]; });
    remember(next);
  }
  function remember(next: Record<string, Cell>) {
    setSaved(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* The current layout still applies. */ }
  }
  function placeNew(ids: string[], x: number, y: number) {
    if (!ids.length) return;
    const near = clampCell({ column: (x - margin.x) / stride.x, row: (y - margin.y) / stride.y });
    const distance = (cell: Cell) => Math.abs(cell.column - near.column) + Math.abs(cell.row - near.row);
    const existing = Object.entries(layout).filter(([id]) => !ids.includes(id));
    const candidates = available.filter(cell => !existing.some(([, used]) => occupied(used, cell)))
      .sort((a, b) => distance(a) - distance(b));
    const next = Object.fromEntries(existing);
    ids.forEach((id, index) => { next[id] = candidates[index] ?? near; });
    remember(next);
    replace(ids);
  }
  const placeAfterDrop = useRef(placeNew);
  placeAfterDrop.current = placeNew;

  return <div ref={surface} className="desktop-icons" aria-label={t('Рабочий стол')} tabIndex={0}
    onKeyDown={event => {
      if ((event.target as Element).closest('.desktop-below-icons')) return;
      selection.keydown(event);
      if (event.key === 'Delete' && !event.repeat && selected.size) {
        event.preventDefault(); onDelete([...selected]);
      }
    }} onPointerDown={event => {
      if (event.target === event.currentTarget && !(viewport.compact && event.pointerType === 'touch')) selection.start(event);
    }}
    onPointerMove={selection.move} onPointerUp={selection.finish} onLostPointerCapture={selection.finish}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes(shortcutMime)) return;
      event.preventDefault(); event.dataTransfer.dropEffect = 'link';
    }} onDrop={event => {
      if (!event.dataTransfer.types.includes(shortcutMime)) return;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      const x = event.clientX - rect.left, y = event.clientY - rect.top + event.currentTarget.scrollTop;
      void onDropShortcuts(draggedShortcuts(event.dataTransfer)).then(ids => placeAfterDrop.current(ids, x, y));
    }}>
    {items.map(item => {
      const origin = point(layout[item.id]);
      const delta = floating?.ids.includes(item.id) ? floating.delta : undefined;
      return <Button key={item.id} className={`desktop-icon${delta ? ` dragging ${Cursor.Grabbing}` : ''}`}
        data-selection-id={item.id} aria-pressed={selected.has(item.id)} aria-label={item.label} title={item.label}
        style={{ left: origin.x + (delta?.x ?? 0), top: origin.y + (delta?.y ?? 0) }}
        onClick={event => { if (event.detail === 0 || suppressClick.current !== item.id) selection.choose(item.id, event); }}
        onDoubleClick={event => { if (!selectionModifier(event) && performance.now() - lastDrag.current > 400) item.open(); }}
        onContextMenu={event => {
          event.preventDefault(); event.stopPropagation();
          if (!selected.has(item.id)) replace([item.id]);
          item.context(event.clientX, event.clientY);
        }} onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); item.open(); }
          if (item.context && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            item.context(box.left, box.bottom);
          }
        }}
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary) return;
          suppressClick.current = undefined;
          if (selectionModifier(event)) return;
          const start = { x: event.clientX, y: event.clientY };
          const ids = selected.has(item.id) ? order.filter(id => selected.has(id)) : [item.id];
          motion.current = { id: item.id, ids, start, moved: false };
          event.currentTarget.setPointerCapture(event.pointerId);
        }} onPointerMove={event => {
          const drag = motion.current;
          if (!drag || drag.id !== item.id) return;
          const delta = { x: event.clientX - drag.start.x, y: event.clientY - drag.start.y };
          if (!drag.moved && Math.hypot(delta.x, delta.y) < 6) return;
          if (!drag.moved && !selected.has(item.id)) replace(drag.ids);
          drag.moved = true;
          float({ ids: drag.ids, delta });
        }} onPointerUp={event => {
          const drag = motion.current;
          if (!drag || drag.id !== item.id || !drag.moved) return;
          const pins = items.flatMap(icon => icon.pin && drag.ids.includes(icon.id) ? [icon.pin] : []);
          const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest('.desktop-taskbar, .shell-taskbar');
          if (hit && pins.length) onPin(pins);
          else moveGroup(drag.ids, { x: event.clientX - drag.start.x, y: event.clientY - drag.start.y });
          suppressClick.current = item.id;
          lastDrag.current = performance.now();
        }} onLostPointerCapture={() => { motion.current = undefined; float(undefined); }}>
        <Icon name={item.icon} source={item.artwork} size={32}/><span className="desktop-icon-label">{item.label}</span>
      </Button>;
    })}
    {belowIcons && <div className="desktop-below-icons" style={{ paddingTop: margin.y + shortcutRows * stride.y }}>{belowIcons}</div>}
    {selection.marquee}
  </div>;
}
