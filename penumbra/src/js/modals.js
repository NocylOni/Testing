// Modal surfaces: the style gallery, the zone lab and the help sheet.

import { h, $, $$ } from './dom.js';
import { STYLES, styleById, buildFields } from './styles.js';
import { buildPlan, pencilJob, runAsync, PAPER } from './pencil.js';
import { drawCrop } from './inspector.js';
import { icon } from './icons.js';

/* ------------------------------------------------------------------ gallery */

export class Gallery {
  constructor(app, { onPick }) {
    this.app = app; this.onPick = onPick;
    this.el = $('#gallery'); this.grid = $('#galleryGrid');
    this.token = 0; this.thumbs = new Map();
    $('#galleryClose').addEventListener('click', () => this.close());
    this.el.addEventListener('pointerdown', (e) => { if (e.target === this.el) this.close(); });
  }

  open() {
    const { A } = this.app;
    if (!A.an) return;
    this.el.hidden = false;
    this.grid.replaceChildren();
    this.cards = STYLES.map((st) => {
      const thumb = h('div', { class: 'thumb' }, h('span', { class: 'wait' }, 'drawing…'));
      const card = h('button', { class: 'g-card' + (st.id === A.s.styleId ? ' on' : ''), onclick: () => { this.close(); this.onPick(st.id); } },
        thumb,
        h('div', { class: 'meta' }, h('h3', {}, st.name, h('span', { class: 'dots' }, ...[1, 2, 3, 4, 5].map((i) => h('i', { class: i <= st.difficulty ? 'on' : '', title: 'difficulty' })))),
          h('div', { class: 'tag' }, st.tag), h('p', {}, st.blurb)));
      this.grid.append(card);
      return { st, thumb };
    });
    this.render();
  }

  close() { this.el.hidden = true; this.token++; }

  async render() {
    const { A } = this.app;
    const my = ++this.token, an = A.an;
    const W = 340, ppm = 3.6;
    const paper = (W / ppm) * (an.max / an.w);
    for (const { st, thumb } of this.cards) {
      const key = JSON.stringify([an.id, st.id, A.s.lead, A.s.grades, A.s.tooth, A.s.seed, A.s.exaggeration, A.s.exposure, A.s.follow, A.v.edgeSens]);
      let canvas = this.thumbs.get(key);
      if (!canvas) {
        const fields = buildFields(an, st, { exaggeration: A.s.exaggeration, exposure: A.s.exposure });
        const plan = buildPlan(st, { leadMm: A.s.lead, grades: A.s.grades, exaggeration: A.s.exaggeration, followForm: A.s.follow });
        const gen = pencilJob(an, fields, plan, { x0: 0, y0: 0, x1: an.w, y1: an.h }, W, { style: st, paperLongMm: paper, tooth: A.s.tooth, seed: A.s.seed });
        canvas = await runAsync(gen, { cancelled: () => my !== this.token });
        if (!canvas) return;
        this.thumbs.set(key, canvas);
        if (this.thumbs.size > 40) this.thumbs.delete(this.thumbs.keys().next().value);
      }
      thumb.replaceChildren(canvas.cloneNode ? cloneCanvas(canvas) : canvas);
    }
  }
}

function cloneCanvas(c) {
  const n = document.createElement('canvas');
  n.width = c.width; n.height = c.height;
  n.getContext('2d').drawImage(c, 0, 0);
  return n;
}

/* --------------------------------------------------------------------- lab */

export class Lab {
  constructor(app, inspector) {
    this.app = app; this.insp = inspector;
    this.el = $('#lab'); this.token = 0;
    this.ref = $('#labRef'); this.pen = $('#labPen'); this.cmp = $('#labCompare');
    this.stepper = $('#labStepper'); this.side = $('#labSide');
    for (const c of [this.ref, this.pen]) { c.width = 900; c.height = 900; }
    $('#labClose').addEventListener('click', () => this.close());
    this.el.addEventListener('pointerdown', (e) => { if (e.target === this.el) this.close(); });
    const setCut = (e) => {
      const r = this.cmp.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      this.cmp.style.setProperty('--cut', `${((1 - x) * 100).toFixed(1)}%`);
    };
    this.cmp.addEventListener('pointerdown', (e) => { this.cmp.setPointerCapture(e.pointerId); this.dragging = true; setCut(e); });
    this.cmp.addEventListener('pointermove', (e) => { if (this.dragging) setCut(e); });
    this.cmp.addEventListener('pointerup', () => { this.dragging = false; });
    inspector.onUpdate(() => this.refresh());
  }

  open() {
    const { A } = this.app;
    if (!A.an || !A.zone) return;
    this.el.hidden = false;
    this.refresh(true);
  }

  close() { this.el.hidden = true; this.token++; this.insp.stopPlay(); }

  refresh(force = false) {
    if (this.el.hidden) return;
    const { A } = this.app, insp = this.insp;
    if (!A.an || !A.zone) return;
    const src = this.app.getLayerCanvas(insp.refMode === 'photo' ? 'reference' : insp.refMode === 'values' ? 'values' : 'light');
    drawCrop(this.ref, src, A.zone);
    const mm = A.zone.size * (PAPER[A.s.paper].long / A.an.max);
    $('#labSub').textContent = `${mm.toFixed(0)} mm square of the page · ${styleById(A.s.styleId).name} · ${A.s.lead} mm lead · drag the divider to compare`;
    this.stepper.replaceChildren(...this._stepperNodes());
    this.side.replaceChildren(insp.recipeNode(), insp.perceptNode());
    this._renderPencil();
  }

  _stepperNodes() {
    const insp = this.insp, n = insp.act.length;
    if (!n) return [h('span', { class: 'muted' }, 'Nothing to draw here — paper white.')];
    const { stepper, passrow } = insp.stepperNodes();
    return [h('div', { class: 'stepper' }, ...stepper),
      h('div', { class: 'passrow' }, h('div', { class: 'passline' }, ...passrow), h('button', { class: 'btn small', onclick: () => insp.play() }, icon('play', 11), 'Build up'))];
  }

  async _renderPencil() {
    const { A } = this.app, insp = this.insp;
    const my = ++this.token;
    const ctx = this.app.pencilContext();
    const half = A.zone.size / 2;
    const view = { x0: A.zone.cx - half, y0: A.zone.cy - half, x1: A.zone.cx + half, y1: A.zone.cy + half };
    $('#labBusy').hidden = false;
    const gen = pencilJob(A.an, ctx.fields, ctx.plan, view, 900, { ...ctx.opts, upTo: insp.act.length ? insp.upTo : 0 });
    const out = await runAsync(gen, { cancelled: () => my !== this.token });
    if (!out || my !== this.token) return;
    this.pen.getContext('2d').drawImage(out, 0, 0, 900, 900);
    $('#labBusy').hidden = true;
  }
}

/* -------------------------------------------------------------------- help */

export function showHelp() {
  const rows = [
    ['Open', 'Ctrl + O · drop a file · Ctrl + V'], ['Views', '1 – 8'], ['Fit / 100%', 'F / 0'], ['Zoom', 'scroll · + / −'],
    ['Pan', 'drag · hold Space · H'], ['Inspect a zone', 'click · V'], ['Zone size', '[ and ] · Alt + scroll'], ['Nudge the zone', 'arrow keys (Shift = bigger steps)'],
    ['Zone lab', 'Enter · or click the zone previews'], ['Measure', 'M, then drag'], ['Gray card (isolate zone)', 'I'], ['Save pencil study', 'Ctrl + S'],
  ];
  const body = $('#helpBody');
  body.replaceChildren(h('h4', {}, 'Keys'), ...rows.flatMap(([k, v]) => [h('span', { class: 'muted' }, k), h('span', {}, v)]),
    h('h4', {}, 'Habits worth stealing'),
    h('span', { class: 'muted' }, 'Squint'), h('span', {}, 'View 7 does it for you. Fix masses before detail.'),
    h('span', { class: 'muted' }, 'Isolate'), h('span', {}, 'Judge a value through a hole in gray card, or with the Perception check in the Zone tab.'),
    h('span', { class: 'muted' }, 'Measure'), h('span', {}, 'Make one measurement your unit (e.g. head height); read everything else as a ratio.'),
    h('span', { class: 'muted' }, 'Rotate'), h('span', {}, 'Turn a mechanical pencil a quarter-turn every few strokes to keep the line even.'));
  $('#help').hidden = false;
  $('#helpClose').onclick = () => { $('#help').hidden = true; };
}
