// Mechanical-pencil rendering engine.
//
// Model (all lengths in *paper millimetres*, so zooming never changes the physical size of a mark):
//  • A mechanical pencil lays a line of constant width = lead diameter.
//  • Tone is built in passes. Pass k brings the cumulative darkness from cum[k-1] to cum[k].
//    With lead width w, spacing s and grade darkness g, a saturated pass adds c·g where c = w/s,
//    so the plan solves for s such that the layered average darkness equals the target tone.
//  • Strokes live in absolute paper coordinates and are generated from hashed grid cells, so any
//    window of the page renders exactly the strokes the full page would — zoom is lossless.
//  • Graphite sits on paper tooth: the accumulated darkness is thresholded against a tooth field,
//    which is what makes light pressure look speckled and heavy pressure look solid.
//
// The numbers for grade darkness are this app's model, not measurements: brands differ.

import { clamp, lerp, smoothstep, hash, noise1, noise2, sampleField, rad } from './util.js';

export const GRADES = [
  { id: '2H', darkness: 0.42, hardness: 'hard, pale and crisp' },
  { id: 'H',  darkness: 0.52, hardness: 'firm and light' },
  { id: 'HB', darkness: 0.64, hardness: 'the all-rounder' },
  { id: 'B',  darkness: 0.74, hardness: 'soft, medium-dark' },
  { id: '2B', darkness: 0.84, hardness: 'soft and rich' },
  { id: '4B', darkness: 0.94, hardness: 'very soft, deep darks' },
];
export const LEAD_SIZES = [0.3, 0.5, 0.7, 0.9];
export const DEFAULT_GRADES = ['2H', 'HB', '2B', '4B'];
export const PAPER = {
  a5: { name: 'A5', long: 180 },
  a4: { name: 'A4', long: 260 },
  a3: { name: 'A3', long: 370 },
  letter: { name: 'Letter', long: 240 },
};
export const TOOTH = {
  smooth: { name: 'Smooth (hot-press)', mm: 0.08, strength: 0.45 },
  medium: { name: 'Medium', mm: 0.14, strength: 0.7 },
  rough: { name: 'Rough (cold-press)', mm: 0.24, strength: 1 },
};

const PAPER_RGB = [248, 245, 237];
const GRAPHITE_RGB = [37, 38, 43];
const Q = 10;          // alpha quantisation levels per batch
const WB = [0.86, 1, 1.14]; // stroke-width buckets
const MAX_STROKES = 420000;

export const pressureWord = (p) => (p < 0.74 ? 'feather-light' : p < 0.86 ? 'light' : p < 0.95 ? 'medium' : 'firm');

/* ---------------------------------------------------------------- planning */

/**
 * Resolve a style's pass list into concrete layers for this lead and this set of grades.
 * @returns {{layers: object[], maxDark: number}}
 */
export function buildPlan(style, { leadMm = 0.5, grades = DEFAULT_GRADES, exaggeration = 0.5, followForm = 0.3 } = {}) {
  const avail = GRADES.filter((g) => grades.includes(g.id)).sort((a, b) => a.darkness - b.darkness);
  if (!avail.length) avail.push(GRADES[2]);
  const softest = avail[avail.length - 1];
  const maxDark = Math.min(0.985, softest.darkness * 1.02);
  const layers = [];
  let prev = 0;
  const ex = exaggeration;
  if (style.wash > 0) {
    // the smooth blended base: light graphite worked flat and smudged with a tortillon
    const grade = avail.find((x) => x.darkness >= 0.6) || softest;
    layers.push({
      kind: 'wash', label: 'Blended base', ws: style.wash, grade, pressure: 0.7, g: grade.darkness * 0.7, leadMm, widthMm: leadMm,
      note: 'Lay an even, light tone with tight back-and-forth strokes or the side of the lead, then blend it smooth with a tortillon or tissue. Everything else sits on this foundation.',
    });
  }
  for (const p of style.passes) {
    const L = { ...p, widthMm: leadMm * (p.width ?? 1), leadMm };
    if (p.follow !== undefined) L.follow = p.follow * followForm;
    if (p.kind === 'outline') {
      const g = avail.find((x) => x.darkness >= 0.7) || softest;
      L.grade = g; L.pressure = 0.95; L.g = g.darkness * L.pressure;
      L.weight = (p.weight ?? 1) * (p.exaggerates ? 0.75 + 0.5 * ex : 1);
      L.wobble = (p.wobble ?? 0.1) * (p.exaggerates ? 0.4 + 1.2 * ex : 1);
      layers.push(L);
      continue;
    }
    if (p.kind === 'detail') {
      const g = avail.find((x) => x.darkness >= 0.7) || softest;
      L.grade = g; L.pressure = 0.9; L.g = g.darkness * L.pressure;
      L.lo = p.lo; L.hi = p.hi; L.cover = p.cover ?? 0.3; L.field = 'crease';
      L.wobble = (p.wobble ?? 0.1) * (0.5 + ex);
      layers.push(L);
      continue;
    }
    const cum = Math.min(p.cum, maxDark);
    if (cum - prev < 0.02) continue;
    const delta = (cum - prev) / (1 - prev);
    const grade = avail.find((x) => x.darkness >= cum + 0.03) || softest;
    let pressure = p.pressure ?? 0.86;
    let g = grade.darkness * pressure;
    if (p.mode === 'lines') {
      // visible parallel lines: coverage is the fraction of paper the lines occupy
      if (delta / g > 0.97) { pressure = Math.min(1, delta / (grade.darkness * 0.97)); g = grade.darkness * pressure; }
      L.cover = clamp(delta / g, 0.03, 1);
    } else {
      // many light overlapping strokes: E[darkness] = 1 - exp(-count·alpha), so pick the stroke
      // alpha the style asks for and solve for how many strokes cross each point
      const a = Math.min(g, p.strokeAlpha ?? 0.3);
      pressure = a / grade.darkness; g = a;
      L.cover = clamp(-Math.log(1 - delta) / a, 0.03, 12); // mean overlap count
    }
    L.grade = grade; L.pressure = pressure; L.g = g;
    L.lo = prev; L.hi = cum; L.delta = delta;
    L.field = 'D';
    L.wobble = (p.wobble ?? 0.06) * (p.exaggerates ? 0.4 + 1.2 * ex : 1);
    prev = cum;
    layers.push(L);
  }
  return { layers, maxDark, grades: avail.map((g) => g.id), leadMm };
}

/** Which layers actually put marks in this window? (used by the step-by-step viewer) */
export function activeLayers(plan, fields, an, win) {
  const { w, h } = an;
  const x0 = clamp(Math.floor(win.x0), 0, w - 1), x1 = clamp(Math.ceil(win.x1), x0 + 1, w);
  const y0 = clamp(Math.floor(win.y0), 0, h - 1), y1 = clamp(Math.ceil(win.y1), y0 + 1, h);
  const sorted = [];
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) sorted.push(fields.S[y * w + x]);
  sorted.sort((a, b) => a - b);
  const hiD = sorted[Math.floor(sorted.length * 0.985)] ?? 0;
  const out = [];
  plan.layers.forEach((L, i) => {
    if (L.kind === 'wash') {
      let m = 0;
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) m = Math.max(m, fields.D[y * w + x]);
      if (m > 0.03) out.push(i);
    } else if (L.kind === 'outline') {
      let any = false;
      for (const c of an.chains) {
        if (c.str < (L.minStr ?? 0.8)) continue;
        for (let k = 0; k < c.pts.length; k += 2) if (c.pts[k] >= x0 && c.pts[k] < x1 && c.pts[k + 1] >= y0 && c.pts[k + 1] < y1) { any = true; break; }
        if (any) break;
      }
      if (any) out.push(i);
    } else if (L.kind === 'detail') {
      let m = 0;
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) m = Math.max(m, fields.crease[y * w + x]);
      if (m > L.lo) out.push(i);
    } else if (hiD > L.lo + 0.012) out.push(i);
  });
  return out;
}

/* ------------------------------------------------------------ paper tooth */

let toothCdf = null;
// three scales: fine tooth, paper fibres (clumps ~3× larger, slightly stretched) and a faint cloud
const toothNoise = (x, y) => 0.74 * noise2(x, y, 11) + 0.18 * noise2(x * 0.33 + 17, y * 0.5 + 3, 12) + 0.08 * noise2(x * 0.11 + 5, y * 0.11 + 9, 13);

function toothUniform(n) {
  if (!toothCdf) {
    // Empirical CDF so the tooth field is uniform on [0,1] — that makes "threshold against tooth"
    // preserve the mean darkness exactly.
    const bins = 1024, hist = new Float64Array(bins), N = 60000;
    for (let i = 0; i < N; i++) {
      const v = toothNoise(hash(i, 1) * 400, hash(i, 2) * 400);
      hist[clamp(Math.floor(v * bins), 0, bins - 1)]++;
    }
    toothCdf = new Float32Array(bins);
    let acc = 0;
    for (let b = 0; b < bins; b++) { acc += hist[b]; toothCdf[b] = acc / N; }
  }
  return toothCdf[clamp(Math.floor(n * 1024), 0, 1023)];
}

const toothCache = [];
function getTooth(outW, outH, x0mm, y0mm, pxPerMm, toothMm) {
  const key = `${outW}x${outH}@${pxPerMm.toFixed(4)}@${x0mm.toFixed(3)},${y0mm.toFixed(3)}@${toothMm}`;
  const hit = toothCache.find((t) => t.key === key);
  if (hit) return hit.data;
  const data = new Float32Array(outW * outH);
  const inv = 1 / toothMm;
  for (let y = 0; y < outH; y++) {
    const ym = (y0mm + (y + 0.5) / pxPerMm) * inv;
    for (let x = 0; x < outW; x++) {
      data[y * outW + x] = toothUniform(toothNoise((x0mm + (x + 0.5) / pxPerMm) * inv, ym));
    }
  }
  toothCache.unshift({ key, data });
  if (toothCache.length > 2) toothCache.pop();
  return data;
}

/* ---------------------------------------------------------------- batching */

class Batch {
  constructor() { this.paths = new Array(Q * WB.length).fill(null); this.n = 0; }
  path(alpha, wb) {
    const lvl = clamp(Math.ceil(alpha * Q) - 1, 0, Q - 1);
    const k = lvl * WB.length + wb;
    return this.paths[k] || (this.paths[k] = new Path2D());
  }
  flush(ctx, baseWidth) {
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (let lvl = 0; lvl < Q; lvl++) for (let wb = 0; wb < WB.length; wb++) {
      const p = this.paths[lvl * WB.length + wb];
      if (!p) continue;
      ctx.lineWidth = baseWidth * WB[wb];
      ctx.strokeStyle = `rgba(0,0,0,${((lvl + 0.5) / Q).toFixed(3)})`;
      ctx.stroke(p);
    }
  }
}

/* ------------------------------------------------------------ pass drawing */

function makeRamp(L) {
  const span = Math.max(1e-3, (L.hi - L.lo) * (1 - 0.88 * (L.crisp ?? 0)));
  return (d) => clamp((d - L.lo) / span, 0, 1);
}

/** Line width / spacing adjusted so marks never fall below what a screen can show, keeping tone. */
function levelOfDetail(wMm, spacingMm, pxPerMm) {
  const wPx = wMm * pxPerMm;
  const wDraw = Math.max(wPx, 0.9) / pxPerMm;
  let s = spacingMm;
  if (s * pxPerMm < wDraw * pxPerMm * 1.5) s = Math.max(s, wDraw * 1.5);
  const alphaScale = clamp((wMm / spacingMm) / (wDraw / s), 0, 1.25);
  return { wDraw, s, alphaScale };
}

function drawLinesPass(ctx, L, env) {
  const { win, pxPerMm, seed, field, fw, fh, mmPerImg } = env;
  const th = rad(L.angle ?? 45);
  const ux = Math.cos(th), uy = Math.sin(th), vx = -uy, vy = ux;
  const corners = [[win.x0, win.y0], [win.x1, win.y0], [win.x0, win.y1], [win.x1, win.y1]];
  let umin = 1e9, umax = -1e9, vmin = 1e9, vmax = -1e9;
  for (const [x, y] of corners) {
    const u = x * ux + y * uy, v = x * vx + y * vy;
    umin = Math.min(umin, u); umax = Math.max(umax, u); vmin = Math.min(vmin, v); vmax = Math.max(vmax, v);
  }
  const [Lmin, Lmax] = L.len ?? [10, 22];
  // consecutive strokes on a line always overlap a little (no pin-hole gaps), so each line carries
  // `over` times its nominal ink; widen the spacing to compensate and keep the tone honest
  const slot = Lmin * 0.72;
  const over = ((Lmin + Lmax) / 2) / slot;
  const w0 = L.widthMm, s0 = (w0 * over) / L.cover;
  let { wDraw, s, alphaScale } = levelOfDetail(w0, s0, pxPerMm);
  const est = ((vmax - vmin) / s) * ((umax - umin) / slot);
  if (est > MAX_STROKES) { const f = Math.sqrt(est / MAX_STROKES); s *= f; alphaScale = clamp(alphaScale * f, 0, 1.25); }
  const ramp = makeRamp(L);
  const batch = new Batch();
  const step = clamp(L.widthMm * 1.5, 0.35, 0.9);
  const jitter = L.jitter ?? 0.5;
  const overshoot = L.overshoot ?? 0;
  const taper = L.taper ?? 0.6;
  const key = seed * 7 + (L.index ?? 0) * 131;
  const iMin = Math.floor(vmin / s) - 1, iMax = Math.ceil(vmax / s) + 1;
  const kMin = Math.floor((umin - Lmax - overshoot) / slot), kMax = Math.ceil(umax / slot) + 1;
  const pts = [], al = [];
  for (let i = iMin; i <= iMax; i++) {
    const vBase = i * s + (hash(i, key, 1) - 0.5) * s * jitter;
    for (let k = kMin; k <= kMax; k++) {
      const h1 = hash(i, k, key, 2), h2 = hash(i, k, key, 3), h3 = hash(i, k, key, 4), h4 = hash(i, k, key, 5);
      const len = lerp(Lmin, Lmax, h1);
      const ua = k * slot + (h2 - 0.5) * 0.24 * slot - overshoot * h3;
      const ub = ua + len + overshoot * h4;
      if (ub < umin - 1 || ua > umax + 1) continue;
      const press = 0.86 + 0.2 * h3;
      const vOff = vBase + (h4 - 0.5) * s * 0.3;
      const bow = (h2 - 0.5) * 2 * (L.bow ?? 0.012) * len;
      const n = Math.max(2, Math.ceil((ub - ua) / step));
      pts.length = 0; al.length = 0;
      let any = false;
      for (let j = 0; j <= n; j++) {
        const t = j / n, u = lerp(ua, ub, t);
        const v = vOff + bow * Math.sin(Math.PI * t) + (L.wobble ? L.wobble * noise1(u * 0.9, key + i * 3) : 0);
        const x = u * ux + v * vx, y = u * uy + v * vy;
        const d = sampleField(field, fw, fh, x / mmPerImg, y / mmPerImg);
        const edgeDist = Math.min(u - ua, ub - u);
        const a = ramp(d) * press * alphaScale * (taper > 0 ? 0.35 + 0.65 * smoothstep(0, taper, edgeDist) : 1) * L.g * 1.08;
        pts.push(x, y); al.push(a);
        if (a > 0.02) any = true;
      }
      if (!any) continue;
      emitPolyline(batch, pts, al, (hash(i, k, key, 6) * 3) | 0);
    }
  }
  batch.flush(ctx, wDraw);
}

/** Add a polyline to the alpha-quantised batches, splitting it where the pressure level changes. */
function emitPolyline(batch, pts, al, wb) {
  const n = al.length;
  let cur = null, curLvl = -1;
  for (let j = 0; j < n - 1; j++) {
    const a = (al[j] + al[j + 1]) * 0.5;
    if (a < 0.02) { cur = null; curLvl = -1; continue; }
    const lvl = clamp(Math.ceil(Math.min(a, 1) * Q) - 1, 0, Q - 1);
    if (lvl !== curLvl || !cur) {
      cur = batch.path(Math.min(a, 1), wb);
      cur.moveTo(pts[j * 2], pts[j * 2 + 1]);
      curLvl = lvl;
    }
    cur.lineTo(pts[j * 2 + 2], pts[j * 2 + 3]);
  }
}

function drawScatterPass(ctx, L, env) {
  const { win, pxPerMm, seed, field, fw, fh, mmPerImg, an } = env;
  const w0 = L.widthMm;
  const [Lmin, Lmax] = L.len ?? [3, 6];
  const Lavg = (Lmin + Lmax) / 2;
  const cPoisson = clamp(L.cover, 0.03, 12);
  let cell = Math.sqrt((Lavg * w0) / cPoisson);
  const wPx = w0 * pxPerMm;
  const wDraw = Math.max(wPx, 0.9) / pxPerMm;
  let alphaScale = w0 / wDraw;
  if (cell * pxPerMm < 1.6) { const g2 = 1.6 / pxPerMm; alphaScale *= (cell * cell) / (g2 * g2) * 1; cell = g2; }
  const W = win.x1 - win.x0, H = win.y1 - win.y0;
  const est = (W / cell) * (H / cell);
  if (est > MAX_STROKES) { const f = Math.sqrt(est / MAX_STROKES); cell *= f; alphaScale = clamp(alphaScale * f * f, 0, 1.25); }
  alphaScale = clamp(alphaScale, 0, 1.25);
  const ramp = makeRamp(L);
  const batch = new Batch();
  const follow = L.follow ?? 0;
  const base = rad(L.angle ?? 45), spread = rad(L.spread ?? 12);
  const key = seed * 11 + (L.index ?? 0) * 977;
  const ds = clamp(Lavg / 5, 0.25, 0.8);
  const iMin = Math.floor((win.x0 - Lmax) / cell), iMax = Math.ceil((win.x1 + Lmax) / cell);
  const jMin = Math.floor((win.y0 - Lmax) / cell), jMax = Math.ceil((win.y1 + Lmax) / cell);
  const pts = [], al = [];
  const dirAt = (x, y, theta0) => {
    if (follow <= 0.001) return theta0;
    const f = an.flowAt(x / mmPerImg, y / mmPerImg, theta0);
    const fe = follow * smoothstep(0.02, 0.3, f.coherence);
    const ax = (1 - fe) * Math.cos(2 * theta0) + fe * Math.cos(2 * f.angle);
    const ay = (1 - fe) * Math.sin(2 * theta0) + fe * Math.sin(2 * f.angle);
    return 0.5 * Math.atan2(ay, ax);
  };
  for (let j = jMin; j <= jMax; j++) {
    for (let i = iMin; i <= iMax; i++) {
      const h1 = hash(i, j, key, 1), h2 = hash(i, j, key, 2), h3 = hash(i, j, key, 3), h4 = hash(i, j, key, 4), h5 = hash(i, j, key, 5);
      const cx = (i + 0.1 + 0.8 * h1) * cell, cy = (j + 0.1 + 0.8 * h2) * cell;
      const dC = sampleField(field, fw, fh, cx / mmPerImg, cy / mmPerImg);
      if (dC < L.lo - 0.18) continue;
      const len = lerp(Lmin, Lmax, h3);
      const theta0 = base + (h4 - 0.5) * 2 * spread;
      // grow the stroke both ways from its centre, bending with the form
      const half = Math.max(2, Math.round(len / 2 / ds));
      const fwd = [], bwd = [];
      let th = dirAt(cx, cy, theta0), x = cx, y = cy, dx = Math.cos(th), dy = Math.sin(th);
      for (let s = 0; s < half; s++) {
        th = dirAt(x, y, theta0);
        let nx = Math.cos(th), ny = Math.sin(th);
        if (nx * dx + ny * dy < 0) { nx = -nx; ny = -ny; }
        dx = nx; dy = ny; x += dx * ds; y += dy * ds; fwd.push(x, y);
      }
      x = cx; y = cy; th = dirAt(cx, cy, theta0); dx = -Math.cos(th); dy = -Math.sin(th);
      for (let s = 0; s < half; s++) {
        th = dirAt(x, y, theta0);
        let nx = -Math.cos(th), ny = -Math.sin(th);
        if (nx * dx + ny * dy < 0) { nx = -nx; ny = -ny; }
        dx = nx; dy = ny; x += dx * ds; y += dy * ds; bwd.push(x, y);
      }
      pts.length = 0; al.length = 0;
      for (let s = bwd.length / 2 - 1; s >= 0; s--) pts.push(bwd[s * 2], bwd[s * 2 + 1]);
      pts.push(cx, cy);
      for (let s = 0; s < fwd.length / 2; s++) pts.push(fwd[s * 2], fwd[s * 2 + 1]);
      const n = pts.length / 2;
      const press = 0.84 + 0.22 * h5;
      let any = false;
      for (let s = 0; s < n; s++) {
        let px = pts[s * 2], py = pts[s * 2 + 1];
        if (L.wobble) { px += L.wobble * noise1(px * 1.7, key + 3); py += L.wobble * noise1(py * 1.7, key + 5); pts[s * 2] = px; pts[s * 2 + 1] = py; }
        const d = sampleField(field, fw, fh, px / mmPerImg, py / mmPerImg);
        const edge = Math.min(s, n - 1 - s) * ds;
        const a = ramp(d) * press * alphaScale * (0.4 + 0.6 * smoothstep(0, L.taper ?? 0.5, edge)) * L.g;
        al.push(a);
        if (a > 0.02) any = true;
      }
      if (any) emitPolyline(batch, pts, al, (h4 * 3) | 0);
    }
  }
  batch.flush(ctx, wDraw);
}

function drawDotsPass(ctx, L, env) {
  const { win, pxPerMm, seed, field, fw, fh, mmPerImg } = env;
  const r0 = L.widthMm / 2;
  const cUnion = clamp(L.cover, 0.03, 0.7);
  let cell = r0 * Math.sqrt(Math.PI / cUnion);
  const rPx = r0 * pxPerMm;
  const rDraw = Math.max(rPx, 0.6) / pxPerMm;
  let alphaScale = (r0 * r0) / (rDraw * rDraw);
  if (cell * pxPerMm < 1.6) { const c2 = 1.6 / pxPerMm; alphaScale *= (cell * cell) / (c2 * c2); cell = c2; }
  const W = win.x1 - win.x0, H = win.y1 - win.y0;
  const est = (W / cell) * (H / cell);
  if (est > MAX_STROKES * 2) { const f = Math.sqrt(est / (MAX_STROKES * 2)); cell *= f; alphaScale = clamp(alphaScale * f * f, 0, 1.25); }
  const ramp = makeRamp(L);
  const batch = new Batch();
  const key = seed * 13 + (L.index ?? 0) * 31;
  const iMin = Math.floor(win.x0 / cell) - 1, iMax = Math.ceil(win.x1 / cell) + 1;
  const jMin = Math.floor(win.y0 / cell) - 1, jMax = Math.ceil(win.y1 / cell) + 1;
  for (let j = jMin; j <= jMax; j++) for (let i = iMin; i <= iMax; i++) {
    const x = (i + hash(i, j, key, 1)) * cell, y = (j + hash(i, j, key, 2)) * cell;
    const d = sampleField(field, fw, fh, x / mmPerImg, y / mmPerImg);
    const p = ramp(d);
    if (p <= 0 || hash(i, j, key, 3) > p) continue;
    const a = clamp(L.g * alphaScale * (0.75 + 0.4 * hash(i, j, key, 4)), 0.05, 1);
    const path = batch.path(a, (hash(i, j, key, 5) * 3) | 0);
    path.moveTo(x, y); path.lineTo(x + 0.001, y);
  }
  batch.flush(ctx, rDraw * 2);
}

/** The smooth blended base: the tone field itself as graphite alpha (bilinear-scaled by the browser). */
function drawWash(ctx, L, fields, an, mmPerImg) {
  if (!fields._wash || fields._washK !== L.ws) {
    const c = document.createElement('canvas');
    c.width = an.w; c.height = an.h;
    const x = c.getContext('2d'), img = x.createImageData(an.w, an.h);
    for (let i = 0; i < an.w * an.h; i++) img.data[i * 4 + 3] = Math.round(255 * clamp(fields.D[i] * L.ws, 0, 1));
    x.putImageData(img, 0, 0);
    fields._wash = c; fields._washK = L.ws;
  }
  ctx.save();
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(fields._wash, 0, 0, an.w * mmPerImg, an.h * mmPerImg);
  ctx.restore();
}

function drawOutlinePass(ctx, L, env) {
  const { win, pxPerMm, seed, mmPerImg, an } = env;
  const batch = new Batch();
  const key = seed * 17 + (L.index ?? 0) * 53;
  const minStr = L.minStr ?? 0.8;
  const minLen = (L.minLen ?? 0.03) * an.max;
  const { wobble, weight } = L;
  const lam = L.wavelength ?? 5;
  const wBase = L.widthMm * weight;
  const wDraw = Math.max(wBase, 0.9 / pxPerMm);
  const alphaK = wBase / wDraw;
  const xa = win.x0 / mmPerImg - 2, xb = win.x1 / mmPerImg + 2, ya = win.y0 / mmPerImg - 2, yb = win.y1 / mmPerImg + 2;
  let ci = 0;
  for (const c of an.chains) {
    ci++;
    if (c.str < minStr || c.len < minLen) continue;
    // bounding-box reject
    let inside = false;
    for (let k = 0; k < c.pts.length; k += 2) if (c.pts[k] >= xa && c.pts[k] <= xb && c.pts[k + 1] >= ya && c.pts[k + 1] <= yb) { inside = true; break; }
    if (!inside) continue;
    const passes = L.double ? 2 : 1;
    for (let pass = 0; pass < passes; pass++) {
      // subdivide so the wobble has something to bend
      const pts = [];
      for (let k = 0; k < c.pts.length; k += 2) {
        const x = c.pts[k] * mmPerImg, y = c.pts[k + 1] * mmPerImg;
        if (k > 0) {
          const px = pts[pts.length - 2], py = pts[pts.length - 1];
          const dist = Math.hypot(x - px, y - py), m = Math.ceil(dist / 0.9);
          for (let q = 1; q < m; q++) pts.push(lerp(px, x, q / m), lerp(py, y, q / m));
        }
        pts.push(x, y);
      }
      const n = pts.length / 2;
      const al = new Array(n);
      const strA = clamp(0.4 + 0.4 * c.str, 0.4, 1);
      const off = pass * 0.5;
      for (let k = 0; k < n; k++) {
        let x = pts[k * 2], y = pts[k * 2 + 1];
        if (wobble) {
          x += wobble * ((noise2(x / lam, y / lam, key + pass * 5) - 0.5) * 2 + 0.35 * (hash(k, ci, key) - 0.5));
          y += wobble * ((noise2(x / lam + 31, y / lam + 7, key + pass * 5 + 1) - 0.5) * 2 + 0.35 * (hash(k, ci, key + 1) - 0.5));
          if (pass) { x += off * 0.4; y -= off * 0.3; }
        }
        pts[k * 2] = x; pts[k * 2 + 1] = y;
        const edge = Math.min(k, n - 1 - k) * 0.9;
        al[k] = L.g * strA * alphaK * (0.55 + 0.45 * smoothstep(0, 1.6, edge)) * (pass ? 0.8 : 1);
      }
      emitPolyline(batch, pts, al, (hash(ci, pass, key, 9) * 3) | 0);
    }
  }
  batch.flush(ctx, wDraw);
}

/* -------------------------------------------------------------- finalising */

function finalize(strokeCanvas, outW, outH, env, post) {
  let src = strokeCanvas;
  if (post.blendMm > 0 && post.blendMix > 0) {
    const tmp = document.createElement('canvas');
    tmp.width = outW; tmp.height = outH;
    const t = tmp.getContext('2d');
    t.globalAlpha = 1 - post.blendMix;
    t.drawImage(strokeCanvas, 0, 0);
    t.globalAlpha = post.blendMix;
    t.filter = `blur(${Math.max(0.4, post.blendMm * env.pxPerMm).toFixed(2)}px)`;
    t.globalCompositeOperation = 'lighter';
    t.drawImage(strokeCanvas, 0, 0);
    src = tmp;
  }
  const sctx = src.getContext('2d', { willReadFrequently: true });
  const img = sctx.getImageData(0, 0, outW, outH);
  const d = img.data;
  const toothMm = post.toothMm;
  const tooth = getTooth(outW, outH, env.win0.x0, env.win0.y0, env.pxPerMm, toothMm);
  const toothPx = toothMm * env.pxPerMm;
  const s = post.grain * smoothstep(0.35, 1.5, toothPx);
  const soft = post.soft ?? 0.22;
  const dark = post.maxInk ?? 0.97;
  const [pr, pg, pb] = PAPER_RGB, [gr, gg, gb] = GRAPHITE_RGB;
  for (let i = 0, p = 0; i < tooth.length; i++, p += 4) {
    const a = d[p + 3] / 255;
    const u = tooth[i];
    let a2 = a;
    if (a > 0.004 && s > 0) {
      // graphite catches on the peaks of the paper's tooth: mostly a gentle mottling of how much
      // gets laid down (mean-preserving), with a hard "only the peaks take it" threshold mixed in
      // as the paper gets rougher
      // heavy graphite fills the tooth, so the mottling fades as the tone gets darker
      const mult = Math.min(1, Math.max(0, a * (1 + 0.6 * s * (1 - 0.9 * a) * (2 * u - 1))));
      const bin = smoothstep(u - soft, u + soft, a) * smoothstep(0, 0.03, a);
      const kb = s * s * s;
      a2 = mult + (bin - mult) * kb;
    }
    a2 = Math.min(1, a2) * dark;
    const paperShade = 1 + (u - 0.5) * 0.03 * s;
    d[p] = (pr * (1 - a2) + gr * a2) * paperShade;
    d[p + 1] = (pg * (1 - a2) + gg * a2) * paperShade;
    d[p + 2] = (pb * (1 - a2) + gb * a2) * paperShade;
    d[p + 3] = 255;
  }
  const out = document.createElement('canvas');
  out.width = outW; out.height = outH;
  out.getContext('2d').putImageData(img, 0, 0);
  return out;
}

/* ------------------------------------------------------------- rendering */

/**
 * Generator form of the renderer: yields {done, total, label} between passes so UIs can stay
 * responsive; returns the finished canvas. Use `runSync` or `runAsync` to drive it.
 *
 * @param an       Analysis
 * @param fields   {D, crease} Float32Arrays at analysis resolution
 * @param plan     result of buildPlan
 * @param view     {x0,y0,x1,y1} window in analysis pixels
 * @param outW     output pixel width (height follows the window's aspect)
 * @param opts     {paperLongMm, tooth, seed, upTo (number of active layers to draw), only: Set<number>, post}
 */
export function* pencilJob(an, fields, plan, view, outW, opts = {}) {
  const paperLongMm = opts.paperLongMm ?? PAPER.a4.long;
  const mmPerImg = paperLongMm / an.max;
  const imgW = view.x1 - view.x0, imgH = view.y1 - view.y0;
  const outH = Math.max(1, Math.round((outW * imgH) / imgW));
  const pxPerMm = outW / (imgW * mmPerImg);
  const seed = opts.seed ?? 1;
  const tooth = TOOTH[opts.tooth ?? 'medium'];
  const style = opts.style;

  const canvas = document.createElement('canvas');
  canvas.width = outW; canvas.height = outH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const win0 = { x0: view.x0 * mmPerImg, y0: view.y0 * mmPerImg, x1: view.x1 * mmPerImg, y1: view.y1 * mmPerImg };
  const pad = 8; // mm — strokes starting outside the window can still reach inside
  const win = { x0: win0.x0 - pad, y0: win0.y0 - pad, x1: win0.x1 + pad, y1: win0.y1 + pad };
  ctx.setTransform(pxPerMm, 0, 0, pxPerMm, -win0.x0 * pxPerMm, -win0.y0 * pxPerMm);

  const act = activeLayers(plan, fields, an, view);
  const limit = Math.min(opts.upTo ?? Infinity, act.length);
  const drawn = [];
  for (let n = 0; n < limit; n++) {
    const idx = act[n];
    const L = plan.layers[idx];
    L.index = idx;
    const env = { win, win0, pxPerMm, seed, mmPerImg, an, fw: an.w, fh: an.h, field: L.field === 'crease' ? fields.crease : fields.S };
    yield { done: n, total: limit, label: L.label };
    if (L.kind === 'wash') drawWash(ctx, L, fields, an, mmPerImg);
    else if (L.kind === 'outline') drawOutlinePass(ctx, L, env);
    else if (L.mode === 'dots') drawDotsPass(ctx, L, env);
    else if (L.mode === 'lines') drawLinesPass(ctx, L, env);
    else drawScatterPass(ctx, L, env);
    drawn.push(idx);
  }
  yield { done: limit, total: limit, label: 'Paper & grain' };
  const post = {
    blendMm: style?.blendMm ?? 0.3, blendMix: style?.blend ?? 0,
    grain: (style?.grain ?? 0.7) * tooth.strength, soft: style?.grainSoft ?? 0.22,
    toothMm: tooth.mm, maxInk: opts.maxInk ?? 0.97,
  };
  const env = { pxPerMm, win0 };
  const out = finalize(canvas, outW, outH, env, post);
  out.pencilInfo = { drawn, active: act, pxPerMm, mmPerImg, view };
  return out;
}

export function runSync(gen) {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}

/** Drive the generator while yielding to the UI between passes. `cancelled()` aborts. */
export async function runAsync(gen, { onProgress, cancelled } = {}) {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
    onProgress?.(r.value);
    await new Promise((res) => setTimeout(res, 0));
    if (cancelled?.()) return null;
  }
}

export function renderPencilSync(an, fields, plan, view, outW, opts) {
  return runSync(pencilJob(an, fields, plan, view, outW, opts));
}
