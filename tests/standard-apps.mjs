import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
page.setDefaultTimeout(12000);
const failures = [];
page.on('pageerror', error => failures.push(error.message));
page.on('dialog', dialog => { failures.push(dialog.type()); void dialog.dismiss(); });

async function launch(store, name) {
  const item = store.locator('.store-release').filter({ has: page.getByText(name, { exact: true }) });
  await item.getByRole('button', { name: 'Установить', exact: true }).click();
  await item.getByRole('button', { name: 'Открыть', exact: true }).click();
  const win = page.getByRole('dialog', { name, exact: true });
  return { win, app: win.frameLocator('iframe'), close: () => win.getByRole('button', { name: 'Закрыть', exact: true }).click() };
}

function call(operation) {
  return page.evaluate(async payload => {
    const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }, operation);
}

async function saveFrom(app, name, replace = false) {
  await app.getByRole('button', { name: 'Сохранить как…' }).click();
  const picker = page.getByRole('dialog', { name: 'Сохранение файла' });
  await picker.getByRole('textbox', { name: 'Имя файла' }).fill(name);
  await picker.getByRole('button', { name: 'Сохранить', exact: true }).click();
  if (replace) await page.getByRole('button', { name: 'Заменить', exact: true }).click();
  await app.getByRole('status').filter({ hasText: 'Файл сохранён' }).waitFor();
  await picker.waitFor({ state: 'hidden' });
}

try {
  await page.goto(process.env.CLD_BROWSER_URL);
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Магазин приложений' }).click();
  const store = page.getByRole('dialog', { name: 'Магазин приложений' });
  const { home } = await page.evaluate(() => fetch('/api/me').then(response => response.json()));

  const calculator = await launch(store, 'Калькулятор');
  const calc = calculator.app.locator('.calculator-app');
  await calc.focus();
  await page.keyboard.type('200+10%');
  await page.keyboard.press('Enter');
  assert.equal(await calculator.app.locator('output').textContent(), '220');
  await calculator.app.getByRole('button', { name: 'M+', exact: true }).click();
  await calculator.app.getByRole('button', { name: 'C', exact: true }).click();
  await calculator.app.getByRole('button', { name: 'MR', exact: true }).click();
  assert.equal(await calculator.app.locator('output').textContent(), '220');
  await calculator.close();

  const notepad = await launch(store, 'Блокнот');
  const editor = notepad.app.getByRole('textbox', { name: 'Текст документа' });
  await editor.fill('Первая строка\nПроверка поиска');
  await notepad.app.getByRole('button', { name: 'Найти', exact: true }).click();
  await notepad.app.getByRole('textbox', { name: 'Поиск текста' }).fill('поиска');
  await notepad.app.getByRole('button', { name: 'Найти далее', exact: true }).click();
  assert.equal(await editor.evaluate(element => element.value.slice(element.selectionStart, element.selectionEnd)), 'поиска');
  await saveFrom(notepad.app, 'note.txt');
  await editor.fill('Перезаписано\nВторая строка');
  await saveFrom(notepad.app, 'note.txt', true);
  const contents = await call({ operation: 'files', action: 'read', path: `${home}/note.txt` });
  assert.equal(Buffer.from(contents, 'base64').toString(), 'Перезаписано\nВторая строка');
  await notepad.app.getByRole('button', { name: 'Новый', exact: true }).click();
  assert.equal(await editor.inputValue(), '');
  await notepad.app.getByRole('button', { name: 'Открыть…' }).click();
  await page.getByRole('dialog', { name: 'Открыть файл' }).getByRole('button', { name: 'note.txt', exact: true }).dblclick();
  await notepad.app.getByRole('status').filter({ hasText: 'note.txt' }).waitFor();
  assert.equal(await editor.inputValue(), 'Перезаписано\nВторая строка');
  await notepad.close();

  const paint = await launch(store, 'Рисование');
  const canvas = paint.app.getByLabel('Холст');
  await paint.app.getByRole('button', { name: 'Цвет #ff0000', exact: true }).click();
  const bounds = await canvas.boundingBox();
  await page.mouse.move(bounds.x + 35, bounds.y + 40);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 150, bounds.y + 40, { steps: 8 });
  await page.mouse.up();
  const color = () => canvas.evaluate((element, point) => {
    const rect = element.getBoundingClientRect();
    return [...element.getContext('2d').getImageData(Math.round(point.x * element.width / rect.width),
      Math.round(point.y * element.height / rect.height), 1, 1).data];
  }, { x: 90, y: 40 });
  assert.deepEqual(await color(), [255, 0, 0, 255]);
  await paint.app.getByRole('button', { name: 'Отменить', exact: true }).click();
  assert.deepEqual(await color(), [255, 255, 255, 255]);
  await paint.app.getByRole('button', { name: 'Повторить', exact: true }).click();
  assert.deepEqual(await color(), [255, 0, 0, 255]);
  if (process.env.CLD_SCREENSHOT) await paint.win.screenshot({ path: process.env.CLD_SCREENSHOT.replace(/\.png$/, '-paint.png') });
  await saveFrom(paint.app, 'drawing.png');
  const png = await call({ operation: 'files', action: 'read', path: `${home}/drawing.png` });
  assert.equal(Buffer.from(png, 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  await paint.app.getByRole('button', { name: 'Новый', exact: true }).click();
  await paint.app.getByRole('button', { name: 'Открыть…' }).click();
  await page.getByRole('dialog', { name: 'Открыть файл' }).getByRole('button', { name: 'drawing.png', exact: true }).dblclick();
  await paint.app.getByRole('status').filter({ hasText: 'drawing.png' }).waitFor();
  assert.deepEqual(await color(), [255, 0, 0, 255]);
  await paint.close();

  const clock = await launch(store, 'Часы');
  await clock.app.getByRole('button', { name: 'Секундомер', exact: true }).click();
  await clock.app.getByRole('button', { name: 'Старт', exact: true }).click();
  await clock.app.getByRole('button', { name: 'Стоп', exact: true }).click();
  assert.notEqual(await clock.app.locator('output').textContent(), '00:00.00');
  await clock.app.getByRole('button', { name: 'Таймер', exact: true }).click();
  await clock.app.getByRole('spinbutton', { name: 'Минуты' }).fill('0');
  await clock.app.getByRole('spinbutton', { name: 'Секунды' }).fill('1');
  await clock.app.getByRole('button', { name: 'Старт', exact: true }).click();
  await clock.app.getByRole('status').filter({ hasText: 'Время вышло' }).waitFor();
  await clock.close();

  const characters = await launch(store, 'Таблица символов');
  await characters.app.getByRole('button', { name: 'Математика', exact: true }).click();
  await characters.app.getByRole('button', { name: '∞ · U+221E', exact: true }).dblclick();
  assert.equal(await characters.app.getByRole('textbox', { name: 'Символы для копирования' }).inputValue(), '∞');
  await page.context().grantPermissions(['clipboard-read'], { origin: new URL(process.env.CLD_BROWSER_URL).origin });
  await characters.app.getByRole('button', { name: 'Копировать', exact: true }).click();
  await characters.app.getByRole('status').filter({ hasText: 'Скопировано' }).waitFor();
  await characters.win.locator('.title-bar').click({ position: { x: 130, y: 14 } });
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '∞');
  assert.deepEqual(failures, []);
  console.log('Five web apps installed from the registry and verified through the CLD/OS shell');
} finally {
  await browser.close();
}
