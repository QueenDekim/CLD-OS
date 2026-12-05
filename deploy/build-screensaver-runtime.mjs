import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const revision = 'd6ae6ea46669f0b2a7f4b3aef22637876804e3b4';
const deploy = dirname(fileURLToPath(import.meta.url));
if (process.argv.length < 3 || process.argv.length > 4) {
  throw new Error('Usage: node deploy/build-screensaver-runtime.mjs OUTPUT [BERRRY_WINE_SOURCE]');
}
const output = resolve(process.argv[2]);
const temp = mkdtempSync(join(tmpdir(), 'cld-screensaver-runtime-'));
const source = process.argv[3] ? resolve(process.argv[3]) : join(temp, 'berrry-wine');
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: 'inherit' });
try {
  if (!process.argv[3]) {
    run('git', ['init', source]);
    run('git', ['config', 'core.autocrlf', 'false'], source);
    run('git', ['config', 'core.eol', 'lf'], source);
    run('git', ['config', 'core.longpaths', 'true'], source);
    run('git', ['remote', 'add', 'origin', 'https://github.com/vgrichina/berrry-wine.git'], source);
    run('git', ['sparse-checkout', 'set', '--no-cone',
      '/src/', '/tools/', '!/tools/callback-ownership-reviews/', '/lib/', '/fonts/', '/index.html', '/host.js', '/LICENSE'], source);
    run('git', ['fetch', '--depth=1', '--filter=blob:none', 'origin', revision], source);
    run('git', ['checkout', '--detach', 'FETCH_HEAD'], source);
    run(process.execPath, ['tools/build-compile-wat.js', '--no-facts'], source);
  }
  const actual = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim();
  if (actual !== revision) throw new Error(`Expected Berrry Wine ${revision}, got ${actual}`);
  const upstream = readFileSync(join(source, 'index.html'), 'utf8');
  const block = upstream.match(/const WINE_RUNTIME_SCRIPTS = Object\.freeze\(\[([\s\S]+?)\]\)/);
  if (!block) throw new Error('Berrry Wine browser script list not found');
  const scripts = Array.from(block[1].matchAll(/^\s*"([\w./-]+\.js)"/gm), match => match[1]);
  if (!scripts.includes('host.js')) throw new Error('Berrry Wine host script not found');
  const bundle = scripts.map(file => {
    const code = readFileSync(join(source, file), 'utf8');
    if (file !== 'lib/host-imports.js') return code;
    // The full-screen savers leave parts of their window untouched. Seed the
    // initial GDI surface black instead of using the dialog background color.
    const seeded = code.replace('fill(0xFFC0C0C0)', 'fill(0xFF000000)')
      .replace(/storage\[p(?: \+ [12])?\] = 0xC0;/g, value => value.replace('0xC0', '0x00'));
    if (seeded === code) throw new Error('Berrry Wine GDI surface initializer not found');
    return seeded;
  }).join('\n;\n');
  const files = ['LICENSE', 'lib', 'fonts', 'host.js', 'src/api_table.json',
    'build/wine-assembly.wasm', 'build/wine-assembly.compat.wasm'];
  for (const file of files) {
    const target = join(output, file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(source, file), target, { recursive: true });
  }
  for (const file of ['screensaver-player.js', 'screensaver-player.css']) cpSync(join(deploy, file), join(output, file));
  writeFileSync(join(output, 'wine-runtime.js'), bundle);
  writeFileSync(join(output, 'index.html'), `<!doctype html>
<meta charset="utf-8">
<title>CLD/OS Screen Saver</title>
<link rel="stylesheet" href="screensaver-player.css">
<canvas id="screen" width="640" height="480"></canvas>
<canvas id="gpu" width="640" height="480" hidden></canvas>
<script src="wine-runtime.js"></script>
<script src="screensaver-player.js"></script>
`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
