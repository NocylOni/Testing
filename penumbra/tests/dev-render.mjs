// Development driver: loads an image in headless Chromium, runs the engine, dumps PNGs to tests/out.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../scripts/serve.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'out');
fs.mkdirSync(out, { recursive: true });
const CHROME = process.env.CHROME || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';

export async function withPage(fn) {
  const server = await serve(5199);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('console', (m) => console.log('[page]', m.text()));
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto('http://127.0.0.1:5199/__tests__/harness.html');
  await page.waitForFunction('window.__ready === true');
  try { return await fn(page); } finally { await browser.close(); server.close(); }
}

export async function savePng(page, expr, name) {
  const data = await page.evaluate(expr);
  fs.writeFileSync(path.join(out, name), Buffer.from(data.split(',')[1], 'base64'));
  console.log('wrote', name);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const which = process.argv[2] || 'analysis';
  const image = process.argv[3] || 'still-life.png';
  await withPage(async (page) => {
    const t0 = Date.now();
    await page.evaluate(async (img) => { window.an = await window.H.loadImage('/__tests__/assets/' + img); const t = performance.now(); await window.an.build(); window.__buildMs = performance.now() - t; }, image);
    console.log('analysis ms', await page.evaluate('window.__buildMs | 0'));
    if (which === 'analysis') {
      for (const [name, expr] of [
        ['roles.png', 'H.L.renderRoles(an).toDataURL()'],
        ['edges.png', 'H.L.renderEdges(an).toDataURL()'],
        ['shapes.png', 'H.L.renderShapes(an,{levels:4}).toDataURL()'],
        ['flow.png', 'H.L.renderFlow(an).toDataURL()'],
        ['values.png', 'H.L.renderValues(an).toDataURL()'],
      ]) await savePng(page, expr, name);
      console.log('light', await page.evaluate('JSON.stringify(an.light)'));
    }
    if (which === 'pencil') {
      const ids = (process.argv[4] || 'realism,hyper,hatch,cross,stipple,contour,cartoon,grotesque').split(',');
      const zone = JSON.parse(process.argv[5] || '{"cx":420,"cy":330,"size":140}');
      for (const id of ids) {
        const ms = await page.evaluate(({ id, zone }) => {
          const style = H.styleById(id);
          const an = window.an;
          const fields = H.buildFields(an, style);
          const plan = H.buildPlan(style, { leadMm: 0.5, grades: H.DEFAULT_GRADES });
          let t = performance.now();
          const full = H.renderPencilSync(an, fields, plan, { x0: 0, y0: 0, x1: an.w, y1: an.h }, 1100, { style, paperLongMm: 260, tooth: 'medium', seed: 1 });
          const tFull = performance.now() - t;
          window.__full = full;
          t = performance.now();
          const h = zone.size / 2;
          const z = H.renderPencilSync(an, fields, plan, { x0: zone.cx - h, y0: zone.cy - h, x1: zone.cx + h, y1: zone.cy + h }, 700, { style, paperLongMm: 260, tooth: 'medium', seed: 1 });
          window.__zone = z;
          return { tFull: Math.round(tFull), tZone: Math.round(performance.now() - t), layers: plan.layers.length, drawnFull: full.pencilInfo.drawn.length, drawnZone: z.pencilInfo.drawn.length };
        }, { id, zone });
        console.log(id, JSON.stringify(ms));
        await savePng(page, 'window.__full.toDataURL()', `pencil-${id}.png`);
        await savePng(page, 'window.__zone.toDataURL()', `zone-${id}.png`);
      }
    }
    console.log('total', Date.now() - t0, 'ms');
  });
}
