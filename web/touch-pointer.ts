import { useCallback, useEffect, useRef } from 'react';
import type { PointerEvent } from 'react';

type Point = { x: number; y: number };
export type TouchPointer = Point & { button?: number; down?: boolean };
type Gesture<T extends HTMLElement> = {
  surface: T;
  contacts: Map<number, Point>;
  origin: Point;
  last: Point;
  mode: 'tap' | 'drag' | 'context' | 'scroll' | 'finished';
  hold?: ReturnType<typeof setTimeout>;
};

const dragThreshold = 7;
const wheelStep = 32;
const contextDelay = 500;
const point = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY });

function midpoint(contacts: Map<number, Point>) {
  const [first, second] = contacts.values();
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

export function useTouchPointer<T extends HTMLElement>(emit: (input: TouchPointer, surface: T) => void) {
  const current = useRef<Gesture<T>>();
  const dispatch = useRef(emit);
  dispatch.current = emit;
  function click(gesture: Gesture<T>, location: Point, button: number) {
    dispatch.current({ ...location, button }, gesture.surface);
  }
  const cancel = useCallback((pointerId?: number) => {
    const gesture = current.current;
    if (!gesture || (pointerId !== undefined && !gesture.contacts.has(pointerId))) return;
    current.current = undefined;
    clearTimeout(gesture.hold);
    if (gesture.mode === 'drag') dispatch.current({ ...gesture.last, button: 1, down: false }, gesture.surface);
  }, []);
  useEffect(() => () => cancel(), [cancel]);

  function start(event: PointerEvent<T>) {
    event.preventDefault();
    const location = point(event);
    const gesture = current.current;
    if (gesture && (gesture.mode === 'finished' || gesture.mode === 'context' || gesture.contacts.size === 2)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (gesture) {
      clearTimeout(gesture.hold);
      if (gesture.mode === 'drag') dispatch.current({ ...gesture.last, button: 1, down: false }, gesture.surface);
      gesture.contacts.set(event.pointerId, location);
      gesture.mode = 'scroll';
      gesture.last = midpoint(gesture.contacts);
      return;
    }
    const initial: Gesture<T> = { surface: event.currentTarget, contacts: new Map([[event.pointerId, location]]),
      origin: location, last: location, mode: 'tap' };
    current.current = initial;
    initial.hold = setTimeout(() => {
      if (current.current !== initial || initial.mode !== 'tap') return;
      initial.mode = 'context';
      click(initial, initial.origin, 3);
    }, contextDelay);
  }

  function move(event: PointerEvent<T>) {
    const gesture = current.current;
    if (!gesture?.contacts.has(event.pointerId)) return;
    const location = point(event);
    gesture.contacts.set(event.pointerId, location);
    if (gesture.mode === 'tap' && Math.hypot(location.x - gesture.origin.x, location.y - gesture.origin.y) >= dragThreshold) {
      clearTimeout(gesture.hold);
      gesture.mode = 'drag';
      dispatch.current({ ...gesture.origin, button: 1, down: true }, gesture.surface);
    }
    if (gesture.mode === 'drag') {
      gesture.last = location;
      dispatch.current(location, gesture.surface);
    } else if (gesture.mode === 'scroll') {
      const center = midpoint(gesture.contacts);
      for (const [axis, forward, backward] of [['x', 6, 7], ['y', 4, 5]] as const) {
        const steps = Math.trunc((center[axis] - gesture.last[axis]) / wheelStep);
        gesture.last[axis] += steps * wheelStep;
        for (let step = 0; step < Math.min(6, Math.abs(steps)); step++) {
          click(gesture, center, steps > 0 ? forward : backward);
        }
      }
    }
  }

  function end(event: PointerEvent<T>) {
    const gesture = current.current;
    if (!gesture?.contacts.has(event.pointerId)) return;
    event.preventDefault();
    clearTimeout(gesture.hold);
    gesture.contacts.delete(event.pointerId);
    if (!gesture.contacts.size) current.current = undefined;
    if (gesture.mode === 'tap') click(gesture, point(event), 1);
    else if (gesture.mode === 'drag') dispatch.current({ ...point(event), button: 1, down: false }, gesture.surface);
    else if (gesture.mode === 'scroll') gesture.mode = 'finished';
  }

  return { start, move, end, cancel, inProgress: () => !!current.current };
}
