import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['web/studio-paths.ts'], bundle: true, write: false, format: 'esm' });
const { destinations, planChange } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const files = {
  'app.tsx': 'import "./src/main";',
  'src/main.ts': 'import "./style.css"; import url from "../photo.png?url";',
  'src/style.css': '',
  'src/empty/': '',
  'photo.png': { base64: 'AQI=' },
  'lib/': '',
};
const move = (paths, folder, copy = false) => planChange(files, destinations(Object.keys(files), paths, folder, copy), copy);
const moved = move(['src/', 'src/main.ts', 'photo.png'], 'lib/');
assert.equal(moved.map('src/main.ts'), 'lib/src/main.ts');
assert.equal(moved.revisions.get('app.tsx'), 'import "./lib/src/main";');
assert.equal(moved.additions['lib/src/main.ts'], files['src/main.ts']);
assert.equal(moved.additions['lib/src/empty/'], '');
assert.deepEqual(moved.additions['lib/photo.png'], files['photo.png']);
const copied = move(['src/'], '', true);
assert.equal(copied.map('src/main.ts'), 'src/main.ts');
assert.equal(copied.additions['src-copy/main.ts'], files['src/main.ts']);
assert.equal(copied.removals.length, 0);
assert.equal(move(['src/main.ts'], 'lib/').additions['lib/main.ts'], 'import "../src/style.css"; import url from "../photo.png?url";');
assert.throws(() => move(['src/'], 'src/empty/'), /Invalid destination/);
assert.throws(() => move(['app.tsx'], '../'), /Invalid relative path/);
assert.throws(() => planChange(files, [{from: 'app.tsx', to: 'lib/app.tsx'}, {from: 'photo.png', to: 'src/'}], false));
assert.throws(() => planChange(files, [{from: 'app.tsx', to: 'src/main.ts'}], false), /Already exists/);
assert.equal(planChange({'a/b': ''}, [{from: 'a/b', to: 'b'}], false).additions['a/'], '');
console.log('Studio tree checks passed');
