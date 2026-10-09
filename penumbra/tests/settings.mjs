// Style-tab controls: every setting must re-plan and re-render without errors, and must actually change the output.
import { chromium } from 'playwright-core';
import { serve } from '../scripts/serve.mjs';
const server = await serve(5194);
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: ['--no-sandbox'] });
const page = await (await browser.newContext({ viewport: { width: 1480, height: 920 } })).newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
let fails = 0;
const check = (n, ok, extra = '') => { if (!ok) fails++; console.log(ok ? 'PASS' : 'FAIL', n, extra); };

await page.goto('http://127.0.0.1:5194/index.html');
await page.click('#btnSample');
await page.waitForSelector('#gallery:not([hidden])', { timeout: 60000 });
await page.keyboard.press('Escape');
await page.evaluate(() => window.__penumbra.pickZone(440, 330));
const settle = () => page.waitForFunction(() => !document.querySelector('#tab-zone canvas.busy'), null, { timeout: 60000 }).then(() => page.waitForTimeout(250));
const sig = () => page.evaluate(() => { const c = window.__penumbra.inspector.z.penCanvas; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let s = 0, n = 0; for (let i = 0; i < d.length; i += 97) { s += d[i]; n++; } return Math.round((s / n) * 100) / 100 + ':' + d[1000] + d[40000]; });
await settle();
const base = await sig();
await page.click('.tab[data-tab=style]');

const changes = [
  ['lead 0.3 mm', () => page.click('#tab-style .seg button:has-text("0.3")')],
  ['lead 0.9 mm', () => page.click('#tab-style .seg button:has-text("0.9")')],
  ['drop 4B grade', () => page.click('#tab-style .chip-btn:has-text("4B")')],
  ['A3 paper', () => page.selectOption('#tab-style select >> nth=0', 'a3')],
  ['rough tooth', () => page.selectOption('#tab-style select >> nth=1', 'rough')],
  ['new hand', () => page.click('#tab-style button:has-text("A different hand")')],
];
let last = base;
for (const [name, act] of changes) {
  await act(); await settle();
  const now = await sig();
  check(`${name} re-renders the zone (output changed)`, now !== last, `${last} → ${now}`);
  last = now;
}
// every style once, with the current kit
for (const id of ['realism', 'hyper', 'hatch', 'cross', 'stipple', 'contour', 'cartoon', 'grotesque']) {
  await page.evaluate((i) => window.__penumbra.app.changeSettings({ styleId: i }), id);
  await settle();
  const info = await page.evaluate(() => ({ passes: window.__penumbra.inspector.act.length, name: document.querySelector('#styleName').textContent }));
  check(`style ${id}: ${info.passes} active passes`, info.passes > 0, info.name);
}
// the only grade left being one — plan must still work
await page.evaluate(() => window.__penumbra.app.changeSettings({ grades: ['HB'], styleId: 'realism' }));
await settle();
check('works with a single grade (HB only)', (await page.evaluate(() => window.__penumbra.inspector.act.length)) > 0);
// settings persist
await page.reload();
const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('penumbra.settings')));
check('settings persisted to localStorage', saved && saved.grades.length === 1 && saved.styleId === 'realism', JSON.stringify(saved && saved.grades));
console.log('console errors:', errors.length ? errors : 'none');
await browser.close(); server.close();
process.exit(fails || errors.length ? 1 : 0);
