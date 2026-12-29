import { rpc, toBase64 } from './api';
import type { FileEntry } from './api';
import type { Files } from './studio-editor';

const limit = 2 * 1024 * 1024;
const skip = new Set(['node_modules', '.git', '__MACOSX']);

export function checkPaths(paths: string[]) {
  const all = new Set(paths);
  if (all.size !== paths.length) throw new Error('Duplicate project path');
  if (paths.length > 512) throw new Error('Project exceeds 512 entries');
  const bytes = new TextEncoder();
  for (const path of paths) {
    const parts = path.replace(/\/$/, '').split('/');
    if (/^[A-Za-z]:|[\\\x00-\x1f]/.test(path) || bytes.encode(path).length > 4096 || parts.length > 64 ||
        parts.some(part => !part || part === '.' || part === '..' || bytes.encode(part).length > 255))
      throw new Error('Invalid relative path: ' + path);
    let prefix = '';
    for (const part of parts) {
      prefix += part;
      if (prefix !== path && all.has(prefix)) throw new Error('File blocks directory: ' + prefix);
      prefix += '/';
    }
  }
}

export function decodeFile(data: Uint8Array) {
  if (!data.includes(0)) {
    try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); }
    catch { /* Preserve non-UTF-8 data verbatim. */ }
  }
  return { base64: toBase64(data) };
}

export async function readDirectory(root: string, selection?: FileEntry[]) {
  const files: Files = Object.create(null);
  let bytes = 0;
  async function visit(path: string, prefix: string, selected?: FileEntry[]) {
    const entries = selected ?? await rpc<FileEntry[]>('files', { action: 'list', path });
    for (const entry of entries) {
      if (entry.mode.startsWith('l') || (entry.directory && skip.has(entry.name))) continue;
      const name = prefix + entry.name;
      if (Object.hasOwn(files, name) || Object.hasOwn(files, name + '/')) throw new Error('Duplicate path: ' + name);
      if (Object.keys(files).length >= 512) throw new Error('Project exceeds 512 entries');
      if (entry.directory) {
        files[name + '/'] = '';
        checkPaths([name + '/']);
        await visit(entry.path, name + '/');
      } else if (entry.mode.startsWith('-')) {
        if (bytes + entry.size > limit) throw new Error('Project exceeds 2 MiB');
        const encoded = await rpc<string>('files', { action: 'read', path: entry.path });
        const data = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
        bytes += data.length;
        if (bytes > limit) throw new Error('Project exceeds 2 MiB');
        files[name] = decodeFile(data);
      }
    }
  }
  await visit(root, '', selection);
  return files;
}
