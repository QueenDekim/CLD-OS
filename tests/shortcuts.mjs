import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
page.setDefaultTimeout(10000);
const desktop = page.locator('.desktop-icons');
const desktopIcon = (name, scope = page) => scope.locator('.desktop-icons').getByRole('button', { name, exact: true });
const menuItem = name => page.getByRole('menuitem', { name, exact: true });

async function desktopMenu(name) {
  await desktop.click({ button: 'right', position: { x: 1070, y: 530 } });
  await menuItem('Создать ярлык').hover();
  await menuItem(name).click();
}

async function login(scope) {
  await scope.goto(process.env.CLD_BROWSER_URL);
  await scope.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await scope.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await scope.getByRole('button', { name: 'Войти', exact: true }).click();
  await desktopIcon('Проводник', scope).waitFor();
}

try {
  await login(page);
  const home = await page.evaluate(async () => {
    const { home } = await fetch('/api/me').then(response => response.json());
    for (const name of ['drag.txt', 'context.txt', 'desktop.txt']) {
      const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'files', action: 'write', path: `${home}/${name}`, content: btoa(name) }) });
      if (!response.ok) throw new Error(await response.text());
    }
    return home;
  });

  await desktopIcon('Проводник').dblclick();
  const explorer = page.getByRole('dialog', { name: 'Проводник', exact: true });
  await explorer.getByRole('button', { name: 'drag.txt', exact: true }).dragTo(desktop, { targetPosition: { x: 990, y: 410 } });
  await desktopIcon('drag.txt').waitFor();
  const fileCell = await desktopIcon('drag.txt').boundingBox();
  assert(Math.abs(fileCell.x - 990) < 65 && Math.abs(fileCell.y - 410) < 60);
  await explorer.getByRole('button', { name: 'context.txt', exact: true }).click({ button: 'right' });
  await menuItem('Создать ярлык на рабочем столе').click();
  await desktopIcon('context.txt').waitFor();
  await explorer.getByRole('button', { name: 'Закрыть', exact: true }).click();

  await desktopMenu('Файл…');
  const filePicker = page.getByRole('dialog', { name: 'Ярлык файла', exact: true });
  await filePicker.getByRole('button', { name: 'desktop.txt', exact: true }).click();
  await filePicker.getByRole('button', { name: 'Создать ярлык', exact: true }).click();
  await desktopIcon('desktop.txt').waitFor();

  await desktopIcon('Программы').dblclick();
  const programs = page.getByRole('dialog', { name: 'Программы', exact: true });
  const search = programs.getByRole('textbox', { name: 'Поиск программ' });
  await search.fill('KCalc');
  await programs.getByRole('button', { name: /^KCalc\b/ }).dragTo(desktop, { targetPosition: { x: 1085, y: 500 } });
  await desktopIcon('KCalc').waitFor();
  await search.fill('VLC media player');
  await programs.getByRole('button', { name: /^VLC media player\b/i }).click({ button: 'right' });
  await menuItem('Создать ярлык на рабочем столе').click();
  await desktopIcon('VLC media player').waitFor();
  await programs.getByRole('button', { name: 'Закрыть', exact: true }).click();

  await desktopMenu('Программа…');
  const programPicker = page.getByRole('dialog', { name: 'Ярлык программы', exact: true });
  await programPicker.getByRole('textbox', { name: 'Поиск программ' }).fill('Mousepad');
  await programPicker.getByRole('button', { name: /^Mousepad(?! Settings)\b/ }).click();
  await programPicker.getByRole('button', { name: 'Создать ярлык', exact: true }).click();
  await desktopIcon('Mousepad').waitFor();
  const legacyKey = await page.evaluate(async () => {
    const { host, home, username } = await fetch('/api/me').then(response => response.json());
    const key = `cld-shortcuts:${host}:${username}`;
    localStorage.setItem(key, JSON.stringify([{ kind: 'file', target: `${home}/old.txt`, label: 'old.txt' }]));
    return key;
  });
  await page.reload();
  for (const name of ['drag.txt', 'context.txt', 'desktop.txt', 'KCalc', 'VLC media player', 'Mousepad']) await desktopIcon(name).waitFor();
  assert.deepEqual(await desktopIcon('drag.txt').boundingBox(), fileCell);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), legacyKey), null);

  const fresh = await browser.newPage({ viewport: { width: 820, height: 620 } });
  await login(fresh);
  for (const name of ['drag.txt', 'context.txt', 'desktop.txt', 'KCalc', 'VLC media player', 'Mousepad', 'old.txt']) {
    await desktopIcon(name, fresh).waitFor();
  }

  await desktopIcon('KCalc').dblclick();
  const calculator = page.getByRole('dialog', { name: /KCalc/ });
  await calculator.locator('canvas').waitFor();
  await calculator.getByRole('button', { name: 'Закрыть', exact: true }).click();
  const launchingFile = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/rpc') &&
    request.postDataJSON()?.operation === 'launch');
  await desktopIcon('drag.txt').dblclick();
  assert.equal((await launchingFile).postDataJSON().path, `${home}/drag.txt`);
  await desktopIcon('context.txt').click({ button: 'right' });
  await menuItem('Удалить ярлык').click();
  await desktopIcon('context.txt').waitFor({ state: 'detached' });
  await fresh.reload();
  await desktopIcon('old.txt', fresh).waitFor();
  assert.equal(await desktopIcon('context.txt', fresh).count(), 0);
  const originalExists = await page.evaluate(async path => {
    const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'files', action: 'list', path }) });
    return (await response.json()).some(entry => entry.name === 'context.txt');
  }, home);
  assert(originalExists);
  console.log('Desktop shortcuts: creation, migration, layout, opening and removal verified across independent browser sessions');
} finally {
  await browser.close();
}
