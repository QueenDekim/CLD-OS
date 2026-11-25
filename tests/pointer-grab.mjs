import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
page.setDefaultTimeout(12000);
const pressed = page.locator('canvas[aria-label^="CLD Pointer Test:"]');
const overlay = page.locator('.native-pointer-lock');

try {
  await page.goto(process.env.CLD_BROWSER_URL);
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
  await page.evaluate(async content => {
    const { home } = await fetch('/api/me').then(response => response.json());
    const path = `${home}/pointer-test.py`;
    for (const payload of [{ operation: 'files', action: 'write', path, content },
      { operation: 'run', command: `/usr/bin/python3 ${path}` }]) {
      const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (!response.ok) throw new Error(await response.text());
    }
  }, readFileSync(new URL('./pointer-grab-fixture.py', import.meta.url)).toString('base64'));
  await pressed.waitFor();

  async function acquire() {
    await pressed.click();
    await overlay.waitFor();
    const button = overlay.getByRole('button', { name: 'Захватить мышь' });
    if (await button.isVisible()) await button.click();
    await page.waitForFunction(() => document.pointerLockElement instanceof HTMLCanvasElement);
    assert.match(await overlay.textContent(), /Ctrl\+Alt\+M/);
  }
  await acquire();
  for (const dx of [14, 19, -7]) {
    await pressed.evaluate((element, movementX) => element.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX, movementY: -9 })), dx);
  }
  await page.waitForFunction(() => /motion \d+,\d+ buttons 1,1/.test(document.pointerLockElement?.getAttribute('aria-label') ?? ''));
  assert.match(await pressed.getAttribute('aria-label'), /motion (25\d|26\d),(11\d|12\d|13\d) buttons 1,1/);

  await page.mouse.down();
  await page.keyboard.press('Control+Alt+KeyM');
  await page.waitForFunction(() => !document.pointerLockElement);
  await page.mouse.up();
  await page.locator('canvas[aria-label="CLD Pointer Test: released buttons 2,2"]').waitFor();
  await acquire();
  await page.keyboard.press('F8');
  await page.waitForFunction(() => !document.pointerLockElement);
  await page.locator('canvas[aria-label="CLD Pointer Test: released buttons 3,3"]').waitFor();
  console.log('X11 pointer request, browser lock, relative deltas, hotkey, button release and application unlock verified');
} finally {
  await browser.close();
}
