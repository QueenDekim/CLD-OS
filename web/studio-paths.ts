import { checkPaths } from './studio-import';
import { movedImports } from './studio-modules';
import type { Files } from './studio-editor';

export function parent(path: string) {
  return path.slice(0, path.replace(/\/$/, '').lastIndexOf('/') + 1);
}

export const basename = (path: string) => path.slice(parent(path).length);
export const contains = (root: string, path: string) => root === path || (root.endsWith('/') && path.startsWith(root));

export function roots(paths: string[]) {
  return [...new Set(paths)].filter(path => path && !paths.some(other => other !== path && contains(other, path)));
}

function exists(files: string[], path: string) {
  const name = path.replace(/\/$/, '');
  return files.some(file => file === name || file.startsWith(name + '/'));
}

export type Change = { from: string; to: string };

export function destinations(files: string[], paths: string[], folder: string, copy: boolean) {
  const taken = [...files];
  return roots(paths).map(from => {
    const target = folder + basename(from);
    let to = target;
    if (copy && parent(from) === folder) {
      const ext = from.endsWith('/') ? '/' : basename(from).match(/^.+(\.[^.]+)$/)?.[1] ?? '';
      const stem = target.slice(0, target.length - ext.length);
      for (let i = 1; exists(taken, to); i++) to = stem + (i === 1 ? '-copy' : '-copy-' + i) + ext;
    }
    taken.push(to);
    return { from, to };
  }).filter(({ from, to }) => from !== to);
}

// Validate the complete batch before changing any Monaco models or tabs.
export function planChange(source: Files, changes: Change[], copy: boolean) {
  const files = Object.keys(source);
  const taken = [...files];
  for (const { from, to } of changes) {
    if (!from || !files.some(path => contains(from, path))) throw new Error('Missing source: ' + from);
    if (!to) continue;
    if (contains(from, to) || from.endsWith('/') !== to.endsWith('/')) throw new Error('Invalid destination: ' + to);
    if (exists(taken, to)) throw new Error('Already exists: ' + to);
    taken.push(to);
  }
  const lookup = (path: string) => changes.find(({ from }) => contains(from, path));
  const map = (path: string) => {
    const change = lookup(path);
    if (!change) return path;
    return change.to ? change.to + path.slice(change.from.length) : '';
  };
  const removals = copy ? [] : files.filter(path => lookup(path));
  const additions: Files = Object.create(null);
  const revisions = new Map<string, string>();
  for (const [path, data] of Object.entries(source)) {
    const next = map(path);
    if (!next) continue;
    if (next === path && copy) continue;
    const updated = typeof data === 'string' && changes.some(change => change.to)
      ? movedImports(path, data, source, map) : data;
    if (next !== path) additions[next] = updated;
    else if (typeof updated === 'string' && updated !== data) revisions.set(path, updated);
  }
  const next = files.filter(path => !removals.includes(path)).concat(Object.keys(additions));
  // Retain implicit folders after moving their last child.
  if (!copy) for (const { from } of changes) {
    const directory = parent(from);
    if (directory && !exists(next, directory)) {
      additions[directory] = '';
      next.push(directory);
    }
  }
  checkPaths(next);
  const result = Object.assign(Object.create(null), source, additions, Object.fromEntries(revisions));
  for (const path of removals) delete result[path];
  if (new TextEncoder().encode(JSON.stringify(result)).length > 2 * 1024 * 1024)
    throw new Error('Project exceeds 2 MiB');
  return { next, additions, removals, revisions, map: copy ? (path: string) => path : map };
}
