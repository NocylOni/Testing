// Renders the app icon (build/icon.png + a multi-size build/icon.ico) with headless Chromium.
// Run once: `npm run icon` (needs a Chromium; set CHROME=/path/to/chrome if it is not found).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const SIZES = [16, 24, 32, 48, 64, 128, 256];

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const page = await browser.newPage();
const draw = (S) => `(() => {
  const S = ${S}, c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d');
  const rr = (r) => { x.beginPath(); x.roundRect(0, 0, S, S, r); };
  const bg = x.createLinearGradient(0, 0, 0, S); bg.addColorStop(0, '#2b2f38'); bg.addColorStop(1, '#15171c');
  rr(S * 0.22); x.fillStyle = bg; x.fill();
  x.save(); rr(S * 0.22); x.clip();
  x.filter = 'blur(' + (S * 0.04) + 'px)'; x.fillStyle = 'rgba(0,0,0,0.62)';
  x.beginPath(); x.ellipse(S * 0.6, S * 0.77, S * 0.3, S * 0.085, 0, 0, Math.PI * 2); x.fill(); x.filter = 'none'; x.restore();
  const g = x.createRadialGradient(S * 0.36, S * 0.32, S * 0.02, S * 0.46, S * 0.46, S * 0.34);
  g.addColorStop(0, '#fffaf0'); g.addColorStop(0.45, '#d8d2c4'); g.addColorStop(0.8, '#77746e'); g.addColorStop(1, '#2e2f35');
  x.fillStyle = g; x.beginPath(); x.arc(S * 0.45, S * 0.45, S * 0.27, 0, Math.PI * 2); x.fill();
  return c.toDataURL('image/png');
})()`;
const pngs = [];
for (const s of SIZES) pngs.push(Buffer.from((await page.evaluate(draw(s))).split(',')[1], 'base64'));
const big = Buffer.from((await page.evaluate(draw(512))).split(',')[1], 'base64');
await browser.close();

fs.mkdirSync(path.join(root, 'build'), { recursive: true });
fs.writeFileSync(path.join(root, 'build', 'icon.png'), big);
// ICO container with PNG-compressed images (supported since Windows Vista)
const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(SIZES.length, 4);
let offset = 6 + 16 * SIZES.length;
const dir = SIZES.map((s, i) => {
  const e = Buffer.alloc(16);
  e[0] = s === 256 ? 0 : s; e[1] = s === 256 ? 0 : s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(pngs[i].length, 8); e.writeUInt32LE(offset, 12); offset += pngs[i].length; return e;
});
fs.writeFileSync(path.join(root, 'build', 'icon.ico'), Buffer.concat([head, ...dir, ...pngs]));
console.log('wrote build/icon.png and build/icon.ico');
