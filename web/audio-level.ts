import { useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
const defaults = { volume: 100, muted: false };
let value = defaults;

export function setAudioLevel(changes: Partial<typeof defaults> = defaults) {
  const next = { ...value, ...changes };
  if (value.volume === next.volume && value.muted === next.muted) return;
  value = next;
  listeners.forEach(notify => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function useAudioLevel() {
  return useSyncExternalStore(subscribe, () => value);
}
