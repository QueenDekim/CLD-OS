import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
const origin = process.env.CLD_BROWSER_URL;
const viewport = process.env.CLD_WIDE_VIEWPORT ? { width: 2560, height: 1440 } : { width: 1280, height: 850 };
const page = await browser.newPage({ ignoreHTTPSErrors: origin.startsWith('https://localhost:'), viewport });
page.setDefaultTimeout(15000);
let fixtures = [];

try {
  await page.goto(origin);
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();

  const token = crypto.randomUUID().slice(0, 8);
  const name = `cld-probe-${token}.unregistered-cld-type`;
  const programName = `CLD File Opener ${token}`;
  const probe = `import sys
import time
from pathlib import Path
from Xlib import X, display

connection = display.Display()
screen = connection.screen()
root = screen.root
window = root.create_window(80, 75, 300, 180, 0, screen.root_depth, X.InputOutput,
                            X.CopyFromParent, background_pixel=screen.white_pixel)
window.map()
name = Path(sys.argv[1]).name
previous = None
while True:
    point = window.query_pointer()
    sample = (point.win_x, point.win_y, point.root_x, point.root_y, int(bool(point.mask & X.Button1Mask)))
    if sample != previous:
        window.set_wm_name('CLD Cursor Probe: %s %d,%d root %d,%d button %d screen %dx%d'
                           % (name, *sample, screen.width_in_pixels, screen.height_in_pixels))
        connection.flush()
        previous = sample
    time.sleep(0.04)
`;
  const home = await page.evaluate(async () => (await fetch('/api/me').then(response => response.json())).home);
  const script = `cld-opener-${token}.py`;
  const desktop = `[Desktop Entry]\nType=Application\nName=${programName}\nExec=/usr/bin/python3 ${home}/${script} %f\nMimeType=text/plain;\n`;
  const files = {
    [name]: Buffer.from([0, 3, 255, 128, 0]).toString('base64'),
    [script]: Buffer.from(probe).toString('base64'),
    [`.local/share/applications/cld-file-opener-${token}.desktop`]: Buffer.from(desktop).toString('base64'),
  };
  fixtures = Object.keys(files).map(file => home + '/' + file);
  await page.evaluate(async ({ home, files }) => {
    async function rpc(body) {
      const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'files', ...body }) });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    }
    for (const folder of ['.local', '.local/share', '.local/share/applications']) {
      const file = await rpc({ action: 'list', path: home + '/' + folder.split('/').slice(0, -1).join('/') });
      if (!file.some(entry => entry.path === home + '/' + folder)) await rpc({ action: 'mkdir', path: home + '/' + folder });
    }
    for (const [filename, content] of Object.entries(files)) await rpc({ action: 'write', path: home + '/' + filename, content });
  }, { home, files });

  await page.locator('.desktop-icons').getByText('Проводник', { exact: true }).dblclick();
  const file = page.locator('.explorer').getByText(name, { exact: true });
  const picker = page.getByRole('dialog', { name: 'Открыть с помощью…' });
  const chosen = picker.getByRole('button', { name: new RegExp(programName) });
  await file.dblclick();
  await chosen.waitFor();
  await picker.getByRole('button', { name: 'Отмена', exact: true }).click();
  await file.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Открыть с помощью…' }).click();
  await chosen.click();
  await picker.getByRole('button', { name: 'Открыть', exact: true }).click();

  const canvas = page.locator('canvas[aria-label^="CLD Cursor Probe:"]');
  await canvas.waitFor();
  const title = page.locator('.desk-window:has(canvas[aria-label^="CLD Cursor Probe:"]) .title-bar');
  const bar = await title.boundingBox();
  await page.mouse.move(bar.x + 20, bar.y + bar.height / 2);
  await page.mouse.down();
  await page.mouse.move(420, 230, { steps: 12 });
  await page.mouse.up();
  const box = await canvas.boundingBox();
  assert.ok(box.x > 260 && box.y > 150);
  const waitForPoint = (x, y, button) => page.waitForFunction(({ x, y, button, name }) => {
    const label = document.querySelector('canvas[aria-label^="CLD Cursor Probe:"]')?.getAttribute('aria-label');
    const match = label?.match(/(-?\d+),(-?\d+) root (\d+),(\d+) button (\d+) screen (\d+)x(\d+)$/);
    const target = document.querySelector('canvas[aria-label^="CLD Cursor Probe:"]');
    if (!match || !target || !label.includes(name)) return false;
    const rect = target.getBoundingClientRect();
    const scale = Math.min(rect.width / target.width, rect.height / target.height);
    const left = rect.left + (rect.width - target.width * scale) / 2;
    const top = rect.top + (rect.height - target.height * scale) / 2;
    const close = (value, expected) => Math.abs(Number(value) - expected) <= 2;
    return close(match[1], (x - left) / scale) && close(match[2], (y - top) / scale) && Number(match[5]) === button &&
      close(Number(match[3]) - Number(match[1]), left + (Number(match[6]) - innerWidth) / 2) &&
      close(Number(match[4]) - Number(match[2]), top + (Number(match[7]) - innerHeight) / 2);
  }, { x, y, button, name });

  await page.mouse.move(90, 95);
  await waitForPoint(90, 95, 0);
  const outside = { x: viewport.width - 15, y: viewport.height - 140 };
  await page.mouse.move(outside.x, outside.y);
  await waitForPoint(outside.x, outside.y, 0);
  await page.mouse.move(box.x + 100, box.y + 75);
  await page.mouse.down();
  await page.mouse.move(outside.x, outside.y);
  await waitForPoint(outside.x, outside.y, 1);
  await page.mouse.up();
  await waitForPoint(outside.x, outside.y, 0);
  console.log('File chooser fallback, explicit application launch, X11 placement, and outside-window mouse input verified');
} finally {
  await page.evaluate(async paths => {
    for (const path of paths) await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'files', action: 'delete', path }) });
  }, fixtures).catch(() => {});
  await page.evaluate(() => fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).catch(() => {});
  await browser.close();
}
