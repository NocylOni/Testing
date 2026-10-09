// The right-hand panel: Zone (zoom + pencil build-up + recipe), Style settings, and Learn.

import { h, $, $$, slider, seg } from './dom.js';
import { ROLE_INFO, buildRecipe } from './knowledge.js';
import { pencilJob, runAsync, activeLayers, GRADES, LEAD_SIZES, PAPER, TOOTH } from './pencil.js';
import { STYLES, styleById } from './styles.js';
import { clamp, lstarToGray } from './util.js';
import { icon } from './icons.js';

const SOURCES = [
  ['Proko — Practical Guide to Realistic Shading', 'https://proko.com/880'],
  ['The Drawing Source — Value, Light and Form', 'https://www.thedrawingsource.com/light-and-form.html'],
  ['Adelson’s checker-shadow illusion (Illusions Index)', 'https://illusionsindex.org/ir/20-checkershadow'],
  ['Lost and found edges (Art Studio Life)', 'https://artstudiolife.com/edges-in-painting/'],
  ['Pentel mechanical-pencil leads: sizes & grades (JetPens)', 'https://www.jetpens.com/Pentel-Lead/ct/2583'],
];

export class Inspector {
  constructor(app) {
    this.app = app;
    this.refMode = 'photo';
    this.showAll = true; this.upTo = 0; this.act = []; this.plan = null;
    this.token = 0; this.timer = 0; this.playTimer = 0;
    this.listeners = [];
    this._buildTabs();
    this._buildZone();
    this._buildStyle();
    this._buildLearn();
    this.refreshStyleTab();
  }

  /* -------------------------------------------------------------- tabs */

  _buildTabs() {
    $$('.tab').forEach((t) => t.addEventListener('click', () => this.showTab(t.dataset.tab)));
  }

  showTab(name) {
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    for (const n of ['zone', 'style', 'learn']) $('#tab-' + n).hidden = n !== name;
    if (name === 'style') this.refreshStyleTab();
  }

  /* -------------------------------------------------------------- zone */

  _buildZone() {
    const root = $('#tab-zone');
    this.zEmpty = h('div', { class: 'empty-note' }, h('b', {}, 'Pick a zone'), 'Click anywhere on the image. The reference and a mechanical-pencil version of that exact patch appear here, with the passes to build it.');
    const z = this.z = {};
    z.chip = h('span', { class: 'chip' });
    z.edit = h('button', { class: 'role-edit', title: 'Penumbra guessed this role from values alone. Override it if you know better.', onclick: (e) => this._roleMenu(e.currentTarget) }, 'change');
    z.val = h('span', { class: 'val mono' });
    z.refCanvas = h('canvas', { width: 480, height: 480, title: 'Open the zone lab', onclick: () => this.app.openLab() });
    z.penCanvas = h('canvas', { width: 480, height: 480, title: 'Open the zone lab', onclick: () => this.app.openLab() });
    z.refModes = h('span', { class: 'refmode' }, ...[['photo', 'photo'], ['values', 'values'], ['roles', 'roles']].map(([k, l]) =>
      h('button', { 'data-m': k, class: k === this.refMode ? 'on' : '', onclick: () => { this.refMode = k; this._drawRef(); $$('button', z.refModes).forEach((b) => b.classList.toggle('on', b.dataset.m === k)); } }, l)));
    z.styleLbl = h('span');
    z.size = slider({ label: 'Zone size', min: 0, max: 100, step: 1, value: 40, fmt: (v) => `${v}%`, onInput: (v) => this.app.setZoneSize(v / 100, false), onChange: (v) => this.app.setZoneSize(v / 100, true) });
    z.stepper = h('div', { class: 'stepper' });
    z.passline = h('div', { class: 'passline' });
    z.playBtn = h('button', { class: 'btn small', title: 'Watch the drawing build up pass by pass', onclick: () => this.play() }, icon('play', 11), 'Build up');
    z.passrow = h('div', { class: 'passrow' }, z.passline, z.playBtn);
    z.actualCanvas = h('canvas', { width: 100, height: 100 });
    z.actualText = h('p');
    z.recipe = h('div');
    z.percept = h('div');
    z.body = h('div', {},
      h('div', { class: 'zone-head' }, z.chip, z.edit, z.val),
      h('div', { class: 'duo' },
        h('figure', {}, z.refCanvas, h('figcaption', {}, h('span', {}, 'Reference'), z.refModes)),
        h('figure', {}, z.penCanvas, h('figcaption', {}, h('span', {}, 'Pencil · ', z.styleLbl), h('button', { class: 'btn small', title: 'Open the zone lab (Enter)', onclick: () => this.app.openLab() }, 'Lab ', icon('expand', 12))))),
      z.stepper, z.passrow,
      z.size.el,
      h('div', { class: 'actual' }, z.actualCanvas, z.actualText),
      z.recipe, z.percept);
    z.body.hidden = true;
    root.append(this.zEmpty, z.body);
  }

  _roleMenu(anchor) {
    const items = [{ label: 'Automatic (from values)', sub: 'Penumbra’s best guess', onClick: () => { this.app.A.roleOverride = null; this.update(false); } }, null,
      ...ROLE_INFO.map((r) => ({ label: r.name, sub: r.short, onClick: () => { this.app.A.roleOverride = r.id; this.update(false); } }))];
    this.app.popMenu(items, anchor);
  }

  onUpdate(fn) { this.listeners.push(fn); }

  /** Re-read the zone and redraw. `pencil=false` skips the (slower) pencil render. */
  update(pencil = true) {
    const { A } = this.app;
    if (!A.an || !A.zone) { this.zEmpty.hidden = false; this.z.body.hidden = true; return; }
    this.zEmpty.hidden = true; this.z.body.hidden = false;
    const an = A.an, zone = A.zone;
    const stats = this.stats = an.regionStats(zone.cx, zone.cy, zone.size);
    const role = ROLE_INFO[A.roleOverride ?? stats.centreRole];
    this.z.chip.replaceChildren(h('span', { class: 'dot' }), role.name);
    this.z.chip.style.setProperty('--c', role.color);
    this.z.chip.title = role.short;
    this.z.edit.textContent = A.roleOverride != null ? 'yours · change' : 'change';
    this.z.size.set(Math.round(((zone.size / an.max) - 0.03) / 0.37 * 100));
    const style = styleById(A.s.styleId);
    this.z.styleLbl.textContent = style.name;
    const mmPerImg = PAPER[A.s.paper].long / an.max;
    const sizeMm = zone.size * mmPerImg;
    this.z.val.textContent = `${Math.round(stats.dark * 100)}% dark · step ${stats.step}/9 · ${sizeMm.toFixed(0)} mm`;
    this._drawRef();
    if (pencil) this._queuePencil(); else this._renderRecipe();
  }

  _drawRef() {
    const { A } = this.app;
    if (!A.an || !A.zone) return;
    const src = this.app.getLayerCanvas(this.refMode === 'photo' ? 'reference' : this.refMode === 'values' ? 'values' : 'light');
    drawCrop(this.z.refCanvas, src, A.zone);
  }

  _queuePencil() {
    clearTimeout(this.timer);
    this.z.penCanvas.classList.add('busy');
    this.timer = setTimeout(() => this._renderPencil(), 30);
  }

  async _renderPencil() {
    const { A } = this.app;
    if (!A.an || !A.zone) return;
    const my = ++this.token;
    const ctx = this.app.pencilContext();
    const zone = A.zone, half = zone.size / 2;
    const view = { x0: zone.cx - half, y0: zone.cy - half, x1: zone.cx + half, y1: zone.cy + half };
    this.view = view; this.ctx = ctx;
    const act = activeLayers(ctx.plan, ctx.fields, A.an, view);
    this.act = act; this.plan = ctx.plan;
    if (this.showAll || this.upTo > act.length) this.upTo = act.length;
    this._renderStepper();
    this._renderRecipe();
    const gen = pencilJob(A.an, ctx.fields, ctx.plan, view, 480, { ...ctx.opts, upTo: this.upTo });
    const out = await runAsync(gen, { cancelled: () => my !== this.token });
    if (!out || my !== this.token) return;
    const c = this.z.penCanvas;
    c.getContext('2d').drawImage(out, 0, 0, c.width, c.height);
    c.classList.remove('busy');
    this.lastPencil = out;
    this._renderActual(my);
    this.listeners.forEach((f) => f());
  }

  async _renderActual(my) {
    const { A } = this.app;
    const mmPerImg = PAPER[A.s.paper].long / A.an.max;
    const sizeMm = A.zone.size * mmPerImg;
    const px = clamp(Math.round((sizeMm * 96) / 25.4), 24, 420);
    const gen = pencilJob(A.an, this.ctx.fields, this.ctx.plan, this.view, px, { ...this.ctx.opts, upTo: this.upTo });
    const out = await runAsync(gen, { cancelled: () => my !== this.token });
    if (!out || my !== this.token) return;
    const c = this.z.actualCanvas;
    c.width = out.width; c.height = out.height;
    c.getContext('2d').drawImage(out, 0, 0);
    c.style.width = out.width + 'px'; c.style.height = out.height + 'px';
    this.z.actualText.replaceChildren(h('b', {}, 'Actual size on paper'), ` (≈ ${sizeMm.toFixed(0)} mm square, ${A.s.lead} mm lead). This is what the marks look like at arm’s length — fine strokes melt into tone. Squint at the left.`);
  }

  _renderStepper() {
    const n = this.act.length;
    const st = this.z.stepper;
    st.replaceChildren();
    this.z.playBtn.hidden = !n;
    if (!n) { this.z.passline.textContent = 'Nothing to draw in this zone — leave the paper bare.'; return; }
    const { stepper, passrow } = this.stepperNodes(false);
    st.replaceChildren(...stepper);
    this.z.passline.replaceChildren(...passrow);
  }

  /** The step buttons and the one-line description of the current pass; shared with the lab. */
  stepperNodes() {
    const n = this.act.length;
    const stepper = [h('button', { class: 'btn small nav', title: 'Previous pass', onclick: () => this.goPass(Math.max(1, this.upTo - 1)) }, icon('prev', 13))];
    const steps = h('div', { class: 'steps' });
    for (let k = 1; k <= n; k++) steps.append(h('button', { class: 'step' + (k === this.upTo ? ' on' : k < this.upTo ? ' done' : ''), title: this.plan.layers[this.act[k - 1]].label, onclick: () => this.goPass(k) }, k));
    stepper.push(steps, h('button', { class: 'btn small nav', title: 'Next pass', onclick: () => this.goPass(Math.min(n, this.upTo + 1)) }, icon('next', 13)));
    const L = this.plan.layers[this.act[Math.max(0, this.upTo - 1)]];
    const passrow = [h('b', {}, `Pass ${this.upTo} of ${n} — ${L.label}`), ` · ${L.grade.id} · ${passMeta(L)}. `, L.note];
    return { stepper, passrow };
  }

  goPass(k) {
    this.stopPlay();
    this.showAll = k >= this.act.length;
    this.upTo = k;
    this._queuePencil();
  }

  play() {
    this.stopPlay();
    const n = this.act.length;
    if (!n) return;
    this.showAll = false; this.upTo = 0;
    const tick = () => {
      this.upTo++;
      if (this.upTo >= n) { this.showAll = true; this.stopPlay(); }
      this._queuePencil();
    };
    tick();
    this.playTimer = setInterval(tick, 1100);
  }

  stopPlay() { clearInterval(this.playTimer); this.playTimer = 0; }

  _renderRecipe() {
    const { A } = this.app;
    if (!this.stats) return;
    this.z.recipe.replaceChildren(this.recipeNode());
    this.z.percept.replaceChildren(this.perceptNode());
  }

  /** Shared with the zone lab. */
  recipeNode() {
    const { A } = this.app, stats = this.stats;
    const an = A.an, mmPerImg = PAPER[A.s.paper].long / an.max;
    const layers = this.act.map((i) => this.plan.layers[i]);
    const rec = buildRecipe(stats, layers, { owned: A.s.grades, sizeMm: A.zone.size * mmPerImg, leadMm: A.s.lead, styleId: A.s.styleId });
    const role = ROLE_INFO[A.roleOverride ?? stats.centreRole];
    const dom = ROLE_INFO[stats.dominantRole];
    const kv = h('dl', { class: 'kv' });
    const row = (k, ...v) => { kv.append(h('dt', {}, k), h('dd', {}, ...v)); };
    row('Role', h('b', {}, role.name), ' — ', role.what, A.roleOverride == null && dom.id !== role.id ? h('small', {}, `Most of this zone reads as ${dom.name.toLowerCase()}.`) : null);
    row('How', role.how);
    row('Value', `${Math.round(stats.dark * 100)}% dark — ${rec.value.words}`, this._scaleNode(stats));
    if (rec.grade.ideal) row('Lead grade', h('span', { class: 'grade-pill' }, rec.grade.ideal), rec.grade.note || 'in your set.');
    else row('Lead grade', rec.grade.note);
    row('Lead size', rec.lead.text);
    row('Edge', rec.edge.text);
    row('Surface', rec.texture);
    row('Direction', rec.direction.text);
    if (rec.blend) row('Blend', rec.blend);
    if (rec.eraser) row('Eraser', rec.eraser);
    const passes = h('ol', { class: 'passes' });
    rec.passes.forEach((p, i) => {
      passes.append(h('li', { class: i + 1 === this.upTo ? 'on' : '', onclick: () => this.goPass(i + 1) },
        h('span', { class: 'n' }, i + 1),
        h('div', {}, h('div', { class: 't' }, p.label),
          h('div', { class: 'meta' }, h('span', { class: 'grade-pill' }, p.grade), ` ${p.pressure}${p.angle ? ' · ' + p.angle : ''} · ${p.mode}`),
          h('div', { class: 'note' }, p.note))));
    });
    return h('div', {}, h('div', { class: 'card-sec' }, h('h3', {}, 'What this zone is'), kv),
      h('div', { class: 'card-sec' }, h('h3', {}, `Build it in ${rec.passes.length} pass${rec.passes.length === 1 ? '' : 'es'}`), rec.passes.length ? passes : h('p', { class: 'muted' }, 'Nothing to draw: paper white.')));
  }

  _scaleNode(stats) {
    const scale = h('div', { class: 'scale' });
    for (let i = 0; i < 9; i++) {
      const g = Math.round((i / 8) * 255);
      scale.append(h('i', { style: { background: `rgb(${g},${g},${g})`, color: g > 128 ? '#222' : '#ddd' } }, String(i + 1)));
    }
    scale.append(h('span', { class: 'mark', style: { left: `calc(${(stats.tone * 100).toFixed(1)}% - 1px)` } }));
    const hist = h('div', { class: 'hist' });
    stats.hist.forEach((v, i) => hist.append(h('i', { class: i + 1 === stats.step ? 'me' : '', style: { height: `${Math.max(2, v * 100)}%` } })));
    return h('div', { style: { marginTop: '7px' } }, scale, hist);
  }

  /** The perception demonstration: one gray, three surrounds. */
  perceptNode() {
    const { an } = this.app.A, stats = this.stats;
    const g = lstarToGray(stats.meanL);
    const tile = (bg, label) => h('div', {}, h('div', { class: 'tile', style: { background: bg } }, h('i', { style: { background: `rgb(${g},${g},${g})` } })), h('div', { class: 'muted', style: { fontSize: '11px', textAlign: 'center', marginTop: '3px' } }, label));
    const iso = this.app.viewer.isolate;
    return h('div', { class: 'card-sec' }, h('h3', {}, 'Perception check'),
      h('div', { class: 'percept' }, tile('#8a8a8a', 'neutral'), tile('#e9e9e9', 'on light'), tile('#1b1b1b', 'on dark')),
      h('button', { class: 'btn small', style: { marginTop: '10px' }, title: 'Hide everything except the zone behind a neutral gray card (I)', onclick: () => this.app.toggleIsolate() }, iso ? 'Remove the gray card' : 'Hold up a gray card (I)'),
      h('p', { class: 'percept-cap' }, `The small square is the same gray (${g}/255) in all three. Surroundings change how dark it looks — that is why a value must be judged against the scale and its neighbours, never in isolation. Punch a hole in a gray card, or squint.`));
  }

  /* ------------------------------------------------------------- style */

  _buildStyle() {
    const root = $('#tab-style');
    this.sCard = h('div');
    this.sLead = seg(LEAD_SIZES.map((v) => ({ value: v, label: `${v}` })), 0.5, (v) => this.app.changeSettings({ lead: v }));
    this.sGrades = h('div', { class: 'chips' });
    this.sPaper = h('select', { onchange: (e) => this.app.changeSettings({ paper: e.target.value }) }, ...Object.entries(PAPER).map(([k, v]) => h('option', { value: k }, `${v.name} sheet — image ${v.long} mm`)));
    this.sTooth = h('select', { onchange: (e) => this.app.changeSettings({ tooth: e.target.value }) }, ...Object.entries(TOOTH).map(([k, v]) => h('option', { value: k }, v.name)));
    this.sFollow = slider({ label: 'Strokes follow the form', min: 0, max: 100, value: 30, fmt: (v) => `${v}%`, onChange: (v) => this.app.changeSettings({ follow: v / 100 }), hint: 'Low = a steady hatch angle (calm, classic). High = strokes curve with the shading, which looks organic on faces and drapery but swirly on spheres.' });
    this.sExag = slider({ label: 'Exaggeration', min: 0, max: 100, value: 50, fmt: (v) => `${v}%`, onChange: (v) => this.app.changeSettings({ exaggeration: v / 100 }), hint: 'Line weight, wobble and contrast for the cartoon and grotesque styles.' });
    this.sExpo = slider({ label: 'Overall tone', min: 60, max: 150, value: 100, fmt: (v) => (v < 98 ? 'lighter' : v > 102 ? 'darker' : 'as photo'), onChange: (v) => this.app.changeSettings({ exposure: v / 100 }) });
    root.append(this.sCard,
      h('div', { class: 'ctl' }, h('label', {}, h('span', {}, 'Lead diameter (mm)')), this.sLead.el),
      h('div', { class: 'ctl' }, h('label', {}, h('span', {}, 'Grades you own')), this.sGrades, h('div', { class: 'hint' }, 'Passes are planned with these grades only. Darkness per grade is a model, not a measurement — brands differ.')),
      h('div', { class: 'ctl' }, h('label', {}, h('span', {}, 'Paper size')), this.sPaper, h('div', { class: 'hint' }, 'Sets the physical scale: marks stay the size of a real lead line when you zoom.')),
      h('div', { class: 'ctl' }, h('label', {}, h('span', {}, 'Paper tooth')), this.sTooth),
      this.sFollow.el, this.sExag.el, this.sExpo.el,
      h('div', { class: 'row', style: { marginTop: '6px', gap: '8px' } },
        h('button', { class: 'btn', onclick: () => this.app.changeSettings({ seed: this.app.A.s.seed + 1 }) }, '↻ A different hand'),
        h('button', { class: 'btn', onclick: () => this.app.openGallery() }, 'Browse all styles…')));
  }

  refreshStyleTab() {
    const s = this.app.A.s, st = styleById(s.styleId);
    this.sCard.replaceChildren(h('div', { class: 'style-card' }, h('h3', {}, st.name), h('div', { class: 'tag' }, st.tag), h('p', { class: 'muted' }, st.blurb),
      h('div', { class: 'muted' }, 'Difficulty ', h('span', { class: 'dots' }, ...[1, 2, 3, 4, 5].map((i) => h('i', { class: i <= st.difficulty ? 'on' : '' }))))));
    this.sLead.set(s.lead);
    this.sGrades.replaceChildren(...GRADES.map((g) => h('button', { class: 'chip-btn' + (s.grades.includes(g.id) ? '' : ' off'), title: g.hardness, onclick: () => {
      const has = s.grades.includes(g.id);
      const next = has ? s.grades.filter((x) => x !== g.id) : [...s.grades, g.id];
      if (!next.length) return;
      this.app.changeSettings({ grades: next });
    } }, h('span', { class: 'dot', style: { background: `rgb(${Math.round(255 - g.darkness * 200)},${Math.round(255 - g.darkness * 200)},${Math.round(255 - g.darkness * 190)})` } }), g.id)));
    this.sPaper.value = s.paper; this.sTooth.value = s.tooth;
    this.sFollow.set(Math.round(s.follow * 100)); this.sExag.set(Math.round(s.exaggeration * 100)); this.sExpo.set(Math.round(s.exposure * 100));
    this.sExag.el.style.opacity = st.exaggerate ? 1 : 0.4;
  }

  /* ------------------------------------------------------------- learn */

  _buildLearn() {
    const root = $('#tab-learn');
    root.append(
      h('div', { class: 'learn-note' }, h('b', {}, 'A guess, not gospel. '), 'A single photo does not contain enough information to recover true 3-D form, so Penumbra labels light and shadow from values, local contrast and where things sit relative to the lit area. Use it as a second opinion for your eye — and override it when you know better.'),
      h('h3', { style: { marginBottom: '4px' } }, 'The seven roles of light'),
      h('p', { class: 'muted' }, 'From brightest to darkest. “Light family” and “shadow family” is the usual way to group them.'),
      ...ROLE_INFO.map((r) => h('div', { class: 'role-card', vars: { '--c': r.color } },
        h('span', { class: 'sw' }),
        h('div', {}, h('h4', {}, r.name, h('span', { class: 'muted', style: { fontWeight: 400, fontSize: '12px' } }, `  ·  ${r.family} family`)),
          h('p', {}, h('b', {}, 'What: '), r.what), h('p', {}, h('b', {}, 'In pencil: '), r.how),
          h('button', { class: 'btn small', onclick: () => this.app.focusRole(r.id) }, 'Show on image')))),
      h('div', { class: 'card-sec' }, h('h3', {}, 'Edges'),
        h('p', { class: 'muted' }, h('b', { style: { color: 'var(--text)' } }, 'Hard / found'), ' edges come from strong value contrast; ', h('b', { style: { color: 'var(--text)' } }, 'soft'), ' ones from gradual change; ', h('b', { style: { color: 'var(--text)' } }, 'lost'), ' edges happen where neighbouring values are nearly equal. Photos are a poor guide: everything in focus is equally sharp, so decide which edge is your sharpest and which is your softest, then judge every other edge between those two.')),
      h('div', { class: 'card-sec' }, h('h3', {}, 'Judging value'),
        h('p', { class: 'muted' }, 'Squint (the Squint view does it for you) to merge detail into masses. Compare a patch with the 9-step scale, not with its neighbours: the same gray looks lighter on dark and darker on light (the effect behind Adelson’s checker-shadow illusion). Reflected light must stay darker than the halftone, or the form flips inside-out.')),
      h('div', { class: 'card-sec' }, h('h3', {}, 'Mechanical pencil habits'),
        h('p', { class: 'muted' }, 'A mechanical pencil makes a constant-width line, so tone comes from layering, spacing and pressure — not from a chisel tip. Rotate the pencil a quarter-turn between strokes to keep the lead from wearing flat. Common sizes run from 0.3 to 0.9 mm. Softer leads (B, 2B, 4B) lay down darker tone but wear and break more easily — more so in the finest sizes — and the grade-to-darkness mapping differs from brand to brand.')),
      h('div', { class: 'card-sec sources' }, h('h3', {}, 'Sources'), h('ul', { style: { margin: 0, paddingLeft: '18px' } }, ...SOURCES.map(([t, u]) => h('li', {}, h('a', { href: u, target: '_blank', rel: 'noopener' }, t))))));
  }
}

/* ----------------------------------------------------------------- helpers */

export function passMeta(L) {
  if (L.kind === 'outline') return 'outline';
  if (L.kind === 'wash') return 'blended base';
  const dir = L.follow >= 0.45 ? 'follow the form' : `${Math.round((((L.angle ?? 0) % 180) + 180) % 180)}°`;
  return `${dir}, ${L.mode === 'dots' ? 'dots' : L.mode === 'lines' ? 'parallel lines' : 'short strokes'}`;
}

/** Draw the square `zone` out of a full-image layer canvas into `dst` with smoothing. */
export function drawCrop(dst, src, zone) {
  const ctx = dst.getContext('2d');
  const half = zone.size / 2;
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, dst.width, dst.height);
  ctx.drawImage(src, zone.cx - half, zone.cy - half, zone.size, zone.size, 0, 0, dst.width, dst.height);
}
