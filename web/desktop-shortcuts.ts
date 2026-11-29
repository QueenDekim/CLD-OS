import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, rpc } from './api';

export type ShortcutTarget = { kind: 'program' | 'file' | 'folder' | 'web'; target: string; label: string };
export const shortcutMime = 'application/x-cld-shortcut+json';
export const shortcutId = (shortcut: ShortcutTarget) => `shortcut:${shortcut.kind}:${shortcut.target}`;

function targets(value: unknown): ShortcutTarget[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is ShortcutTarget => Boolean(entry && typeof entry.label === 'string' && entry.label &&
    typeof entry.target === 'string' && entry.target && (entry.kind === 'program' || (entry.kind === 'web' && entry.target.startsWith('https://')) ||
      (['file', 'folder'].includes(entry.kind) && entry.target.startsWith('/')))));
}

export function beginShortcutDrag(transfer: DataTransfer, entries: ShortcutTarget[]) {
  transfer.effectAllowed = 'link';
  transfer.setData(shortcutMime, JSON.stringify(entries));
}

export function draggedShortcuts(transfer: DataTransfer) {
  try { return targets(JSON.parse(transfer.getData(shortcutMime))); }
  catch { return []; }
}

export function useDesktopShortcuts(account: string, onError: (message: string) => void,
  surface: 'desktop-shortcuts' | 'taskbar-pins' = 'desktop-shortcuts') {
  const key = `cld-shortcuts:${account}`;
  const readLegacy = useCallback(() => {
    if (surface !== 'desktop-shortcuts') return [];
    try { return targets(JSON.parse(localStorage.getItem(key) || '[]')); }
    catch { return []; }
  }, [key, surface]);
  const [items, setItems] = useState(readLegacy);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const active = useRef(true);
  const enqueue = useCallback(<T>(work: () => Promise<T>) => {
    const result = queue.current.then(() => {
      if (!active.current) throw new Error('Сеанс завершён');
      return work();
    });
    queue.current = result.catch(() => {});
    return result;
  }, []);

  type Result = { items: ShortcutTarget[]; created: string[] };
  useEffect(() => {
    active.current = true;
    const refresh = () => void enqueue(async () => {
      const legacy = readLegacy();
      if (legacy.length) {
        const result = await rpc<Result>(surface, { action: 'add', entries: legacy });
        try { localStorage.removeItem(key); } catch { /* The profile already contains the shortcuts. */ }
        if (active.current) setItems(result.items);
      } else {
        const result = await rpc<ShortcutTarget[]>(surface, { action: 'list' });
        if (active.current) setItems(result);
      }
    }).catch(error => { if (active.current) onError(errorText(error)); });
    function refreshVisible() { if (!document.hidden) refresh(); }
    refresh();
    const timer = setInterval(refreshVisible, 12000);
    document.addEventListener('visibilitychange', refreshVisible);
    window.addEventListener('cld-shortcuts-updated', refresh);
    return () => {
      active.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
      window.removeEventListener('cld-shortcuts-updated', refresh);
    };
  }, [enqueue, key, onError, readLegacy, surface]);

  async function update(data: { action: 'add'; entries: ShortcutTarget[] } | { action: 'remove'; ids: string[] }) {
    return enqueue(async () => {
      const result = await rpc<Result>(surface, data);
      if (active.current) setItems(result.items);
      return result.created;
    });
  }
  const add = (entries: ShortcutTarget[]) => update({ action: 'add', entries });
  const remove = (ids: string[]) => update({ action: 'remove', ids });
  return { items, add, remove };
}
