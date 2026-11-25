import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
const url = process.env.CLD_BROWSER_URL || 'https://cld-os.dekimdev.ru';
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
try {
  await page.goto(url);
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.locator('.desktop-icons').getByRole('button', { name: 'Программы', exact: true }).dblclick();
  const programs = page.getByRole('dialog', { name: 'Программы', exact: true });
  await programs.getByRole('button', { name: /^VLC media player/i }).dblclick();
  const native = page.locator('.desk-window.native');
  await native.filter({ hasText: 'VLC media player' }).first().waitFor();
  await page.waitForTimeout(500);
  const consent = page.getByRole('dialog', { name: /Privacy and Network/i });
  if (await consent.count()) {
    const canvas = consent.locator('canvas');
    await canvas.focus(); await canvas.press('Enter');
    await consent.waitFor({ state: 'detached', timeout: 3500 }).catch(async () => {
      await consent.getByRole('button', { name: 'Закрыть' }).click();
    });
  }
  const vlc = page.getByRole('dialog', { name: 'VLC media player', exact: true });
  await vlc.locator('canvas').focus();
  await vlc.locator('canvas').press('Control+o');
  if (process.env.CLD_MEDIA_PROBE === '1') {
    await page.waitForTimeout(1600);
    console.log('Native windows', await native.evaluateAll(items => items.map(item => item.getAttribute('aria-label'))));
    if (process.env.CLD_SCREENSHOT) await page.screenshot({ path: process.env.CLD_SCREENSHOT });
  }
  const chooser = page.locator('.desktop-dialog:has(.picker-explorer)');
  await chooser.waitFor({ timeout: 8000 });
  assert((await chooser.locator('.explorer-body').boundingBox()).width > 200);
  for (const viewport of [{ width: 320, height: 220 }, { width: 360, height: 310 }, { width: 600, height: 250 }]) {
    await page.setViewportSize(viewport);
    const box = await chooser.boundingBox();
    assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height,
      JSON.stringify({ viewport, box }));
    const cancel = chooser.getByRole('button', { name: 'Отмена', exact: true });
    await cancel.scrollIntoViewIfNeeded();
    const button = await cancel.boundingBox();
    assert(button.x >= 0 && button.y >= 0 && button.x + button.width <= viewport.width && button.y + button.height <= viewport.height);
  }
  await page.setViewportSize({ width: 1280, height: 850 });
  await chooser.getByRole('button', { name: 'Отмена', exact: true }).click();
  await chooser.waitFor({ state: 'detached' });
  await vlc.locator('canvas').click({ position: { x: 28, y: 12 } });
  const menu = page.locator('.native-popup').last();
  await menu.waitFor();
  await menu.click({ position: { x: 56, y: 12 } });
  await chooser.waitFor();
  if (process.env.CLD_SCREENSHOT) await page.screenshot({ path: process.env.CLD_SCREENSHOT });
  console.log('VLC opened the WebGUI Explorer from both entry points, including on compact viewports');
} finally {
  await browser.close();
}
