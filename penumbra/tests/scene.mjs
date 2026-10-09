// Procedural still-life used for tests: a ray-traced sphere + box + cylinder on a table,
// with a known light direction, cast shadows, floor bounce light and contact occlusion.
// Because the ground truth is known we can check the light/shadow analysis against it.

const norm = (v) => { const l = Math.hypot(...v); return v.map((c) => c / l); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];

const LIGHT = norm([-0.7, 0.9, -0.55]); // toward the light: upper-left, in front of the objects

const objects = [
  { type: 'sphere', c: [-0.15, 0.9, 0.2], r: 0.9, albedo: 0.82 },
  { type: 'box', min: [1.15, 0, -0.35], max: [2.15, 1.05, 0.65], albedo: 0.62 },
  { type: 'cyl', c: [0.9, 0, 1.55], r: 0.38, hgt: 1.5, albedo: 0.45 },
];

function hitSphere(o, d, s) {
  const oc = sub(o, s.c), b = dot(oc, d), c = dot(oc, oc) - s.r * s.r, disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t < 1e-4) return null;
  const p = add(o, mul(d, t));
  return { t, p, n: norm(sub(p, s.c)), obj: s };
}

function hitBox(o, d, bx) {
  let tmin = -1e9, tmax = 1e9, axis = 0, sign = 1;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]) < 1e-9) { if (o[a] < bx.min[a] || o[a] > bx.max[a]) return null; continue; }
    let t1 = (bx.min[a] - o[a]) / d[a], t2 = (bx.max[a] - o[a]) / d[a], sg = -1;
    if (t1 > t2) { [t1, t2] = [t2, t1]; sg = 1; }
    if (t1 > tmin) { tmin = t1; axis = a; sign = sg; }
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (tmin < 1e-4) return null;
  const n = [0, 0, 0]; n[axis] = sign;
  return { t: tmin, p: add(o, mul(d, tmin)), n, obj: bx };
}

function hitCyl(o, d, cy) {
  // vertical cylinder, side + top cap
  let best = null;
  const ox = o[0] - cy.c[0], oz = o[2] - cy.c[2];
  const a = d[0] * d[0] + d[2] * d[2], b = 2 * (ox * d[0] + oz * d[2]), c = ox * ox + oz * oz - cy.r * cy.r;
  const disc = b * b - 4 * a * c;
  if (a > 1e-9 && disc >= 0) {
    for (const t of [(-b - Math.sqrt(disc)) / (2 * a), (-b + Math.sqrt(disc)) / (2 * a)]) {
      if (t < 1e-4) continue;
      const p = add(o, mul(d, t));
      if (p[1] >= 0 && p[1] <= cy.hgt) { best = { t, p, n: norm([p[0] - cy.c[0], 0, p[2] - cy.c[2]]), obj: cy }; break; }
    }
  }
  if (Math.abs(d[1]) > 1e-9) {
    const t = (cy.hgt - o[1]) / d[1];
    if (t > 1e-4 && (!best || t < best.t)) {
      const p = add(o, mul(d, t));
      if ((p[0] - cy.c[0]) ** 2 + (p[2] - cy.c[2]) ** 2 <= cy.r * cy.r) best = { t, p, n: [0, 1, 0], obj: cy };
    }
  }
  return best;
}

const FLOOR = { type: 'floor' }, WALL = { type: 'wall' };
const WALL_Z = 5.2;

function hitPlanes(o, d) {
  let best = null;
  if (d[1] < -1e-6) { const t = -o[1] / d[1]; if (t > 1e-4) best = { t, p: add(o, mul(d, t)), n: [0, 1, 0], obj: FLOOR }; }
  if (d[2] > 1e-6) { const t = (WALL_Z - o[2]) / d[2]; if (t > 1e-4 && (!best || t < best.t)) best = { t, p: add(o, mul(d, t)), n: [0, 0, -1], obj: WALL }; }
  return best;
}

function hitObject(o, d, ob) {
  return ob.type === 'sphere' ? hitSphere(o, d, ob) : ob.type === 'box' ? hitBox(o, d, ob) : hitCyl(o, d, ob);
}

function intersect(o, d, planes = false) {
  let best = planes ? hitPlanes(o, d) : null;
  for (const ob of objects) {
    const h = hitObject(o, d, ob);
    if (h && (!best || h.t < best.t)) best = h;
  }
  return best;
}

function occlusionAt(p, n) {
  // cheap ambient occlusion: a few hemisphere samples against the objects
  let hit = 0;
  const dirs = [[0.3, 0.9, 0.1], [-0.4, 0.8, 0.3], [0.1, 0.7, -0.6], [0.7, 0.6, 0.2], [-0.6, 0.6, -0.3], [0.0, 0.4, 0.9], [0.9, 0.3, -0.2], [-0.9, 0.3, 0.1]];
  for (const raw of dirs) {
    let d = norm(raw);
    if (dot(d, n) < 0) d = mul(d, -1);
    const o = add(p, mul(n, 0.01));
    const h = intersect(o, d, true);
    if (h && h.t < 0.9) hit += 1 - h.t / 0.9;
  }
  return 1 - hit / dirs.length;
}

export function makeScene(w = 900, h = 640, seed = 3) {
  const out = new Uint8ClampedArray(w * h * 4);
  const cam = [0.5, 2.3, -4.9], target = [0.55, 0.65, 0.5];
  const fwd = norm(sub(target, cam)), right = norm([fwd[2], 0, -fwd[0]]);
  const up = norm([fwd[1] * right[2] - fwd[2] * right[1], fwd[2] * right[0] - fwd[0] * right[2], fwd[0] * right[1] - fwd[1] * right[0]]);
  const fov = 0.5, aspect = w / h;
  let s = seed;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = ((x + 0.5) / w - 0.5) * 2 * aspect * fov, v = -((y + 0.5) / h - 0.5) * 2 * fov;
      const d = norm(add(add(fwd, mul(right, u)), mul(up, v)));
      const hit = intersect(cam, d, true);
      let val = 0.3;
      if (hit) {
        const n = hit.n, ndl = Math.max(0, dot(n, LIGHT));
        const lit = intersect(add(hit.p, mul(n, 0.012)), LIGHT, false) ? 0.0 : 1.0;
        const ao = occlusionAt(hit.p, n);
        if (hit.obj === FLOOR) {
          const tex = 0.5 + 0.5 * Math.sin(hit.p[0] * 7.3 + Math.sin(hit.p[2] * 3.1) * 2.0) * Math.sin(hit.p[2] * 9.1);
          const alb = 0.74 + 0.035 * tex;
          val = alb * (ndl * lit * 0.95 + 0.13) * (0.3 + 0.7 * ao);
        } else if (hit.obj === WALL) {
          val = 0.5 * (ndl * lit * 0.9 + 0.2) * (0.4 + 0.6 * ao);
        } else {
          const hv = norm(sub(LIGHT, d));
          const spec = hit.obj.type === 'sphere' ? Math.pow(Math.max(0, dot(n, hv)), 110) * 0.85 * lit : 0;
          const bounce = Math.max(0, -n[1]) * 0.3 + Math.max(0, n[0]) * 0.0;
          const amb = 0.1 * (0.5 + 0.5 * n[1]);
          val = hit.obj.albedo * (ndl * lit * 0.95 + amb + bounce * (1 - ndl * lit)) * (0.3 + 0.7 * ao) + spec;
        }
      }
      val += (rnd() - 0.5) * 0.012;
      // gamma → display
      const g = Math.pow(Math.min(1, Math.max(0, val)), 1 / 2.2) * 255;
      const o = (y * w + x) * 4;
      out[o] = g; out[o + 1] = g * 0.985; out[o + 2] = g * 0.96; out[o + 3] = 255;
    }
  }
  return { rgba: out, w, h, lightDir2D: Math.atan2(-LIGHT[1], LIGHT[0]) };
}

/** An organic scene: folded drapery made of overlapping sinusoids — good for testing form-flow & texture. */
export function makeDrapery(w = 800, h = 600) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const nx = x / w, ny = y / h;
    const hgt = 0.6 * Math.sin(nx * 9 + Math.sin(ny * 4) * 1.5) + 0.3 * Math.sin(nx * 21 + ny * 6) + 0.25 * Math.sin((nx + ny) * 14);
    const dx = 0.6 * 9 * Math.cos(nx * 9 + Math.sin(ny * 4) * 1.5) / 9 + 0.3 * 21 * Math.cos(nx * 21 + ny * 6) / 21;
    const shade = 0.5 + 0.5 * Math.max(-1, Math.min(1, -dx * 0.9 + hgt * 0.15));
    const v = Math.pow(Math.max(0, Math.min(1, shade)), 1.1) * 255;
    const o = (y * w + x) * 4;
    out[o] = v; out[o + 1] = v * 0.97; out[o + 2] = v * 0.93; out[o + 3] = 255;
  }
  return { rgba: out, w, h };
}
