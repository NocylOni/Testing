// Drawing styles. A style is (a) how the reference tone is re-interpreted and (b) an ordered list of
// passes. Tone passes carry the cumulative darkness (`cum`) they should reach; pencil.js solves the
// stroke spacing for the lead and grades you actually own. Outline passes trace the edge chains.

import { clamp } from './util.js';
import { gaussBlur } from './analysis.js';

export const STYLES = [
  {
    id: 'realism',
    name: 'Realism',
    tag: 'Soft, believable graphite',
    blurb: 'Layered, form-following strokes blended soft. Reads as a photograph from across the room, as strokes up close.',
    difficulty: 3, hours: '4–10 h',
    tone: { gamma: 1.0, contrast: 1.0, clarity: 0.15 },
    wash: 0.5, grain: 0.55, grainSoft: 0.5, blend: 0.25, blendMm: 0.2,
    passes: [
      { cum: 0.14, mode: 'scatter', strokeAlpha: 0.22, angle: 35, spread: 14, follow: 0.9, len: [3, 6], pressure: 0.78, label: 'Underlayer', note: 'Feather-light flow strokes that lay down the big value shapes. Do not press — you can only go darker.' },
      { cum: 0.30, mode: 'scatter', strokeAlpha: 0.22, angle: 58, spread: 14, follow: 0.85, len: [3, 6], label: 'First build', note: 'Second direction across the first. Keep strokes short and following the form.' },
      { cum: 0.46, mode: 'scatter', strokeAlpha: 0.22, angle: 18, spread: 12, follow: 0.8, len: [2.5, 5], label: 'Midtones', note: 'Build the halftones; lighten pressure where you approach a highlight.' },
      { cum: 0.62, mode: 'scatter', strokeAlpha: 0.22, angle: 78, spread: 12, follow: 0.75, len: [2.5, 5], label: 'Shadow side', note: 'Now the shadow family. Soften the edge where it meets the halftone.' },
      { cum: 0.78, mode: 'scatter', strokeAlpha: 0.22, angle: 42, spread: 10, follow: 0.7, len: [2, 4.5], label: 'Deepen', note: 'Darker, smaller strokes; let the core shadow be the darkest on the form.' },
      { cum: 0.90, mode: 'scatter', strokeAlpha: 0.22, angle: 6, spread: 10, follow: 0.7, len: [2, 4], label: 'Darks', note: 'Accents and occlusion only. Leave reflected light a step lighter.' },
      { cum: 0.97, mode: 'scatter', strokeAlpha: 0.22, angle: 100, spread: 10, follow: 0.6, len: [1.5, 3.5], label: 'Accents', note: 'The very darkest touches — contact shadows and crevices.' },
    ],
  },
  {
    id: 'hyper',
    name: 'Hyperrealism',
    tag: 'Photographic, fine lead, full range',
    blurb: 'Many fine passes, smooth blending and micro-detail kept in the tone. Slow and rewarding — use the sharpest lead you own.',
    difficulty: 5, hours: '15–60 h',
    tone: { gamma: 1.0, contrast: 1.05, clarity: 0.75 },
    wash: 0.68, grain: 0.5, grainSoft: 0.5, blend: 0.3, blendMm: 0.16,
    passes: [
      { cum: 0.08, mode: 'scatter', strokeAlpha: 0.16, angle: 30, spread: 16, follow: 0.9, len: [1.8, 3.2], pressure: 0.72, label: 'Veil', note: 'An almost invisible veil to unify the paper. Smooth, even and light.' },
      { cum: 0.17, mode: 'scatter', strokeAlpha: 0.16, angle: 55, spread: 14, follow: 0.9, len: [1.6, 3], pressure: 0.76, label: 'Underlayer', note: 'Establish the big shapes in tiny overlapping strokes.' },
      { cum: 0.27, mode: 'scatter', strokeAlpha: 0.16, angle: 12, spread: 14, follow: 0.85, len: [1.6, 3], label: 'Light tones', note: 'Rotate the pencil often so the line stays at its finest.' },
      { cum: 0.38, mode: 'scatter', strokeAlpha: 0.16, angle: 80, spread: 12, follow: 0.85, len: [1.5, 2.8], label: 'Lower midtones', note: 'Blend with a tortillon or soft tissue only after each pass.' },
      { cum: 0.50, mode: 'scatter', strokeAlpha: 0.16, angle: 40, spread: 12, follow: 0.8, len: [1.4, 2.6], label: 'Midtones', note: 'Lock the form: compare each value with its neighbour, not with the paper.' },
      { cum: 0.62, mode: 'scatter', strokeAlpha: 0.16, angle: 100, spread: 12, follow: 0.8, len: [1.3, 2.4], label: 'Upper midtones', note: 'Keep edges on the lit side soft; harden only the found edges.' },
      { cum: 0.74, mode: 'scatter', strokeAlpha: 0.16, angle: 25, spread: 10, follow: 0.75, len: [1.2, 2.2], label: 'Shadows', note: 'Core shadow and cast shadow, still glazing in thin layers.' },
      { cum: 0.85, mode: 'scatter', strokeAlpha: 0.16, angle: 65, spread: 10, follow: 0.7, len: [1.1, 2], label: 'Deep shadows', note: 'Soft lead, firmer pressure; keep reflected light open.' },
      { cum: 0.93, mode: 'scatter', strokeAlpha: 0.16, angle: 5, spread: 10, follow: 0.7, len: [1, 1.8], label: 'Darks', note: 'Rich darks. Graphite shine appears here — tilt the page to check.' },
      { cum: 0.97, mode: 'scatter', strokeAlpha: 0.16, angle: 90, spread: 8, follow: 0.6, len: [0.8, 1.6], label: 'Final accents', note: 'Pin-point darks and crisp edges; lift highlights with a clean eraser.' },
    ],
  },
  {
    id: 'hatch',
    name: 'Hatching',
    tag: 'Parallel lines, visible and honest',
    blurb: 'Tone from the spacing of parallel lines. Fast, graphic, forgiving — and the lines themselves are the beauty.',
    difficulty: 2, hours: '1–4 h',
    tone: { gamma: 1.0, contrast: 1.08, clarity: 0 },
    grain: 0.4, grainSoft: 0.4, blend: 0, blendMm: 0.2,
    passes: [
      { cum: 0.16, mode: 'lines', angle: 45, len: [12, 24], jitter: 0.35, bow: 0.012, wobble: 0.05, crisp: 0.25, pressure: 0.8, label: 'Light hatch', note: 'One direction, even spacing. Lift off at the end of each stroke.' },
      { cum: 0.31, mode: 'lines', angle: 45, len: [12, 24], jitter: 0.5, bow: 0.012, wobble: 0.05, crisp: 0.3, label: 'Close the gaps', note: 'Same direction, interleaved between the first lines.' },
      { cum: 0.47, mode: 'lines', angle: 45, len: [10, 20], jitter: 0.5, bow: 0.014, wobble: 0.06, crisp: 0.35, label: 'Midtone hatch', note: 'Tighten the spacing as the tone darkens.' },
      { cum: 0.64, mode: 'lines', angle: 45, len: [10, 18], jitter: 0.5, bow: 0.014, wobble: 0.06, crisp: 0.4, label: 'Shadow hatch', note: 'Press a little harder — a softer grade helps here.' },
      { cum: 0.80, mode: 'lines', angle: 135, len: [8, 16], jitter: 0.5, bow: 0.016, wobble: 0.06, crisp: 0.4, label: 'Cross layer', note: 'The only crossing layer: reserve it for the deepest shadows.' },
      { cum: 0.93, mode: 'lines', angle: 20, len: [6, 12], jitter: 0.5, bow: 0.016, wobble: 0.07, crisp: 0.4, label: 'Darks', note: 'Short, dense strokes for the very darkest accents.' },
    ],
  },
  {
    id: 'cross',
    name: 'Cross-hatching',
    tag: 'Engraver’s mesh of lines',
    blurb: 'Layers of lines crossing at different angles. Crisp, graphic, wonderful with a fine 0.3–0.5 mm lead.',
    difficulty: 3, hours: '3–8 h',
    tone: { gamma: 1.0, contrast: 1.1, clarity: 0.1 },
    grain: 0.4, grainSoft: 0.4, blend: 0, blendMm: 0.2,
    passes: [
      { cum: 0.13, mode: 'lines', angle: 40, len: [12, 22], jitter: 0.35, bow: 0.012, wobble: 0.04, crisp: 0.3, pressure: 0.8, label: 'First layer', note: 'Light, even parallel lines on the lit-to-shadow transition.' },
      { cum: 0.27, mode: 'lines', angle: 130, len: [12, 22], jitter: 0.4, bow: 0.012, wobble: 0.04, crisp: 0.3, label: 'Cross layer', note: 'Cross the first layer at roughly 90° — now it reads as tone, not lines.' },
      { cum: 0.42, mode: 'lines', angle: 85, len: [10, 18], jitter: 0.45, bow: 0.014, wobble: 0.05, crisp: 0.35, label: 'Third direction', note: 'A third angle fills the diamonds. Avoid exact multiples of the first two.' },
      { cum: 0.58, mode: 'lines', angle: 10, len: [10, 18], jitter: 0.45, bow: 0.014, wobble: 0.05, crisp: 0.4, label: 'Fourth direction', note: 'Pressure up slightly; keep the lines straight and confident.' },
      { cum: 0.74, mode: 'lines', angle: 62, len: [8, 15], jitter: 0.45, bow: 0.014, wobble: 0.05, crisp: 0.4, label: 'Shadow mesh', note: 'Denser spacing now. This is where a softer grade pays off.' },
      { cum: 0.87, mode: 'lines', angle: 158, len: [6, 12], jitter: 0.45, bow: 0.016, wobble: 0.06, crisp: 0.4, label: 'Deep shadow', note: 'Short strokes in the darkest family only.' },
      { cum: 0.95, mode: 'lines', angle: 112, len: [5, 10], jitter: 0.45, bow: 0.016, wobble: 0.06, crisp: 0.4, label: 'Darks', note: 'Final accents; leave the reflected light untouched.' },
    ],
  },
  {
    id: 'stipple',
    name: 'Stippling',
    tag: 'Tone from dots alone',
    blurb: 'Every value is a density of dots. Meditative, cannot smudge, and the darks only come with patience.',
    difficulty: 2, hours: '6–20 h',
    tone: { gamma: 1.0, contrast: 1.12, clarity: 0.1 },
    grain: 0.25, grainSoft: 0.35, blend: 0, blendMm: 0.2,
    passes: [
      { cum: 0.2, mode: 'dots', pressure: 0.85, label: 'Sparse dots', note: 'Tap, don’t drag. Space the dots irregularly — rhythm shows.' },
      { cum: 0.42, mode: 'dots', pressure: 0.9, label: 'Fill in', note: 'Densify where the tone is darker; keep the highlight clean.' },
      { cum: 0.65, mode: 'dots', pressure: 0.95, label: 'Shadow density', note: 'Dots nearly touching in the shadow family.' },
      { cum: 0.85, mode: 'dots', pressure: 1, label: 'Deep shadows', note: 'Overlap dots for the darks. A softer lead saves hours.' },
    ],
  },
  {
    id: 'contour',
    name: 'Line & contour',
    tag: 'Confident line, light shading',
    blurb: 'Line weight carries the drawing: heavy where edges are hard, whisper-light where they are lost. A few ticks of shade finish it.',
    difficulty: 2, hours: '1–3 h',
    tone: { gamma: 1.1, contrast: 1.1, clarity: 0 },
    grain: 0.4, grainSoft: 0.4, blend: 0, blendMm: 0.2,
    passes: [
      { kind: 'outline', minStr: 0.75, minLen: 0.025, weight: 1, wobble: 0.12, wavelength: 6, label: 'Contour line', note: 'One continuous line. Press harder on hard edges, release into lost edges.' },
      { cum: 0.58, mode: 'lines', angle: 45, len: [5, 10], jitter: 0.6, bow: 0.02, wobble: 0.08, crisp: 0.5, pressure: 0.8, label: 'Shade ticks', note: 'Short hatch ticks only in the core and cast shadows.' },
      { cum: 0.82, mode: 'lines', angle: 135, len: [4, 8], jitter: 0.6, bow: 0.02, wobble: 0.08, crisp: 0.5, label: 'Deep ticks', note: 'A crossing tick in the very darkest spots.' },
    ],
  },
  {
    id: 'cartoon',
    name: 'Cartoon',
    tag: 'Bold outline, flat darks',
    blurb: 'Three values, a thick confident outline and flat shadow shapes. The photo, boiled down to what a cartoonist would keep.',
    difficulty: 1, hours: '1–2 h',
    exaggerate: true,
    tone: { gamma: 1.0, contrast: 1.2, clarity: 0, posterize: [0, 0.5, 0.97], posterBlur: 1.8 },
    grain: 0.3, grainSoft: 0.4, blend: 0, blendMm: 0.2,
    passes: [
      { kind: 'outline', minStr: 1.0, minLen: 0.04, weight: 2.4, wobble: 0.1, wavelength: 8, exaggerates: true, double: true, label: 'Bold outline', note: 'Go over the line two or three times with a 0.7–0.9 mm lead, a hair offset each time, for that inked weight.' },
      { cum: 0.5, mode: 'lines', angle: 45, len: [6, 12], jitter: 0.2, bow: 0.01, wobble: 0.03, crisp: 0.97, pressure: 0.9, label: 'Mid shadow hatch', note: 'Even, dense diagonal hatch — fill the shape, stay inside the line.' },
      { cum: 0.95, mode: 'lines', angle: 135, len: [6, 12], jitter: 0.2, bow: 0.01, wobble: 0.03, crisp: 0.97, pressure: 1, label: 'Solid dark', note: 'Scribble the darkest shapes solid with a soft grade.' },
    ],
  },
  {
    id: 'grotesque',
    name: 'Grotesque',
    tag: 'Scratchy, warped, ugly-beautiful',
    blurb: 'Rubbery wobbling lines, overshooting hatch, crushed contrast and every wrinkle turned up to eleven. Steadman, Scarfe, Crumb — with a mechanical pencil.',
    difficulty: 2, hours: '2–5 h',
    exaggerate: true,
    tone: { gamma: 0.95, contrast: 1.5, clarity: 0.5, posterize: null },
    grain: 0.45, grainSoft: 0.4, blend: 0, blendMm: 0.2,
    passes: [
      { kind: 'outline', minStr: 0.7, minLen: 0.02, weight: 1.9, wobble: 0.34, wavelength: 4, exaggerates: true, double: true, label: 'Wobbly outline', note: 'Draw it nervous: let the line shake, overshoot corners, double back.' },
      { cum: 0.22, mode: 'lines', angle: 35, len: [10, 26], jitter: 0.8, bow: 0.04, wobble: 0.22, overshoot: 4, crisp: 0.5, exaggerates: true, pressure: 0.85, label: 'Scratch layer', note: 'Fast, loose hatching that spills over the edges.' },
      { cum: 0.45, mode: 'lines', angle: 120, len: [9, 22], jitter: 0.8, bow: 0.04, wobble: 0.24, overshoot: 4, crisp: 0.55, exaggerates: true, label: 'Cross scratch', note: 'Cross at an unruly angle; do not bother being neat.' },
      { cum: 0.68, mode: 'lines', angle: 80, len: [8, 18], jitter: 0.8, bow: 0.05, wobble: 0.26, overshoot: 4, crisp: 0.6, exaggerates: true, label: 'Heavy mesh', note: 'Soft grade, firm pressure, still chaotic.' },
      { cum: 0.9, mode: 'lines', angle: 160, len: [6, 14], jitter: 0.8, bow: 0.05, wobble: 0.28, overshoot: 3, crisp: 0.6, exaggerates: true, label: 'Black pits', note: 'Pack the deepest shadows nearly solid.' },
      { kind: 'detail', mode: 'scatter', strokeAlpha: 0.4, lo: 0.22, hi: 0.6, cover: 0.4, angle: 90, spread: 30, follow: 0.5, len: [1.4, 3.2], wobble: 0.1, label: 'Wrinkles & pores', note: 'Add short strokes in every crease, pore and fold — more than looks reasonable.' },
    ],
  },
];

export const styleById = (id) => STYLES.find((s) => s.id === id) || STYLES[0];

/**
 * Per-style tone fields at analysis resolution.
 *  D      darkness the pencil must reach (0 = paper, 1 = deepest graphite)
 *  crease local "darker than surroundings" detail used by the grotesque wrinkle pass
 */
export function buildFields(an, style, { exaggeration = 0.5, exposure = 1 } = {}) {
  const key = `fields:${style.id}:${exaggeration.toFixed(2)}:${exposure.toFixed(2)}`;
  if (an._cache.has(key)) return an._cache.get(key);
  const { w, h, tone } = an, n = w * h;
  const t = style.tone;
  const ex = style.exaggerate ? exaggeration : 0.5;
  let D = new Float32Array(n);
  for (let i = 0; i < n; i++) D[i] = 1 - tone[i];
  if (t.posterBlur) D = gaussBlur(D, w, h, t.posterBlur);
  const contrast = t.contrast * (style.exaggerate ? 0.8 + 0.4 * ex : 1);
  if (t.clarity > 0) {
    const bl = gaussBlur(D, w, h, 1.6);
    const k = t.clarity;
    for (let i = 0; i < n; i++) D[i] = D[i] + k * (D[i] - bl[i]);
  }
  const gamma = t.gamma * exposure;
  for (let i = 0; i < n; i++) {
    let v = clamp(0.5 + (D[i] - 0.5) * contrast, 0, 1);
    v = Math.pow(v, gamma);
    // paper white: values within a hair of white stay clean so highlights are left untouched
    v = clamp((v - 0.025) / 0.975, 0, 1);
    D[i] = v;
  }
  if (t.posterize) {
    const lv = t.posterize;
    // soft thresholds half-way between levels, with a little ramp so the edge isn't a stair-step
    for (let i = 0; i < n; i++) {
      const v = D[i];
      let o = lv[0];
      for (let k = 1; k < lv.length; k++) {
        const mid = (lv[k - 1] + lv[k]) / 2;
        const f = clamp((v - (mid - 0.03)) / 0.06, 0, 1);
        o = o * (1 - f) + lv[k] * f;
      }
      D[i] = o;
    }
  }
  const crease = new Float32Array(n);
  const k = 3.2 * (0.6 + ex);
  for (let i = 0; i < n; i++) crease[i] = clamp(-an.detail[i] * k, 0, 1);
  const ws = style.wash ?? 0;
  let S = D; // what the strokes themselves must supply once the blended base has done its share
  if (ws > 0) {
    S = new Float32Array(n);
    for (let i = 0; i < n; i++) S[i] = (D[i] * (1 - ws)) / (1 - ws * D[i]);
  }
  const res = { D, S, crease };
  an._cache.set(key, res);
  return res;
}
