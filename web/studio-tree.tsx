import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent, MouseEvent } from 'react';
import { Tree } from '@react95/core/Tree';
import type { TreeProps } from '@react95/core/Tree';
import { FileFind } from '@react95/icons/FileFind';
import { Folder } from '@react95/icons/Folder';
import { FolderOpen } from '@react95/icons/FolderOpen';
import { FileText } from '@react95/icons/FileText';
import { FileSettings } from '@react95/icons/FileSettings';
import { Bat } from '@react95/icons/Bat';
import { New } from '@react95/icons/New';
import { Button, Frame, TextInput } from './design';
import { Icon, fileIcon } from './icons';
import type { MenuState } from './context-menu';
import { basename, contains, parent, roots } from './studio-paths';
import { explorerDrop } from './explorer';
import { runnable } from './studio-modules';
import { useUi } from './preferences';

type Props = {
  files: string[]; folder: string; file: string; active: boolean;
  open: (path: string) => void;
  ask: (action: 'mkdir' | 'file' | 'rename' | 'folder', target?: string) => void;
  remove: (paths: string[]) => void;
  context: (event: MouseEvent, path: string, extra: MenuState['commands'], multiple: boolean) => void;
  transfer: (paths: string[], directory: string, copy: boolean) => string[];
  external: (data: DataTransfer, directory: string) => void;
  reveal: string[];
};
export function treeIcon(path: string) {
  if (!path) return <FolderOpen variant="16x16_4"/>;
  if (path.endsWith('/')) return <Folder variant="16x16_4"/>;
  if (runnable.test(path)) return <Bat variant="16x16_4"/>;
  if (/\.(json|toml|ini|ya?ml)$/i.test(path)) return <FileSettings variant="16x16_4"/>;
  if (/\.css$/i.test(path) || fileIcon(path) === 'text') return <FileText variant="16x16_4"/>;
  return <Icon name={fileIcon(path)} size={16}/>;
}

const dragType = 'application/x-cld-studio-paths';
const pathOf = (item: HTMLElement) => item.dataset.path ?? '';
const items = (tree: HTMLElement | null) => Array.from(tree?.querySelectorAll<HTMLElement>('[data-path]') ?? []);
const folderOf = (path: string) => path.endsWith('/') ? path : parent(path);
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// The draggable React95 treeitem also contains its branch lines and expanded subtree.
function dragPreview(event: DragEvent) {
  const item = event.currentTarget;
  const label = item.querySelector<HTMLElement>(':scope > div > label');
  const icon = label?.previousElementSibling?.firstElementChild;
  if (!label || !icon) return;
  const preview = document.createElement('div');
  preview.className = 'studio-drag-preview';
  preview.setAttribute('aria-hidden', 'true');
  preview.append(icon.cloneNode(true), label.cloneNode(true));
  item.append(preview);
  const x = event.clientX - icon.getBoundingClientRect().left;
  event.dataTransfer.setDragImage(preview, Math.max(0, Math.min(x, preview.offsetWidth - 1)), preview.offsetHeight / 2);
  requestAnimationFrame(() => preview.remove());
}

// React95 owns disclosure state. Use its accessible keyboard controls for drag hover and reveal.
function expand(element: HTMLElement, open: boolean) {
  if (element.dataset.path && element.getAttribute('aria-expanded') === String(!open))
    element.dispatchEvent(new window.KeyboardEvent('keydown', { key: open ? 'ArrowRight' : 'ArrowLeft', bubbles: true }));
}

export function StudioTree({ files, folder, file, active, open, ask, remove, context, transfer, external, reveal }: Props) {
  const { preferences } = useUi();
  const tr = (ru: string, en: string) => preferences.language === 'ru' ? ru : en;
  const list = useRef<HTMLUListElement>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [clipboard, setClipboard] = useState<{ paths: string[]; cut: boolean }>();
  const [filter, setFilter] = useState<string>();
  const [hover, setHover] = useState<string>();
  const anchor = useRef('');
  const drag = useRef<string[] | undefined>(undefined);
  const ids = useRef(new Map<string, number>());
  const [epoch, setEpoch] = useState(0);
  const visible = () => items(list.current).map(pathOf);
  const row = (path: string) => items(list.current).find(el => pathOf(el) === path);
  const paths = useMemo(() => {
    const all = new Set<string>();
    for (const path of files) for (let p = path; p && !all.has(p); p = parent(p)) all.add(p);
    return [...all].sort((a, b) => Number(b.endsWith('/')) - Number(a.endsWith('/')) || byName.compare(a, b));
  }, [files]);
  const query = filter?.toLowerCase().trim();
  const branches = useMemo(() => {
    const matches = new Set<string>();
    if (query) for (const path of paths) {
      if (path.toLowerCase().includes(query)) for (let p = path; p && !matches.has(p); p = parent(p)) matches.add(p);
    }
    const result = new Map<string, string[]>();
    for (const path of paths) {
      if (query && !matches.has(path)) continue;
      const key = parent(path);
      if (!result.has(key)) result.set(key, []);
      result.get(key)!.push(path);
    }
    return result;
  }, [paths, query]);
  const directory = folderOf(selected.at(-1) ?? '');
  const group = (path: string) => roots(selected.includes(path) ? selected : [path]);
  const reset = () => { setHover(undefined); drag.current = undefined; };
  useEffect(() => {
    setSelected(current => current.filter(path => !path || paths.includes(path)));
    setClipboard(current => current?.paths.every(path => paths.includes(path)) ? current : undefined);
  }, [paths]);
  useEffect(() => {
    if (!hover) return;
    const timer = setTimeout(() => { const el = row(hover); if (el) expand(el, true); }, 480);
    return () => clearTimeout(timer);
  }, [hover]);
  useLayoutEffect(() => {
    let frame = 0;
    const targets = reveal.length ? reveal : file ? [file] : [];
    if (!query) {
      setSelected(targets);
      anchor.current = targets[0] ?? '';
    }
    const revealActive = targets.some(path => contains(path, file));
    const focus = list.current?.contains(document.activeElement);
    function unfold() {
      const current = items(list.current);
      const closed = current.filter(el => el.dataset.path && el.getAttribute('aria-expanded') === 'false' &&
        (query || (revealActive && contains(pathOf(el), file)) || targets.some(path => path !== pathOf(el) && contains(pathOf(el), path))));
      if (closed.length) {
        closed.forEach(el => expand(el, true));
        frame = requestAnimationFrame(unfold);
      } else if (!query && targets.length) {
        const first = row(targets[0]);
        if (focus) first?.focus({ preventScroll: true });
        first?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
    frame = requestAnimationFrame(unfold);
    return () => cancelAnimationFrame(frame);
  }, [file, reveal, query]);

  function choose(path: string, event: MouseEvent | KeyboardEvent) {
    const order = visible();
    const ctrl = event.ctrlKey || event.metaKey;
    if (event.shiftKey && anchor.current && order.includes(anchor.current)) {
      const a = order.indexOf(anchor.current), b = order.indexOf(path);
      setSelected([...new Set([...(ctrl ? selected : []), ...order.slice(Math.min(a,b), Math.max(a,b)+1).filter(Boolean)])]);
    } else {
      anchor.current = path;
      setSelected(ctrl && path ? selected.includes(path) ? selected.filter(p => p !== path) : [...selected.filter(Boolean), path] : [path]);
    }
  }
  function paste(dir: string) {
    if (!clipboard) return;
    if (transfer(clipboard.paths, dir, !clipboard.cut).length && clipboard.cut) setClipboard(undefined);
  }
  function popup(event: MouseEvent, path: string) {
    const paths = group(path);
    row(path)?.focus();
    if (!selected.includes(path)) { setSelected([path]); anchor.current = path; }
    const commands: MenuState['commands'] = [];
    if (paths.length) commands.push(
      { label: tr('Вырезать', 'Cut'), icon: <Icon name="cut" size={16}/>, action: () => setClipboard({ paths, cut: true }) },
      { label: tr('Копировать', 'Copy'), icon: <Icon name="copy" size={16}/>, action: () => setClipboard({ paths, cut: false }) });
    commands.push({ label: tr('Вставить', 'Paste'), disabled: !clipboard, icon: <Icon name="paste" size={16}/>,
      action: () => paste(folderOf(path)) });
    if (paths.length > 1) commands.push('divider', { label: tr('Удалить', 'Delete'), icon: <Icon name="remove" size={16}/>, action: () => remove(paths) });
    context(event, path, commands, paths.length > 1);
  }
  function keyboard(event: KeyboardEvent<HTMLUListElement>) {
    if (!active) return;
    const el = (event.target as HTMLElement).closest<HTMLElement>('[data-path]');
    if (!el) return;
    const path = pathOf(el);
    const ctrl = event.ctrlKey || event.metaKey;
    const paths = roots(selected.length ? selected : [path]);
    const order = visible();
    const index = order.indexOf(path);
    if (ctrl && event.code === 'KeyA') setSelected(order.filter(Boolean));
    else if (ctrl && event.code === 'KeyF') setFilter('');
    else if (ctrl && event.code === 'KeyV') paste(folderOf(path));
    else if (ctrl && (event.code === 'KeyC' || event.code === 'KeyX') && paths.length)
      setClipboard({ paths, cut: event.code === 'KeyX' });
    else if (event.key === 'Escape') { setClipboard(undefined); setSelected([path]); }
    else if (event.key === 'F2') ask(path ? 'rename' : 'folder', path);
    else if (event.key === 'Delete' && paths.length) remove(paths);
    else if (event.key === 'Enter' && path && !path.endsWith('/')) open(path);
    else if (event.key === 'Enter' && path) expand(el, el.getAttribute('aria-expanded') !== 'true');
    else if (event.key === ' ' && path) choose(path, event);
    else if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? order.length-1 : index + (event.key === 'ArrowDown' ? 1 : -1);
      const target = order[next];
      if (target !== undefined) { row(target)?.focus(); if (!ctrl || event.shiftKey) choose(target, event); }
    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      const rect = el.getBoundingClientRect();
      el.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + 20, clientY: rect.top + 16 }));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function destination(event: DragEvent) {
    const node = (event.target as HTMLElement).closest<HTMLElement>('[data-path]');
    return node ? folderOf(pathOf(node)) : '';
  }
  function dragOver(event: DragEvent) {
    if (!active || !(drag.current || explorerDrop(event.dataTransfer).length || event.dataTransfer.types.includes('Files'))) return;
    event.stopPropagation();
    event.preventDefault();
    const dir = destination(event);
    const invalid = drag.current?.some(path => contains(path, dir));
    event.dataTransfer.dropEffect = invalid ? 'none' : !drag.current || event.ctrlKey || event.metaKey ? 'copy' : 'move';
    setHover(invalid ? undefined : dir);
    const box = event.currentTarget as HTMLElement;
    const rect = box.getBoundingClientRect();
    if (event.clientY < rect.top + 24) box.scrollTop -= 12;
    if (event.clientY > rect.bottom - 24) box.scrollTop += 12;
  }
  function drop(event: DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    const from = drag.current;
    reset();
    if (!active) return;
    const dir = destination(event);
    if (from && event.dataTransfer.types.includes(dragType)) {
      if (!from.some(path => contains(path, dir))) transfer(from, dir, event.ctrlKey || event.metaKey);
    } else external(event.dataTransfer, dir);
  }
  function node(path: string) {
    if (!ids.current.has(path)) ids.current.set(path, ids.current.size + 1);
    return {
      id: ids.current.get(path)!, label: path ? basename(path).replace(/\/$/, '') : folder,
      title: path || folder, 'data-path': path, 'aria-selected': selected.includes(path),
      'aria-current': file && path === file ? 'true' as const : undefined,
      className: [hover === path && 'drop-target', clipboard?.cut && clipboard.paths.includes(path) && 'cut-item'].filter(Boolean).join(' '),
      draggable: active && !!path,
      icon: treeIcon(path),
      onDragStart: (event: DragEvent) => {
        event.stopPropagation();
        if (!path || !active) { event.preventDefault(); return; }
        dragPreview(event);
        drag.current = group(path);
        setSelected(drag.current);
        event.dataTransfer.effectAllowed = 'copyMove';
        event.dataTransfer.setData(dragType, JSON.stringify(drag.current));
      },
      onDragEnd: reset,
      onContextMenu: (event: MouseEvent) => popup(event, path),
    };
  }
  function children(prefix: string): TreeProps['data'] {
    return (branches.get(prefix) ?? []).map(path =>
      path.endsWith('/') ? { ...node(path), children: children(path) } : node(path));
  }
  return <>
    <Frame className="studio-tree-tools">
      <Button disabled={!active} title={tr('Новый файл', 'New file')} onClick={() => ask('file', directory)}><New/></Button>
      <Button disabled={!active} title={tr('Новая папка', 'New folder')} onClick={() => ask('mkdir', directory)}><Icon name="folder" size={16}/></Button>
      <Button title={tr('Найти файл', 'Find file')} active={filter !== undefined} onClick={() => setFilter(filter === undefined ? '' : undefined)}><FileFind/></Button>
      <Button title={tr('Свернуть все папки', 'Collapse folders')} onClick={() => { setFilter(undefined); setEpoch(epoch+1); }}><Icon name="up" size={16}/></Button>
    </Frame>
    {filter !== undefined && <TextInput autoFocus value={filter} placeholder={tr('Найти файл', 'Find file')}
      onChange={event => setFilter(event.target.value)} onKeyDown={event => {
        if (event.key === 'Escape') setFilter(undefined);
        if (event.key === 'Enter') { const first = paths.find(path => !path.endsWith('/') && path.toLowerCase().includes(query ?? '')); if (first) { setFilter(undefined); open(first); } }
      }}/>}
    <Frame className="inset fill studio-files" onContextMenu={(event: MouseEvent) => popup(event, '')}
      onDragOver={dragOver} onDrop={drop} onDragLeave={(event: DragEvent) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setHover(undefined);
      }}>
      <Tree key={epoch} ref={list} aria-multiselectable="true" aria-label={folder} root={node('')} data={children('')}
        onKeyDownCapture={keyboard}
        onKeyUp={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          const el = (event.target as HTMLElement).closest<HTMLElement>('[data-path]');
          if (el) choose(pathOf(el), event);
        }}
        onDoubleClickCapture={event => event.stopPropagation()}
        onClickCapture={event => {
          const el = (event.target as HTMLElement).closest<HTMLElement>('[data-path]');
          if (!el || !active) return;
          const path = pathOf(el);
          const disclosure = el.firstElementChild?.children.length === 3 && event.target === el.firstElementChild.firstElementChild;
          if (disclosure) return;
          event.stopPropagation();
          el.focus();
          choose(path, event);
          if (event.ctrlKey || event.shiftKey || event.metaKey || !path) return;
          if (path.endsWith('/')) { if (event.detail <= 1) expand(el, el.getAttribute('aria-expanded') !== 'true'); }
          else { open(path); if (event.detail <= 1) el.focus(); }
        }}/>
    </Frame>
  </>;
}
