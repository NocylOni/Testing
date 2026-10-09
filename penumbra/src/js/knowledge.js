// The teaching content: what each light/shadow role is, how to build it in graphite, and the
// plain-language "recipe" generated for a zone. Terminology follows the standard breakdown used by
// e.g. Proko ("Practical Guide to Realistic Shading") and The Drawing Source ("Value, Light and Form").

import { deg } from './util.js';
import { GRADES, pressureWord } from './pencil.js';

export const ROLE_INFO = [
  {
    id: 0, key: 'highlight', name: 'Highlight', family: 'light', color: '#fff3b8',
    short: 'Brightest spot — the light source mirrored in the surface.',
    what: 'The small, brightest spot where the light source reflects off the surface. It is a reflection, so it slides around when you move; matte surfaces barely have one.',
    how: 'Leave the paper bare — or lift it later with a clean eraser. Define it by the darkness around it, never by drawing it. Place it last.',
  },
  {
    id: 1, key: 'light', name: 'Light', family: 'light', color: '#ffd25e',
    short: 'Surface facing the light squarely.',
    what: 'The part of the form that faces the light most directly (the "center light"). Light family: the lightest tones after the highlight.',
    how: 'Bare paper or the faintest veil with a hard lead (2H/H). Keep pressure feather-light; you can always go darker, never lighter.',
  },
  {
    id: 2, key: 'halftone', name: 'Halftone', family: 'light', color: '#f59f42',
    short: 'The gradation between light and core shadow.',
    what: 'The transition between the lit area and the core shadow. Most of the form’s modelling happens here, in small steps of value.',
    how: 'HB–B, smooth gradation built in thin layers. Feather the strokes so the change in value is gradual rather than banded.',
  },
  {
    id: 3, key: 'core', name: 'Core shadow', family: 'shadow', color: '#e0415c',
    short: 'Darkest band on the form, beside the terminator.',
    what: 'The darkest band on the shadow side of the form itself, next to where light turns into shadow (the terminator). It is the part least touched by reflected light.',
    how: '2B with medium pressure. Soften the edge toward the halftone — a hard edge here makes the form look cut out. It is the darkest on the form, not the darkest in the picture.',
  },
  {
    id: 4, key: 'reflected', name: 'Reflected light', family: 'shadow', color: '#8a63ff',
    short: 'Light bounced back into the shadow.',
    what: 'Light bounced into the shadow side from nearby surfaces. It must always stay darker than any halftone — if it gets lighter the form flips inside-out and looks like it is glowing.',
    how: 'A step lighter than the core shadow, a step darker than the halftone. Lighter pressure, soft edges; resist the urge to brighten it.',
  },
  {
    id: 5, key: 'cast', name: 'Cast shadow', family: 'shadow', color: '#2f80ed',
    short: 'The shadow the object throws on another surface.',
    what: 'The shape an object throws onto a neighbouring surface. It is darkest and crispest near the object and tends to soften as it travels away, bending over whatever it falls on.',
    how: 'A big, fairly even dark: a wider lead (0.7–0.9 mm) with 2B–4B saves hours. Keep the edge crisp at the contact and feathered at the far end.',
  },
  {
    id: 6, key: 'occlusion', name: 'Occlusion shadow', family: 'shadow', color: '#19c2b0',
    short: 'Crevices and contact points — the deepest darks.',
    what: 'The darkening in crevices and where objects touch, where almost no light and no bounce can get in. It gets darker the deeper you go.',
    how: 'The last, smallest, darkest accent: 4B and a sharp tip, pressed firmly. It locks an object to the surface it sits on.',
  },
];

export const roleInfo = (id) => ROLE_INFO[id];

export const EDGE_INFO = {
  hard: { name: 'Hard (found)', color: '#fff0c2', text: 'Sudden value change. Crisp, firm line or abrupt tonal step. Use sparingly — these are your focal points.' },
  soft: { name: 'Soft', color: '#e8955a', text: 'A gradual change over a short distance. Feather the tone across; no line.' },
  lost: { name: 'Lost', color: '#6aa6d9', text: 'Neighbouring values are nearly identical, so the edge disappears. Let the shapes merge — the viewer’s eye will finish the edge.' },
};

/* -------------------------------------------------------------- grades */

/** The ideal grade for a given darkness (0..1), then the nearest one you actually own. */
export function idealGrade(dark) {
  if (dark < 0.12) return null;
  if (dark < 0.3) return '2H';
  if (dark < 0.5) return 'HB';
  if (dark < 0.7) return '2B';
  return '4B';
}

export function pickOwned(dark, owned) {
  const ideal = idealGrade(dark);
  if (!ideal) return { ideal: null, use: null, note: 'Paper white — leave it alone.' };
  const sorted = GRADES.filter((g) => owned.includes(g.id)).sort((a, b) => a.darkness - b.darkness);
  if (!sorted.length) return { ideal, use: ideal, note: '' };
  const target = GRADES.find((g) => g.id === ideal).darkness;
  let best = sorted[0];
  for (const g of sorted) if (Math.abs(g.darkness - target) < Math.abs(best.darkness - target)) best = g;
  const note = best.id === ideal ? '' : `Ideal is ${ideal}; you own ${best.id}, so ${best.darkness < target ? 'build more layers' : 'press lighter'}.`;
  return { ideal, use: best.id, note };
}

/** Value step on the 9-step scale → words. */
export function valueWords(dark) {
  if (dark < 0.08) return 'paper white';
  if (dark < 0.22) return 'very light';
  if (dark < 0.4) return 'light';
  if (dark < 0.58) return 'middle';
  if (dark < 0.75) return 'dark';
  if (dark < 0.9) return 'very dark';
  return 'near black';
}

/* ----------------------------------------------------------- directions */

export function directionWords(angleRad) {
  let a = deg(angleRad) % 180;
  if (a < 0) a += 180;
  if (a < 22.5 || a >= 157.5) return { glyph: '→', text: 'horizontal' };
  if (a < 67.5) return { glyph: '↘', text: 'falling to the right' };
  if (a < 112.5) return { glyph: '↓', text: 'vertical' };
  return { glyph: '↗', text: 'rising to the right' };
}

/* --------------------------------------------------------------- recipe */

export function describeEdge(stats) {
  if (!stats.edgeCount) return { kind: 'soft', text: 'No clear edge in this zone — a soft or lost transition. Blend the tone across; don’t outline it.' };
  if (stats.edgeStrength >= 1.8) return { kind: 'hard', text: 'A hard, found edge crosses this zone. Firm pressure, sharper lead, crisp tonal step. Everything in a photo is equally sharp — keep this one and soften others.' };
  if (stats.edgeStrength >= 1.1) return { kind: 'hard', text: 'A medium edge: keep it crisp on one side and soften the other so it reads as a turning form, not a cut-out.' };
  return { kind: 'soft', text: 'A faint edge. Feather it; let the neighbouring values almost merge.' };
}

export function describeTexture(stats) {
  if (stats.std < 0.025 && stats.texture < 0.15) return 'Flat and even — one smooth, uniform tone. Use steady, overlapping strokes with no visible start and stop.';
  if (stats.texture > 0.9 || stats.std > 0.17) return 'Busy: strong local contrast. Drop to a finer lead and work in small, separate value shapes; squint to merge them.';
  if (stats.range > 0.2) return 'A smooth gradient across the zone. Build it with the pressure, not with more strokes: press lighter where it gets lighter.';
  return 'Gently modulated — subtle value shifts. Build it up with thin layers and compare neighbouring patches often.';
}

export function leadAdvice(stats, sizeMm, ownedLead) {
  const areaMm2 = sizeMm * sizeMm;
  const busy = stats.texture > 0.75 || stats.edgeCount > 2;
  const bigDark = stats.dark > 0.55 && stats.texture < 0.25 && areaMm2 > 150;
  if (busy) return { mm: 0.3, text: 'Detail-heavy: a 0.3–0.5 mm lead keeps the marks smaller than the shapes.' };
  if (bigDark) return { mm: 0.9, text: 'A big, even dark: a 0.7–0.9 mm lead fills it in a fraction of the time.' };
  return { mm: ownedLead, text: `Your ${ownedLead} mm lead is a sensible choice here.` };
}

/** Text + structure for a zone. `layers` are the *active* plan layers for this window, in order. */
export function buildRecipe(stats, layers, ctx) {
  const role = ROLE_INFO[stats.centreRole];
  const dom = ROLE_INFO[stats.dominantRole];
  const edge = describeEdge(stats);
  const dir = directionWords(stats.flowAngle);
  const follow = stats.flowCoherence > 0.28;
  const passes = layers.map((L) => ({
    label: L.label,
    note: L.note,
    grade: L.grade.id,
    pressure: pressureWord(L.pressure),
    outline: L.kind === 'outline',
    angle: L.kind === 'outline' ? null : L.follow >= 0.45 ? 'follow form' : `${Math.round(((L.angle ?? 0) % 180 + 180) % 180)}°`,
    mode: L.kind === 'outline' ? 'line' : L.mode,
  }));
  return {
    role, dom,
    value: { dark: stats.dark, step: stats.step, words: valueWords(stats.dark) },
    grade: pickOwned(stats.dark, ctx.owned),
    edge,
    texture: describeTexture(stats),
    direction: { ...dir, follow, text: follow ? `The form runs ${dir.text} (${dir.glyph}) here — let strokes follow it.` : 'No dominant direction here; any consistent angle works. Pick one and keep it for the whole shape.' },
    lead: leadAdvice(stats, ctx.sizeMm, ctx.leadMm),
    passes,
    eraser: stats.centreRole === 0 || stats.lightest > 0.93 ? 'Lift the highlight with a clean eraser (or leave it bare); keep a sharp eraser edge for crisp specular spots.' : null,
    blend: ctx.styleId === 'realism' || ctx.styleId === 'hyper' ? 'Blend between passes with a tortillon or tissue, then restate the edges.' : null,
  };
}
