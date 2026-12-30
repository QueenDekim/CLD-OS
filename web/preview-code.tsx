import { useLayoutEffect, useRef } from 'react';
import { createModel, monaco, useEditorTheme } from './studio-editor';
import { useUi } from './preferences';
import 'monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution';
import 'monaco-editor/esm/vs/basic-languages/csharp/csharp.contribution';
import 'monaco-editor/esm/vs/basic-languages/java/java.contribution';
import 'monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution';
import 'monaco-editor/esm/vs/basic-languages/go/go.contribution';
import 'monaco-editor/esm/vs/basic-languages/rust/rust.contribution';
import 'monaco-editor/esm/vs/basic-languages/kotlin/kotlin.contribution';
import 'monaco-editor/esm/vs/basic-languages/php/php.contribution';
import 'monaco-editor/esm/vs/basic-languages/ini/ini.contribution';
import 'monaco-editor/esm/vs/basic-languages/sql/sql.contribution';
import 'monaco-editor/esm/vs/basic-languages/ruby/ruby.contribution';
import 'monaco-editor/esm/vs/basic-languages/lua/lua.contribution';
import 'monaco-editor/esm/vs/basic-languages/powershell/powershell.contribution';
import 'monaco-editor/esm/vs/basic-languages/dockerfile/dockerfile.contribution';
import 'monaco-editor/esm/vs/basic-languages/scss/scss.contribution';
import 'monaco-editor/esm/vs/basic-languages/swift/swift.contribution';
import 'monaco-editor/esm/vs/basic-languages/dart/dart.contribution';
import 'monaco-editor/esm/vs/basic-languages/bat/bat.contribution';

export default function Code({ name, text }: { name: string; text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const { preferences } = useUi();
  useEditorTheme(preferences.theme);
  useLayoutEffect(() => {
    const model = createModel('/preview/' + crypto.randomUUID() + '/', name, text);
    const editor = monaco.editor.create(box.current!, {
      model, automaticLayout: true, readOnly: true, domReadOnly: true, contextmenu: false,
      minimap: { enabled: false }, folding: false, lineNumbers: 'on', lineNumbersMinChars: 2,
      scrollBeyondLastLine: false, renderValidationDecorations: 'off', links: false,
      lineDecorationsWidth: 6, fontFamily: 'Consolas, monospace', fontSize: Math.round(preferences.text * .13),
      padding: { top: 5 }, dragAndDrop: false, hover: { enabled: false }, wordWrap: 'off',
    });
    return () => { editor.dispose(); model.dispose(); };
  }, [name, text, preferences.text]);
  return <div ref={box} className="preview-code fill"/>;
}
