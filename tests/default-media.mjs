import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
page.setDefaultTimeout(15000);

const rpc = body => page.evaluate(async body => {
  const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}, body);
const write = (path, content) => rpc({ operation: 'files', action: 'write', path, content: Buffer.from(content).toString('base64') });
const mkdir = path => rpc({ operation: 'files', action: 'mkdir', path });
const close = dialog => dialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
const desktop = page.locator('.desktop-icons');

async function marker(home, file) {
  await page.waitForFunction(async ({ home, file }) => {
    const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      operation: 'files', action: 'read', path: `${home}/handled-${file}`,
    }) });
    return response.ok && atob(await response.json()) === `${home}/${file}`;
  }, { home, file });
}

function wave() {
  const samples = 48000 * 3;
  const buffer = Buffer.alloc(44 + 2 * samples);
  buffer.write('RIFF'); buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write('WAVEfmt ', 8); buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(48000, 24); buffer.writeUInt32LE(96000, 28);
  buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36); buffer.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) buffer.writeInt16LE(Math.round(3000 * Math.sin(index * Math.PI * 2 * 440 / 48000)), 44 + 2 * index);
  return buffer;
}

try {
  await page.goto(process.env.CLD_BROWSER_URL);
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await desktop.getByRole('button', { name: 'Проводник', exact: true }).waitFor();
  const { home } = await page.evaluate(() => fetch('/api/me').then(response => response.json()));
  for (const directory of ['.config', '.local', '.local/share', '.local/share/applications', '.local/share/cld-os']) {
    try { await mkdir(`${home}/${directory}`); }
    catch (error) { if (!String(error).includes('File exists')) throw error; }
  }
  await write(`${home}/hook.py`, 'from pathlib import Path\nimport sys\nf = Path(sys.argv[1])\nPath.home().joinpath("handled-" + f.name).write_text(str(f))\n');
  await write(`${home}/.local/share/applications/cld-media-fallback.desktop`, `[Desktop Entry]\nType=Application\nName=CLD media fallback\nExec=/usr/bin/python3 ${home}/hook.py %f\nMimeType=audio/x-wav;audio/wav;video/mp4;text/plain;\n`);
  await write(`${home}/.config/mimeapps.list`, '[Default Applications]\naudio/x-wav=cld-media-fallback.desktop;\naudio/wav=cld-media-fallback.desktop;\nvideo/mp4=cld-media-fallback.desktop;\ntext/plain=cld-media-fallback.desktop;\n');
  const audio = wave();
  await write(`${home}/fallback.wav`, audio);
  await write(`${home}/legacy.wav`, audio);
  await write(`${home}/playing.wav`, audio);
  await write(`${home}/broken.mp4`, 'This is not a playable MP4 file.');
  await write(`${home}/example.txt`, 'Ordinary document');
  await rpc({ operation: 'run', command: `/usr/bin/ffmpeg -nostdin -loglevel error -f lavfi -i testsrc2=size=160x90:rate=24 -t 6 -c:v libx264 -g 24 -movflags frag_keyframe+empty_moov+default_base_moof ${home}/fragmented.mp4` });
  await page.waitForFunction(async home => {
    const decision = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation: 'files', action: 'list', path: home }) });
    return (await decision.json()).some(entry => entry.name === 'fragmented.mp4' && entry.size > 10000);
  }, home);

  const explorer = page.getByRole('dialog', { name: 'Проводник', exact: true });
  const explorerFile = name => explorer.getByRole('button', { name, exact: true });
  const player = page.getByRole('dialog', { name: 'Медиаплеер', exact: true });
  const frame = player.frameLocator('iframe');
  await desktop.getByRole('button', { name: 'Проводник', exact: true }).dblclick();
  await explorerFile('fallback.wav').dblclick();
  await marker(home, 'fallback.wav');
  assert.equal(await player.count(), 0);

  // Simulate a Linux account whose store still pins the prior release.
  await write(`${home}/.local/share/cld-os/web-apps.json`, JSON.stringify({ 'media-player': {
    id: 'media-player', name: 'Медиаплеер', description: 'Воспроизведение аудио и видео в WebGUI', version: '1.1.0',
  } }));
  await explorerFile('legacy.wav').dblclick();
  await frame.getByRole('status').filter({ hasText: 'legacy.wav' }).waitFor();
  assert.match(await player.locator('iframe').getAttribute('src'), /\/1\.1\.0\//);
  await close(player);

  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Магазин приложений', exact: true }).click();
  const store = page.getByRole('dialog', { name: 'Магазин приложений', exact: true });
  await store.getByRole('button', { name: 'Обновить', exact: true }).click();
  await store.getByText(/Установлена 1\.2\.0/).waitFor();
  await close(store);

  const fragment = await rpc({ operation: 'media', action: 'open', path: `${home}/fragmented.mp4` });
  assert.equal(fragment.preparing, true);
  const layout = await page.evaluate(async token => {
    const response = await fetch(`/api/media/${token}`, { headers: { Range: 'bytes=0-8191' } });
    return { status: response.status, head: new TextDecoder().decode(await response.arrayBuffer()) };
  }, fragment.token);
  assert.equal(layout.status, 206);
  assert(layout.head.indexOf('moov') > 0 && !layout.head.includes('moof'));
  await rpc({ operation: 'media', action: 'release', id: fragment.token });
  await explorerFile('fragmented.mp4').dblclick();
  await frame.getByRole('status').filter({ hasText: 'fragmented.mp4' }).waitFor();
  await frame.getByRole('button', { name: 'Пауза', exact: true }).waitFor();
  assert.equal(await frame.locator('video').evaluate(video => video.videoWidth), 160);
  await close(player);

  await explorerFile('broken.mp4').dblclick();
  await marker(home, 'broken.mp4');
  assert.equal(await player.count(), 0);
  await explorerFile('example.txt').dblclick();
  await marker(home, 'example.txt');
  await explorerFile('playing.wav').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Создать ярлык на рабочем столе', exact: true }).click();
  await close(explorer);
  await desktop.getByRole('button', { name: 'playing.wav', exact: true }).dblclick();
  await frame.getByRole('status').filter({ hasText: 'playing.wav' }).waitFor();
  await frame.getByRole('button', { name: 'Пауза', exact: true }).waitFor();
  await frame.locator('video').evaluate(video => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Automatic playback did not advance')), 7000);
    function advanced() {
      if (!video.paused && video.currentTime > 0) {
        clearTimeout(timeout); video.removeEventListener('timeupdate', advanced); resolve();
      }
    }
    video.addEventListener('timeupdate', advanced);
    advanced();
  }));
  console.log('Default media: native fallback without the player, legacy player opening, store update, codec fallback, and automatic shortcut playback OK');
} finally {
  await browser.close();
}
