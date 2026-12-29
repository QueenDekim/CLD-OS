import { useLayoutEffect, useRef, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { errorText, toBase64 } from './api';

const url = (instance: string, key: string) => `/api/app-state/${encodeURIComponent(instance)}/${encodeURIComponent(key)}`;
const imageMarker = '__cldImageData';

export async function loadWorkspaceState<T>(instance: string, key: string): Promise<T | undefined> {
  const response = await fetch(url(instance, key), { signal: AbortSignal.timeout(90000) });
  if (response.status === 204) return;
  if (!response.ok) throw new Error(await response.text());
  const source = response.body!.pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(source).text(), (_, value) => {
    if (!value?.[imageMarker]) return value;
    return new ImageData(Uint8ClampedArray.from(atob(value[imageMarker]), character => character.charCodeAt(0)), value.width, value.height);
  });
}

export async function saveWorkspaceState(instance: string, key: string, value: unknown) {
  const source = JSON.stringify(value, (_, entry) => entry instanceof ImageData ? {
    [imageMarker]: toBase64(new Uint8Array(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength)),
    width: entry.width, height: entry.height,
  } : entry);
  const compressed = new Blob([source]).stream().pipeThrough(new CompressionStream('gzip'));
  const body = await new Response(compressed).blob();
  const response = await fetch(url(instance, key), { method: 'PUT', body, keepalive: body.size <= 60000 });
  if (!response.ok) throw new Error(await response.text());
}

export function useWindowState<T>(instance: string | undefined, key: string, initial: T): [T, Dispatch<SetStateAction<T>>, boolean] {
  const [value, update] = useState(initial);
  const [ready, setReady] = useState(!instance);
  const changed = useRef(false);
  const latest = useRef(value);
  const saved = useRef(value);
  const writing = useRef(false);
  const live = useRef(true);
  useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (!instance) return;
    let active = true;
    void loadWorkspaceState<T>(instance, key).then(value => {
      if (active && !changed.current && value !== undefined) {
        saved.current = value;
        update(value);
      }
    }, () => {}).finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, [instance, key]);
  useLayoutEffect(() => {
    latest.current = value;
    if (!instance || !changed.current || writing.current || Object.is(saved.current, value)) return;
    const address = instance;
    writing.current = true;
    void (async () => {
      try {
        while (live.current && !Object.is(saved.current, latest.current)) {
          const snapshot = latest.current;
          await saveWorkspaceState(address, key, snapshot);
          saved.current = snapshot;
        }
      } catch { /* Keep the live window usable when the server is temporarily unavailable. */ }
      finally { writing.current = false; }
    })();
  }, [instance, key, value]);
  return [value, next => { changed.current = true; update(next); }, ready];
}

export function useApplicationState(iframe: RefObject<HTMLIFrameElement>, origin: string, instance: string, channel?: MessagePort) {
  const writes = useRef(new Map<string, { next: unknown; busy: boolean; queued: boolean }>());
  const [restoring, setRestoring] = useState(0);
  useLayoutEffect(() => {
    if (origin === 'null' && !channel) return;
    const temporary = new Map<string, unknown>();
    const pending = writes.current;
    let active = true;
    const target = channel ?? window;
    const reply = (message: object) => {
      if (!active) return;
      if (channel) channel.postMessage(message);
      else iframe.current?.contentWindow?.postMessage(message, origin);
    };
    const receive = (event: MessageEvent) => {
      if (!channel && (event.origin !== origin || event.source !== iframe.current?.contentWindow)) return;
      const { kind, key, value } = event.data ?? {};
      if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(key)) return;
      if (!instance) {
        if (kind === 'cld:load-state') reply({ kind, key, value: temporary.get(key) });
        if (kind === 'cld:save-state' && (temporary.size < 32 || temporary.has(key))) temporary.set(key, value);
        return;
      }
      if (kind === 'cld:load-state') {
        if (channel) setRestoring(current => current + 1);
        reply({ kind: 'cld:state-loading', key });
        void loadWorkspaceState(instance, key).then(value => reply({ kind, key, value }),
          error => reply({ kind, key, error: errorText(error) })).finally(() => {
          if (active && channel) setRestoring(current => current - 1);
        });
      } else if (kind === 'cld:save-state' && value !== undefined) {
        if (!pending.has(key) && pending.size >= 32) return;
        const write = pending.get(key) ?? { next: undefined, busy: false, queued: false };
        pending.set(key, write);
        write.next = value;
        write.queued = true;
        if (!write.busy) void flush(key, write);
      }
    };
    async function flush(key: string, write: { next: unknown; busy: boolean; queued: boolean }) {
      write.busy = true;
      try {
        while (active && write.queued) {
          write.queued = false;
          await saveWorkspaceState(instance, key, write.next);
        }
      } catch (error) {
        reply({ kind: 'cld:state-error', key, error: errorText(error) });
      } finally { write.busy = false; }
    }
    target.addEventListener('message', receive as EventListener);
    return () => { active = false; pending.clear(); target.removeEventListener('message', receive as EventListener); };
  }, [iframe, origin, instance, channel]);
  return restoring;
}

export function WebSessionFrame({ url, title, instance, active, maximized, allowPointerLock = false, onLoad }: {
  url: string; title: string; instance: string; active: boolean; maximized: boolean;
  allowPointerLock?: boolean; onLoad?: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const origin = new URL(url).origin;
  useApplicationState(frame, origin, instance);
  useLayoutEffect(() => {
    if (active && loadedUrl === url && document.hasFocus()) frame.current?.focus({ preventScroll: true });
  }, [active, maximized, loadedUrl, url]);
  return <iframe ref={frame} className="web-app fill" src={url} title={title}
    sandbox={'allow-scripts allow-forms allow-same-origin allow-downloads' + (allowPointerLock ? ' allow-pointer-lock' : '')}
    allow={allowPointerLock ? 'fullscreen' : undefined} referrerPolicy="no-referrer"
    onLoad={() => {
      frame.current?.contentWindow?.postMessage({ kind: 'cld:workspace-ready', version: 1 }, origin);
      setLoadedUrl(url);
      onLoad?.();
    }}/>;
}
