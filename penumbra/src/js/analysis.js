// Image analysis: turns a reference photo into the things a draughtsman actually reads —
// perceptual value, light/shadow roles, edges, simplified shapes and the direction of the form.
//
// Everything here is plain typed-array maths (no DOM), so it can be unit-tested in Node.
// The light/shadow "roles" are a heuristic: a single photo does not contain enough information to
// recover true 3-D form, so the classification works from value bands, local contrast and
// proximity to the lit area. It is a guide for your eye, not an oracle.

import { clamp, smoothstep, sampleField, valueStep, simplifyPolyline } from './util.js';

export const MAX_DIM = 1400;

export const ROLE = { HIGHLIGHT: 0, LIGHT: 1, HALFTONE: 2, CORE: 3, REFLECTED: 4, CAST: 5, OCCLUSION: 6 };
export const ROLE_COUNT = 7;

/* ------------------------------------------------------------------ blur */

function boxesForGauss(sigma, n = 3) {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  return Array.from({ length: n }, (_, i) => (i < m ? wl : wu));
}

function blurH(src, dst, w, h, r) {
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += src[o + (i < 0 ? 0 : i >= w ? w - 1 : i)];
    for (let x = 0; x < w; x++) {
      dst[o + x] = sum * inv;
      const add = x + r + 1, rem = x - r;
      sum += src[o + (add >= w ? w - 1 : add)] - src[o + (rem < 0 ? 0 : rem)];
    }
  }
}

function blurV(src, dst, w, h, r) {
  const inv = 1 / (2 * r + 1);
  const sums = new Float64Array(w);
  for (let i = -r; i <= r; i++) {
    const o = (i < 0 ? 0 : i >= h ? h - 1 : i) * w;
    for (let x = 0; x < w; x++) sums[x] += src[o + x];
  }
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) dst[o + x] = sums[x] * inv;
    const add = y + r + 1, rem = y - r;
    const oa = (add >= h ? h - 1 : add) * w, orr = (rem < 0 ? 0 : rem) * w;
    for (let x = 0; x < w; x++) sums[x] += src[oa + x] - src[orr + x];
  }
}

/** Gaussian blur (3 box passes, O(n) regardless of sigma). Never mutates `src`. */
export function gaussBlur(src, w, h, sigma) {
  if (sigma < 0.35) return Float32Array.from(src);
  const sizes = boxesForGauss(sigma, 3);
  const a = new Float32Array(src.length), b = new Float32Array(src.length);
  let input = src;
  for (let i = 0; i < 3; i++) {
    const r = (sizes[i] - 1) >> 1;
    blurH(input, a, w, h, r);
    blurV(a, b, w, h, r);
    input = b;
  }
  return b;
}

/* ------------------------------------------------------------ primitives */

const SRGB = (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    t[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return t;
})();

/** CIE L* / 100 — the closest cheap stand-in for how "light" a value looks. */
export function lightness(rgba, w, h) {
  const n = w * h, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const Y = 0.2126 * SRGB[rgba[i * 4]] + 0.7152 * SRGB[rgba[i * 4 + 1]] + 0.0722 * SRGB[rgba[i * 4 + 2]];
    out[i] = (Y > 0.008856 ? 116 * Math.cbrt(Y) - 16 : 903.3 * Y) / 100;
  }
  return out;
}

export function percentile(arr, p, lo = 0, hi = 1, bins = 2048) {
  const hist = new Uint32Array(bins);
  const k = (bins - 1) / (hi - lo);
  for (let i = 0; i < arr.length; i++) hist[clamp(Math.round((arr[i] - lo) * k), 0, bins - 1)]++;
  let target = p * arr.length, acc = 0;
  for (let b = 0; b < bins; b++) {
    acc += hist[b];
    if (acc >= target) return lo + b / k;
  }
  return hi;
}

export function sobel(src, w, h) {
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h), mag = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const ym = (y > 0 ? y - 1 : 0) * w, y0 = y * w, yp = (y < h - 1 ? y + 1 : h - 1) * w;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : 0, xp = x < w - 1 ? x + 1 : w - 1;
      const a = src[ym + xm], b = src[ym + x], c = src[ym + xp];
      const d = src[y0 + xm], f = src[y0 + xp];
      const g = src[yp + xm], hh = src[yp + x], i = src[yp + xp];
      const sx = (c + 2 * f + i - a - 2 * d - g) * 0.125;
      const sy = (g + 2 * hh + i - a - 2 * b - c) * 0.125;
      const o = y0 + x;
      gx[o] = sx; gy[o] = sy; mag[o] = Math.hypot(sx, sy);
    }
  }
  return { gx, gy, mag };
}

/* ----------------------------------------------------------------- edges */

function nonMaxSuppress(gx, gy, mag, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const o = y * w + x, m = mag[o];
      if (m < 1e-5) continue;
      let a = Math.atan2(gy[o], gx[o]);
      if (a < 0) a += Math.PI;
      const sector = Math.round(a / (Math.PI / 4)) % 4;
      let n1, n2;
      if (sector === 0) { n1 = mag[o - 1]; n2 = mag[o + 1]; }
      else if (sector === 1) { n1 = mag[o - w - 1]; n2 = mag[o + w + 1]; }
      else if (sector === 2) { n1 = mag[o - w]; n2 = mag[o + w]; }
      else { n1 = mag[o - w + 1]; n2 = mag[o + w - 1]; }
      if (m >= n1 && m >= n2) out[o] = m;
    }
  }
  return out;
}

function hysteresis(nms, w, h, lo, hi) {
  const mask = new Uint8Array(w * h);
  const stack = [];
  for (let i = 0; i < nms.length; i++) if (nms[i] >= hi) { mask[i] = 1; stack.push(i); }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i / w) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (!mask[j] && nms[j] >= lo) { mask[j] = 1; stack.push(j); }
      }
    }
  }
  return mask;
}

const NB = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

/** Link thinned edge pixels into ordered polylines. */
function traceChains(mask, mag, w, h, hiRef, minLen) {
  const visited = new Uint8Array(w * h);
  const chains = [];
  const deg = (x, y) => {
    let d = 0;
    for (const [dx, dy] of NB) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < w && ny < h && mask[ny * w + nx]) d++;
    }
    return d;
  };
  const walk = (sx, sy) => {
    const pts = [];
    let x = sx, y = sy, dx = 0, dy = 0;
    for (;;) {
      let best = -1, bestScore = -1e9;
      for (let k = 0; k < 8; k++) {
        const nx = x + NB[k][0], ny = y + NB[k][1];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (!mask[j] || visited[j]) continue;
        const score = dx * NB[k][0] + dy * NB[k][1] + (k % 2 === 0 ? 0.25 : 0);
        if (score > bestScore) { bestScore = score; best = k; }
      }
      if (best < 0) break;
      dx = NB[best][0]; dy = NB[best][1];
      x += dx; y += dy;
      visited[y * w + x] = 1;
      pts.push(x, y);
    }
    return pts;
  };
  const emit = (pts) => {
    if (pts.length / 2 < minLen) return;
    const n = pts.length / 2;
    // light smoothing, then simplify: kills the pixel staircase without losing corners
    const sm = new Array(pts.length);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2);
      let sx = 0, sy = 0;
      for (let k = a; k <= b; k++) { sx += pts[k * 2]; sy += pts[k * 2 + 1]; }
      const c = b - a + 1;
      sm[i * 2] = i === 0 || i === n - 1 ? pts[i * 2] : sx / c;
      sm[i * 2 + 1] = i === 0 || i === n - 1 ? pts[i * 2 + 1] : sy / c;
    }
    const simp = simplifyPolyline(sm, 0.7);
    let str = 0;
    for (let i = 0; i < n; i++) str += mag[pts[i * 2 + 1] * w + pts[i * 2]];
    str /= n * hiRef;
    const out = new Float32Array(simp.length);
    for (let i = 0; i < simp.length; i += 2) { out[i] = simp[i] + 0.5; out[i + 1] = simp[i + 1] + 0.5; }
    chains.push({ pts: out, str, len: n });
  };
  const start = (x, y) => {
    visited[y * w + x] = 1;
    const a = walk(x, y);
    const b = walk(x, y);
    const full = [];
    for (let i = b.length / 2 - 1; i >= 0; i--) full.push(b[i * 2], b[i * 2 + 1]);
    full.push(x, y);
    for (let i = 0; i < a.length; i++) full.push(a[i]);
    emit(full);
  };
  // endpoints first, so open strokes are traced end-to-end…
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x] && !visited[y * w + x] && deg(x, y) === 1) start(x, y);
  // …then whatever is left (loops, junction remnants)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x] && !visited[y * w + x]) start(x, y);
  return chains;
}

/* ------------------------------------------------------ marching squares */

function marchingSquares(f, w, h, t) {
  const adj = new Map();
  const link = (p, q) => {
    (adj.get(p) || adj.set(p, []).get(p)).push(q);
    (adj.get(q) || adj.set(q, []).get(q)).push(p);
  };
  const H = (x, y) => (y * w + x) * 2;
  const V = (x, y) => (y * w + x) * 2 + 1;
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const a = f[y * w + x], b = f[y * w + x + 1], c = f[(y + 1) * w + x + 1], d = f[(y + 1) * w + x];
      const idx = (a >= t ? 1 : 0) | (b >= t ? 2 : 0) | (c >= t ? 4 : 0) | (d >= t ? 8 : 0);
      if (idx === 0 || idx === 15) continue;
      const top = H(x, y), right = V(x + 1, y), bottom = H(x, y + 1), left = V(x, y);
      switch (idx) {
        case 1: case 14: link(left, top); break;
        case 2: case 13: link(top, right); break;
        case 3: case 12: link(left, right); break;
        case 4: case 11: link(right, bottom); break;
        case 6: case 9: link(top, bottom); break;
        case 7: case 8: link(left, bottom); break;
        case 5: if ((a + b + c + d) / 4 >= t) { link(top, right); link(left, bottom); } else { link(left, top); link(right, bottom); } break;
        case 10: if ((a + b + c + d) / 4 >= t) { link(left, top); link(right, bottom); } else { link(top, right); link(left, bottom); } break;
        default: break;
      }
    }
  }
  const pos = (id) => {
    const type = id & 1, cell = id >> 1, x = cell % w, y = (cell / w) | 0;
    if (type === 0) {
      const v0 = f[y * w + x], v1 = f[y * w + x + 1];
      return [x + (t - v0) / (v1 - v0 || 1e-9) + 0.5, y + 0.5];
    }
    const v0 = f[y * w + x], v1 = f[(y + 1) * w + x];
    return [x + 0.5, y + (t - v0) / (v1 - v0 || 1e-9) + 0.5];
  };
  const seen = new Set();
  const lines = [];
  const follow = (startId, closed) => {
    const ids = [startId];
    seen.add(startId);
    let prev = -1, cur = startId;
    for (;;) {
      const ns = adj.get(cur) || [];
      let next = -1;
      for (const nb of ns) if (nb !== prev && !seen.has(nb)) { next = nb; break; }
      if (next < 0) break;
      ids.push(next); seen.add(next); prev = cur; cur = next;
    }
    const pts = [];
    for (const id of ids) pts.push(...pos(id));
    lines.push({ pts, closed });
  };
  for (const [id, ns] of adj) if (ns.length === 1 && !seen.has(id)) follow(id, false);
  for (const [id] of adj) if (!seen.has(id)) follow(id, true);
  return lines;
}

/* -------------------------------------------------------------- Analysis */

export class Analysis {
  /** @param {Uint8ClampedArray} rgba flattened RGBA (alpha already composited on white) */
  constructor(rgba, w, h, name = '') {
    this.rgba = rgba; this.w = w; this.h = h; this.name = name;
    this.max = Math.max(w, h);
    this._cache = new Map();
  }

  async build(progress = () => {}, yieldFn = () => Promise.resolve()) {
    const { w, h } = this;
    progress('Reading values…');
    this.L = lightness(this.rgba, w, h);
    // clip the dark end a little (crushes sensor noise), but barely clip the white end: a specular
    // highlight is tiny and would otherwise merge with the bright paper-white around it
    const lo = percentile(this.L, 0.003), hi = percentile(this.L, 0.9995);
    const span = Math.max(hi - lo, 0.12);
    this.levels = { lo, hi };
    this.tone = new Float32Array(w * h);
    for (let i = 0; i < this.tone.length; i++) this.tone[i] = clamp((this.L[i] - lo) / span, 0, 1);
    this.toneS = gaussBlur(this.tone, w, h, 1.1);
    await yieldFn();

    progress('Measuring edges…');
    this.grad = sobel(this.toneS, w, h);
    this.gradMid = sobel(gaussBlur(this.tone, w, h, this.max * 0.002 + 1), w, h);
    this.gradMidRef = Math.max(percentile(this.gradMid.mag, 0.97, 0, 0.5), 1e-4);
    this.edgeSens = 0.9;
    this.computeEdges(this.edgeSens);
    await yieldFn();

    progress('Following the form…');
    this.computeFlow();
    await yieldFn();

    progress('Finding the light…');
    this.estimateLight();
    this.roleBias = 0;
    this.roles = this.computeRoles(0);
    await yieldFn();

    progress('Detail map…');
    const wide = gaussBlur(this.tone, w, h, this.max * 0.012);
    this.detail = new Float32Array(w * h);
    for (let i = 0; i < this.detail.length; i++) this.detail[i] = this.tone[i] - wide[i];
    return this;
  }

  /* ------------------------------------------------------------ edges */

  /** @param {number} sens percentile (0.8–0.99) of gradient magnitudes kept as "found" edges */
  computeEdges(sens) {
    const { w, h } = this;
    this.edgeSens = sens;
    if (!this._edgeBase) {
      const s = gaussBlur(this.tone, w, h, 1.3);
      const g = sobel(s, w, h);
      this._edgeBase = { g, nms: nonMaxSuppress(g.gx, g.gy, g.mag, w, h) };
    }
    const { g, nms } = this._edgeBase;
    const hi = Math.max(percentile(g.mag, sens, 0, 0.5, 4096), 0.012);
    const mask = hysteresis(nms, w, h, hi * 0.45, hi);
    this.edgeHi = hi;
    this.edgeMask = mask;
    this.chains = traceChains(mask, g.mag, w, h, hi, Math.round(this.max * 0.018)).filter((c) => c.str > 0.55);
    this._cache.clear();
    return this.chains;
  }

  /* ------------------------------------------------------------- flow */

  computeFlow() {
    const { w, h } = this;
    const { gx, gy } = this.grad;
    const n = w * h;
    const jxx = new Float32Array(n), jxy = new Float32Array(n), jyy = new Float32Array(n);
    for (let i = 0; i < n; i++) { jxx[i] = gx[i] * gx[i]; jxy[i] = gx[i] * gy[i]; jyy[i] = gy[i] * gy[i]; }
    const sig = this.max * 0.011;
    const bxx = gaussBlur(jxx, w, h, sig), bxy = gaussBlur(jxy, w, h, sig), byy = gaussBlur(jyy, w, h, sig);
    let meanTrace = 0;
    for (let i = 0; i < n; i++) meanTrace += bxx[i] + byy[i];
    meanTrace /= n;
    const A = new Float32Array(n), B = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // doubled-angle vector of the *stroke* direction (perpendicular to the gradient)
      const tr = bxx[i] + byy[i] + 0.35 * meanTrace + 1e-9;
      A[i] = -(bxx[i] - byy[i]) / tr;
      B[i] = -(2 * bxy[i]) / tr;
    }
    this.flow = { A, B };
  }

  /** Stroke direction (radians, screen coords, y down) that follows the form at image point (x,y). */
  flowAt(x, y, fallback = Math.PI / 4) {
    const ra = sampleField(this.flow.A, this.w, this.h, x, y), rb = sampleField(this.flow.B, this.w, this.h, x, y);
    const a = ra + 0.12 * Math.cos(2 * fallback), b = rb + 0.12 * Math.sin(2 * fallback);
    return { angle: 0.5 * Math.atan2(b, a), coherence: clamp(Math.hypot(a, b), 0, 1), raw: clamp(Math.hypot(ra, rb), 0, 1) };
  }

  /* ------------------------------------------------------------ light */

  /**
   * Direction toward the light. Shading gradients on a lit form all point toward the light, while
   * hard contours (silhouettes, cast-shadow borders) point every which way — so only the
   * mid-strength gradients vote. Confidence is how well the votes agree.
   */
  estimateLight() {
    const { w, h } = this;
    const { gx, gy, mag } = this.gradMid;
    const lo = percentile(mag, 0.45, 0, 0.5, 4096), hi = percentile(mag, 0.94, 0, 0.5, 4096);
    let sx = 0, sy = 0, sa = 0;
    for (let i = 0; i < w * h; i++) {
      const m = mag[i];
      if (m < lo || m > hi) continue;
      sx += gx[i]; sy += gy[i]; sa += m;
    }
    const agree = sa > 0 ? Math.hypot(sx, sy) / sa : 0;
    // too little agreement → fall back to the most common convention, light from the upper left
    this.light = agree < 0.06 ? { angle: Math.atan2(-1, -1), conf: 0, guessed: true } : { angle: Math.atan2(sy, sx), conf: clamp(agree * 3, 0, 1), guessed: false };
  }

  setLightAngle(angle) {
    this.light = { angle, conf: 1, guessed: false, manual: true };
    this.roles = this.computeRoles(this.roleBias || 0);
  }

  /* ------------------------------------------------------------ roles */

  /**
   * Highlight / light / halftone / core shadow / reflected light / cast shadow / occlusion.
   * Terminology after the standard "light and shadow" breakdown used by e.g. Proko and The Drawing Source.
   * @param {number} bias −0.15…0.15 — positive treats more of the picture as lit.
   */
  computeRoles(bias = 0) {
    const key = 'roles:' + bias.toFixed(3) + ':' + Math.round((this.light.angle * 180) / Math.PI);
    if (this._cache.has(key)) return this._cache.get(key);
    const { w, h } = this, n = w * h, m = this.max;
    const t = gaussBlur(this.tone, w, h, 1.6);
    const T_HL = 0.84 - bias, T_LT = 0.6 - bias, T_HT = 0.38 - bias, T_DEEP = 0.14 - bias * 0.4;
    const wide = gaussBlur(t, w, h, m * 0.035);
    const lit = new Float32Array(n), deep = new Float32Array(n);
    for (let i = 0; i < n; i++) { lit[i] = t[i] >= T_HT ? 1 : 0; deep[i] = t[i] < T_DEEP ? 1 : 0; }
    const litNear = gaussBlur(lit, w, h, m * 0.016);
    // directional test: a core shadow sits just *away from* the lit side, i.e. looking toward the
    // light from the pixel you quickly reach lit territory; reflected light is further around
    const Rl = m * 0.03, lx = Math.cos(this.light.angle) * Rl, ly = Math.sin(this.light.angle) * Rl;
    const towardLit = (i) => {
      const x = clamp(Math.round((i % w) + lx), 0, w - 1), y = clamp(Math.round(((i / w) | 0) + ly), 0, h - 1);
      return litNear[y * w + x] > 0.3;
    };
    const deepB = gaussBlur(deep, w, h, m * 0.007);
    const core = new Float32Array(n);
    for (let i = 0; i < n; i++) core[i] = deepB[i] > 0.8 ? 1 : 0;
    const coreB = gaussBlur(core, w, h, m * 0.011);
    // A cast shadow is a big, *flat* dark patch lying on another surface; a core shadow is graded
    // because the form is turning away from the light. Flatness separates the two.
    const flatSh = new Float32Array(n), gm = this.gradMid.mag, ref = this.gradMidRef;
    for (let i = 0; i < n; i++) flatSh[i] = t[i] < T_HT && gm[i] / ref < 0.07 ? 1 : 0;
    const flatB = gaussBlur(flatSh, w, h, m * 0.005);
    const castSeed = new Float32Array(n);
    for (let i = 0; i < n; i++) castSeed[i] = flatB[i] > 0.55 ? 1 : 0;
    const castB = gaussBlur(castSeed, w, h, m * 0.012);
    // A highlight is a *peak*: lower than itself in (nearly) every direction. A bright patch of
    // floor beside a shadow is only a step edge, so it fails this test.
    const R = Math.max(4, Math.round(m * 0.028));
    const ring = [[1, 0], [0.7, 0.7], [0, 1], [-0.7, 0.7], [-1, 0], [-0.7, -0.7], [0, -1], [0.7, -0.7]];
    const isPeak = (i) => {
      const x = i % w, y = (i / w) | 0, v = t[i];
      let lower = 0;
      for (const [dx, dy] of ring) {
        const xx = clamp(Math.round(x + dx * R), 0, w - 1), yy = clamp(Math.round(y + dy * R), 0, h - 1);
        if (t[yy * w + xx] < v - 0.05) lower++;
      }
      return lower >= 6;
    };
    const roles = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const v = t[i];
      if (v >= T_HT) {
        if (v >= T_HL && v - wide[i] > 0.05 && isPeak(i)) roles[i] = ROLE.HIGHLIGHT;
        else roles[i] = v >= T_LT ? ROLE.LIGHT : ROLE.HALFTONE;
      } else if (v < T_DEEP) {
        roles[i] = coreB[i] > 0.12 ? ROLE.CAST : ROLE.OCCLUSION;
      } else if (castB[i] > 0.1) {
        roles[i] = ROLE.CAST;
      } else {
        roles[i] = litNear[i] > 0.14 && towardLit(i) ? ROLE.CORE : ROLE.REFLECTED;
      }
    }
    this._cache.set(key, roles);
    return roles;
  }

  setRoleBias(b) { this.roleBias = b; this.roles = this.computeRoles(b); }

  /* ----------------------------------------------------------- shapes */

  /**
   * Block-in shapes: value bands of a heavily simplified picture plus straight-edged outlines,
   * each segment tagged hard / soft / lost by the local contrast it sits on.
   */
  shapes(levels = 4, blur = 0.012, eps = 0.006) {
    const key = `shapes:${levels}:${blur}:${eps}`;
    if (this._cache.has(key)) return this._cache.get(key);
    const { w, h } = this, m = this.max;
    const s = gaussBlur(this.tone, w, h, Math.max(1, blur * m));
    const bandMap = new Uint8Array(w * h);
    const ths = [];
    for (let k = 1; k < levels; k++) ths.push(k / levels);
    for (let i = 0; i < bandMap.length; i++) {
      let b = 0;
      for (const t of ths) if (s[i] >= t) b++;
      bandMap[i] = b;
    }
    const polylines = [];
    ths.forEach((t, k) => {
      for (const line of marchingSquares(s, w, h, t)) {
        const n = line.pts.length / 2;
        if (n < 4) continue;
        const simp = simplifyPolyline(line.pts, Math.max(1.2, eps * m));
        let per = 0;
        for (let i = 2; i < simp.length; i += 2) per += Math.hypot(simp[i] - simp[i - 2], simp[i + 1] - simp[i - 1]);
        if (per < m * 0.05) continue;
        // classify each segment by how abrupt the value change under it is
        const kinds = [];
        for (let i = 2; i < simp.length; i += 2) {
          const mx = (simp[i] + simp[i - 2]) / 2, my = (simp[i + 1] + simp[i - 1]) / 2;
          let g = 0;
          for (let dy = -2; dy <= 2; dy += 2) for (let dx = -2; dx <= 2; dx += 2) g = Math.max(g, sampleField(this.gradMid.mag, w, h, mx + dx, my + dy));
          const r = g / this.gradMidRef;
          kinds.push(r > 0.55 ? 'hard' : r > 0.2 ? 'soft' : 'lost');
        }
        polylines.push({ pts: simp, closed: line.closed, level: k, kinds });
      }
    });
    const res = { bandMap, polylines, levels, smoothed: s };
    this._cache.set(key, res);
    return res;
  }

  /* ------------------------------------------------------------ query */

  toneAt(x, y) { return sampleField(this.tone, this.w, this.h, x, y); }

  /** Everything the inspector wants to say about a square window centred on (cx, cy). */
  regionStats(cx, cy, size) {
    const { w, h } = this;
    const half = size / 2;
    const x0 = clamp(Math.round(cx - half), 0, w - 1), x1 = clamp(Math.round(cx + half), x0 + 1, w);
    const y0 = clamp(Math.round(cy - half), 0, h - 1), y1 = clamp(Math.round(cy + half), y0 + 1, h);
    const vals = [];
    const roleCounts = new Array(ROLE_COUNT).fill(0);
    const hist = new Array(9).fill(0);
    let sum = 0, sum2 = 0, gsum = 0, cnt = 0, fx = 0, fy = 0, edgePx = 0, sumL = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * w + x, v = this.tone[i];
      vals.push(v); sum += v; sum2 += v * v; sumL += this.L[i]; cnt++;
      gsum += this.gradMid.mag[i];
      roleCounts[this.roles[i]]++;
      hist[valueStep(v) - 1]++;
      if (this.edgeMask[i]) edgePx++;
      fx += this.flow.A[i]; fy += this.flow.B[i];
    }
    vals.sort((a, b) => a - b);
    const mean = sum / cnt, std = Math.sqrt(Math.max(0, sum2 / cnt - mean * mean));
    const q = (p) => vals[Math.min(vals.length - 1, Math.floor(p * vals.length))];
    let dominantRole = 0;
    roleCounts.forEach((c, i) => { if (c > roleCounts[dominantRole]) dominantRole = i; });
    const centreRole = this.roles[clamp(Math.round(cy), 0, h - 1) * w + clamp(Math.round(cx), 0, w - 1)];
    // strength of the chains that pass through the window
    let edgeStr = 0, edgeN = 0;
    for (const c of this.chains) {
      let inside = false;
      for (let i = 0; i < c.pts.length; i += 2) if (c.pts[i] >= x0 && c.pts[i] < x1 && c.pts[i + 1] >= y0 && c.pts[i + 1] < y1) { inside = true; break; }
      if (inside) { edgeStr += c.str; edgeN++; }
    }
    const flowA = fx / cnt, flowB = fy / cnt;
    return {
      x0, y0, x1, y1, n: cnt,
      tone: mean, meanL: sumL / cnt, dark: 1 - mean, step: valueStep(mean),
      lightest: q(0.97), darkest: q(0.03), p10: q(0.1), p90: q(0.9),
      std, range: q(0.95) - q(0.05),
      texture: gsum / cnt / this.gradMidRef,
      roleCounts, dominantRole, centreRole,
      hist: hist.map((c) => c / cnt),
      edgePx, edgeCount: edgeN, edgeStrength: edgeN ? edgeStr / edgeN : 0,
      flowAngle: 0.5 * Math.atan2(flowB, flowA), flowCoherence: clamp(Math.hypot(flowA, flowB), 0, 1),
    };
  }
}
