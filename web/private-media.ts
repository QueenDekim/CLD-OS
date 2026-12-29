import { createContext } from 'react';

export const MediaLocked = createContext(false);

// A single owner per mounted frame. No app-provided URL, token or path enters fetch.
export class FrameMedia {
  private transfer?: AbortController;
  private token?: string;
  handle?: string;

  cancel() {
    this.transfer?.abort();
    this.transfer = undefined;
    this.token = this.handle = undefined;
  }

  async deliver(port: MessagePort, file: { token: string; name: string; mediaId?: string }, requestId?: string, direct = false) {
    if (this.token === file.token && !requestId) return;
    this.cancel();
    const transfer = this.transfer = new AbortController();
    this.token = file.token;
    const handle = this.handle = file.mediaId ?? crypto.randomUUID();
    try {
      const response = await fetch('/api/media/' + encodeURIComponent(file.token), {
        credentials: 'same-origin', mode: 'same-origin', redirect: 'error', signal: transfer.signal,
      });
      if (!response.ok || !response.body) throw new Error('Media unavailable');
      const type = response.headers.get('Content-Type') || '';
      if (!/^(audio|video)\//.test(type)) throw new Error('Invalid media type');
      const message = { kind: 'cld:media-stream', requestId, direct, handle, name: file.name, type };
      if (transfer.signal.aborted) return;
      try {
        port.postMessage({ ...message, stream: response.body }, [response.body]);
      } catch (error) {
        // Some engines support structured cloning of blobs but not transferable streams.
        if (!(error instanceof DOMException) || error.name !== 'DataCloneError') throw error;
        const blob = await response.blob();
        if (!transfer.signal.aborted) port.postMessage({ ...message, blob });
      }
    } catch {
      if (!transfer.signal.aborted) {
        this.cancel();
        port.postMessage({ kind: 'cld:media-error', requestId, error: 'Media unavailable' });
      }
    }
  }
}
