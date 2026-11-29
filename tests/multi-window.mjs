import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME, args: process.env.CLD_BROWSER_LOOPBACK
  ? ['--host-resolver-rules=MAP localhost ' + process.env.CLD_BROWSER_LOOPBACK] : [] });
const origin = process.env.CLD_BROWSER_URL;
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, ignoreHTTPSErrors: origin.startsWith('https://localhost:') });
page.setDefaultTimeout(15000);
const explorer = page.getByRole('dialog', { name: 'Проводник', exact: true });
const notepad = page.locator('.desk-window[data-store-app="notepad"]');
let scratch;

async function json(path, payload) {
  return page.evaluate(async ({ path, payload }) => {
    const response = await fetch(path, payload === undefined ? undefined : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }, { path, payload });
}
const files = (action, path, data = {}) => json('/api/rpc', { operation: 'files', action, path, ...data });
const write = (path, value) => files('write', path, { content: Buffer.from(value).toString('base64') });
const field = (window, label) => window.getByLabel(label, { exact: true });
const navigate = async (window, path) => {
  await field(window, 'Адрес').fill(path);
  await field(window, 'Адрес').press('Enter');
};
async function start(title) {
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('menuitem', { name: title, exact: true }).click();
}
async function slide(window, left) {
  const title = await window.locator('.title-bar').boundingBox();
  await page.mouse.move(title.x + 75, title.y + 13);
  await page.mouse.down();
  await page.mouse.move(left + 75, title.y + 13, { steps: 12 });
  await page.mouse.up();
}

try {
  await page.goto(origin);
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
  const user = await json('/api/me');
  scratch = user.home + '/multi-window-' + crypto.randomUUID();
  const source = scratch + '/source';
  const destination = scratch + '/destination';
  for (const folder of [scratch, source, destination, source + '/folder']) await files('mkdir', folder);
  await write(source + '/move.txt', 'one');
  await write(source + '/folder/inside.txt', 'two');
  await write(source + '/copy.txt', 'three');

  await start('Проводник');
  await navigate(explorer.first(), source);
  await explorer.first().getByText('move.txt', { exact: true }).waitFor();
  await start('Проводник');
  const right = explorer.nth(1);
  await navigate(right, destination);
  await slide(right, 835);
  const target = right.getByLabel('Содержимое папки', { exact: true });
  for (const entry of ['move.txt', 'folder']) {
    await explorer.first().getByText(entry, { exact: true }).dragTo(target, { targetPosition: { x: 60, y: 165 } });
    await right.getByText(entry, { exact: true }).waitFor();
    await explorer.first().getByText(entry, { exact: true }).waitFor({ state: 'detached' });
  }
  assert.equal(await files('read', destination + '/folder/inside.txt'), Buffer.from('two').toString('base64'));
  const copy = explorer.first().getByText('copy.txt', { exact: true });
  await copy.click();
  await page.keyboard.press('Control+c');
  await target.click({ position: { x: 60, y: 165 } });
  await page.keyboard.press('Control+v');
  await right.getByText('copy.txt', { exact: true }).waitFor();
  await copy.waitFor();

  const catalog = await json('/api/store');
  const release = catalog.available.find(app => app.id === 'notepad');
  assert.ok(release);
  await json('/api/store', { action: 'install', id: release.id, version: release.version });
  await start('Программы');
  const applications = page.getByRole('dialog', { name: 'Программы', exact: true });
  await applications.getByRole('button', { name: 'Обновить', exact: true }).click();
  const launch = applications.getByText(release.name, { exact: true });
  await launch.dblclick();
  await notepad.first().waitFor();
  await slide(notepad.first(), 835);
  await launch.dblclick();
  const edit = index => notepad.nth(index).locator('iframe').contentFrame().locator('textarea');
  for (const [index, text] of ['first instance', 'second instance'].entries()) {
    const saved = page.waitForResponse(response => response.request().method() === 'PUT' &&
      /\/api\/app-state\/[^/]+\/text$/.test(response.url()));
    await edit(index).fill(text);
    assert((await saved).ok());
  }
  await page.reload();
  await page.waitForFunction(({ source, destination }) => {
    const locations = [...document.querySelectorAll('.desk-window.files .explorer-address input')].map(input => input.value);
    return locations.length === 2 && locations.includes(source) && locations.includes(destination);
  }, { source, destination });
  await page.waitForFunction(() => document.querySelectorAll('.desk-window[data-store-app="notepad"]').length === 2);
  for (const [index, text] of ['first instance', 'second instance'].entries()) {
    const until = Date.now() + 10000;
    while (await edit(index).inputValue() !== text && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(await edit(index).inputValue(), text);
  }
  console.log('Independent Explorer directories, file and directory drag/drop, shared clipboard and web app state verified');
} finally {
  if (scratch) await files('delete', scratch, { recursive: true }).catch(() => {});
  await page.evaluate(() => fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).catch(() => {});
  await browser.close();
}
