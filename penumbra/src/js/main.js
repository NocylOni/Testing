// Penumbra — application shell: state, image loading, views, settings, export.

import { Analysis, MAX_DIM } from './analysis.js';
import { Viewer } from './viewer.js';
import * as Layers from './layers.js';
import { styleById, buildFields } from './styles.js';
import { buildPlan, pencilJob, runAsync, PAPER, DEFAULT_GRADES } from './pencil.js';
import { ROLE_INFO, EDGE_INFO } from './knowledge.js';
import { h, $, $$, slider, seg, download, toast } from './dom.js';
import { Inspector } from './inspector.js';
import { Gallery, Lab, showHelp } from './modals.js';
import { clamp, deg } from './util.js';
import { icon, hydrateIcons } from './icons.js';

const DEFAULTS = { styleId: 'realism', lead: 0.5, grades: [...DEFAULT_GRADES], paper: 'a4', tooth: 'medium', follow: 0.3, exaggeration: 0.5, exposure: 1, seed: 1 };

function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('penumbra.settings') || '{}') }; } catch { return { ...DEFAULTS }; }
}
function saveSettings(s) { try { localStorage.setItem('penumbra.settings', JSON.stringify(s)); } catch { /* storage may be unavailable */ } }

export const A = {
  an: null, name: '', id: 0,
  view: 'reference', tool: 'inspect',
  zone: null, zoneFrac: 0.12, roleOverride: null,
  s: loadSettings(),
  v: { valuesLevels: 0, roleBias: 0, roleFocus: null, edgeSens: 0.9, shapesLevels: 4, shapesBlur: 0.010, flowDensity: 1, squint: 0.012, squintLevels: 0 },
  cache: new Map(), measure: [],
  pencilFull: null, pencilToken: 0, detailToken: 0, detailTimer: 0, progressToken: 0,
};

const VIEWS = [
  { id: 'reference', icon: 'reference', title: 'Reference', desc: 'The photo, untouched.' },
  { id: 'values', icon: 'values', title: 'Values', desc: 'Light to dark only. Colour is a distraction.' },
  { id: 'light', icon: 'light', title: 'Light & shadow', desc: 'Highlight to occlusion: the role of every zone.' },
  { id: 'edges', icon: 'edges', title: 'Edges', desc: 'Hard, soft and lost edges.' },
  { id: 'shapes', icon: 'shapes', title: 'Big shapes', desc: 'Block-in masses and their angles.' },
  { id: 'flow', icon: 'flow', title: 'Form flow', desc: 'Which way strokes should travel.' },
  { id: 'squint', icon: 'squint', title: 'Squint', desc: 'Blur the detail away; judge masses.' },
  { id: 'pencil', icon: 'pencil', title: 'Pencil study', desc: 'The whole page in your chosen style.' },
];

const viewer = new Viewer($('#view'), {
  onHover: (x, y, inside) => hover(x, y, inside),
  onPick: (x, y) => pickZone(x, y),
  onView: () => { $('#zoomLabel').textContent = `${Math.round(viewer.scale * 100)}%`; scheduleDetail(); },
  onLightDrag: (angle, final) => { if (final) { A.an.setLightAngle(angle); refreshLight(); } },
  onMeasure: (m) => { A.measure = m; $('#btnClearMeasure').hidden = !m.length; },
  onZoneWheel: (dir) => setZoneSize(clamp(((A.zone?.size ?? 0) / A.an.max - 0.03) / 0.37 + dir * 0.05, 0, 1), true),
});

const app = {
  A, viewer,
  getLayerCanvas, pencilContext, changeSettings, setZoneSize, popMenu,
  openLab: () => lab.open(), openGallery: () => gallery.open(),
  toggleIsolate: () => { viewer.setIsolate(!viewer.isolate); inspector.update(false); },
  focusRole: (id) => { A.v.roleFocus = new Set([id]); showView('light'); },
};
const inspector = new Inspector(app);
const gallery = new Gallery(app, { onPick: (id) => { changeSettings({ styleId: id }); if (A.view !== 'pencil') showView('pencil'); } });
const lab = new Lab(app, inspector);
app.inspector = inspector;

/* ------------------------------------------------------------------ loading */

const fileInput = $('#fileInput');
$('#btnOpen').addEventListener('click', () => fileInput.click());
$('#dropzone').addEventListener('click', () => fileInput.click());
$('#dropzone').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.click(); });
fileInput.addEventListener('change', () => { if (fileInput.files[0]) loadFile(fileInput.files[0]); fileInput.value = ''; });
$('#btnSample').addEventListener('click', async () => {
  try {
    const blob = await (await fetch('assets/sample-still-life.jpg')).blob();
    await loadFile(new File([blob], 'sample-still-life.jpg', { type: blob.type }));
  } catch (e) { toast('Could not load the sample: ' + e.message); }
});
$('#btnPaste').addEventListener('click', async () => {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) { await loadFile(new File([await item.getType(type)], 'pasted-image.png', { type })); return; }
    }
    toast('No image on the clipboard.');
  } catch { toast('Press Ctrl+V to paste an image.'); }
});
window.addEventListener('paste', (e) => {
  const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
  if (f) { e.preventDefault(); loadFile(f); }
});
for (const t of ['dragenter', 'dragover']) window.addEventListener(t, (e) => { e.preventDefault(); $('#dropzone').classList.add('over'); });
for (const t of ['dragleave', 'drop']) window.addEventListener(t, (e) => { e.preventDefault(); $('#dropzone').classList.remove('over'); });
window.addEventListener('drop', (e) => { const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('image/')); if (f) loadFile(f); else toast('That does not look like an image.'); });
window.penumbra?.onOpenFile?.((name, bytes) => loadFile(new File([bytes], name, { type: guessType(name) })));
window.penumbra?.onMenu?.((cmd) => {
  if (cmd === 'open') fileInput.click();
  else if (cmd === 'export') exportMenu($('#btnExport'));
  else if (cmd === 'help') showHelp();
});
const guessType = (n) => ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' })[n.split('.').pop().toLowerCase()] || 'image/png';

function progress(p, text) {
  const el = $('#progress');
  if (!p) { el.hidden = true; return; }
  el.hidden = false;
  const frac = typeof p === 'object' ? (p.total ? p.done / p.total : 0) : 0;
  $('#progress .bar i').style.width = `${Math.round(frac * 100)}%`;
  $('#progressText').textContent = typeof p === 'object' ? `${p.label || 'Drawing'} (${p.done}/${p.total})` : text || p;
}

async function loadFile(file) {
  try {
    progress(true, 'Opening image…');
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    await loadBitmap(bmp, file.name);
  } catch (e) {
    console.warn('open failed:', e);
    progress(false);
    toast('Could not open that image: ' + (e.message || e));
  }
}

async function loadBitmap(bmp, name) {
  const k = Math.min(1, MAX_DIM / Math.max(bmp.width, bmp.height));
  const w = Math.max(8, Math.round(bmp.width * k)), hh = Math.max(8, Math.round(bmp.height * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = hh;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, hh);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, hh);
  const an = new Analysis(ctx.getImageData(0, 0, w, hh).data, w, hh, name);
  const yieldFn = () => new Promise((r) => setTimeout(r, 0));
  await an.build((t) => progress(true, t), yieldFn);
  A.an = an; an.id = ++A.id; A.name = name;
  A.cache.clear(); A.pencilFull = null; A.measure = []; A.roleOverride = null;
  A.pencilToken++; A.detailToken++;
  A.v.roleFocus = null; A.v.edgeSens = 0.9;
  viewer.setMeasure([]); $('#btnClearMeasure').hidden = true;
  $('#fileName').textContent = name;
  document.title = `${name} — Penumbra`;
  $('#app').classList.remove('empty');
  viewer.setImageSize(w, hh);
  const size = Math.round(an.max * A.zoneFrac);
  A.zone = clampZone({ cx: w / 2, cy: hh / 2, size });
  viewer.setZone(A.zone);
  inspector.showAll = true;
  inspector.showTab('zone');
  showView('reference');
  inspector.update();
  progress(false);
  gallery.open(true);
}

/* ------------------------------------------------------------------- views */

function lightWords(a) {
  const dirs = ['the right', 'lower right', 'below', 'lower left', 'the left', 'upper left', 'above', 'upper right'];
  return dirs[((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8];
}

function memo(key, make) {
  if (A.cache.has(key)) { const v = A.cache.get(key); A.cache.delete(key); A.cache.set(key, v); return v; }
  const v = make();
  A.cache.set(key, v);
  if (A.cache.size > 16) A.cache.delete(A.cache.keys().next().value);
  return v;
}

function getLayerCanvas(name) {
  const an = A.an, v = A.v;
  switch (name) {
    case 'reference': return memo('reference', () => Layers.renderOriginal(an));
    case 'values': return memo(`values:${v.valuesLevels}`, () => Layers.renderValues(an, { levels: v.valuesLevels }));
    case 'light': return memo(`light:${v.roleBias}:${[...(v.roleFocus || [])].join('')}:${Math.round(deg(an.light.angle))}`, () => Layers.renderRoles(an, { focus: v.roleFocus }));
    case 'edges': return memo(`edges:${v.edgeSens}`, () => Layers.renderEdges(an));
    case 'shapes': return memo(`shapes:${v.shapesLevels}:${v.shapesBlur}`, () => Layers.renderShapes(an, { levels: v.shapesLevels, blur: v.shapesBlur }));
    case 'flow': return memo(`flow:${v.flowDensity}`, () => Layers.renderFlow(an, { density: v.flowDensity }));
    case 'squint': return memo(`squint:${v.squint}:${v.squintLevels}`, () => Layers.renderSquint(an, { sigma: v.squint, levels: v.squintLevels }));
    case 'pencil': return A.pencilFull?.canvas || getLayerCanvas('reference');
    default: return getLayerCanvas('reference');
  }
}

function showView(name) {
  if (!A.an) return;
  A.view = name;
  $$('.view-item').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  buildViewControls();
  if (name === 'pencil') ensurePencilFull();
  else { progress(false); A.pencilToken++; }
  viewer.setLayer(getLayerCanvas(name));
  if (name !== 'pencil') viewer.setDetail(null, null);
  refreshLight();
}

function refreshView() { if (A.an) { viewer.setLayer(getLayerCanvas(A.view)); refreshLight(); } }
function refreshLight() {
  viewer.setLight(A.view === 'light' && A.an ? A.an.light : null, A.view === 'light');
  if (A.view === 'light') { buildViewControls(); viewer.setLayer(getLayerCanvas('light')); }
  inspector.update(false);
}

// the rail
const viewList = $('#viewList');
VIEWS.forEach((vw, i) => {
  viewList.append(h('button', { class: 'view-item', 'data-view': vw.id, onclick: () => showView(vw.id) },
    h('span', { class: 'ico' }, icon(vw.icon, 16)), h('span', {}, h('div', { class: 't' }, vw.title), h('div', { class: 'd' }, vw.desc)), h('kbd', {}, String(i + 1))));
});

function buildViewControls() {
  const box = $('#viewControls');
  box.replaceChildren();
  const an = A.an, v = A.v;
  const title = (t) => h('h3', {}, t);
  const add = (...n) => box.append(...n);
  switch (A.view) {
    case 'reference':
      add(title('Reference'), h('p', { class: 'hint muted' }, 'Click anywhere to inspect a zone. Switch views (keys 1–8) to see the same picture the way a draughtsman needs to.'));
      break;
    case 'values': {
      const sg = seg([{ value: 0, label: 'Smooth' }, { value: 3, label: '3' }, { value: 5, label: '5' }, { value: 7, label: '7' }, { value: 9, label: '9' }], v.valuesLevels, (x) => { v.valuesLevels = x; refreshView(); });
      add(title('Values'), h('div', { class: 'ctl' }, h('label', {}, h('span', {}, 'Number of values')), sg.el, h('div', { class: 'hint' }, 'Reduce the picture to a few flat values. Three (light, middle, dark) is the classic first study; nine is the full value scale.')));
      break;
    }
    case 'light': {
      const bias = slider({ label: 'Light ↔ shadow bias', min: -15, max: 15, value: Math.round(v.roleBias * 100), fmt: (x) => (x === 0 ? 'neutral' : x > 0 ? `+${x}` : `${x}`), onChange: (x) => { v.roleBias = x / 100; an.setRoleBias(v.roleBias); refreshView(); inspector.update(false); }, hint: 'Nudges where “lit” ends and “shadow” begins.' });
      const L = an.light;
      const words = L.guessed ? 'Could not tell where the light comes from, so assuming the upper left.' : L.manual ? `Light from ${lightWords(L.angle)} (set by you).` : `Light from ${lightWords(L.angle)} — ${Math.round(L.conf * 100)}% sure.`;
      const legend = h('div', { class: 'chips' }, ...ROLE_INFO.map((r) => h('button', { class: 'chip-btn' + (v.roleFocus && !v.roleFocus.has(r.id) ? ' off' : ''), vars: { '--c': r.color }, title: r.short, onclick: () => {
        const f = new Set(v.roleFocus || []);
        if (f.has(r.id)) f.delete(r.id); else f.add(r.id);
        v.roleFocus = f.size ? f : null; refreshView(); buildViewControls();
      } }, h('span', { class: 'dot' }), r.name)));
      add(title('Light & shadow'), h('div', { class: 'ctl' }, h('label', {}, h('span', {}, 'Roles — click to isolate')), legend,
        v.roleFocus ? h('button', { class: 'btn small', style: { marginTop: '7px' }, onclick: () => { v.roleFocus = null; refreshView(); buildViewControls(); } }, 'Show all') : null),
        h('div', { class: 'ctl' }, h('label', {}, h('span', {}, 'Light direction')), h('div', { class: 'hint', style: { color: 'var(--text)' } }, words), h('div', { class: 'hint' }, 'Drag the sun on the image to correct it — core and reflected light are placed using it.')),
        bias.el);
      break;
    }
    case 'edges': {
      const sens = slider({ label: 'Detail', min: 80, max: 98, value: Math.round(v.edgeSens * 100), fmt: (x) => (x < 88 ? 'lots' : x < 94 ? 'some' : 'only the strong'), onChange: (x) => { v.edgeSens = x / 100; an.computeEdges(v.edgeSens); A.pencilFull = null; refreshView(); inspector.update(); } });
      add(title('Edges'), sens.el, h('div', { class: 'ctl' }, ...Object.values(EDGE_INFO).map((e) => h('div', { style: { display: 'flex', gap: '8px', marginBottom: '5px' } }, h('span', { class: 'chip-btn', vars: { '--c': e.color }, style: { pointerEvents: 'none' } }, h('span', { class: 'dot' }), e.name), h('span', { class: 'hint', style: { marginTop: 0 } }, e.text.split('.')[0] + '.')))),
        h('div', { class: 'hint' }, 'Careful: a photo renders everything in focus equally sharp. Choose your sharpest and softest edges, then place the rest between.'));
      break;
    }
    case 'shapes': {
      const lv = seg([3, 4, 5, 6].map((x) => ({ value: x, label: String(x) })), v.shapesLevels, (x) => { v.shapesLevels = x; refreshView(); });
      const sm = slider({ label: 'Simplify', min: 4, max: 30, value: Math.round(v.shapesBlur * 1000), fmt: (x) => (x < 8 ? 'detailed' : x < 16 ? 'medium' : 'bold'), onChange: (x) => { v.shapesBlur = x / 1000; refreshView(); } });
      add(title('Big shapes'), h('div', { class: 'ctl' }, h('label', {}, h('span', {}, 'Values')), lv.el), sm.el,
        h('div', { class: 'hint' }, 'Block in these first. Solid line = hard edge, orange = soft, dashed blue = lost (the two shapes share a value — let them merge).'));
      break;
    }
    case 'flow': {
      const d = slider({ label: 'Density', min: 5, max: 20, value: Math.round(v.flowDensity * 10), fmt: (x) => `${(x / 10).toFixed(1)}×`, onChange: (x) => { v.flowDensity = x / 10; refreshView(); } });
      add(title('Form flow'), d.el, h('div', { class: 'hint' }, 'Ticks show the direction the shading runs — strokes laid along it describe the form instead of flattening it. Absent ticks = no clear direction.'));
      break;
    }
    case 'squint': {
      const sq = slider({ label: 'Squint', min: 4, max: 60, value: Math.round(v.squint * 1000), fmt: (x) => (x < 10 ? 'slight' : x < 25 ? 'half-closed' : 'nearly shut'), onChange: (x) => { v.squint = x / 1000; refreshView(); } });
      const lv = seg([{ value: 0, label: 'Smooth' }, { value: 3, label: '3' }, { value: 5, label: '5' }], v.squintLevels, (x) => { v.squintLevels = x; refreshView(); });
      add(title('Squint'), sq.el, h('div', { class: 'ctl' }, h('label', {}, h('span', {}, 'Posterise')), lv.el), h('div', { class: 'hint' }, 'If a value looks wrong only up close, it is probably a detail talking. Fix the masses first.'));
      break;
    }
    case 'pencil': {
      const st = styleById(A.s.styleId);
      add(title('Pencil study'), h('div', { class: 'ctl' }, h('div', { style: { fontWeight: 600 } }, st.name), h('div', { class: 'hint' }, `${st.tag} · ${A.s.lead} mm lead · ${PAPER[A.s.paper].name} sheet`)),
        h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } }, h('button', { class: 'btn small', onclick: () => gallery.open() }, 'Change style…'), h('button', { class: 'btn small', onclick: () => changeSettings({ seed: A.s.seed + 1 }) }, '↻ New hand')),
        h('div', { class: 'hint', style: { marginTop: '10px' } }, 'Zoom in: the page re-draws at true scale, so you see the marks a real lead would make. The zone panel shows the build-up pass by pass.'));
      break;
    }
    default: break;
  }
}

/* ----------------------------------------------------------- pencil render */

function pencilContext() {
  const s = A.s, style = styleById(s.styleId);
  const fields = buildFields(A.an, style, { exaggeration: s.exaggeration, exposure: s.exposure });
  const plan = buildPlan(style, { leadMm: s.lead, grades: s.grades, exaggeration: s.exaggeration, followForm: s.follow });
  return { style, fields, plan, opts: { style, paperLongMm: PAPER[s.paper].long, tooth: s.tooth, seed: s.seed } };
}
const pencilKey = () => JSON.stringify([A.an.id, A.s, A.v.edgeSens]);

async function ensurePencilFull() {
  if (!A.an) return;
  const key = pencilKey();
  if (A.pencilFull?.key === key) { viewer.setLayer(A.pencilFull.canvas); scheduleDetail(); return; }
  const my = ++A.pencilToken;
  const { fields, plan, opts } = pencilContext();
  progress(true, 'Drawing the page…');
  const gen = pencilJob(A.an, fields, plan, { x0: 0, y0: 0, x1: A.an.w, y1: A.an.h }, 1500, opts);
  const out = await runAsync(gen, { onProgress: (p) => progress(p), cancelled: () => my !== A.pencilToken });
  if (!out) return;
  progress(false);
  A.pencilFull = { key, canvas: out, outW: 1500 };
  if (A.view === 'pencil') { viewer.setLayer(out); scheduleDetail(); }
}

function scheduleDetail() {
  clearTimeout(A.detailTimer);
  A.detailToken++;
  if (A.view !== 'pencil' || !A.pencilFull) return;
  A.detailTimer = setTimeout(renderDetail, 280);
}

/** Re-draw just the visible part of the page at screen resolution so zooming shows true marks. */
async function renderDetail() {
  const full = A.pencilFull;
  if (!full || full.key !== pencilKey() || A.view !== 'pencil') return;
  const r = viewer.visibleRect(), an = A.an;
  const w = r.x1 - r.x0, hh = r.y1 - r.y0;
  if (w < 8 || hh < 8) return;
  const needed = viewer.scale * viewer.dpr, have = full.outW / an.w;
  if (needed <= have * 1.15) { viewer.setDetail(null, null); return; }
  const my = ++A.detailToken;
  const outW = Math.min(2600, Math.ceil(w * needed));
  const { fields, plan, opts } = pencilContext();
  const gen = pencilJob(an, fields, plan, r, outW, opts);
  const out = await runAsync(gen, { cancelled: () => my !== A.detailToken });
  if (out && my === A.detailToken) viewer.setDetail(out, r);
}

/* ---------------------------------------------------------------- settings */

function changeSettings(patch) {
  Object.assign(A.s, patch);
  saveSettings(A.s);
  $('#styleName').textContent = styleById(A.s.styleId).name;
  inspector.refreshStyleTab();
  if (!A.an) return;
  A.pencilFull = null;
  if (A.view === 'pencil') { buildViewControls(); ensurePencilFull(); }
  inspector.update();
  lab.refresh();
}
$('#styleName').textContent = styleById(A.s.styleId).name;

/* -------------------------------------------------------------------- zone */

function clampZone(z) {
  const an = A.an;
  const size = clamp(Math.round(z.size), 24, Math.min(an.w, an.h));
  const half = size / 2;
  return { cx: clamp(z.cx, half, an.w - half), cy: clamp(z.cy, half, an.h - half), size };
}

function pickZone(x, y) {
  if (A.tool !== 'inspect' || !A.an) return;
  A.zone = clampZone({ cx: x, cy: y, size: A.zone?.size ?? A.an.max * A.zoneFrac });
  A.roleOverride = null; inspector.showAll = true; inspector.stopPlay();
  viewer.setZone(A.zone);
  inspector.update();
  inspector.showTab('zone');
  lab.refresh();
}

function setZoneSize(v01, final) {
  if (!A.an) return;
  const frac = 0.03 + 0.37 * clamp(v01, 0, 1);
  A.zoneFrac = frac;
  const z = A.zone || { cx: A.an.w / 2, cy: A.an.h / 2 };
  A.zone = clampZone({ cx: z.cx, cy: z.cy, size: frac * A.an.max });
  viewer.setZone(A.zone);
  inspector.update();
  lab.refresh();
}

function moveZone(dx, dy) {
  if (!A.an || !A.zone) return;
  A.zone = clampZone({ cx: A.zone.cx + dx, cy: A.zone.cy + dy, size: A.zone.size });
  A.roleOverride = null;
  viewer.setZone(A.zone);
  inspector.update();
  lab.refresh();
}

function hover(x, y, inside) {
  const an = A.an;
  if (!an || !inside) { $('#stPos').textContent = ''; $('#stVal').textContent = ''; $('#stRole').textContent = ''; return; }
  const ix = clamp(Math.floor(x), 0, an.w - 1), iy = clamp(Math.floor(y), 0, an.h - 1), i = iy * an.w + ix;
  const dark = 1 - an.tone[i], role = ROLE_INFO[an.roles[i]];
  $('#stPos').textContent = `x ${ix}  y ${iy}`;
  $('#stVal').textContent = `${Math.round(dark * 100)}% dark · step ${1 + Math.round(an.tone[i] * 8)}/9`;
  $('#stRole').replaceChildren(h('span', { class: 'chip-btn', vars: { '--c': role.color }, style: { pointerEvents: 'none', padding: '0 8px 0 6px' } }, h('span', { class: 'dot' }), role.name));
}

/* ------------------------------------------------------------------- tools */

function setTool(t) {
  A.tool = t; viewer.setTool(t);
  $$('#toolGroup .tool[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  $('#stHint').textContent = t === 'measure' ? 'Drag to measure. The first line is your unit (1.00); the rest are shown as ratios of it, with angles.' : t === 'pan' ? 'Drag to pan. Scroll to zoom.' : 'Scroll to zoom · drag to pan · click to inspect · Alt+scroll resizes the zone';
}
$$('#toolGroup .tool[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
$('#btnClearMeasure').addEventListener('click', () => { A.measure = []; viewer.setMeasure([]); $('#btnClearMeasure').hidden = true; });
$('#zoomIn').addEventListener('click', () => viewer.zoomTo(viewer.scale * 1.3));
$('#zoomOut').addEventListener('click', () => viewer.zoomTo(viewer.scale / 1.3));
$('#zoomFit').addEventListener('click', () => viewer.fit());
$('#zoom100').addEventListener('click', () => viewer.zoomTo(1));

/* ------------------------------------------------------------------- menus */

const menu = $('#menu');
function closeMenu() { menu.hidden = true; }
window.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); }, true);

function popMenu(items, anchor) {
  menu.replaceChildren(...items.map((it) => (it ? h('button', { onclick: () => { closeMenu(); it.onClick(); } }, it.label, it.sub ? h('small', {}, it.sub) : null) : h('hr'))));
  menu.hidden = false;
  const r = anchor.getBoundingClientRect(), mw = menu.offsetWidth, mh = menu.offsetHeight;
  menu.style.left = `${clamp(r.left, 8, window.innerWidth - mw - 8)}px`;
  menu.style.top = `${r.bottom + mh + 12 > window.innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4}px`;
}

const baseName = () => (A.name || 'image').replace(/\.[^.]+$/, '');

function exportMenu(anchor) {
  if (!A.an) { toast('Open an image first.'); return; }
  popMenu([
    { label: 'Pencil study — screen size', sub: 'PNG, about 1500 px wide', onClick: () => savePencil(1500) },
    { label: 'Pencil study — print quality', sub: '300 dpi at the chosen paper size (can take a while)', onClick: () => savePencil(null) },
    null,
    { label: 'Current view', sub: 'whatever is on the canvas, as PNG', onClick: () => download(getLayerCanvas(A.view), `${baseName()}-${A.view}.png`) },
    { label: 'Zone: photo + pencil side by side', sub: 'for pinning next to your drawing', onClick: saveZone },
  ], anchor);
}
$('#btnExport').addEventListener('click', (e) => exportMenu(e.currentTarget));

async function savePencil(outW) {
  const an = A.an, ctx = pencilContext();
  const mmPerImg = PAPER[A.s.paper].long / an.max;
  const w = outW || clamp(Math.round(((an.w * mmPerImg) / 25.4) * 300), 800, 4400);
  progress(true, `Drawing the page at ${w}px…`);
  const my = ++A.pencilToken;
  const gen = pencilJob(an, ctx.fields, ctx.plan, { x0: 0, y0: 0, x1: an.w, y1: an.h }, w, ctx.opts);
  const out = await runAsync(gen, { onProgress: (p) => progress(p), cancelled: () => my !== A.pencilToken });
  progress(false);
  if (out) { download(out, `${baseName()}-${ctx.style.id}.png`); toast('Saved.'); }
}

async function saveZone() {
  if (!A.zone) return;
  const ref = $('#tab-zone canvas'), pen = inspector.z.penCanvas;
  const c = h('canvas', { width: 960, height: 480 });
  const g = c.getContext('2d');
  g.drawImage(inspector.z.refCanvas, 0, 0, 480, 480); g.drawImage(pen, 480, 0, 480, 480);
  download(c, `${baseName()}-zone-${styleById(A.s.styleId).id}.png`);
}

$('#btnStyle').addEventListener('click', () => (A.an ? gallery.open() : toast('Open an image first — the styles are previewed on it.')));
$('#btnHelp').addEventListener('click', showHelp);

/* ---------------------------------------------------------------- keyboard */

window.addEventListener('keydown', (e) => {
  if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
  if (e.ctrlKey || e.metaKey) {
    if (e.key.toLowerCase() === 'o') { e.preventDefault(); fileInput.click(); }
    else if (e.key.toLowerCase() === 's') { e.preventDefault(); if (A.an) savePencil(1500); }
    return;
  }
  if (e.key === 'Escape') { closeMenu(); gallery.close(); lab.close(); $('#help').hidden = true; return; }
  if (!A.an || !$('#lab').hidden || !$('#gallery').hidden || !$('#help').hidden) return;
  const n = Number(e.key);
  if (n >= 1 && n <= 8 && !e.altKey) { showView(VIEWS[n - 1].id); return; }
  const k = e.key.toLowerCase();
  const step = (e.shiftKey ? 0.5 : 0.15) * (A.zone?.size ?? 40);
  if (k === 'f') viewer.fit();
  else if (k === '0') viewer.zoomTo(1);
  else if (k === '+' || k === '=') viewer.zoomTo(viewer.scale * 1.25);
  else if (k === '-') viewer.zoomTo(viewer.scale / 1.25);
  else if (k === 'v') setTool('inspect');
  else if (k === 'm') setTool('measure');
  else if (k === 'h') setTool('pan');
  else if (k === 'i') app.toggleIsolate();
  else if (k === '[') setZoneSize(clamp(((A.zone.size / A.an.max) - 0.03) / 0.37 - 0.06, 0, 1), true);
  else if (k === ']') setZoneSize(clamp(((A.zone.size / A.an.max) - 0.03) / 0.37 + 0.06, 0, 1), true);
  else if (e.key === 'ArrowLeft') { e.preventDefault(); moveZone(-step, 0); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); moveZone(step, 0); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); moveZone(0, -step); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); moveZone(0, step); }
  else if (e.key === 'Enter' && A.zone) lab.open();
});

// test / debugging hook
window.__penumbra = { A, app, viewer, inspector, showView, loadBitmap, pickZone };
hydrateIcons();
buildViewControls();
setTool('inspect');
