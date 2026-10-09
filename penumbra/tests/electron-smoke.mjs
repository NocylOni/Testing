// Launches the real Electron app (needs a display: use `xvfb-run -a node tests/electron-smoke.mjs` on Linux CI).
import { _electron as electron } from 'playwright-core';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'tests', 'out');
fs.mkdirSync(out, { recursive: true });
const electronPath = createRequire(import.meta.url)('electron');

const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(ok ? 'PASS' : 'FAIL', name, extra); };

const app = await electron.launch({
  executablePath: electronPath,
  args: ['.', '--no-sandbox', path.join('tests', 'assets', 'still-life.png')],
  cwd: root,
});
const win = await app.firstWindow();
const problems = [];
win.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
win.on('pageerror', (e) => problems.push(e.message));

await win.waitForSelector('#app:not(.empty)', { timeout: 60000 });   // image passed as argv was opened
check('image from the command line was opened', true);
check('preload bridge present', (await win.evaluate(() => typeof window.penumbra?.onOpenFile)) === 'function');
check('node is NOT exposed to the page', (await win.evaluate(() => typeof require === 'undefined' && typeof process === 'undefined')));
await win.waitForSelector('#gallery:not([hidden])', { timeout: 60000 });
await win.waitForFunction(() => document.querySelectorAll('#galleryGrid .thumb canvas').length >= 8, null, { timeout: 120000 });
await win.screenshot({ path: path.join(out, 'electron-gallery.png') });
await win.keyboard.press('Escape');
const title = await win.title();
check('window title shows file + app name', title === 'still-life.png — Penumbra', title);
const name = await win.locator('#fileName').textContent();
check('file name shown', name === 'still-life.png', name);
const isPackaged = await app.evaluate(({ app }) => app.isPackaged);
console.log('app.isPackaged =', isPackaged, '· version', await app.evaluate(({ app }) => app.getVersion()));
await win.screenshot({ path: path.join(out, 'electron-main.png') });
await app.close();
console.log('page problems:', problems.length ? '\n' + problems.join('\n') : 'none');
process.exit(results.every(Boolean) && !problems.length ? 0 : 1);
