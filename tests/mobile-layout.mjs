import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
const origin = process.env.CLD_BROWSER_URL;
const page = await browser.newPage({ ignoreHTTPSErrors: origin.startsWith('https://localhost:'),
  viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
page.setDefaultTimeout(15000);
const start = page.getByRole('button', { name: 'Start', exact: true });
const bar = page.locator('.shell-taskbar');
let fixturePath;

async function rpc(operation, data) {
  return page.evaluate(async payload => {
    const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload) });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }, { operation, ...data });
}
async function fits(locator, bottom = page.viewportSize().height) {
  await locator.waitFor();
  const bounds = await locator.boundingBox();
  assert.ok(bounds && bounds.x >= -1 && bounds.y >= -1 &&
    bounds.x + bounds.width <= page.viewportSize().width + 1 && bounds.y + bounds.height <= bottom + 1,
  `Outside the visible viewport: ${JSON.stringify({ bounds, viewport: page.viewportSize(), bottom })}`);
}
async function open(name) {
  await start.tap();
  await fits(page.locator('.desktop-start-menu'), (await bar.boundingBox()).y);
  await page.locator('.desktop-start-menu').getByRole('menuitem', { name, exact: true }).tap();
  const window = page.getByRole('dialog', { name, exact: true });
  await fits(window, (await bar.boundingBox()).y);
  return window;
}
const screenshot = async name => {
  if (process.env.CLD_MOBILE_CAPTURE) await page.screenshot({ path: `${process.env.CLD_MOBILE_CAPTURE}-${name}.png` });
};

try {
  await page.goto(origin);
  await fits(page.locator('.login-window'));
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).tap();
  await start.waitFor();
  await fits(bar);

  const tray = page.getByRole('button', { name: 'Область уведомлений' });
  await tray.tap();
  await fits(page.locator('.tray-controls'), (await bar.boundingBox()).y);
  assert.equal(await tray.getAttribute('aria-expanded'), 'true');
  await tray.tap();
  await page.locator('.tray-controls').waitFor({ state: 'hidden' });

  const settings = await open('Настройки WebGUI');
  await settings.getByRole('tab', { name: 'О программе' }).tap();
  await settings.getByText(/^CLD\/OS 1/).waitFor();
  await screenshot('settings');
  await settings.getByRole('button', { name: 'Закрыть', exact: true }).tap();
  const files = await open('Проводник');
  await files.locator('.explorer-tree').waitFor({ state: 'hidden' });
  await fits(files.getByLabel('Адрес'), (await bar.boundingBox()).y);
  await screenshot('explorer');
  await files.getByRole('button', { name: 'Закрыть', exact: true }).tap();
  const programs = await open('Программы');
  await programs.locator('.app-list button').first().waitFor();
  await programs.getByRole('button', { name: 'Закрыть', exact: true }).tap();

  await page.locator('.desktop-icons').dispatchEvent('contextmenu', { bubbles: true, clientX: 319, clientY: 567 });
  const menu = page.locator('.context-menu');
  await fits(menu);
  await menu.getByRole('menuitem', { name: 'Создать ярлык', exact: true }).tap();
  await menu.getByRole('menuitem', { name: 'Файл…', exact: true }).tap();
  const picker = page.getByRole('dialog', { name: 'Ярлык файла', exact: true });
  await fits(picker);
  await picker.getByRole('button', { name: 'Закрыть', exact: true }).tap();

  const home = await page.evaluate(async () => (await fetch('/api/me').then(response => response.json())).home);
  fixturePath = `${home}/mobile-touch-${crypto.randomUUID()}.py`;
  const fixture = readFileSync(new URL('./touch-fixture.py', import.meta.url)).toString('base64');
  await rpc('files', { action: 'write', path: fixturePath, content: fixture });
  await rpc('run', { command: `/usr/bin/python3 ${fixturePath}` });
  const native = page.locator('.desk-window.native').filter({ has: page.locator('canvas[aria-label^="CLD Touch Probe:"]') });
  const canvas = native.locator('canvas');
  await fits(native, (await bar.boundingBox()).y);
  await native.locator('.native-status').waitFor({ state: 'hidden' });
  assert.equal(await native.getAttribute('data-native-width'), '440');
  const painted = await canvas.boundingBox();
  await page.touchscreen.tap(Math.round(painted.x + painted.width / 2), Math.round(painted.y + painted.height / 2));
  await page.waitForFunction(() => {
    const label = document.querySelector('canvas[aria-label^="CLD Touch Probe:"]')?.getAttribute('aria-label');
    const close = label?.match(/ closed=(\d+),(\d+)/);
    return label?.includes('device=1 mouse=0 active=0') && close &&
      Math.abs(Number(close[1]) - 220) <= 2 && Math.abs(Number(close[2]) - 155) <= 2;
  });

  await page.setViewportSize({ width: 740, height: 360 });
  await page.waitForFunction(() => innerWidth === 740);
  await fits(native, (await bar.boundingBox()).y);
  assert.equal(await native.getAttribute('data-native-width'), '440');
  await screenshot('landscape');

  await native.getByRole('button', { name: 'Развернуть', exact: true }).tap();
  await fits(native, (await bar.boundingBox()).y);
  assert.equal(await native.getAttribute('data-native-width'), '440');
  await page.setViewportSize({ width: 1100, height: 700 });
  await tray.waitFor({ state: 'detached' });
  await native.getByRole('button', { name: 'Восстановить', exact: true }).tap();
  await native.getByRole('button', { name: 'Развернуть', exact: true }).waitFor();
  await page.setViewportSize({ width: 740, height: 360 });
  await tray.waitFor();
  assert.equal(await native.getAttribute('data-native-width'), '440');

  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 230 });
    window.visualViewport.dispatchEvent(new Event('resize'));
  });
  await page.waitForFunction(() => Math.abs(document.querySelector('.shell-taskbar').getBoundingClientRect().bottom - 230) <= 1);
  await fits(native, (await bar.boundingBox()).y);
  await page.evaluate(() => {
    delete window.visualViewport.height;
    window.visualViewport.dispatchEvent(new Event('resize'));
  });
  console.log('Mobile login, taskbar, tabs, Explorer, submenus, dialogs, rotated geometry and scaled X11 touch verified');
} finally {
  if (fixturePath) await rpc('files', { action: 'delete', path: fixturePath }).catch(() => {});
  await page.evaluate(() => fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).catch(() => {});
  await browser.close();
}
