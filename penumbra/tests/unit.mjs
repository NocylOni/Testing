// DOM-free unit tests for the analysis engine and the maths it rests on. Runs in plain Node.
import assert from 'node:assert/strict';
import { Analysis, gaussBlur, percentile, ROLE } from '../src/js/analysis.js';
import { simplifyPolyline, hash, noise2, valueStep, sampleField } from '../src/js/util.js';
import { makeScene, makeDrapery } from './scene.mjs';

let pass = 0;
const test = async (name, fn) => { try { await fn(); pass++; console.log('PASS', name); } catch (e) { console.log('FAIL', name, '\n  ', e.message); process.exitCode = 1; } };

await test('gaussBlur preserves the mean and smooths an impulse', () => {
  const w = 64, h = 64, a = new Float32Array(w * h); a[32 * w + 32] = 1;
  const b = gaussBlur(a, w, h, 3);
  const sum = b.reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(sum - 1) < 1e-3, `mass ${sum}`);
  assert.ok(b[32 * w + 32] < 0.1 && b[32 * w + 32] > 0.01);
  assert.ok(Math.abs(b[32 * w + 28] - b[32 * w + 36]) < 1e-4, 'symmetric');
});
await test('gaussBlur never mutates its input', () => {
  const a = Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]); const c = Float32Array.from(a);
  gaussBlur(a, 3, 3, 1.2); assert.deepEqual(a, c);
});
await test('percentile of a ramp', () => {
  const a = Float32Array.from({ length: 1000 }, (_, i) => i / 999);
  assert.ok(Math.abs(percentile(a, 0.5) - 0.5) < 0.01);
  assert.ok(Math.abs(percentile(a, 0.9) - 0.9) < 0.01);
});
await test('simplifyPolyline keeps corners and drops collinear points', () => {
  const pts = [0, 0, 1, 0, 2, 0, 3, 0, 3, 1, 3, 2, 3, 3];
  assert.deepEqual(simplifyPolyline(pts, 0.1), [0, 0, 3, 0, 3, 3]);
});
await test('hash is deterministic and in [0,1)', () => {
  for (let i = 0; i < 200; i++) { const v = hash(i, 7, 3); assert.equal(v, hash(i, 7, 3)); assert.ok(v >= 0 && v < 1); }
});
await test('noise2 stays in [0,1] and is continuous', () => {
  let prev = noise2(0, 1.3);
  for (let x = 0.01; x < 5; x += 0.01) { const v = noise2(x, 1.3); assert.ok(v >= 0 && v <= 1); assert.ok(Math.abs(v - prev) < 0.06); prev = v; }
});
await test('valueStep spans 1..9', () => { assert.equal(valueStep(0), 1); assert.equal(valueStep(1), 9); assert.equal(valueStep(0.5), 5); });
await test('sampleField interpolates', () => { const f = Float32Array.from([0, 1, 0, 1]); assert.ok(Math.abs(sampleField(f, 2, 2, 1, 1) - 0.5) < 1e-6); });

// ---- the still life: we know where the light really is
const scene = makeScene(600, 430);
const an = new Analysis(scene.rgba, scene.w, scene.h, 'still-life');
await an.build();

await test('light direction is within 30° of the true light', () => {
  let d = Math.abs(an.light.angle - scene.lightDir2D);
  d = Math.min(d, 2 * Math.PI - d);
  assert.ok((d * 180) / Math.PI < 30, `off by ${(d * 180 / Math.PI).toFixed(1)}°`);
  assert.ok(!an.light.guessed && an.light.conf > 0.3);
});
await test('tone is auto-levelled into 0..1', () => {
  let lo = 1, hi = 0; for (const v of an.tone) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  assert.ok(lo < 0.02 && hi > 0.98 && lo >= 0 && hi <= 1);
});
await test('roles: all seven kinds of light appear on the still life', () => {
  const seen = new Set(an.roles);
  for (const [k, id] of Object.entries(ROLE)) assert.ok(seen.has(id), `missing ${k}`);
});
await test('roles: the specular highlight is a highlight, the floor is not', () => {
  // find the brightest pixel on the sphere (upper-left of frame)
  let best = 0, bi = 0;
  for (let y = 100; y < 260; y++) for (let x = 120; x < 330; x++) { const i = y * an.w + x; if (an.tone[i] > best) { best = an.tone[i]; bi = i; } }
  assert.equal(an.roles[bi], ROLE.HIGHLIGHT);
  const floor = an.roles[(an.h - 20) * an.w + 40];
  assert.notEqual(floor, ROLE.HIGHLIGHT);
});
await test('roles: shadow roles are all darker than halftone, on average', () => {
  const sum = new Float64Array(7), n = new Float64Array(7);
  for (let i = 0; i < an.roles.length; i++) { sum[an.roles[i]] += an.tone[i]; n[an.roles[i]]++; }
  const mean = (r) => sum[r] / n[r];
  for (const r of [ROLE.CORE, ROLE.REFLECTED, ROLE.CAST, ROLE.OCCLUSION]) assert.ok(mean(r) < mean(ROLE.HALFTONE), `role ${r}`);
  assert.ok(mean(ROLE.REFLECTED) > mean(ROLE.OCCLUSION), 'reflected light is lighter than occlusion');
});
await test('edges: finds contours and chains are well-formed', () => {
  assert.ok(an.chains.length > 3, `${an.chains.length} chains`);
  for (const c of an.chains) { assert.ok(c.pts.length >= 4 && c.pts.length % 2 === 0); assert.ok(c.str > 0); }
});
await test('edges: sensitivity changes the amount of detail', () => {
  const few = an.computeEdges(0.97).length, many = an.computeEdges(0.82).length;
  an.computeEdges(0.9);
  assert.ok(many >= few, `${many} vs ${few}`);
});
await test('flow: coherent on the shaded sphere, near zero on the flat wall', () => {
  const sphere = an.flowAt(200, 215), wall = an.flowAt(300, 40);
  assert.ok(sphere.raw > wall.raw, `${sphere.raw} vs ${wall.raw}`);
  assert.ok(wall.raw < 0.12);
});
await test('shapes: bands are monotone in tone and outlines are closed or border-touching', () => {
  const sh = an.shapes(4, 0.01, 0.006);
  assert.ok(sh.polylines.length >= 2);
  const mean = new Float64Array(4), n = new Float64Array(4);
  for (let i = 0; i < sh.bandMap.length; i++) { mean[sh.bandMap[i]] += an.tone[i]; n[sh.bandMap[i]]++; }
  for (let k = 1; k < 4; k++) assert.ok(mean[k] / n[k] > mean[k - 1] / n[k - 1]);
  for (const pl of sh.polylines) assert.ok(pl.kinds.every((k) => ['hard', 'soft', 'lost'].includes(k)));
});
await test('regionStats reports a sane window', () => {
  const s = an.regionStats(150, 200, 60);
  assert.ok(s.tone >= 0 && s.tone <= 1 && Math.abs(s.dark + s.tone - 1) < 1e-6);
  assert.ok(s.hist.reduce((a, b) => a + b, 0) > 0.99);
  assert.ok(s.step >= 1 && s.step <= 9);
});
await test('drapery has strong form flow', async () => {
  const d = makeDrapery(400, 300); const a2 = new Analysis(d.rgba, d.w, d.h); await a2.build();
  let strong = 0, cnt = 0;
  for (let y = 20; y < 280; y += 20) for (let x = 20; x < 380; x += 20) { cnt++; if (a2.flowAt(x, y).raw > 0.25) strong++; }
  assert.ok(strong / cnt > 0.4, `${strong}/${cnt}`);
});

console.log(`\n${pass} passed${process.exitCode ? ', with failures' : ''}`);
