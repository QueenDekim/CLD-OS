import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
const frames = [];
page.on('websocket', wire => {
  if (wire.url().includes('/api/stream/frame/')) wire.on('framereceived', ({ payload }) => {
    if (Buffer.isBuffer(payload)) frames.push(performance.now());
  });
});
const fixture = `import time
from Xlib import X, display
connection = display.Display()
screen = connection.screen()
window = screen.root.create_window(40, 40, 320, 200, 0, screen.root_depth, X.InputOutput, X.CopyFromParent)
window.set_wm_name('CLD FPS Test')
window.map()
gc = window.create_gc()
for frame in range(1600):
    gc.change(foreground=0x100 + frame)
    window.fill_rectangle(gc, 0, 0, 320, 200)
    connection.flush()
    time.sleep(1 / 120)
`;

function rpc(payload) {
  return page.evaluate(async data => {
    const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }, payload);
}

try {
  await page.goto(process.env.CLD_BROWSER_URL);
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
  const { home } = await page.evaluate(() => fetch('/api/me').then(response => response.json()));
  await rpc({ operation: 'files', action: 'write', path: `${home}/fps.py`, content: Buffer.from(fixture).toString('base64') });
  await rpc({ operation: 'run', command: `/usr/bin/python3 ${home}/fps.py` });
  await page.getByLabel('CLD FPS Test', { exact: true }).locator('canvas').waitFor();
  await delay(3800);
  assert(frames.length > 55, `Only ${frames.length} frames received`);
  const sample = frames.slice(10);
  const fps = 1000 * (sample.length - 1) / (sample.at(-1) - sample[0]);
  assert(fps <= 30.5, `WebSocket exceeded the 30 FPS cap (${fps.toFixed(2)})`);
  console.log(`WebSocket with a 120 Hz X11 writer: ${fps.toFixed(2)} FPS`);

  await rpc({ operation: 'run', command: `/bin/sh -c 'timeout 9 stdbuf -oL /usr/bin/glxgears > ${home}/gears.log'` });
  const deadline = Date.now() + 12000;
  let actual = 0;
  while (Date.now() < deadline && !actual) {
    const result = await rpc({ operation: 'files', action: 'read', path: `${home}/gears.log` }).catch(() => '');
    actual = Number(Buffer.from(result, 'base64').toString().match(/= ([\d.]+) FPS/)?.[1] ?? 0);
    if (!actual) await delay(200);
  }
  assert(actual >= 20 && actual <= 30.5, `Host GLX app measured ${actual} FPS`);
  console.log(`Host GLX from Run: ${actual.toFixed(2)} FPS`);
} finally {
  await browser.close();
}
