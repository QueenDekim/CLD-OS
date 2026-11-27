import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
const origin = process.env.CLD_BROWSER_URL;
const page = await browser.newPage({ ignoreHTTPSErrors: origin.startsWith('https://localhost:'), viewport: { width: 1280, height: 850 } });
page.setDefaultTimeout(12000);
const pressed = page.locator('canvas[aria-label^="CLD Pointer Test:"]');
const overlay = page.locator('.native-pointer-lock');
const debugOverlay = page.locator('.native-debug');

try {
  await page.goto(origin);
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  const start = page.getByRole('button', { name: 'Start', exact: true });
  await start.waitFor();
  async function configureDebug(enabled) {
    await start.click();
    await page.getByRole('menuitem', { name: 'Настройки WebGUI' }).click();
    const settings = page.getByRole('dialog', { name: 'Настройки WebGUI' });
    await settings.getByRole('tab', { name: 'Стриминг' }).click();
    const checkbox = settings.getByRole('checkbox', { name: 'Отладка стриминга' });
    if (await checkbox.isChecked() !== enabled) await checkbox.locator('..').click();
    assert.equal(await checkbox.isChecked(), enabled);
    assert.equal(await settings.locator('.native-debug').count(), 0);
    await settings.getByRole('button', { name: 'Закрыть', exact: true }).click();
  }
  await configureDebug(true);
  const keyboardLock = await page.evaluate(() => typeof navigator.keyboard?.lock === 'function' && document.fullscreenEnabled);
  if (keyboardLock) {
    await page.locator('.desktop-icons').click({ button: 'right', position: { x: 750, y: 530 } });
    await page.getByRole('menuitem', { name: 'Полноэкранный режим' }).click();
    await page.waitForFunction(() => !!document.fullscreenElement);
  }
  await page.evaluate(async content => {
    const { home } = await fetch('/api/me').then(response => response.json());
    const path = `${home}/pointer-test-${crypto.randomUUID()}.py`;
    for (const payload of [{ operation: 'files', action: 'write', path, content },
      { operation: 'run', command: `/usr/bin/python3 ${path}` }]) {
      const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (!response.ok) throw new Error(await response.text());
    }
  }, readFileSync(new URL('./pointer-grab-fixture.py', import.meta.url)).toString('base64'));
  await pressed.waitFor();
  await pressed.locator('..').locator('.native-status').waitFor({ state: 'hidden' });

  async function acquire() {
    await pressed.click();
    await page.waitForFunction(() => document.pointerLockElement instanceof HTMLCanvasElement);
    await overlay.getByRole('status').waitFor();
    assert.match(await overlay.textContent(), /Ctrl\+Alt\+M/);
  }
  await acquire();
  for (const dx of [14, 19, -7]) {
    await pressed.evaluate((element, movementX) => element.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX, movementY: -9 })), dx);
  }
  await page.waitForFunction(() => /motion \d+,\d+ buttons 1,1/.test(document.pointerLockElement?.getAttribute('aria-label') ?? ''));
  assert.match(await pressed.getAttribute('aria-label'), /motion (25\d|26\d),(11\d|12\d|13\d) buttons 1,1/);
  const [, x, y] = /motion (\d+),(\d+)/.exec(await pressed.getAttribute('aria-label'));
  await page.waitForFunction(([x, y]) => {
    const value = document.querySelector('.native-debug')?.textContent ?? '';
    return /^[1-9]\d* FPS/.test(value) && value.includes(`X ${x} · Y ${y}`);
  }, [x, y]);
  if (keyboardLock) {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.pointerLockElement?.getAttribute('aria-label') === 'CLD Pointer Test: Escape received');
  }

  const titleBar = page.locator('.desk-window.native:has(canvas[aria-label^="CLD Pointer Test:"]) .title-bar');
  const activeColor = await titleBar.evaluate(element => getComputedStyle(element).backgroundColor);
  await page.mouse.down();
  await page.keyboard.press('Control+Alt+KeyM');
  await page.waitForFunction(() => !document.pointerLockElement && document.activeElement?.tagName !== 'CANVAS');
  await page.mouse.up();
  await page.locator('canvas[aria-label="CLD Pointer Test: released buttons 2,2"]').waitFor();
  assert.notEqual(await titleBar.evaluate(element => getComputedStyle(element).backgroundColor), activeColor);
  assert.equal(await overlay.count(), 0);
  await acquire();
  await page.keyboard.press('F8');
  await page.waitForFunction(() => !document.pointerLockElement);
  await page.locator('canvas[aria-label="CLD Pointer Test: released buttons 3,3"]').waitFor();
  await configureDebug(false);
  await debugOverlay.waitFor({ state: 'hidden' });
  console.log('Automatic capture, relative input, shortcut blur, focus restoration, and application unlock verified');
  console.log('Debug overlay measured painted frames and matched the X11 cursor coordinates');
  if (keyboardLock) console.log('Esc reached the X11 application in full screen while capture stayed active');
} finally {
  await page.evaluate(() => fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).catch(() => {});
  await browser.close();
}
