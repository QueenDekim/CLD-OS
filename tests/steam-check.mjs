import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const { chromium } = await import(process.env.CLD_PLAYWRIGHT ? pathToFileURL(process.env.CLD_PLAYWRIGHT) : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CLD_CHROME });
try {
  const page = await browser.newPage({ viewport: { width: 920, height: 680 } });
  const streams = new Map();
  page.on('websocket', socket => {
    const id = new URL(socket.url()).pathname.match(/\/api\/stream\/frame\/(\d+)$/)?.[1];
    if (!id) return;
    const trace = { received: 0, pointer: undefined };
    streams.set(Number(id), trace);
    socket.on('framereceived', ({ payload }) => { if (Buffer.isBuffer(payload)) ++trace.received; });
    socket.on('framesent', ({ payload }) => {
      const message = typeof payload === 'string' && JSON.parse(payload);
      if (message?.action === 'pointer') trace.pointer = message;
    });
  });
  await page.goto(process.env.CLD_BROWSER_URL || 'https://cld-os.dekimdev.ru');
  await page.getByLabel('Пользователь Linux').fill(process.env.CLD_BROWSER_USER);
  await page.getByLabel('Пароль').fill(process.env.CLD_BROWSER_PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.locator('.desktop-icons').getByRole('button', { name: 'Программы', exact: true }).dblclick();
  const programs = page.getByRole('dialog', { name: 'Программы', exact: true });
  await programs.getByRole('button', { name: /^Steam\b/i }).first().dblclick();
  const steam = page.getByRole('dialog', { name: /^(?:Steam|Sign in to Steam|Steam Login)$/i })
    .filter({ has: page.locator('canvas') }).last();
  const appeared = await steam.waitFor({ timeout: 600000 }).then(() => true, () => false);
  const windows = await page.locator('.desk-window.native').evaluateAll(all => all.map(win => win.getAttribute('aria-label')));
  console.log('Steam launch window titles:', JSON.stringify(windows));
  if (appeared) {
    const canvas = steam.locator('canvas');
    await steam.locator('.title-bar').click({ position: { x: 28, y: 10 } });
    await canvas.evaluate(element => new Promise((resolve, reject) => {
      const expires = Date.now() + 10000;
      const waitForFrame = () => {
        if (element.width === 700 && element.height === 440) resolve();
        else if (Date.now() > expires) reject(new Error(`No Steam frame. Canvas ${element.width} × ${element.height}`));
        else requestAnimationFrame(waitForFrame);
      };
      waitForFrame();
    }));
    const pointOnCanvas = await canvas.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const scale = Math.min(width / element.width, height / element.height);
      return { x: x + width / 2 - element.width * scale * .08, y: y + height / 2 + element.height * scale * .05 };
    });
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.outerHTML.slice(0, 180), pointOnCanvas);
    await page.mouse.move(pointOnCanvas.x, pointOnCanvas.y, { steps: 4 });
    await page.waitForTimeout(220);
    const title = await steam.getAttribute('aria-label');
    const observed = await page.evaluate(async title => {
      const identity = await (await fetch('/api/me')).json();
      const call = async body => {
        const response = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (!response.ok) throw new Error(await response.text());
        return response.json();
      };
      const windows = await call({ operation: 'windows' });
      const target = windows.find(item => item.title === title);
      if (!target) throw new Error(`Window disappeared: ${title}`);
      const script = `${identity.home}/mouse.py`;
      const report = `${identity.home}/mouse.txt`;
      await call({ operation: 'files', action: 'write', path: script, content: btoa(
        `from Xlib import display\nfrom pathlib import Path\np = display.Display().screen().root.query_pointer()\nPath(${JSON.stringify(report)}).write_text(f'{p.root_x} {p.root_y}')\n`) });
      await call({ operation: 'run', command: `/usr/bin/python3 ${script}` });
      for (let attempt = 0; attempt < 30; attempt++) {
        try {
          const encoded = await call({ operation: 'files', action: 'read', path: report });
          const { id, x, y, width, height } = target;
          return { target: { id, x, y, width, height }, point: atob(encoded).split(' ').map(Number) };
        } catch { await new Promise(resolve => setTimeout(resolve, 90)); }
      }
      throw new Error('No X11 pointer report');
    }, title);
    const { target, point } = observed;
    const trace = streams.get(target.id);
    assert(Math.abs(point[0] - target.x - target.width * .42) < 3 && Math.abs(point[1] - target.y - target.height * .55) < 3,
      JSON.stringify({ ...observed, hit, trace }));
    console.log('Steam window pointer matches the displayed canvas coordinates');
    if (process.env.CLD_SCREENSHOT) await page.screenshot({ path: process.env.CLD_SCREENSHOT });
  } else {
    throw new Error('Steam did not open its main or login window');
  }
  await page.evaluate(() => fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
} finally {
  await browser.close();
}
