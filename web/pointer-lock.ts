import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

type KeyboardLock = { lock(keys: string[]): Promise<void>; unlock(): void };

export function escapeKeyboard() {
  const keyboard = (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard;
  return keyboard && typeof keyboard.lock === 'function' && typeof keyboard.unlock === 'function' ? keyboard : undefined;
}

export function useNativePointerLock(canvas: RefObject<HTMLCanvasElement>, options: {
  active: boolean; requested: boolean; onAcquire: () => void; onRelease: () => void; onShortcutExit: () => void;
  onMove: (dx: number, dy: number) => void;
}) {
  const [locked, setLocked] = useState(false);
  const [denied, setDenied] = useState(false);
  const mode = useRef<'app' | 'manual'>();
  const engaged = useRef(false);
  const blocked = useRef(false);
  const asking = useRef(false);
  const lockedKeyboard = useRef<KeyboardLock>();
  const current = useRef(options);
  current.current = options;

  const lock = useCallback((source: 'app' | 'manual') => {
    const target = canvas.current;
    if (!target || !current.current.active || asking.current || document.pointerLockElement) return;
    if (!target.requestPointerLock) { setDenied(true); return; }
    blocked.current = false;
    mode.current = source;
    asking.current = true;
    setDenied(false);
    const failed = () => { asking.current = false; setDenied(true); };
    try { void Promise.resolve(target.requestPointerLock()).catch(failed); }
    catch { failed(); }
  }, [canvas]);

  const unlockEscape = useCallback(() => {
    lockedKeyboard.current?.unlock();
    lockedKeyboard.current = undefined;
  }, []);
  const release = useCallback(() => {
    unlockEscape();
    if (canvas.current && document.pointerLockElement === canvas.current) document.exitPointerLock();
  }, [canvas, unlockEscape]);

  useEffect(() => {
    function syncEscape() {
      if (!document.fullscreenElement) { unlockEscape(); return; }
      if (!canvas.current || document.pointerLockElement !== canvas.current || lockedKeyboard.current) return;
      const keyboard = escapeKeyboard();
      if (keyboard) {
        lockedKeyboard.current = keyboard;
        void keyboard.lock(['Escape']).catch(() => { if (lockedKeyboard.current === keyboard) unlockEscape(); });
      }
    }
    function change() {
      const owns = !!canvas.current && document.pointerLockElement === canvas.current;
      if (owns) {
        asking.current = false;
        engaged.current = true;
        setLocked(true);
        if (blocked.current || !current.current.active || (mode.current === 'app' && !current.current.requested)) { release(); return; }
        setDenied(false);
        canvas.current?.focus({ preventScroll: true });
        syncEscape();
        current.current.onAcquire();
      } else if (engaged.current) {
        engaged.current = false;
        unlockEscape();
        blocked.current = current.current.active && current.current.requested && !document.hidden;
        setLocked(false);
        current.current.onRelease();
      }
    }
    function failed() { if (asking.current) { asking.current = false; setDenied(true); } }
    function move(event: MouseEvent) {
      if (!engaged.current || document.pointerLockElement !== canvas.current) return;
      const dx = Math.trunc(event.movementX), dy = Math.trunc(event.movementY);
      if (dx || dy) current.current.onMove(dx, dy);
    }
    function toggle(event: KeyboardEvent) {
      if (!canvas.current || event.code !== 'KeyM' || !event.ctrlKey || !event.altKey || event.metaKey) return;
      if (document.pointerLockElement !== canvas.current && document.activeElement !== canvas.current) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== 'keydown' || event.repeat) return;
      if (document.pointerLockElement === canvas.current) {
        blocked.current = true;
        current.current.onShortcutExit();
        release();
        canvas.current.blur();
      } else lock('manual');
    }
    document.addEventListener('pointerlockchange', change);
    document.addEventListener('pointerlockerror', failed);
    document.addEventListener('fullscreenchange', syncEscape);
    document.addEventListener('mousemove', move);
    document.addEventListener('keydown', toggle, true);
    document.addEventListener('keyup', toggle, true);
    return () => {
      if (engaged.current) current.current.onRelease();
      release();
      document.removeEventListener('pointerlockchange', change);
      document.removeEventListener('pointerlockerror', failed);
      document.removeEventListener('fullscreenchange', syncEscape);
      document.removeEventListener('mousemove', move);
      document.removeEventListener('keydown', toggle, true);
      document.removeEventListener('keyup', toggle, true);
    };
  }, [canvas, lock, release, unlockEscape]);

  useEffect(() => {
    if (!options.active || !options.requested) {
      blocked.current = false;
      setDenied(false);
    }
    if (!options.active || (!options.requested && mode.current === 'app')) { release(); return; }
    if (options.requested && !blocked.current && !document.hidden && document.hasFocus()) lock('app');
  }, [lock, options.active, options.requested, release]);

  function gesture() {
    blocked.current = false;
    if (current.current.requested) lock('app');
  }

  return { locked, denied, release, gesture, paused: () => blocked.current && current.current.requested,
    request: () => { canvas.current?.focus(); lock(current.current.requested ? 'app' : 'manual'); } };
}
