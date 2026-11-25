import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
const size = { width: 1280, height: 850 };
const page = await browser.newPage({ viewport: size });
page.setDefaultTimeout(12000);

async function login(page) {
  await page.goto(process.env.CLD_BROWSER_URL);
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
}

const icon = (name, scope = page) => scope.locator('.desktop-icons').getByRole('button', { name, exact: true });
const close = window => window.getByRole('button', { name: 'Закрыть', exact: true }).click();
const task = name => page.locator('.desktop-taskbar').getByRole('button', { name, exact: true });
async function position(window) {
  await window.waitFor();
  const { x, y } = await window.boundingBox();
  return { x, y };
}

async function move(window, dx, dy) {
  const title = await window.locator('.title-bar').boundingBox();
  const saved = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/api/rpc') &&
    response.request().postDataJSON()?.operation === 'window-positions' && response.request().postDataJSON()?.action === 'save');
  await page.mouse.move(title.x + 50, title.y + 12);
  await page.mouse.down();
  await page.mouse.move(title.x + 50 + dx, title.y + 12 + dy, { steps: 8 });
  await page.mouse.up();
  assert((await saved).ok());
  return position(window);
}

async function start(name) {
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

try {
  await login(page);
  await icon('Проводник').dblclick();
  const explorer = page.getByRole('dialog', { name: 'Проводник', exact: true });
  const original = await position(explorer);
  const moved = await move(explorer, 290, 270);
  assert.deepEqual(moved, { x: original.x + 290, y: original.y + 270 });
  await explorer.getByRole('button', { name: 'Развернуть', exact: true }).click();
  await explorer.getByRole('button', { name: 'Восстановить', exact: true }).click();
  assert.deepEqual(await position(explorer), moved);
  await page.setViewportSize({ width: 500, height: 340 });
  const caption = explorer.getByRole('button', { name: 'Закрыть', exact: true });
  const rect = await caption.boundingBox();
  assert(rect.x >= 0 && rect.x + rect.width <= 500 && rect.y + rect.height < 312, JSON.stringify(rect));
  await page.setViewportSize(size);
  assert.deepEqual(await position(explorer), moved);
  await close(explorer);
  await icon('Проводник').dblclick();
  assert.deepEqual(await position(explorer), moved);
  const beforeResize = await explorer.boundingBox();
  await page.mouse.move(beforeResize.x + beforeResize.width - 5, beforeResize.y + beforeResize.height - 5);
  await page.mouse.down();
  await page.mouse.move(beforeResize.x + beforeResize.width - 65, beforeResize.y + beforeResize.height - 45, { steps: 6 });
  await page.mouse.up();
  const resized = await explorer.boundingBox();
  assert(resized.width < beforeResize.width && resized.height < beforeResize.height);
  await explorer.getByRole('button', { name: 'Развернуть', exact: true }).click();
  await page.reload();
  await explorer.getByRole('button', { name: 'Восстановить', exact: true }).click();
  assert.deepEqual(await explorer.boundingBox(), resized);
  assert.deepEqual(await position(explorer), moved);
  await close(explorer);

  await icon('Терминал').dblclick();
  const terminals = page.getByRole('dialog', { name: 'Терминал', exact: true });
  const first = terminals.first();
  await first.waitFor();
  const firstPosition = await move(first, 25, 40);
  await icon('Терминал').dblclick();
  const second = terminals.nth(1);
  await second.waitFor();
  const secondPosition = await move(second, 260, 175);
  assert.notDeepEqual(firstPosition, secondPosition);
  await close(first);
  await page.reload();
  assert.deepEqual(await position(terminals.first()), secondPosition);
  assert.equal(await terminals.count(), 1);
  await close(terminals.first());

  await start('Программы');
  const programs = page.getByRole('dialog', { name: 'Программы', exact: true });
  await programs.getByRole('textbox', { name: 'Поиск программ' }).fill('KCalc');
  const launcher = programs.getByRole('button', { name: /^KCalc\b/ });
  await launcher.dblclick();
  const calculator = page.locator('.desk-window.native').filter({ has: page.locator('canvas[aria-label="KCalc"]') });
  await calculator.waitFor();
  const calcPosition = await move(calculator, 220, 180);
  await close(calculator);
  await calculator.waitFor({ state: 'detached' });
  await launcher.dblclick();
  assert.deepEqual(await position(calculator), calcPosition);
  await calculator.getByRole('button', { name: 'Свернуть', exact: true }).click();
  await page.reload();
  await task('KCalc').waitFor();
  await calculator.waitFor({ state: 'hidden' });
  await task('KCalc').click();
  assert.deepEqual(await position(calculator), calcPosition);
  await close(calculator);

  await start('Магазин приложений');
  const store = page.getByRole('dialog', { name: 'Магазин приложений', exact: true });
  await store.getByRole('button', { name: 'Установить', exact: true }).click();
  await store.getByRole('button', { name: 'Открыть', exact: true }).click();
  const player = page.getByRole('dialog', { name: 'Медиаплеер', exact: true });
  await player.waitFor();
  const playerPosition = await move(player, 190, 155);
  await close(player);
  await store.getByRole('button', { name: 'Открыть', exact: true }).click();
  assert.deepEqual(await position(player), playerPosition);
  await page.reload();
  assert.deepEqual(await position(player), playerPosition);
  await store.waitFor();
  assert(Number(await player.evaluate(element => element.style.zIndex)) > Number(await store.evaluate(element => element.style.zIndex)));

  const fresh = await browser.newPage({ viewport: size });
  await login(fresh);
  await icon('Проводник', fresh).dblclick();
  assert.deepEqual(await position(fresh.getByRole('dialog', { name: 'Проводник', exact: true })), moved);
  console.log('Explorer, terminal, native KCalc and web player restored on reload with size, position, z-order and minimize or maximize state');
} finally {
  await browser.close();
}
