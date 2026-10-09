// Robustness: awkward images and the less-travelled UI paths.
import { chromium } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serve } from '../scripts/serve.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, 'out', 'edge');
const CHROME = process.env.CHROME || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const server = await serve(5196);
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const page = await (await browser.newContext({ viewport: { width: 1480, height: 920 }, acceptDownloads: true })).newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
let fails = 0;
const check = (n, ok, extra = '') => { if (!ok) fails++; console.log(ok ? 'PASS' : 'FAIL', n, extra); };

await page.goto('http://127.0.0.1:5196/index.html');
for (const f of ['huge.jpg', 'tiny-portrait.png', 'transparent.png', 'flat.png', 'white.png', 'panorama.png']) {
  const t0 = Date.now();
  await page.setInputFiles('#fileInput', path.join(dir, f));
  await page.waitForSelector('#gallery:not([hidden])', { timeout: 120000 });
  const loadMs = Date.now() - t0;
  await page.waitForFunction(() => document.querySelectorAll('#galleryGrid .thumb canvas').length >= 8, null, { timeout: 120000 });
  const thumbMs = Date.now() - t0;
  await page.keyboard.press('Escape');
  // exercise every view + a pencil render + a zone render for each image
  for (const k of ['2', '3', '4', '5', '6', '7', '8']) { await page.keyboard.press(k); await page.waitForTimeout(150); }
  await page.waitForSelector('#progress', { state: 'hidden', timeout: 120000 });
  await page.keyboard.press('1');
  await page.evaluate(() => { const { A, pickZone } = window.__penumbra; pickZone(A.an.w * 0.4, A.an.h * 0.5); });
  await page.waitForFunction(() => !document.querySelector('#tab-zone canvas.busy'), null, { timeout: 60000 });
  const dims = await page.evaluate(() => `${window.__penumbra.A.an.w}x${window.__penumbra.A.an.h}`);
  check(`${f} (${dims}) loads, all views + zone render`, true, `load ${loadMs}ms, thumbnails ${thumbMs}ms`);
  await page.screenshot({ path: path.join(dir, `shot-${f}.png`) });
}

// a corrupt file must produce a friendly message, not a dead app
await page.setInputFiles('#fileInput', path.join(dir, 'corrupt.png'));
await page.waitForSelector('#toast:not([hidden])', { timeout: 20000 });
check('corrupt file → toast', /Could not open/.test(await page.locator('#toast').textContent()), await page.locator('#toast').textContent());
check('app still responsive after corrupt file', await page.locator('#view').isVisible());

// measure tool: first segment is the unit, second reported as a ratio
await page.keyboard.press('m');
const box = await page.locator('#view').boundingBox();
const drag = async (x0, y0, x1, y1) => { await page.mouse.move(box.x + x0, box.y + y0); await page.mouse.down(); await page.mouse.move(box.x + (x0 + x1) / 2, box.y + (y0 + y1) / 2); await page.mouse.move(box.x + x1, box.y + y1); await page.mouse.up(); };
await drag(400, 300, 400, 400);   // unit: 100 screen px vertical
await drag(450, 350, 650, 350);   // 200 screen px horizontal → ratio 2.00
const m = await page.evaluate(() => window.__penumbra.A.measure.map((s) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y)));
check('measure: two segments recorded, ratio ≈ 2', m.length === 2 && Math.abs(m[1] / m[0] - 2) < 0.05, JSON.stringify(m.map((v) => +v.toFixed(1))));
await page.screenshot({ path: path.join(dir, 'shot-measure.png') });
await page.keyboard.press('v');

// role override changes the chip
await page.setInputFiles('#fileInput', path.join(here, 'assets', 'still-life.png'));
await page.waitForSelector('#gallery:not([hidden])'); await page.keyboard.press('Escape');
await page.evaluate(() => window.__penumbra.pickZone(440, 330));
await page.waitForFunction(() => !document.querySelector('#tab-zone canvas.busy'), null, { timeout: 60000 });
await page.click('.role-edit');
await page.click('#menu button:has-text("Highlight")');
check('role override applied', (await page.locator('.zone-head .chip').textContent()).includes('Highlight'));

// light handle drag recomputes the roles
await page.keyboard.press('3');
const before = await page.evaluate(() => window.__penumbra.A.an.light.angle);
const hp = await page.evaluate(() => { const v = window.__penumbra.viewer; const g = v._lightGeom(); return g.h; });
await page.mouse.move(box.x + hp.x, box.y + hp.y); await page.mouse.down();
await page.mouse.move(box.x + hp.x + 150, box.y + hp.y + 160, { steps: 6 }); await page.mouse.up();
const after = await page.evaluate(() => ({ a: window.__penumbra.A.an.light.angle, manual: window.__penumbra.A.an.light.manual }));
check('dragging the sun sets a manual light direction', after.manual === true && Math.abs(after.a - before) > 0.3, `${before.toFixed(2)} → ${after.a.toFixed(2)}`);

// zoom + pencil detail re-render, and a zone export
await page.keyboard.press('8'); await page.waitForSelector('#progress', { state: 'hidden', timeout: 120000 });
await page.evaluate(() => window.__penumbra.viewer.zoomTo(4));
await page.waitForTimeout(3000);
check('pencil detail render present when zoomed', await page.evaluate(() => !!window.__penumbra.viewer.detail));
const [dl] = await Promise.all([page.waitForEvent('download'), (async () => { await page.click('#btnExport'); await page.click('#menu button:has-text("Zone")'); })()]);
const fp = path.join(dir, 'zone-export.png'); await dl.saveAs(fp);
check('zone export saved', fs.statSync(fp).size > 10000);

console.log('console errors:', errors.length ? errors : 'none');
await browser.close(); server.close();
process.exit(fails || errors.length ? 1 : 0);
