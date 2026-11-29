import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
page.setDefaultTimeout(14000);
const phase = process.env.CLD_RELEASE_PHASE || 'all';
page.on('response', response => {
  if (new URL(response.url()).pathname.startsWith('/api/media/') && !response.ok()) {
    console.log('Media response failed with HTTP', response.status());
  }
});
page.on('pageerror', error => console.log('Browser error:', error.message));
try {
  await page.goto(process.env.CLD_BROWSER_URL);
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();

  const { home } = await page.evaluate(() => fetch('/api/me').then(response => response.json()));
  const rpc = body => page.evaluate(async body => {
    const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }, body);
  const file = (path, content) => rpc({ operation: 'files', action: 'write', path, content: Buffer.from(content).toString('base64') });
  const start = async name => {
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  };

  await file(`${home}/media.sh`, '#!/bin/sh\nset -e\n' +
    'ffmpeg -loglevel error -f lavfi -i sine=frequency=440:duration=5 "$HOME/cld-tone.wav"\n' +
    'ffmpeg -loglevel error -f lavfi -i testsrc2=size=240x160:duration=5 -c:v libvpx-vp9 "$HOME/cld-video.webm"\n' +
    'touch "$HOME/media-ready"\n');
  await rpc({ operation: 'run', command: `/bin/sh ${home}/media.sh` });
  for (let trial = 0; ; trial++) {
    if ((await rpc({ operation: 'files', action: 'list', path: home })).some(entry => entry.name === 'media-ready')) break;
    assert(trial < 50, 'ffmpeg did not create media fixtures');
    await page.waitForTimeout(100);
  }

  if (phase === 'all' || phase === 'store') {
  await start('Магазин приложений');
  const store = page.getByRole('dialog', { name: 'Магазин приложений', exact: true });
  const playerName = /^(Медиаплеер|Media Player)$/;
  const release = store.locator('.store-release').filter({ has: page.getByText(playerName, { exact: true }) });
  await release.waitFor();
  const install = release.getByRole('button', { name: 'Установить', exact: true });
  if (await install.count()) await install.click();
  const launch = Promise.withResolvers();
  const restore = Promise.withResolvers();
  const restoring = Promise.withResolvers();
  await page.route('**/api/store/run/media-player', async route => {
    await launch.promise;
    await route.continue();
  }, { times: 1 });
  await page.route('**/api/app-state/*/playback', async route => {
    restoring.resolve();
    await restore.promise;
    await route.continue();
  }, { times: 1 });
  await release.getByRole('button', { name: 'Открыть', exact: true }).click();
  const playerWindow = page.getByRole('dialog', { name: playerName, exact: true });
  const loading = playerWindow.getByRole('status').getByText('Загрузка…', { exact: true });
  await loading.waitFor();
  assert.equal(await playerWindow.locator('iframe').count(), 0);
  launch.resolve();
  await Promise.race([restoring.promise, page.waitForTimeout(15000).then(() => { throw new Error('No playback state request'); })]);
  assert(await loading.isVisible());
  assert(!(await playerWindow.locator('iframe').isVisible()));
  restore.resolve();
  await loading.waitFor({ state: 'hidden' });
  const source = new URL(await playerWindow.locator('iframe').getAttribute('src'));
  assert.equal(source.origin, new URL(process.env.CLD_BROWSER_URL).origin);
  assert.match(source.pathname, /^\/store-apps\/media-player\//);
  const player = playerWindow.frameLocator('iframe');
  const play = player.getByRole('button', { name: 'Воспроизвести', exact: true });
  await play.waitFor();
  assert.equal(await play.textContent(), '');
  for (const name of ['cld-tone.wav', 'cld-video.webm']) {
    await player.getByRole('button', { name: 'Открыть файл…', exact: true }).click();
    const picker = page.locator('.desktop-dialog:has(.picker-explorer)');
    await picker.getByRole('button', { name: new RegExp(name.replace('.', '\\.')) }).dblclick();
    await player.getByRole('status').filter({ hasText: name }).waitFor().catch(async error => {
      console.log('Player status:', await player.getByRole('status').textContent());
      console.log('CLD status:', await page.locator('.picker-explorer [role="status"]').allTextContents());
      throw error;
    });
    await play.click();
    await player.getByRole('button', { name: 'Пауза', exact: true }).waitFor();
    await player.locator('video').evaluate(video => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Playback did not progress')), 10000);
      function update() {
        if (video.currentTime > .2) { clearTimeout(timeout); video.removeEventListener('timeupdate', update); resolve(); }
      }
      video.addEventListener('timeupdate', update);
      update();
    }));
    if (name.endsWith('.webm')) assert.equal(await player.locator('video').evaluate(video => video.videoWidth), 240);
    const stop = player.getByRole('button', { name: 'Остановить', exact: true });
    assert.equal(await stop.textContent(), '');
    await stop.click();
    assert(await player.locator('video').evaluate(video => video.paused && video.currentTime < .05));
  }
  console.log('Store Media Player used icon controls for WAV and WebM playback and stop');
  await playerWindow.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await store.getByRole('button', { name: 'Закрыть', exact: true }).click();
  }

  if (phase === 'all' || phase === 'settings') {
    await start('Настройки WebGUI');
    const settings = page.getByRole('dialog', { name: 'Настройки WebGUI', exact: true });
    await settings.getByText('Victor Collins (DekimDev)', { exact: false }).waitFor();
    assert.equal(await settings.getByRole('link', { name: 'React95' }).getAttribute('href'), 'https://github.com/React95/React95');
    assert.equal(await settings.getByRole('checkbox', { name: /Отрисовка.*бета/ }).count(), 0);
    await settings.getByRole('button', { name: 'Закрыть', exact: true }).click();
  }

  if (phase === 'all' || phase === 'portal') {
  await start('Программы');
  const programs = page.getByRole('dialog', { name: 'Программы', exact: true });
  await programs.getByRole('button', { name: /^VLC media player/i }).dblclick();
  const vlc = page.getByRole('dialog', { name: 'VLC media player', exact: true });
  await vlc.locator('canvas').waitFor();
  const consent = page.getByRole('dialog', { name: /Privacy and Network/i });
  if (await consent.waitFor({ timeout: 2200 }).then(() => true, () => false)) {
    await consent.locator('canvas').press('Enter');
    await consent.waitFor({ state: 'detached', timeout: 3500 }).catch(async () => {
      await consent.getByRole('button', { name: 'Закрыть', exact: true }).click();
    });
  }
  await vlc.locator('.native-status').waitFor({ state: 'hidden' });
  await vlc.locator('canvas').press('Control+o');
  const portal = page.locator('.desktop-dialog:has(.picker-explorer)');
  await portal.waitFor();
  const address = portal.getByLabel('Адрес');
  await address.fill(home);
  await address.press('Enter');
  await portal.getByRole('button', { name: /cld-tone\.wav/ }).dblclick();
  await portal.waitFor({ state: 'detached' });
  await page.locator('.desk-window.native[aria-label*="cld-tone.wav"]').waitFor();
  console.log('VLC Ctrl+O opened the CLD/OS Explorer and received the selected path');
  }
} finally {
  await browser.close();
}
