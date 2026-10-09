// End-to-end walk through the real UI in headless Chromium; saves screenshots to tests/out.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../scripts/serve.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'out');
fs.mkdirSync(out, { recursive: true });
const CHROME = process.env.CHROME || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';

const server = await serve(5198);
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1480, height: 920 }, deviceScaleFactor: 1, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));

const shot = async (name) => { await page.screenshot({ path: path.join(out, name) }); console.log('shot', name); };
const results = [];
const check = (name, ok, extra = '') => { results.push([name, ok]); console.log(ok ? 'PASS' : 'FAIL', name, extra); };

await page.goto('http://127.0.0.1:5198/index.html');
await shot('e2e-00-welcome.png');
check('welcome visible', await page.locator('#welcome').isVisible());

await page.click('#btnSample');
await page.waitForSelector('#gallery:not([hidden])', { timeout: 60000 });
await page.waitForFunction(() => [...document.querySelectorAll('#galleryGrid .thumb canvas')].length >= 8, null, { timeout: 120000 });
await shot('e2e-01-gallery.png');
check('gallery has 8 thumbnails', (await page.locator('#galleryGrid .thumb canvas').count()) === 8);

await page.click('#galleryGrid .g-card:nth-child(2)'); // hyperrealism
await page.waitForSelector('#progress', { state: 'hidden', timeout: 120000 });
await page.waitForTimeout(600);
await shot('e2e-02-pencil-view.png');
check('style switched', (await page.locator('#styleName').textContent()) === 'Hyperrealism');

// pick a zone on the sphere terminator by clicking canvas
const box = await page.locator('#view').boundingBox();
await page.evaluate(() => window.__penumbra.showView('reference'));
await page.waitForTimeout(200);
const pt = await page.evaluate(() => { const v = window.__penumbra.viewer; const p = v.toScreen(440, 330); return p; });
await page.mouse.click(box.x + pt.x, box.y + pt.y);
await page.waitForFunction(() => !document.querySelector('#tab-zone canvas.busy'), null, { timeout: 60000 });
await page.waitForTimeout(500);
await shot('e2e-03-zone.png');
check('zone panel shown', await page.locator('#tab-zone .duo').isVisible());

for (const [n, key] of [['values', '2'], ['light', '3'], ['edges', '4'], ['shapes', '5'], ['flow', '6'], ['squint', '7']]) {
  await page.keyboard.press(key);
  await page.waitForTimeout(400);
  await shot(`e2e-view-${n}.png`);
}

// stepper
await page.keyboard.press('1');
await page.click('#tab-zone .step:nth-child(3)');
await page.waitForTimeout(900);
await shot('e2e-04-step3.png');

// zone lab
await page.keyboard.press('Enter');
await page.waitForSelector('#lab:not([hidden])');
await page.waitForFunction(() => document.querySelector('#labBusy').hidden, null, { timeout: 60000 });
await shot('e2e-05-lab.png');
await page.keyboard.press('Escape');

// style tab
await page.click('.tab[data-tab=style]');
await shot('e2e-06-styletab.png');
await page.click('.tab[data-tab=learn]');
await shot('e2e-07-learn.png');

// zoomed pencil view -> detail re-render
await page.click('.tab[data-tab=zone]');
await page.keyboard.press('8');
await page.waitForSelector('#progress', { state: 'hidden', timeout: 120000 });
await page.evaluate(() => { const v = window.__penumbra.viewer; v.zoomTo(3.2, v.w / 2, v.h / 2); });
await page.waitForTimeout(3500);
await shot('e2e-08-pencil-zoomed.png');

// export download
const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), (async () => { await page.click('#btnExport'); await page.click('#menu button:nth-child(1)'); })()]);
const fp = path.join(out, 'e2e-export.png');
await dl.saveAs(fp);
check('export produced a PNG', fs.statSync(fp).size > 20000, `${fs.statSync(fp).size} bytes`);

console.log('\nconsole problems:', errors.length ? '\n' + errors.join('\n') : 'none');
const failed = results.filter(([, ok]) => !ok);
console.log(failed.length ? `${failed.length} FAILED` : 'all checks passed');
await browser.close(); server.close();
process.exit(failed.length || errors.length ? 1 : 0);
