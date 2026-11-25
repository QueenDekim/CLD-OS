import { useCallback, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { Frame } from './design';

type Modifiers = Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>;
type Point = { x: number; y: number };
type Bounds = { left: number; top: number; right: number; bottom: number };
const toggle = (event: Modifiers) => event.ctrlKey || event.metaKey;
export const selectionModifier = (event: Modifiers) => toggle(event) || event.shiftKey;

export function useSelection(order: string[]) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const anchor = useRef<string>();
  const [bounds, setBounds] = useState<Bounds>();
  const gesture = useRef<{ id: number; start: Point; base: ReadonlySet<string>; invert: boolean }>();

  const replace = useCallback((ids: string[]) => {
    anchor.current = ids[0];
    setSelected(current => ids.length || current.size ? new Set(ids) : current);
  }, []);
  function choose(id: string, event: Modifiers) {
    const first = anchor.current === undefined ? -1 : order.indexOf(anchor.current);
    if (event.shiftKey && first >= 0) {
      const last = order.indexOf(id);
      const range = order.slice(Math.min(first, last), Math.max(first, last) + 1);
      setSelected(toggle(event) ? new Set([...selected, ...range]) : new Set(range));
      return;
    }
    if (!toggle(event)) { replace([id]); return; }
    anchor.current = id;
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  }
  function keydown(event: KeyboardEvent) {
    if (toggle(event) && (event.code === 'KeyA' || event.key.toLowerCase() === 'a')) {
      event.preventDefault();
      replace(order);
    } else if (event.key === 'Escape') replace([]);
  }
  function start(event: PointerEvent<HTMLElement>) {
    if (event.button === 2 && !selectionModifier(event)) replace([]);
    if (event.button !== 0 || !event.isPrimary) return;
    const surface = event.currentTarget;
    const rect = surface.getBoundingClientRect();
    if (event.clientX >= rect.left + surface.clientLeft + surface.clientWidth ||
        event.clientY >= rect.top + surface.clientTop + surface.clientHeight) return;
    surface.focus({ preventScroll: true });
    gesture.current = { id: event.pointerId, start: { x: event.clientX, y: event.clientY },
      base: selectionModifier(event) ? selected : new Set(), invert: toggle(event) };
    if (!selectionModifier(event)) replace([]);
    surface.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<HTMLElement>) {
    const drag = gesture.current;
    if (!drag || event.pointerId !== drag.id) return;
    const surface = event.currentTarget;
    const rect = surface.getBoundingClientRect();
    const left = rect.left + surface.clientLeft, top = rect.top + surface.clientTop;
    const x = Math.max(left, Math.min(event.clientX, left + surface.clientWidth));
    const y = Math.max(top, Math.min(event.clientY, top + surface.clientHeight));
    if (!bounds && Math.hypot(x - drag.start.x, y - drag.start.y) < 4) return;
    const box = { left: Math.min(x, drag.start.x), top: Math.min(y, drag.start.y),
      right: Math.max(x, drag.start.x), bottom: Math.max(y, drag.start.y) };
    const next = new Set(drag.base);
    let first: string | undefined;
    for (const element of surface.querySelectorAll<HTMLElement>('[data-selection-id]')) {
      const item = element.getBoundingClientRect();
      if (item.right <= box.left || item.left >= box.right || item.bottom <= box.top || item.top >= box.bottom) continue;
      const id = element.dataset.selectionId!;
      if (!drag.invert || !next.delete(id)) { next.add(id); first ??= id; }
    }
    anchor.current = first ?? next.values().next().value;
    setSelected(next);
    setBounds(box);
  }
  function finish(event: PointerEvent<HTMLElement>) {
    if (gesture.current?.id !== event.pointerId) return;
    gesture.current = undefined;
    setBounds(undefined);
  }

  return { selected, replace, choose, keydown, start, move, finish,
    marquee: bounds && <Frame aria-hidden="true" className="selection-box" style={{ left: bounds.left, top: bounds.top,
      width: bounds.right - bounds.left, height: bounds.bottom - bounds.top }}/> };
}
