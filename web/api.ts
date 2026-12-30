export type AccountProfile = { displayName: string; avatar: string | null; customAvatar: boolean };
export type Identity = { username: string; home: string; host: string; workspace: string; os?: string; admin?: boolean; locked?: boolean } & AccountProfile;
export type AppAuthor = { name: string; url: string };
export type InstalledApp = { permissions?: string[]; mediaHandler?: boolean; id: string; name: string; description: string; terminal: boolean; url?: string; icon?: string; wmClass?: string;
  store?: boolean; version?: string; categories?: string[]; author?: AppAuthor; coauthors?: AppAuthor[] };
export type NativeSize = { width: number; height: number };
export type NativeWindow = NativeSize & {
  id: number; title: string; x: number; y: number; resizable: boolean;
  minWidth: number; minHeight: number; maxWidth: number; maxHeight: number;
  minimizeSerial: number; minimized: boolean; icon?: string; wmClass: string[];
  transientFor?: number; modal: boolean; dialog?: boolean; pointerGrab?: boolean; pid?: number;
};
export type PopupSurface = NativeSize & { id: number; x: number; y: number; icon: string };
export type TrayState = { icons: { id: number | string; title: string; icon?: string }[]; popups: PopupSurface[] };
export type FileEntry = { folderIcon?: import('./icons').IconName; name: string; path: string; directory: boolean; size: number; mode: string; mime?: string };

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function request<T>(path: string, payload?: object, keepalive = false): Promise<T> {
  const response = await fetch(path, payload === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), keepalive,
  });
  if (!response.ok) {
    if (response.status === 401 && path === '/api/rpc') window.dispatchEvent(new Event('cld-session-expired'));
    if (response.status === 423) window.dispatchEvent(new Event('cld-session-locked'));
    throw new ApiError(response.status, await response.text());
  }
  return response.json();
}

export function rpc<T>(operation: string, data: object = {}, keepalive = false): Promise<T> {
  return request<T>('/api/rpc', { operation, ...data }, keepalive);
}

function sendChunk(id: string, offset: number, chunk: Blob, update: (loaded: number) => void, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const fail = (error: Error) => { signal.removeEventListener('abort', abort); reject(error); };
    if (signal.aborted) { reject(new DOMException('Загрузка отменена', 'AbortError')); return; }
    xhr.open('POST', `/api/upload/${id}`);
    xhr.timeout = 120000;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Upload-Offset', String(offset));
    xhr.upload.onprogress = event => update(event.loaded);
    xhr.upload.onload = () => update(chunk.size);
    xhr.onload = () => {
      if (xhr.status === 401) window.dispatchEvent(new Event('cld-session-expired'));
      if (xhr.status < 200 || xhr.status >= 300) { fail(new ApiError(xhr.status, xhr.responseText)); return; }
      signal.removeEventListener('abort', abort);
      resolve();
    };
    xhr.onerror = () => fail(new Error('Не удалось отправить файл'));
    xhr.ontimeout = () => fail(new Error('Истекло время загрузки'));
    xhr.onabort = () => fail(new DOMException('Загрузка отменена', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(chunk);
  });
}

export async function uploadFile(path: string, file: File, update: (fraction: number) => void, signal: AbortSignal) {
  const id = crypto.randomUUID().replaceAll('-', '');
  const chunkSize = 1024 * 1024;
  let complete = false;
  const cancel = () => { void rpc('upload', { action: 'cancel', id }, true).catch(() => {}); };
  window.addEventListener('pagehide', cancel);
  try {
    signal.throwIfAborted();
    await rpc('upload', { action: 'start', id, path, size: file.size });
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      signal.throwIfAborted();
      const part = file.slice(offset, offset + chunkSize);
      await sendChunk(id, offset, part, loaded => update((offset + loaded) / file.size), signal);
    }
    signal.throwIfAborted();
    update(1);
    await rpc('upload', { action: 'finish', id });
    complete = true;
  } finally {
    window.removeEventListener('pagehide', cancel);
    if (!complete) cancel();
  }
}

export function stream(kind: string, id: string | number, parameters?: boolean | Record<string, string>) {
  const url = new URL(`/api/stream/${kind}/${encodeURIComponent(id)}`, location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  if (parameters === true) url.searchParams.set('patch', '1');
  else if (parameters) url.search = new URLSearchParams(parameters).toString();
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  return socket;
}

export function subscribe<T>(feed: 'desktop' | 'mounts' | 'logs' | 'apps', consume: (data: T) => void, problem?: (message: string) => void,
  parameters?: Record<string, string>) {
  const events = new EventSource(`/api/events/${feed}${parameters ? '?' + new URLSearchParams(parameters) : ''}`);
  events.onmessage = event => consume(JSON.parse(event.data));
  events.addEventListener('session-locked', () => window.dispatchEvent(new Event('cld-session-locked')));
  events.addEventListener('problem', event => {
    if (feed === 'logs') events.close();
    problem?.(JSON.parse(event.data));
  });
  return () => events.close();
}

export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function toBase64(bytes: Uint8Array) {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(text);
}
