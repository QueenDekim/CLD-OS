import { useCallback, useEffect, useRef } from 'react';
import type { PointerEvent } from 'react';

export type TouchContact = { id: number; x: number; y: number; phase: 'begin' | 'update' | 'end' | 'cancel' };
const point = (event: PointerEvent) => ({ id: event.pointerId, x: event.clientX, y: event.clientY });

export function useTouchContacts<T extends HTMLElement>(emit: (contacts: TouchContact[], surface: T) => void) {
  const target = useRef<T>();
  const active = useRef(new Map<number, TouchContact>());
  const updates = useRef(new Map<number, TouchContact>());
  const frame = useRef(0);
  const dispatch = useRef(emit);
  dispatch.current = emit;

  const flush = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (!target.current || !updates.current.size) return;
    dispatch.current([...updates.current.values()], target.current);
    updates.current.clear();
  }, []);
  const cancel = useCallback((id?: number) => {
    if (!target.current) return;
    const cancelled: TouchContact[] = [];
    for (const [key, contact] of active.current) {
      if (id !== undefined && key !== id) continue;
      active.current.delete(key);
      updates.current.delete(key);
      cancelled.push({ ...contact, phase: 'cancel' });
    }
    if (cancelled.length) dispatch.current(cancelled, target.current);
    if (!active.current.size) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      target.current = undefined;
    }
  }, []);
  useEffect(() => () => cancel(), [cancel]);

  function start(event: PointerEvent<T>) {
    event.preventDefault();
    if (active.current.size >= 16) return;
    target.current = event.currentTarget;
    event.currentTarget.setPointerCapture(event.pointerId);
    flush();
    const contact = { ...point(event), phase: 'begin' } as const;
    active.current.set(contact.id, contact);
    dispatch.current([contact], event.currentTarget);
  }
  function move(event: PointerEvent<T>) {
    if (!active.current.has(event.pointerId)) return;
    const contact = { ...point(event), phase: 'update' } as const;
    active.current.set(contact.id, contact);
    updates.current.set(contact.id, contact);
    if (!frame.current) frame.current = requestAnimationFrame(flush);
  }
  function end(event: PointerEvent<T>) {
    if (!active.current.delete(event.pointerId)) return;
    event.preventDefault();
    flush();
    dispatch.current([{ ...point(event), phase: 'end' }], event.currentTarget);
    if (!active.current.size) target.current = undefined;
  }
  return { start, move, end, cancel, inProgress: () => active.current.size > 0 };
}
