// Renders each analysis view to an analysis-sized canvas. The viewer composites these.

import { gaussBlur } from './analysis.js';
import { ROLE_INFO, EDGE_INFO } from './knowledge.js';
import { clamp, lerp } from './util.js';

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

export function renderOriginal(an) {
  const c = makeCanvas(an.w, an.h);
  c.getContext('2d').putImageData(new ImageData(an.rgba, an.w, an.h), 0, 0);
  return c;
}

/** Grayscale value study; `levels` ≥ 2 posterises into that many flat values. */
export function renderValues(an, { levels = 0 } = {}) {
  const { w, h, tone } = an;
  const c = makeCanvas(w, h), ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h), d = img.data;
  for (let i = 0; i < w * h; i++) {
    let v = tone[i];
    if (levels >= 2) v = (Math.min(levels - 1, Math.floor(v * levels)) + (levels > 2 ? 0 : 0)) / (levels - 1);
    const g = Math.round(clamp(v, 0, 1) * 255);
    d[i * 4] = g; d[i * 4 + 1] = g; d[i * 4 + 2] = g; d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Colour-coded light & shadow roles over a dimmed value study. `focus` isolates some roles. */
export function renderRoles(an, { focus = null, strength = 0.7 } = {}) {
  const { w, h, tone, roles } = an;
  const c = makeCanvas(w, h), ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h), d = img.data;
  const cols = ROLE_INFO.map((r) => hex(r.color));
  for (let i = 0; i < w * h; i++) {
    const g = tone[i] * 255, role = roles[i];
    const on = !focus || focus.has(role);
    const base = on ? g * 0.5 + 20 : g * 0.28 + 8;
    const k = on ? strength : 0.0;
    const col = cols[role];
    d[i * 4] = lerp(base, col[0] * (0.55 + tone[i] * 0.45), k);
    d[i * 4 + 1] = lerp(base, col[1] * (0.55 + tone[i] * 0.45), k);
    d[i * 4 + 2] = lerp(base, col[2] * (0.55 + tone[i] * 0.45), k);
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Edge chains weighted and coloured by how hard the edge is. */
export function renderEdges(an, { ghost = 0.12 } = {}) {
  const { w, h } = an;
  const c = makeCanvas(w, h), ctx = c.getContext('2d');
  ctx.fillStyle = '#12141a';
  ctx.fillRect(0, 0, w, h);
  if (ghost > 0) {
    ctx.globalAlpha = ghost;
    ctx.putImageData(new ImageData(an.rgba, an.w, an.h), 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = `rgba(18,20,26,${1 - ghost})`;
    ctx.fillRect(0, 0, w, h);
  }
  const hard = hex(EDGE_INFO.hard.color), soft = hex(EDGE_INFO.soft.color), lost = hex(EDGE_INFO.lost.color);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const sorted = [...an.chains].sort((a, b) => a.str - b.str);
  for (const ch of sorted) {
    const t = clamp((ch.str - 0.6) / 1.5, 0, 1);
    const col = t > 0.5 ? [lerp(soft[0], hard[0], (t - 0.5) * 2), lerp(soft[1], hard[1], (t - 0.5) * 2), lerp(soft[2], hard[2], (t - 0.5) * 2)]
      : [lerp(lost[0], soft[0], t * 2), lerp(lost[1], soft[1], t * 2), lerp(lost[2], soft[2], t * 2)];
    ctx.strokeStyle = `rgba(${col[0] | 0},${col[1] | 0},${col[2] | 0},${0.45 + 0.55 * t})`;
    ctx.lineWidth = (0.9 + 1.9 * t) * Math.max(1, an.max / 900);
    ctx.beginPath();
    ctx.moveTo(ch.pts[0], ch.pts[1]);
    for (let i = 2; i < ch.pts.length; i += 2) ctx.lineTo(ch.pts[i], ch.pts[i + 1]);
    ctx.stroke();
  }
  return c;
}

/** Block-in: flat value shapes with straight-edged outlines; each segment tagged hard / soft / lost. */
export function renderShapes(an, { levels = 4, blur = 0.012, eps = 0.006 } = {}) {
  const { w, h } = an;
  const sh = an.shapes(levels, blur, eps);
  const c = makeCanvas(w, h), ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h), d = img.data;
  for (let i = 0; i < w * h; i++) {
    const v = Math.round(((sh.bandMap[i] + 0.5) / levels) * 255 * 0.92 + 8);
    d[i * 4] = v; d[i * 4 + 1] = v; d[i * 4 + 2] = v; d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const k = Math.max(1, an.max / 900);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const col = { hard: EDGE_INFO.hard.color, soft: EDGE_INFO.soft.color, lost: EDGE_INFO.lost.color };
  for (const pl of sh.polylines) {
    const p = pl.pts;
    for (let i = 2, s = 0; i < p.length; i += 2, s++) {
      const kind = pl.kinds[s];
      ctx.strokeStyle = col[kind];
      ctx.lineWidth = (kind === 'hard' ? 3.2 : kind === 'soft' ? 2.2 : 1.6) * k;
      ctx.setLineDash(kind === 'lost' ? [5 * k, 6 * k] : []);
      ctx.globalAlpha = kind === 'lost' ? 0.85 : 1;
      ctx.beginPath();
      ctx.moveTo(p[i - 2], p[i - 1]);
      ctx.lineTo(p[i], p[i + 1]);
      ctx.stroke();
    }
    ctx.setLineDash([]); ctx.globalAlpha = 1;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#1b1d24';
    ctx.lineWidth = 1.2 * k;
    for (let i = 0; i < p.length; i += 2) {
      ctx.beginPath(); ctx.arc(p[i], p[i + 1], 3.1 * k, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
  }
  return c;
}

/** Direction of the form: little combed ticks that show where strokes should travel. */
export function renderFlow(an, { density = 1 } = {}) {
  const { w, h } = an;
  const c = makeCanvas(w, h), ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h), d = img.data;
  for (let i = 0; i < w * h; i++) {
    const g = an.tone[i] * 150 + 18;
    d[i * 4] = g; d[i * 4 + 1] = g; d[i * 4 + 2] = g * 1.04; d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const step = Math.max(14, an.max / (46 * density));
  ctx.lineCap = 'round';
  const k = Math.max(1, an.max / 900);
  for (let y = step / 2; y < h; y += step) {
    for (let x = step / 2; x < w; x += step) {
      const f = an.flowAt(x, y);
      if (f.raw < 0.16) continue;
      const len = step * (0.35 + 0.6 * clamp(f.raw, 0, 1)) * 0.5;
      const dx = Math.cos(f.angle) * len, dy = Math.sin(f.angle) * len;
      ctx.strokeStyle = `rgba(255,${190 - 80 * f.raw | 0},90,${0.35 + 0.65 * clamp(f.raw * 1.4, 0, 1)})`;
      ctx.lineWidth = (1.3 + 1.6 * f.raw) * k;
      ctx.beginPath(); ctx.moveTo(x - dx, y - dy); ctx.lineTo(x + dx, y + dy); ctx.stroke();
    }
  }
  return c;
}

/** What you see when you squint: values with the detail blurred away. */
export function renderSquint(an, { sigma = 0.012, levels = 0 } = {}) {
  const { w, h } = an;
  const b = gaussBlur(an.tone, w, h, Math.max(0.6, sigma * an.max));
  const c = makeCanvas(w, h), ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h), d = img.data;
  for (let i = 0; i < w * h; i++) {
    let v = b[i];
    if (levels >= 2) v = Math.min(levels - 1, Math.floor(v * levels)) / (levels - 1);
    const g = Math.round(clamp(v, 0, 1) * 255);
    d[i * 4] = g; d[i * 4 + 1] = g; d[i * 4 + 2] = g; d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
