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
const tap = (x, y) => page.touchscreen.tap(x, y);
const expect = fields => page.waitForFunction(({ selector, fields }) => {
  const name = document.querySelector(selector)?.getAttribute('aria-label') ?? '';
  return Object.entries(fields).every(([key, value]) => new RegExp(` ${key}=${value}(?: |$)`).test(name));
}, { selector, fields });

try {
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
  await tap(start.x, start.y);
  await expect({ left: 1, released: 1, release: '105,180' });

  await send('touchStart', [start]);
  await send('touchMove', [{ ...start, x: start.x + 65 }]);
  await expect({ left: 2, drag: '[1-9][0-9]*' });
  await send('touchMove', [{ ...start, x: Math.round(rect.x + rect.width + 55) }]);
  await send('touchEnd');
  await expect({ left: 2, released: 2, release: '495,180' });

  await send('touchStart', [start]);
  await send('touchMove', [{ ...start, x: start.x + 65 }]);
  await expect({ left: 3 });
  await send('touchCancel');
  await expect({ released: 3 });

  const fingers = [start, { x: start.x + 55, y: start.y + 15, id: 2 }];
  await send('touchStart', fingers);
  const scrolled = fingers.map(contact => ({ ...contact, y: contact.y - 95 }));
  await send('touchMove', scrolled);
  await expect({ vertical: '[2-9][0-9]*', left: 3 });
  await send('touchMove', scrolled.map(contact => ({ ...contact, x: contact.x + 75 })));
  await expect({ horizontal: '[2-9][0-9]*', left: 3 });
  await send('touchEnd');
  await expect({ left: 3, released: 3 });

  await send('touchStart', [start]);
  await expect({ right: 1, left: 3 });
  await send('touchEnd');
  const popup = page.locator('.native-popup');
  await popup.waitFor();
  await popup.tap();
  await expect({ menu: 1, left: 3, released: 3 });
  await popup.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.pointerLockElement), null);
  console.log('Touch tap, drag outside the canvas, cancellation, two-finger scrolling, and native context menu verified');
} finally {
  if (path) await rpc('files', { action: 'delete', path }).catch(() => {});
  await page.evaluate(() => fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).catch(() => {});
  await browser.close();
}
