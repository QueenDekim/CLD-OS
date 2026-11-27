import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
const origin = process.env.CLD_BROWSER_URL;
const page = await browser.newPage({ ignoreHTTPSErrors: origin.startsWith('https://localhost:'),
  viewport: { width: 900, height: 670 }, hasTouch: true });
page.setDefaultTimeout(15000);
const device = await page.context().newCDPSession(page);
const selector = 'canvas[aria-label^="CLD Touch Probe:"]';
const canvas = page.locator(selector);
const fixture = readFileSync(new URL('./touch-fixture.py', import.meta.url)).toString('base64');
let path;

async function rpc(operation, data) {
  return page.evaluate(async payload => {
    const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload) });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }, { operation, ...data });
}
const send = (type, touchPoints = []) => device.send('Input.dispatchTouchEvent', { type, touchPoints });
const expect = fields => page.waitForFunction(({ selector, fields }) => {
  const name = document.querySelector(selector)?.getAttribute('aria-label') ?? '';
  return Object.entries(fields).every(([key, value]) => new RegExp(` ${key}=${value}(?: |$)`).test(name));
}, { selector, fields });

try {
  await page.addInitScript(() => {
    const frameSockets = [];
    class TestWebSocket extends WebSocket {
      constructor(url, protocols) {
        super(url, protocols);
        if (String(url).includes('/api/stream/frame/')) frameSockets.push(this);
      }
    }
    window.WebSocket = TestWebSocket;
    window.closeTouchTestStream = () => frameSockets.at(-1)?.close();
  });
  await page.goto(origin);
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).tap();
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
  const home = await page.evaluate(async () => (await fetch('/api/me').then(response => response.json())).home);
  path = `${home}/touch-probe-${crypto.randomUUID()}.py`;
  await rpc('files', { action: 'write', path, content: fixture });
  await rpc('run', { command: `/usr/bin/python3 ${path}` });
  await canvas.waitFor();
  await canvas.locator('..').locator('.native-status').waitFor({ state: 'hidden' });
  const rect = await canvas.boundingBox();
  const start = { x: Math.round(rect.x + 105), y: Math.round(rect.y + 180), id: 1 };
  await send('touchStart', [start]);
  await expect({ begin: 1, active: 1, device: 1, mouse: 0, p1: '105,180' });
  await send('touchEnd');
  await expect({ end: 1, active: 0, mouse: 0 });

  const fingers = [start, { x: start.x + 55, y: start.y - 55, id: 2 }];
  await send('touchStart', fingers);
  await expect({ begin: 3, active: 2, peak: 2, device: 3, mouse: 0, p2: '105,180', p3: '160,125' });
  await send('touchMove', [{ ...fingers[0], x: start.x + 65 }, { ...fingers[1], y: start.y - 86 }]);
  await expect({ active: 2, p2: '170,180', p3: '160,94' });
  await send('touchEnd');
  await expect({ end: 3, active: 0, mouse: 0 });

  await send('touchStart', [start]);
  await send('touchMove', [{ ...start, x: Math.round(rect.x + rect.width + 55) }]);
  await expect({ active: 1, p4: '495,180' });
  await send('touchCancel');
  await expect({ end: 4, active: 0, closed: '495,180' });

  await send('touchStart', [start]);
  await expect({ begin: 5, active: 1 });
  await page.evaluate(() => window.closeTouchTestStream());
  await expect({ end: 5, active: 0, device: 5, mouse: 0 });
  await send('touchCancel');
  assert.equal(await page.evaluate(() => document.pointerLockElement), null);
  console.log('GTK received native touchscreen events, independent contacts, outside-window coordinates and releases on cancellation and disconnect');
} finally {
  if (path) await rpc('files', { action: 'delete', path }).catch(() => {});
  await page.evaluate(() => fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).catch(() => {});
  await browser.close();
}
