import { parse } from '@babel/parser';
import { toBase64 } from './api';
import type { Files } from './studio-editor';

export const runnable = /\.(?:tsx?|jsx?)$/;

export function imports(path: string, text: string, files: Files) {
  const refs = [];
  if (!runnable.test(path)) return [];
  const ast = parse(text, { sourceType: 'module', plugins: ['typescript', 'jsx'] });
  for (const node of ast.program.body) {
    if (!('source' in node) || !node.source?.value.startsWith('.')) continue;
    const source = node.source;
    const [relative, query] = source.value.split('?');
    const parts = path.split('/').slice(0, -1);
    for (const part of relative.split('/')) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    const base = parts.join('/');
    const candidates = [base, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx')];
    for (const ext of ['.ts', '.tsx', '.js', '.jsx']) candidates.push(base + ext, base + '/index' + ext);
    const target = candidates.find(name => Object.hasOwn(files, name));
    if (target) refs.push({ target, query, source, base });
  }
  return refs;
}

// Only rewrite module specifiers in successfully parsed code. Incomplete drafts stay untouched.
export function movedImports(path: string, text: string, files: Files, map: (path: string) => string) {
  if (!runnable.test(path)) return text;
  try {
    for (const { target, query, source, base } of imports(path, text, files).reverse()) {
      if (map(path) === path && map(target) === target) continue;
      const dir = map(path).split('/').slice(0, -1);
      const parts = map(target).split('/');
      while (dir.length && dir[0] === parts[0]) { dir.shift(); parts.shift(); }
      let relative = (dir.length ? '../'.repeat(dir.length) : './') + parts.join('/');
      if (runnable.test(target) && runnable.test(relative) && !runnable.test(base)) relative = relative.replace(runnable, '');
      if (query) relative += '?' + query;
      text = text.slice(0, source.start!) + JSON.stringify(relative) + text.slice(source.end!);
    }
  } catch { return text; }
  return text;
}

export function assetUrl(name: string, file: Files[string]) {
  const mime: Record<string, string> = {
    svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', woff2: 'font/woff2', woff: 'font/woff',
  };
  const type = mime[name.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream';
  const base64 = typeof file === 'string' ? toBase64(new TextEncoder().encode(file)) : file.base64;
  return 'data:' + type + ';base64,' + base64;
}
