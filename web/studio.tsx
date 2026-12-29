import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Tabs } from '@react95/core/Tabs';
import { Tab } from '@react95/core/Tab';
import { Undo } from '@react95/icons/Undo';
import { Redo } from '@react95/icons/Redo';
import { FileFind } from '@react95/icons/FileFind';
import { StudioTree, treeIcon } from './studio-tree';
import { basename, destinations, planChange, type Change } from './studio-paths';
import { Dropdown } from '@react95/core/Dropdown';
import type { DragEvent, MouseEvent } from 'react';
import { ContextMenu } from './context-menu';
import type { MenuState } from './context-menu';
import { FilePicker, explorerDrop } from './explorer';
import { readDirectory, checkPaths, decodeFile } from './studio-import';
import { TerminalPane } from './panes';
import { DebugDock, type DebugWindow, StudioOutput, LogBuffer, type Preview } from './studio-debug';
import probe from './studio-probe.js?raw';
import { New } from '@react95/icons/New';
import { zipSync, strToU8 } from 'fflate';
import { Button, Frame, PanelToggle, TextInput, TitleBar } from './design';
import { DesktopDialog } from './dialog';
import { Icon } from './icons';
import { request, errorText, rpc, toBase64 } from './api';
import type { InstalledApp } from './api';
import { useUi } from './preferences';
import { runnable } from './studio-modules';
import { monaco, compile, createModel, entryPoint, setEntry } from './studio-editor';
import type { Files, Models } from './studio-editor';
import template from '../store/web-apps-sdk/tools/template/app.tsx?raw';
import html from '../store/web-apps-sdk/tools/template/index.html?raw';
import sdk from '../store/web-apps-sdk/package.json';
import './studio.css';

type Project = { id: string; revision: number; installed: boolean };
type Source = Project & { files: Files };
type Props = { launch: (app: InstalledApp) => void; refresh: () => void; username: string; home: string;
  debuggerWindow: DebugWindow; closeHandler: { current?: (close: () => void) => void } };
const api = <T,>(action: string, values = {}) => request<T>('/api/studio', { ...values, action });

function starter(id: string, username: string): Source {
  const manifest = {
    id, name: id, description: 'Created with CLD/OS Studio', version: '1.0.0', runtime: 2,
    author: { name: username, url: 'https://github.com/' + encodeURIComponent(username) },
    icon: 'HtmlPage', categories: ['Development'], permissions: [],
  };
  return { id, revision: 0, installed: false, files: {
    'index.html': html,
    'app.tsx': "import './style.css';\n" + template,
    'style.css': '#root {\n  display: grid;\n  place-items: center;\n  background: var(--r95-color-material);\n}\n',
    'manifest.json': JSON.stringify(manifest, null, 2),
  } };
}

export default function Studio({ username, home, launch, refresh, closeHandler, debuggerWindow }: Props) {
  const { preferences } = useUi();
  const tr = (ru: string, en: string) => preferences.language === 'ru' ? ru : en;
  const [project, setProject] = useState<Project>({ id: '', revision: 0, installed: false });
  const [projects, setProjects] = useState<string[]>([]);
  const [reveal, setReveal] = useState<string[]>([]);
  const [deleting, setDeleting] = useState<string[]>([]);
  const [file, setFile] = useState('app.tsx');
  const [tabs, setTabs] = useState<string[]>([]);
  const views = useRef(new Map<string, monaco.editor.ICodeEditorViewState>());
  const [files, setFiles] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(true);
  const [output] = useState(() => new LogBuffer());
  const [failed, setFailed] = useState(false);
  const [position, setPosition] = useState('1:1');
  const extra = useRef(new Map<string, Files[string]>());
  const [targetPath, setTargetPath] = useState('');
  const [prompt, setPrompt] = useState<'empty' | 'mkdir' | 'project' | 'file' | 'remove' | 'delete' | 'uninstall' | 'discard' | 'folder' | 'rename' | 'duplicate' | 'import'>();
  const [folders, setFolders] = useState<Record<string, string>>({});
  const folder = folders[project.id] ?? project.id;
  const [menu, setMenu] = useState<MenuState>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const [picker, setPicker] = useState<'directory' | 'zip'>();
  const [width, setWidth] = useState(19);
  const [quick, setQuick] = useState<string>();
  const [highlight, setHighlight] = useState(0);
  const [preview, setPreview] = useState<Preview>();
  useLayoutEffect(() => {
    if (!preview && debuggerWindow.target) debuggerWindow.close();
  }, [preview, debuggerWindow.target]);
  const [terminal, setTerminal] = useState<string>();
  const shell = useRef<string>();
  const pending = useRef<Promise<void>>();
  const closing = useRef(Promise.resolve());
  const [checkout, setCheckout] = useState(0);
  const saved = useRef<Files>({});
  const [, redraw] = useState(0);
  const [sidebar, setSidebar] = useState(true);
  const [problems, setProblems] = useState<monaco.editor.IMarker[]>([]);
  const [outputKey, setOutputKey] = useState(0);
  const [log, setLog] = useState(true);
  const [wrap, setWrap] = useState(true);
  const imported = useRef<Files>();
  const [name, setName] = useState('');
  const [dialogError, setDialogError] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>();
  const root = useRef('');
  const models = useRef<Models>(new Map());
  const originals = useRef(new WeakMap<monaco.editor.ITextModel, string>());
  const saveAction = useRef<(run: boolean) => void>(() => {});
  const ready = !!project.id && !busy;

  function report(message: string, error = false) {
    setOutputKey(key => key + 1);
    output.push(error ? 'error' : 'build', message);
    setFailed(error);
    if (error) setLog(true);
  }
  function select(path: string) {
    const instance = editor.current;
    const previous = instance?.getModel();
    if (previous && previous !== models.current.get(path)) {
      const state = instance?.saveViewState();
      if (state) views.current.set(previous.uri.path, state);
    }
    const model = models.current.get(path);
    if (model !== previous) {
      instance?.setModel(model ?? null);
      if (model) instance?.restoreViewState(views.current.get(model.uri.path) ?? null);
    }
    setReveal(path ? [path] : []);
    setFile(path);
    if (path) {
      setTabs(current => current.includes(path) ? current : [...current, path]);
      instance?.focus();
    }
  }
  function closeTab(path: string) {
    const index = tabs.indexOf(path);
    const rest = tabs.filter(tab => tab !== path);
    setTabs(rest);
    if (file === path) select(rest[index] ?? rest.at(-1) ?? '');
  }
  function modified(path: string) {
    const model = models.current.get(path);
    const value = model ? originals.current.get(model) ?? model.getValue(undefined, true) : extra.current.get(path);
    return value !== saved.current[path];
  }
  function addModel(path: string, text: Files[string]) {
    if (path.endsWith('/') || typeof text !== 'string') {
      extra.current.set(path, text);
      return;
    }
    const model = createModel(root.current, path, text);
    originals.current.set(model, text);
    model.onDidChangeContent(() => {
      originals.current.delete(model);
      redraw(previous => previous + 1);
      setDirty(true);
    });
    models.current.set(path, model);
  }
  function show(source: Source) {
    releaseTerminal();
    setPreview(undefined);
    output.clear();
    saved.current = source.files;
    // Recreated models start at version 1. Never let the TS worker reuse a different project's output.
    root.current = '/project/' + crypto.randomUUID() + '/';
    setProblems([]);
    views.current.clear();
    setTabs([]);
    editor.current?.setModel(null);
    models.current.forEach(model => model.dispose());
    models.current.clear();
    extra.current.clear();
    for (const [path, text] of Object.entries(source.files)) addModel(path, text);
    setFiles(Object.keys(source.files));
    setProject({ id: source.id, revision: source.revision, installed: source.installed });
    setDirty(false);
    const entry = entryPoint(models.current);
    select(models.current.has(entry) ? entry : models.current.keys().next().value ?? '');
    report(tr('F5 — установить и запустить. Ctrl+S — сохранить проект.', 'F5 to install and run. Ctrl+S to save the project.'));
  }
  useEffect(() => {
    let active = true;
    const instance = monaco.editor.create(host.current!, {
      model: null, dragAndDrop: true, automaticLayout: true, minimap: { enabled: false }, fontSize: 14,
      fontFamily: 'Consolas, monospace', lineNumbersMinChars: 3, scrollBeyondLastLine: false,
      padding: { top: 8 }, tabSize: 2, wordWrap: 'on', fixedOverflowWidgets: true,
    });
    editor.current = instance;
    const diagnostics = monaco.editor.onDidChangeMarkers(() => {
      if (active) setProblems(monaco.editor.getModelMarkers({}).filter(marker =>
        marker.severity >= monaco.MarkerSeverity.Warning &&
        models.current.get(marker.resource.path.slice(root.current.length))?.uri.toString() === marker.resource.toString()));
    });
    instance.onDidChangeCursorPosition(({ position }) => setPosition(position.lineNumber + ':' + position.column));
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveAction.current(false));
    instance.addCommand(monaco.KeyCode.F5, () => saveAction.current(true));
    void api<(Project & { folder: string })[]>('list').then(async rows => {
      if (!active) return;
      setFolders(Object.fromEntries(rows.map(row => [row.id, row.folder])));
      setProjects(rows.map(row => row.id));
      const source = rows.length ? await api<Source>('open', { id: rows[0].id }) : starter('my-app', username);
      if (active) show(source);
    }).catch(error => report(errorText(error), true)).finally(() => setBusy(false));
    return () => {
      active = false;
      releaseTerminal();
      diagnostics.dispose();
      instance.dispose();
      models.current.forEach(model => model.dispose());
      models.current.clear();
    };
  }, []);
  useEffect(() => {
    const dark = preferences.theme === 'dark';
    monaco.editor.defineTheme('cld95', {
      base: dark ? 'vs-dark' : 'vs', inherit: true, rules: [],
      colors: { 'editor.selectionBackground': dark ? '#405886' : '#accfff',
        'editor.inactiveSelectionBackground': dark ? '#37455b' : '#d4e5fa', 'editorGutter.background': dark ? '#343744' : '#e5e5e5',
        'editor.lineHighlightBackground': dark ? '#242939' : '#f2f6ff' },
    });
    monaco.editor.setTheme('cld95');
  }, [preferences.theme]);

  useLayoutEffect(() => {
    const pane = host.current?.parentElement;
    if (!pane) return;
    const revealActive = () => pane.querySelector('.studio-tabs [aria-selected="true"]')?.parentElement
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const observer = new ResizeObserver(revealActive);
    observer.observe(pane);
    const selected = pane.querySelector('.studio-tabs [aria-selected=true]');
    if (selected) observer.observe(selected);
    return () => observer.disconnect();
  }, [file, preferences.text]);
  function snapshot() {
    const result: Files = Object.assign(Object.create(null), Object.fromEntries(extra.current));
    for (const [path, model] of models.current) {
      result[path] = originals.current.get(model) ?? model.getValue(undefined, true);
    }
    return result;
  }
  async function perform(task: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    editor.current?.updateOptions({ readOnly: true });
    try { await task(); }
    catch (error) {
      if (prompt && prompt !== 'uninstall' && prompt !== 'delete') setDialogError(errorText(error));
      else { ask(undefined); report(errorText(error), true); }
    }
    finally { setBusy(false); editor.current?.updateOptions({ readOnly: false }); }
  }
  function releaseTerminal() {
    setCheckout(n => n + 1);
    const opening = pending.current;
    pending.current = undefined;
    const id = shell.current;
    shell.current = undefined;
    setTerminal(undefined);
    if (opening) closing.current = opening.catch(() => {});
    else if (id) closing.current = closeShell(id);
  }

  async function closeShell(id: string) {
    await rpc('terminal', { action: 'studio-close', id }, true).catch(() => {});
  }

  async function sync() {
    if (!shell.current) return;
    const before = snapshot();
    const merged = await rpc<Files>('terminal', { action: 'studio-sync', id: shell.current, files: before });
    const paths = Object.keys(merged);
    const changes = [...new Set([...Object.keys(before), ...paths])].filter(path =>
      JSON.stringify(merged[path]) !== JSON.stringify(before[path]));
    if (!changes.length) return;
    for (const path of changes) {
      const model = models.current.get(path);
      const data = merged[path];
      if (model && typeof data === 'string') model.setValue(data);
      else {
        if (file === path) editor.current?.setModel(null);
        model?.dispose();
        models.current.delete(path);
        extra.current.delete(path);
        if (data !== undefined) addModel(path, data);
      }
    }
    setFiles(paths);
    setTabs(current => current.filter(path => paths.includes(path)));
    if (changes.includes(file)) select(paths.includes(file) ? file : tabs.find(path => paths.includes(path)) ?? '');
    setDirty(true);
    return true;
  }

  // Serialise checkouts: the worker reuses a live shell for the same project.
  function warmTerminal(): Promise<void> {
    if (pending.current) return pending.current;
    if (shell.current) return Promise.resolve();
    const files = snapshot();
    const task = closing.current.then(async () => {
      if (pending.current !== task) return;
      const id = await rpc<string>('terminal', { action: 'studio-open', folder, project: project.id, files });
      if (pending.current !== task) return closeShell(id);
      shell.current = id;
      setTerminal(id);
    }).finally(() => { if (pending.current === task) pending.current = undefined; });
    pending.current = task;
    return task;
  }

  useEffect(() => {
    if (checkout && project.id) void warmTerminal().catch(() => {}); // Retry visibly on tab activation.
  }, [checkout, project.id, folder]);

  async function openTerminal() {
    if (pending.current) await pending.current;
    if (shell.current) {
      await sync();
      if (await rpc<boolean>('terminal', { action: 'studio-active', id: shell.current })) return;
      releaseTerminal();
    }
    await warmTerminal().catch(error => {
      if (errorText(error).includes("'id'")) throw new Error(tr('Выйдите через Пуск и войдите снова для обновления терминала.',
        'Sign out from Start and sign in again to update the terminal.'));
      throw error;
    });
    await sync();
  }

  function debug() {
    if (!ready) return;
    void perform(async () => {
      await sync();
      const files = snapshot();
      const bundle = await compile(models.current, files);
      const raw = files['manifest.json'];
      const documents = typeof raw === 'string' && JSON.parse(raw.replace(/^\uFEFF/, '')).permissions?.includes('documents') === true;
      report(tr('Запуск отладки', 'Starting debug session') + ' — ' + folder);
      setLog(true);
      setPreview({ ...bundle, js: probe + '\n' + bundle.js, documents, id: crypto.randomUUID() });
    });
  }

  async function save(run: boolean | 'install') {
    if (!project.id) return;
    await sync();
    report(run ? tr('Сборка…', 'Building…') : tr('Сохранение…', 'Saving…'));
    const files = snapshot();
    const bundle = run ? await compile(models.current, files) : undefined;
    const result = await api<Project & { app?: InstalledApp }>(run ? 'install' : 'save', { ...project, files, bundle });
    setProject({ id: project.id, revision: result.revision, installed: result.installed });
    setProjects(current => Array.from(new Set([...current, project.id])).sort());
    setDirty(false);
    report(result.app ? tr('Установлено в «Программы»', 'Installed in Programs') + ' — ' + result.app.name
      : tr('Проект сохранён', 'Project saved'));
    saved.current = files;
    if (result.app) { refresh(); if (run === true) launch(result.app); }
    return result;
  }
  saveAction.current = run => { if (!prompt && ready) void perform(() => save(run)); };
  useEffect(() => {
    closeHandler.current = close => {
      if (busy) return;
      if (!dirty && !shell.current) close();
      else void perform(async () => { if (dirty || await sync()) await save(false); close(); });
    };
    return () => { closeHandler.current = undefined; };
  });
  async function switchTo(id: string) {
    if (dirty || await sync()) await save(false);
    show(await api<Source>('open', { id }));
  }
  function ask(action: typeof prompt, target = '') {
    setDialogError('');
    setDeleting([]);
    setPrompt(action);
    setTargetPath(target);
    const path = target.replace(/\/$/, '');
    setName(action === 'folder' ? folder : action === 'rename' ? path :
      action === 'duplicate' ? path.replace(/(\.[^./]+)?$/, '-copy$1') :
      action === 'file' || action === 'mkdir' ? target : '');
  }

  function chooseEntry(path: string) {
    const page = models.current.get('index.html');
    const text = setEntry(page?.getValue() ?? html, path);
    if (page) page.setValue(text);
    else {
      addModel('index.html', text);
      setFiles(Object.keys(snapshot()));
    }
    setDirty(true);
    report(tr('Точка входа — ', 'Entry point — ') + path);
  }

  function remove(paths: string[]) {
    ask('remove', paths[0]);
    setDeleting(paths);
  }

  function apply(changes: Change[], copy = false) {
    const { next, additions, removals, revisions, map } = planChange(snapshot(), changes, copy);
    const entry = entryPoint(models.current);
    const current = map(file);
    if (current !== file) {
      const state = editor.current?.saveViewState();
      if (state) views.current.set(root.current + file, state);
      editor.current?.setModel(null);
    }
    for (const path of removals) {
      models.current.get(path)?.dispose();
      models.current.delete(path);
      extra.current.delete(path);
      const state = views.current.get(root.current + path);
      if (state && map(path)) views.current.set(root.current + map(path), state);
      views.current.delete(root.current + path);
    }
    setTabs(current => current.map(map).filter(Boolean));
    for (const [path, data] of Object.entries(additions)) addModel(path, data);
    for (const [path, text] of revisions) models.current.get(path)?.setValue(text);
    setFiles(next);
    if (entry && map(entry) !== entry && runnable.test(map(entry)) && (models.current.has('index.html') || entryPoint(models.current) !== map(entry)))
      chooseEntry(map(entry));
    if (current !== file) select(current || tabs.map(map).find(Boolean) || '');
    setReveal(changes.map(change => change.to).filter(Boolean));
    setSidebar(true);
    setDirty(true);
  }

  function transfer(paths: string[], directory: string, copy: boolean) {
    try {
      const changes = destinations(files, paths, directory, copy);
      if (!changes.length) return [];
      apply(changes, copy);
      report((copy ? tr('Скопировано', 'Copied') : tr('Перемещено', 'Moved')) + ' · ' + changes.length + ' → ' + (directory || folder));
      return changes.map(change => change.to);
    } catch (error) {
      report(errorText(error), true);
      return [];
    }
  }

  function modify(action: 'mkdir' | 'file' | 'duplicate' | 'rename' | 'remove', value: string) {
    if (action === 'remove') {
      apply((deleting.length ? deleting : [targetPath]).map(from => ({ from, to: '' })));
      return;
    }
    const creating = action === 'mkdir' || action === 'file';
    const directory = action === 'mkdir' || (!creating && targetPath.endsWith('/'));
    const dest = directory ? value.replace(/\/$/, '') + '/' : value;
    if (action === 'rename' && dest === targetPath) return;
    if (creating) {
      if (directory !== dest.endsWith('/')) throw new Error(tr('Недопустимый путь', 'Invalid path'));
      if (files.some(path => path === dest || (directory && path.startsWith(dest))))
        throw new Error(tr('Такое имя уже занято.', 'That name is already in use.'));
      checkPaths([...files, dest]);
      addModel(dest, dest === 'index.html' ? html : dest.endsWith('.json') ? '{}' : '');
      setFiles([...files, dest]);
      setReveal([dest]);
      setSidebar(true);
      setDirty(true);
    } else apply([{ from: targetPath, to: dest }], action === 'duplicate');
    if (!directory) select(dest);
  }
  const occupied = (id: string) => projects.includes(id) || Object.values(folders).includes(id) || (dirty && project.id === id);
  async function importProject(files: Files, id: string) {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(id) || occupied(id))
      throw new Error(tr('Укажите свободный ID проекта', 'Choose an unused project ID'));
    if (dirty || await sync()) await save(false);
    const result = await api<Project>('save', { id, files, revision: 0 });
    setProjects(current => [...current, id].sort());
    show({ ...result, id, files });
    imported.current = undefined;
    setSidebar(true);
  }
  async function openProject(read: () => Promise<Files>) {
    setPicker(undefined);
    setLog(true);
    await perform(async () => {
      report(tr('Открытие проекта…', 'Opening project…'));
      const files = await read();
      let id = '';
      try {
        const raw = files['manifest.json'];
        if (typeof raw === 'string') id = JSON.parse(raw.replace(/^\uFEFF/, '')).id;
      } catch { /* Draft projects can contain incomplete JSON. */ }
      if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(id)) id = '';
      if (!id || occupied(id)) {
        imported.current = files;
        ask('import');
        setName(id ? id.slice(0, 58) + '-copy' : '');
        report(id ? tr('Проект с таким ID уже существует.', 'Project ID already exists.') : tr('Введите ID проекта', 'Enter a project ID'));
      } else await importProject(files, id);
    });
  }
  async function confirm() {
    const value = name.trim();
    if (prompt === 'folder') {
      const current = dirty || shell.current || !project.revision ? await save(false) : project;
      const result = await api<{ revision: number; folder: string }>('rename', {
        id: project.id, revision: current!.revision, folder: value,
      });
      releaseTerminal();
      setFolders(map => ({ ...map, [project.id]: result.folder }));
      setProject(prev => ({ ...prev, revision: result.revision }));
      report(tr('Папка переименована', 'Folder renamed'));
    } else if (prompt === 'import') {
      await importProject(imported.current!, value);
    } else if (prompt === 'discard') {
      show(project.revision ? await api<Source>('open', { id: project.id }) : starter(project.id, username));
    } else if (prompt === 'project' || prompt === 'empty') {
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(value) || occupied(value) || project.id === value)
        throw new Error(tr('Укажите уникальный ID из a–z, 0–9 и дефисов', 'Choose a unique ID using a–z, 0–9 and hyphens'));
      if (dirty || await sync()) await save(false);
      const initial = starter(value, username);
      if (prompt === 'empty') initial.files = {};
      const saved = await api<Project>('save', { id: value, revision: 0, files: initial.files });
      setProjects(current => [...current, value].sort());
      show({ ...initial, ...saved });
      setSidebar(true);
    } else if (prompt === 'delete') {
      const remaining = projects.filter(id => id !== project.id);
      const next = remaining.length ? await api<Source>('open', { id: remaining[0] }) :
        starter(project.id === 'my-app' ? 'new-app' : 'my-app', username);
      if (project.revision) await api('delete', project);
      setProjects(remaining);
      setFolders(current => { const copy = { ...current }; delete copy[project.id]; return copy; });
      show(next);
      refresh();
      report(tr('Проект удалён', 'Project deleted'));
    } else if (prompt === 'uninstall') {
      const result = await api<Project>('uninstall', project);
      setProject({ ...project, revision: result.revision, installed: false });
      refresh();
      report(tr('Приложение удалено, проект сохранён', 'Application uninstalled. Project retained.'));
    } else if (prompt) modify(prompt, value);
    ask(undefined);
  }
  function exportProject() {
    const sources = snapshot();
    if (!Object.hasOwn(sources, 'index.html') && Object.hasOwn(sources, 'app.tsx')) sources['index.html'] = html;
    const zip = zipSync(Object.fromEntries(Object.entries(sources).map(([path, text]) => [path, typeof text === 'string' ? strToU8(text) : Uint8Array.from(atob(text.base64), c => c.charCodeAt(0))])));
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([new Uint8Array(zip)], { type: 'application/zip' }));
    link.download = project.id + '.zip';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  const choices = Array.from(new Set([project.id, ...projects]));
  const active = ready && !prompt && !picker;
  const title = prompt === 'mkdir' ? tr('Путь к папке', 'Folder path')
    : prompt === 'project' || prompt === 'empty' ? tr('ID проекта', 'Project ID')
    : prompt === 'folder' ? tr('Имя папки проекта', 'Project folder name')
    : prompt === 'import' ? tr('ID для копии проекта', 'ID for the project copy')
    : prompt === 'rename' ? tr('Новый путь', 'New path')
    : prompt === 'duplicate' ? tr('Имя копии', 'Copy name')
    : prompt === 'file' ? tr('Имя файла', 'File name')
    : prompt === 'remove' && deleting.length > 1 ? tr('Удалить выбранные элементы и их содержимое?', 'Delete selected items and their contents?') + ' (' + deleting.length + ')'
    : prompt === 'remove' ? (targetPath.endsWith('/') ? tr('Удалить папку со всем содержимым', 'Delete folder and its contents') : tr('Удалить файл', 'Delete file')) + ' «' + targetPath + '»?'
    : tr('Отменить несохранённые изменения?', 'Discard unsaved changes?');
  const input = prompt !== 'remove' && prompt !== 'discard';
  type Commands = MenuState['commands'];
  const newFile = { label: tr('Новый файл…', 'New file…'), icon: <New/>, action: () => ask('file') };
  const newFolder = { label: tr('Новая папка…', 'New folder…'), icon: <Icon name="folder" size={16}/>, action: () => ask('mkdir') };
  const renameFolder = { label: tr('Переименовать папку проекта…', 'Rename project folder…'),
    icon: <Icon name="rename" size={16}/>, action: () => ask('folder') };
  const exportZip = { label: tr('Экспорт в ZIP…', 'Export ZIP…'), icon: <Icon name="archive" size={16}/>, action: exportProject };
  function fileActions(path: string): Commands {
    return [
      ...(runnable.test(path) && models.current.has(path) ? [{ label: tr('Сделать точкой входа', 'Set as entry point'),
        action: () => chooseEntry(path) }] : []),
      { label: tr('Закрыть вкладку', 'Close tab'), disabled: !tabs.includes(path), action: () => closeTab(path) },
      { label: tr('Создать копию…', 'Duplicate…'), icon: <Icon name="copy" size={16}/>, action: () => { select(path); ask('duplicate', path); } },
      'divider',
      { label: tr('Переименовать файл…', 'Rename file…'), icon: <Icon name="rename" size={16}/>, action: () => { select(path); ask('rename', path); } },
      { label: tr('Удалить файл', 'Delete file'), icon: <Icon name="remove" size={16}/>, action: () => { select(path); ask('remove', path); } },
    ];
  }
  function context(event: MouseEvent, path = '', extra: Commands = [], multiple = false) {
    event.stopPropagation();
    event.preventDefault();
    if (!active) return;
    const commands: Commands = !path ? [newFile, newFolder, renameFolder, 'divider', exportZip] :
      !path.endsWith('/') ? [{ label: tr('Открыть', 'Open'), action: () => select(path) }, ...fileActions(path)] : [
        { ...newFile, action: () => ask('file', path) },
        { ...newFolder, action: () => ask('mkdir', path) },
        'divider',
        { label: tr('Переименовать…', 'Rename…'), icon: <Icon name="rename" size={16}/>, action: () => ask('rename', path) },
        { label: tr('Создать копию…', 'Duplicate…'), icon: <Icon name="copy" size={16}/>, action: () => ask('duplicate', path) },
        { label: tr('Удалить', 'Delete'), icon: <Icon name="remove" size={16}/>, action: () => ask('remove', path) },
      ];
    setMenu({ title: path || folder, x: event.clientX, y: event.clientY,
      commands: multiple ? extra : extra.length ? [...commands, 'divider', ...extra] : commands });
  }
  function edit(command: string) {
    editor.current?.focus();
    editor.current?.trigger('menu', command, undefined);
  }
  function revealFolder(path: string) {
    setSidebar(true);
    setReveal([path]);
  }
  function jump(marker: monaco.editor.IMarker) {
    const path = marker.resource.path.slice(root.current.length);
    if (!models.current.has(path)) return;
    select(path);
    editor.current?.setPosition({ lineNumber: marker.startLineNumber, column: marker.startColumn });
    editor.current?.revealLineInCenter(marker.startLineNumber);
  }
  const language = models.current.get(file)?.getLanguageId() ?? '';
  const crumbs = file ? file.split('/') : [];
  const matches = quick === undefined ? [] : files.filter(path => !path.endsWith('/') &&
    path.toLowerCase().includes(quick.trim().toLowerCase())).sort((a, b) =>
      Number(basename(b).toLowerCase().startsWith(quick.toLowerCase())) -
      Number(basename(a).toLowerCase().startsWith(quick.toLowerCase())) || a.localeCompare(b));
  useLayoutEffect(() => {
    if (quick !== undefined) host.current?.closest('.studio-pane')?.querySelector('.studio-matches [aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [quick, highlight]);
  function quickOpen() {
    setQuick('');
    setHighlight(0);
  }
  function finishQuick(path?: string) {
    setQuick(undefined);
    if (path) select(path);
    else editor.current?.focus();
  }
  const menus: [string, Commands][] = [
    [tr('Файл', 'File'), [
      { label: tr('Новый проект…', 'New project…'), action: () => ask('project') },
      { label: tr('Пустой проект…', 'Empty project…'), action: () => ask('empty') },
      newFile, newFolder, 'divider',
      { label: tr('Открыть файл', 'Open file'), children: files.filter(path => !path.endsWith('/')).map(path => ({label: path, action: () => select(path)})) },
      { label: tr('Открыть папку…', 'Open folder…'), icon: <Icon name="folderOpen" size={16}/>, action: () => setPicker('directory') },
      { label: tr('Открыть ZIP…', 'Open ZIP…'), icon: <Icon name="archive" size={16}/>, action: () => setPicker('zip') },
      'divider', { label: tr('Сохранить проект    Ctrl+S', 'Save project    Ctrl+S'), icon: <Icon name="disk" size={16}/>, action: () => saveAction.current(false) },
      exportZip, { label: tr('Отменить изменения…', 'Discard changes…'), disabled: !dirty, action: () => ask('discard') },
      ...(file ? ['divider' as const, ...fileActions(file)] : []),
    ]],
    [tr('Правка', 'Edit'), [
      { label: tr('Отменить', 'Undo'), action: () => edit('undo') }, { label: tr('Повторить', 'Redo'), action: () => edit('redo') }, 'divider',
      { label: tr('Найти…', 'Find…'), action: () => edit('actions.find') },
      { label: tr('Заменить…', 'Replace…'), action: () => edit('editor.action.startFindReplaceAction') },
      { label: tr('Выделить всё', 'Select all'), action: () => edit('editor.action.selectAll') },
    ]],
    [tr('Вид', 'View'), [
      { label: tr('Перейти к файлу…    Alt+P', 'Go to file…    Alt+P'), action: quickOpen },
      { label: sidebar ? tr('Скрыть дерево файлов', 'Hide file tree') : tr('Показать дерево файлов', 'Show file tree'), action: () => setSidebar(!sidebar) },
      { label: log ? tr('Скрыть вывод', 'Hide output') : tr('Показать вывод', 'Show output'), action: () => setLog(!log) },
      { label: wrap ? tr('Отключить перенос строк', 'Disable word wrap') : tr('Переносить строки', 'Enable word wrap'),
        action: () => { editor.current?.updateOptions({ wordWrap: wrap ? 'off' : 'on' }); setWrap(!wrap); } },
    ]],
    [tr('Проект', 'Project'), [
      { label: tr('Запуск', 'Run'), icon: <Icon name="run" size={16}/>, children: [
        { label: tr('Отладка', 'Debug'), action: debug },
        { label: tr('Установить', 'Install'), action: () => void perform(() => save('install')) },
        { label: tr('Установить и запустить    F5', 'Install and run    F5'), icon: <Icon name="run" size={16}/>, action: () => { setLog(true); saveAction.current(true); } },
        { label: tr('Деинсталлировать', 'Uninstall'), disabled: !project.installed, action: () => ask('uninstall') },
      ] },
      'divider', renameFolder,
      { label: tr('Удалить проект…', 'Delete project…'), icon: <Icon name="remove" size={16}/>, action: () => ask('delete') },
    ]],
  ];
  function external(data: DataTransfer, directory: string) {
    if (!active) return;
    const entries = explorerDrop(data);
    const dropped = Array.from(data.files);
    const zip = dropped[0];
    if (!entries.length && !zip) return;
    if (entries.length || directory || dropped.length > 1 || !/\.zip$/i.test(zip.name)) {
      void perform(async () => {
        if (dropped.reduce((n, item) => n + item.size, 0) > 2097152) throw new Error('Files exceed 2 MiB');
        const imported: Files = entries.length ? await readDirectory('', entries) : Object.create(null);
        if (!entries.length) {
          checkPaths(dropped.map(item => item.name));
          for (const item of dropped) imported[item.name] = decodeFile(new Uint8Array(await item.arrayBuffer()));
        }
        const additions = Object.entries(imported).map(([name, data]) => [directory + name, data] as const);
        if (!additions.length) throw new Error(tr('Нет файлов для импорта', 'No files to import'));
        const names = additions.map(([path]) => path);
        checkPaths([...files, ...names]);
        const merged = Object.assign(snapshot(), Object.fromEntries(additions));
        if (new TextEncoder().encode(JSON.stringify(merged)).length > 2097152) throw new Error('Project exceeds 2 MiB');
        for (const [path, data] of additions) addModel(path, data);
        setFiles(Object.keys(merged));
        setDirty(true);
        if (!names[0].endsWith('/')) select(names[0]);
        setReveal(names.filter(path => !path.slice(directory.length).replace(/\/$/, '').includes('/')));
      });
      return;
    }
    if (zip.size > 4194304) return report(tr('Выберите ZIP до 4 МиБ', 'Choose a ZIP up to 4 MiB'), true);
    void openProject(async () => api<Files>('unpack', { archive: toBase64(new Uint8Array(await zip.arrayBuffer())) }));
  }
  return <Frame className="studio-pane pane" onKeyDownCapture={(event: React.KeyboardEvent) => {
    if (active && (event.ctrlKey || event.metaKey) && event.code === 'KeyS' &&
        !(event.target as HTMLElement).closest('.studio-editor, .terminal')) {
      event.preventDefault();
      event.stopPropagation();
      saveAction.current(false);
    }
    if (active && event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyP') {
      event.preventDefault();
      event.stopPropagation();
      quickOpen();
    }
  }} onDragOver={(event: DragEvent) => {
    if (explorerDrop(event.dataTransfer).length || event.dataTransfer.types.includes('Files')) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    }
  }} onDrop={(event: DragEvent) => {
    if (!explorerDrop(event.dataTransfer).length && !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    external(event.dataTransfer, '');
  }}>
    <Frame className="explorer-menubar studio-menubar" role="menubar">
      {menus.map(([label, commands]) => <Button key={label} disabled={!active} aria-haspopup="menu" aria-expanded={menu?.title === label}
        onClick={event => {
          const box = event.currentTarget.getBoundingClientRect();
          setMenu({ title: label, x: box.left, y: box.bottom, commands });
        }}>{label}</Button>)}
    </Frame>
    <Frame className="studio-toolbar" role="toolbar" aria-label={tr('Инструменты', 'Tools')}>
      <Button disabled={!active} title={newFile.label} onClick={newFile.action}><New/></Button>
      <Button disabled={!active} title={tr('Открыть папку', 'Open folder')} onClick={() => setPicker('directory')}>{treeIcon('')}</Button>
      <Button disabled={!active} title={tr('Сохранить проект', 'Save project') + ' (Ctrl+S)'} onClick={() => saveAction.current(false)}><Icon name="disk" size={16}/></Button>
      <Frame className="studio-divider"/>
      <Button disabled={!active || !language} title={tr('Отменить', 'Undo') + ' (Ctrl+Z)'} onClick={() => edit('undo')}><Undo/></Button>
      <Button disabled={!active || !language} title={tr('Повторить', 'Redo') + ' (Ctrl+Y)'} onClick={() => edit('redo')}><Redo/></Button>
      <Button disabled={!active || !language} title={tr('Найти', 'Find') + ' (Ctrl+F)'} onClick={() => edit('actions.find')}><FileFind/></Button>
      <Frame className="studio-divider"/>
      <Button disabled={!active} className="studio-run" title={tr('Установить и запустить', 'Install and run') + ' (F5)'}
        onClick={() => { setLog(true); saveAction.current(true); }}><Icon name="run" size={16}/><span>{tr('Запуск', 'Run')} (F5)</span></Button>
      <Button disabled={!active} title={tr('Отладка', 'Debug')} onClick={debug}><Icon name="processes" size={16}/><span>{tr('Отладка', 'Debug')}</span></Button>
      <Frame className="studio-spacer"/>
      <PanelToggle active={sidebar} title={tr('Дерево проекта', 'Project tree')} onClick={() => setSidebar(!sidebar)}><Icon name="explorer" size={16}/></PanelToggle>
      <PanelToggle active={log} title={tr('Вывод', 'Output')} onClick={() => setLog(!log)}><Icon name="log" size={16}/></PanelToggle>
    </Frame>
    {quick !== undefined && <Frame className="studio-quick" boxShadow="$out" bgColor="$material"
      onBlur={(event: React.FocusEvent) => { if (!event.currentTarget.contains(event.relatedTarget)) setQuick(undefined); }}>
      <TextInput autoFocus fullWidth value={quick} placeholder={tr('Имя или путь к файлу', 'File name or path')}
        onChange={event => { setQuick(event.target.value); setHighlight(0); }}
        onKeyDown={event => {
          if (!['Escape','ArrowDown','ArrowUp','Enter'].includes(event.key)) return;
          event.stopPropagation();
          event.preventDefault();
          if (event.key === 'Escape') finishQuick();
          if (event.key === 'Enter' && matches[highlight]) finishQuick(matches[highlight]);
          if (matches.length && event.key.startsWith('Arrow'))
            setHighlight((highlight + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
        }}/>
      <Frame className="inset studio-matches" role="listbox" aria-label={tr('Файлы проекта', 'Project files')}>
        {!matches.length && tr('Файлы не найдены', 'No files found')}
        {matches.map((path, i) => <Button key={path} role="option" aria-selected={highlight === i} tabIndex={-1}
          onMouseDown={event => event.preventDefault()} onClick={() => finishQuick(path)}>
          {treeIcon(path)}{path}
        </Button>)}
      </Frame>
    </Frame>}
    <ContextMenu menu={menu} close={closeMenu}/>
    {picker && <FilePicker home={home} picker={{ id: 'studio-' + picker, directory: picker === 'directory',
      title: picker === 'directory' ? tr('Открыть папку проекта', 'Open project folder') : tr('Открыть ZIP', 'Open ZIP'),
      filters: picker === 'zip' ? [['ZIP', [[0, '*.zip']]]] : undefined, cancel: () => setPicker(undefined),
      choose: ([path]) => openProject(async () => picker === 'directory' ? readDirectory(path) :
        api<Files>('unpack', { archive: await rpc<string>('files', { action: 'read', path }) })),
    }}/> }
    <DesktopDialog close={() => ask(undefined)} request={prompt === 'delete' ? {
      title: tr('Удаление проекта', 'Delete project'),
      message: tr('Удалить проект «' + folder + '» и все его исходники без возможности восстановления?',
        'Permanently delete the project “' + folder + '” and all its source files?') +
        (project.installed ? tr(' Установленная сборка тоже будет удалена.', ' The installed build will also be removed.') : ''),
      confirmText: tr('Удалить', 'Delete'), confirm: () => void perform(confirm),
    } : prompt === 'uninstall' ? {
      title: tr('Удаление приложения', 'Uninstall application'),
      message: tr(`Удалить «${project.id}» из «Программ»? Исходники останутся в CLD/OS Studio.`,
        `Remove “${project.id}” from Programs? The source files will stay in CLD/OS Studio.`),
      confirmText: tr('Удалить', 'Uninstall'), confirm: () => void perform(confirm),
    } : undefined}/>
    {prompt && prompt !== 'uninstall' && prompt !== 'delete' && <DesktopDialog close={() => { if (!busy) ask(undefined); }} request={{
      title: prompt === 'mkdir' ? tr('Новая папка', 'New folder')
        : prompt === 'empty' ? tr('Пустой проект', 'Empty project')
        : prompt === 'file' ? tr('Новый файл', 'New file')
        : prompt === 'rename' ? tr('Переименование', 'Rename')
        : prompt === 'duplicate' ? tr('Копирование', 'Duplicate')
        : prompt === 'folder' ? tr('Переименование папки', 'Rename folder')
        : prompt === 'project' ? tr('Новый проект', 'New project')
        : prompt === 'import' ? tr('Импорт проекта', 'Import project') : 'CLD/OS Studio',
      hideActions: true,
      children: <form className="dialog-form studio-dialog" onSubmit={event => {
        event.preventDefault();
        event.stopPropagation();
        void perform(confirm);
      }}>
        {input ? <label>{title}
          <TextInput autoFocus fullWidth id="studio-name" value={name} readOnly={busy}
            placeholder={prompt === 'file' ? 'Panel.tsx' : folder} onFocus={event => {
              if (prompt === 'file' || prompt === 'mkdir') event.target.setSelectionRange(name.length, name.length);
              else event.target.select();
            }}
            onChange={event => { setName(event.target.value); setDialogError(''); }}/>
        </label> : <div>{title}</div>}
        {dialogError && <div role="alert">{dialogError}</div>}
        <Frame className="dialog-actions">
          <Button type="submit" disabled={busy || (input && !name.trim())}>OK</Button>
          <Button autoFocus={!input} disabled={busy} onClick={() => ask(undefined)}>{tr('Отмена', 'Cancel')}</Button>
        </Frame>
      </form>,
    }}/>}
    <Frame onKeyDown={(event: React.KeyboardEvent) => {
      if (!active || !(event.target as HTMLElement).closest('.studio-side')) return;
      if (event.key === 'F5' || (event.ctrlKey || event.metaKey) && event.code === 'KeyS') {
        event.preventDefault();
        event.stopPropagation();
        saveAction.current(event.key === 'F5');
      }
    }} className={['studio-layout fill', !sidebar && 'studio-solo', preview && !debuggerWindow.target && 'studio-debugging'].filter(Boolean).join(' ')} style={{ '--tree-width': width + '%' } as React.CSSProperties}>
      {sidebar && <Frame className="studio-side">
        <Frame className="studio-project-heading">{tr('Проект', 'Project')}
          <TitleBar.Close aria-label={tr('Скрыть дерево', 'Hide tree')} onClick={() => setSidebar(false)}/>
        </Frame>
        <Dropdown aria-label={tr('Проект', 'Project')} disabled={!active} value={folder} options={choices.map(id => folders[id] ?? id)}
          onChange={event => { const id = choices[event.currentTarget.selectedIndex]; if (id) void perform(() => switchTo(id)); }}/>
        <Frame role="separator" aria-orientation="vertical" aria-label={tr('Ширина дерева', 'Tree width')}
          className="studio-split" tabIndex={0} aria-valuenow={width} aria-valuemin={12} aria-valuemax={70}
          onDoubleClick={() => setWidth(19)}
          onKeyDown={(event: React.KeyboardEvent) => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
              setWidth(Math.min(70, Math.max(12, width + (event.key === 'ArrowLeft' ? -2 : 2))));
          }}
          onPointerDown={(event: React.PointerEvent) => event.currentTarget.setPointerCapture(event.pointerId)}
          onPointerMove={(event: React.PointerEvent) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const rect = event.currentTarget.parentElement!.parentElement!.getBoundingClientRect();
            setWidth(Math.min(70, Math.max(12, Math.round(100 * (event.clientX - rect.left) / rect.width))));
          }}/>
        <StudioTree key={project.id} {...{files, folder, file, active, ask, remove, context, transfer, external, reveal}} open={select}/>

      </Frame>}
      <Frame className="studio-code">
        <Frame className="studio-tabs studio-tab-strip" role="tablist">{tabs.map((path, index) => {
          const label = (modified(path) ? '* ' : '') + (tabs.some(other => other !== path && basename(other) === basename(path)) ? path : basename(path));
          return <Frame className="studio-tab" key={path} title={path} onContextMenu={(event: MouseEvent) => context(event, path)}>
            <Tab title={label} role="tab" activeTab={path === file ? label : undefined} aria-selected={path === file}
              tabIndex={path === file ? 0 : -1} onClick={() => active && select(path)}
              onAuxClick={(event: MouseEvent) => { if (active && event.button === 1) closeTab(path); }}
              onKeyDown={(event: React.KeyboardEvent) => {
                if (!active) return;
                if (event.key === 'Delete') closeTab(path);
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                  const next = (index + (event.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length;
                  select(tabs[next]);
                  event.currentTarget.closest('[role=tablist]')?.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus();
                }
              }}/>
            <TitleBar.Close disabled={!active} aria-label={tr('Закрыть ', 'Close ') + path} onClick={() => closeTab(path)}/>
          </Frame>;
        })}</Frame>
        {file && <Frame className="studio-crumbs">
          <Button title={folder} onClick={() => revealFolder('')}>{folder}</Button>
          {crumbs.map((part, i) => <Button key={i} title={crumbs.slice(0, i+1).join('/')}
            onClick={() => revealFolder(i === crumbs.length-1 ? file : crumbs.slice(0,i+1).join('/') + '/')}>{part}</Button>)}
        </Frame>}
        {!file && <Frame className="studio-empty">{tr('Выберите файл в дереве проекта', 'Choose a file in the project tree')}</Frame>}
        {file && extra.current.has(file) && <Frame className="studio-empty">{tr('Двоичный файл', 'Binary file')} — {file}</Frame>}
        <div hidden={!file || extra.current.has(file)} className="studio-editor inset fill" ref={host}/>
        <Frame className="studio-console" hidden={!log}>
          <TitleBar.Close aria-label={tr('Скрыть вывод', 'Hide output')} onClick={() => setLog(false)}/>
          <Tabs onChange={name => {
            if (name === tr('Терминал', 'Terminal')) void perform(openTerminal);
            else if (shell.current) void perform(sync);
          }} key={preferences.language + outputKey} className="shell-tabs studio-tab-strip" aria-label={tr('Диагностика', 'Diagnostics')}>
            <Tab title={tr('Вывод', 'Output')}>
              <StudioOutput feed={output} failed={failed}/>
            </Tab>
            <Tab title={tr('Проблемы', 'Problems')}>
              <Frame className="studio-output inset">
                {!problems.length && tr('Проблем не найдено', 'No problems detected')}
                {problems.map((marker, index) => <Button key={index} disabled={!active} onClick={() => jump(marker)}>
                  <b>{marker.resource.path.slice(root.current.length)} ({marker.startLineNumber},{marker.startColumn})</b> {marker.message}
                </Button>)}
              </Frame>
            </Tab>
            <Tab title={tr('Терминал', 'Terminal')}>
              <span className="studio-terminal-slot"/>
            </Tab>
          </Tabs>
          {terminal && <div className="studio-terminal"><TerminalPane key={terminal} id={terminal} account={username}/></div>}
        </Frame>
      </Frame>
      {preview && <DebugDock sidebar={sidebar} window={debuggerWindow} feed={output} preview={preview} home={home} username={username} restart={debug} stop={() => setPreview(undefined)}/>}
    </Frame>
    <Frame className="control-strip studio-status">
      <span className="status fill">{busy ? tr('Подождите…', 'Working…') : tr('Готово', 'Ready')}</span>
      <span className="status">{tr('Проблемы', 'Problems')} · {problems.length}</span>
      <span className="status">{position}</span>
      {language && <span className="status">{language === 'typescript' ? (/\.jsx?$/.test(file) ? 'JavaScript' : 'TypeScript') : language.toUpperCase()}</span>}
      <span className="status">{project.installed ? tr('Установлено', 'Installed') : tr('Черновик', 'Draft')}</span>
      <a className="status" target="_blank" rel="noreferrer" href="https://github.com/QueenDekim/CLD-OS-web-apps-SDK">SDK {sdk.version}</a>
    </Frame>
  </Frame>;
}
