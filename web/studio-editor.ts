/// <reference types="vite/client" />
import { useLayoutEffect } from 'react';
import { night } from './theme';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/editor/contrib/dnd/browser/dnd';
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController';
import 'monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController';
import 'monaco-editor/esm/vs/editor/contrib/hover/browser/hoverContribution';
import 'monaco-editor/esm/vs/editor/contrib/comment/browser/comment';
import 'monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching';
import 'monaco-editor/esm/vs/language/typescript/monaco.contribution';
import 'monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution';
import 'monaco-editor/esm/vs/basic-languages/css/css.contribution';
import 'monaco-editor/esm/vs/basic-languages/html/html.contribution';
import 'monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution';
import 'monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution';
import 'monaco-editor/esm/vs/basic-languages/xml/xml.contribution';
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution';
import 'monaco-editor/esm/vs/basic-languages/shell/shell.contribution';
import 'monaco-editor/esm/vs/language/json/monaco.contribution';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import TypeScriptWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import schema from '../store/web-apps-sdk/manifest.schema.json?raw';
import iconNames from 'virtual:studio-icons';
import { assetUrl, imports, runnable } from './studio-modules';

export { monaco };

// Monaco shares the active colour scheme across all editors on the page.
for (const dark of [false, true]) {
  monaco.editor.defineTheme(dark ? 'cld95-dark' : 'cld95-light', {
    base: dark ? 'vs-dark' : 'vs', inherit: true, rules: [],
    colors: dark ? {
      'editor.background': night.inputBackground, 'editor.foreground': night.materialText,
      'editor.selectionBackground': '#205853', 'editor.inactiveSelectionBackground': '#344745',
      'editorGutter.background': night.inputBackgroundDisabled, 'editorLineNumber.foreground': night.materialTextDisabled,
      'editorLineNumber.activeForeground': night.anchor, 'editor.lineHighlightBackground': '#242b2b',
      'editorCursor.foreground': night.anchor,
    } : {
      'editor.selectionBackground': '#accfff', 'editor.inactiveSelectionBackground': '#d4e5fa',
      'editorGutter.background': '#e5e5e5', 'editor.lineHighlightBackground': '#f2f6ff',
    },
  });
}

export function useEditorTheme(theme: 'light' | 'dark') {
  useLayoutEffect(() => {
    monaco.editor.setTheme('cld95-' + theme);
  }, [theme]);
}

export type Files = Record<string, string | { base64: string }>;
export type Models = Map<string, monaco.editor.ITextModel>;
window.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'typescript' || label === 'javascript') return new TypeScriptWorker();
    return label === 'json' ? new JsonWorker() : new EditorWorker();
  },
};

const ts = monaco.languages.typescript;
ts.typescriptDefaults.setCompilerOptions({
  target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  moduleResolution: ts.ModuleResolutionKind.NodeJs, esModuleInterop: true, allowJs: true,
  outDir: 'file:///out', skipLibCheck: true, allowNonTsExtensions: true, resolveJsonModule: true,
});
ts.typescriptDefaults.setEagerModelSync(true);
ts.typescriptDefaults.addExtraLib(
  "declare module '*?raw' { const text: string; export default text; }\n" +
  "declare module '*?url' { const url: string; export default url; }", 'file:///asset-imports.d.ts');
ts.typescriptDefaults.addExtraLib(iconNames.map(name =>
  `declare module '@react95/icons/${name}' { export const ${name}: import('react').ComponentType<import('react').SVGProps<SVGSVGElement> & { variant?: string }>; }`
).join('\n') + "\ndeclare module '@react95/icons' {\n" + iconNames.map(name =>
  `export { ${name} } from '@react95/icons/${name}';`).join('\n') + '\n}', 'file:///icons.d.ts');
const declarations = import.meta.glob([
  '../store/web-apps-sdk/src/*.{ts,tsx}', '../node_modules/@types/react/{index,global,jsx-runtime}.d.ts',
  '../node_modules/@types/react-dom/client.d.ts', '../node_modules/@react95/core/types/**/*.d.ts',
], { exhaustive: true, eager: true, query: '?raw', import: 'default' });
for (const [path, content] of Object.entries(declarations)) {
  const file = path.replace('../store/web-apps-sdk/src/', 'node_modules/@cld-os/web-apps-sdk/')
    .replace('../node_modules/', 'node_modules/').replace('@types/', '').replace('@react95/core/types/', '@react95/core/');
  ts.typescriptDefaults.addExtraLib(String(content), 'file:///' + file);
  const component = file.match(/@react95\/core\/([^/]+)\/([A-Z]\w*)\.d\.ts$/);
  if (component) {
    const [, folder, name] = component;
    ts.typescriptDefaults.addExtraLib(`export * from './${folder}/${name}';`, 'file:///node_modules/@react95/core/' + name + '.d.ts');
  }
}
monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
  validate: true, schemas: [{ uri: 'cld://manifest.schema.json', fileMatch: ['*manifest.json'], schema: JSON.parse(schema) }],
});

export function createModel(root: string, name: string, value: string) {
  const language = /\.[jt]sx?$/.test(name) ? 'typescript' : undefined;
  return monaco.editor.createModel(value, language, monaco.Uri.file(root + name));
}

const script = /<script\b[^>]*\bsrc=["'](?:\.\/)?([^"']+)["']/i;
export function entryPoint(models: Models) {
  const page = models.get('index.html')?.getValue() ?? '';
  const src = page.match(script)?.[1];
  if (src) {
    try { return decodeURIComponent(src); } catch { return src; }
  }
  if (models.has('app.tsx')) return 'app.tsx';
  const scripts = [...models.keys()].filter(name => runnable.test(name) && !name.endsWith('.d.ts'));
  return scripts.length === 1 ? scripts[0] : '';
}

export function setEntry(page: string, path: string) {
  const url = './' + path.split('/').map(part => encodeURIComponent(part).replaceAll("'", '%27')).join('/');
  if (script.test(page)) return page.replace(script, tag => tag.replace(/(\bsrc=["'])[^"']+/i, '$1' + url));
  const entry = '<script type="module" src="' + url + '"></script>';
  return /<\/body>/i.test(page) ? page.replace(/<\/body>/i, entry + '</body>') : page + entry;
}

export async function compile(models: Models, files: Files) {
  if (!models.has('manifest.json')) throw new Error('Создайте manifest.json для запуска / Add manifest.json to run');
  const manifest = JSON.parse(models.get('manifest.json')!.getValue().replace(/^\uFEFF/, ''));
  if (!iconNames.includes(manifest?.icon)) throw new Error('Unknown React95 icon: ' + manifest?.icon);
  const entry = entryPoint(models);
  if (!runnable.test(entry) || !models.has(entry))
    throw new Error('Выберите точку входа через ПКМ / Choose an entry point in the file menu: ' + entry);
  if (entry.endsWith('.js') && models.get('index.html')?.getValue().includes('crossorigin')) {
    const js = models.get(entry)!.getValue();
    const css = [...models].filter(([name]) => name.endsWith('.css')).map(([, model]) => model.getValue()).join('\n');
    return { js, css, module: true };
  }
  const getWorker = await ts.getTypeScriptWorker();
  const worker = await getWorker(...Array.from(models.values(), model => model.uri));
  const modules: string[] = [];
  const styles: string[] = [];
  const names = new Set<string>();
  const pending = new Set([entry]);
  const assets = new Set<string>();
  for (const name of pending) {
    const model = models.get(name);
    if (!model) throw new Error('Use ?url for binary files: ' + name);
    const key = './' + name.replace(/\.[jt]sx?$/, '');
    if (names.has(key)) throw new Error('Duplicate module: ' + key);
    names.add(key);
    let code: string;
    if (name.endsWith('.css')) {
      styles.push(model.getValue());
      code = '';
    } else if (name.endsWith('.json')) {
      code = 'Object.assign(exports,JSON.parse(' + JSON.stringify(model.getValue().replace(/^\uFEFF/, '')) + '));';
    } else {
      const path = model.uri.toString();
      const issue = (await worker.getSyntacticDiagnostics(path))[0] ?? (await worker.getSemanticDiagnostics(path))[0];
      if (issue) {
        const pos = model.getPositionAt(issue.start ?? 0);
        const message = typeof issue.messageText === 'string' ? issue.messageText : issue.messageText.messageText;
        throw new Error(`${name}:${pos.lineNumber}:${pos.column} — ${message}`);
      }
      for (const { target, query } of imports(name, model.getValue(), files)) {
        if (query === 'raw' || query === 'url') {
          const key = './' + target + '?' + query;
          if (assets.has(key)) continue;
          assets.add(key);
          const value = query === 'raw' ? files[target] : assetUrl(target, files[target]);
          if (typeof value !== 'string') throw new Error('Binary file requires ?url: ' + target);
          modules.push(JSON.stringify(key) + ': function(require, exports) { exports.__esModule = true; exports.default = ' + JSON.stringify(value) + '; }');
        } else if (!target.endsWith('.d.ts')) pending.add(target);
      }
      const output = await worker.getEmitOutput(path);
      const js = output.outputFiles.find(file => file.name.endsWith('.js'));
      if (!js) throw new Error('Cannot compile ' + name);
      code = js.text;
    }
    modules.push(JSON.stringify(key) + ': function(require, exports) {\n' + code + '\n}');
  }
  const main = './' + entry.replace(/\.[jt]sx?$/, '');
  return { js: 'window.startProject({\n' + modules.join(',\n') + '\n},' + JSON.stringify(main) + ');', css: styles.join('\n') };
}
