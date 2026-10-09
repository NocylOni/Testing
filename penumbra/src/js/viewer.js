// The main canvas: pan / zoom, zone selection, measuring, the light-direction handle.
// Pure presentation — it draws whatever layer canvas it is handed and reports what the user does.

import { clamp, deg } from './util.js';

const ACCENT = '#f0b94f';

export class Viewer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} cb {onHover(x,y)|null, onPick(x,y), onView(), onLightDrag(angle), onMeasure(list)}
   */
  constructor(canvas, cb = {}) {
    this.c = canvas; this.ctx = canvas.getContext('2d'); this.cb = cb;
    this.scale = 1; this.tx = 0; this.ty = 0; this.iw = 0; this.ih = 0;
    this.layer = null; this.detail = null; this.detailRect = null;
    this.zone = null; this.isolate = false; this.tool = 'inspect'; this.measure = []; this.light = null; this.lightInteractive = false;
    this.space = false; this.userMoved = false; this.drag = null; this.pending = null;
    this.dpr = window.devicePixelRatio || 1;
    this._raf = 0;
    this._bind();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.resize();
  }

  /* ------------------------------------------------------------ state */

  setImageSize(w, h) { this.iw = w; this.ih = h; this.userMoved = false; this.fit(); }
  setLayer(canvas) { this.layer = canvas; this.detail = null; this.requestDraw(); }
  setDetail(canvas, rect) { this.detail = canvas; this.detailRect = rect; this.requestDraw(); }
  setZone(z) { this.zone = z; this.requestDraw(); }
  setIsolate(on) { this.isolate = !!on; this.requestDraw(); }
  setTool(t) { this.tool = t; this.c.style.cursor = this._cursor(); }
  setMeasure(m) { this.measure = m; this.requestDraw(); }
  setLight(l, interactive) { this.light = l; this.lightInteractive = !!interactive; this.requestDraw(); }

  resize() {
    const r = this.c.parentElement.getBoundingClientRect();
    this.w = Math.max(10, r.width); this.h = Math.max(10, r.height);
    this.dpr = window.devicePixelRatio || 1;
    this.c.width = Math.round(this.w * this.dpr); this.c.height = Math.round(this.h * this.dpr);
    if (!this.userMoved && this.iw) this.fit(); else this.requestDraw();
  }

  fit() {
    if (!this.iw) return;
    const pad = 36, bottom = 34, top = 56;
    const s = Math.min((this.w - pad * 2) / this.iw, (this.h - top - bottom - pad) / this.ih);
    this.scale = s;
    this.tx = (this.w - this.iw * s) / 2;
    this.ty = top + (this.h - top - bottom - this.ih * s) / 2;
    this.userMoved = false;
    this.cb.onView?.();
    this.requestDraw();
  }

  zoomTo(scale, cx = this.w / 2, cy = this.h / 2) {
    const s = clamp(scale, 0.05, 40);
    const ix = (cx - this.tx) / this.scale, iy = (cy - this.ty) / this.scale;
    this.scale = s; this.tx = cx - ix * s; this.ty = cy - iy * s;
    this.userMoved = true;
    this.cb.onView?.();
    this.requestDraw();
  }

  toImage(sx, sy) { return { x: (sx - this.tx) / this.scale, y: (sy - this.ty) / this.scale }; }
  toScreen(ix, iy) { return { x: ix * this.scale + this.tx, y: iy * this.scale + this.ty }; }

  visibleRect() {
    const a = this.toImage(0, 0), b = this.toImage(this.w, this.h);
    return { x0: clamp(a.x, 0, this.iw), y0: clamp(a.y, 0, this.ih), x1: clamp(b.x, 0, this.iw), y1: clamp(b.y, 0, this.ih) };
  }

  /* ---------------------------------------------------------- drawing */

  requestDraw() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.draw(); });
  }

  draw() {
    const { ctx, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0d0e11';
    ctx.fillRect(0, 0, this.w, this.h);
    if (!this.layer) return;
    ctx.save();
    ctx.translate(this.tx, this.ty);
    ctx.scale(this.scale, this.scale);
    ctx.shadowColor = '#000c'; ctx.shadowBlur = 24 / this.scale; ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, this.iw, this.ih);
    ctx.shadowColor = 'transparent';
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.layer, 0, 0, this.iw, this.ih);
    if (this.detail && this.detailRect) {
      const r = this.detailRect;
      ctx.drawImage(this.detail, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    }
    ctx.restore();
    this._drawZone();
    this._drawMeasure();
    this._drawLight();
  }

  _drawZone() {
    const z = this.zone;
    if (!z) return;
    const ctx = this.ctx, s = this.scale;
    const p = this.toScreen(z.cx - z.size / 2, z.cy - z.size / 2), side = z.size * s;
    ctx.save();
    if (this.isolate) {
      // the classic trick: a neutral gray card with a hole punched in it, so the surroundings cannot fool you
      const ix0 = this.tx, iy0 = this.ty;
      ctx.fillStyle = '#808080';
      ctx.beginPath();
      ctx.rect(ix0, iy0, this.iw * s, this.ih * s);
      ctx.rect(p.x + side, p.y, -side, side);
      ctx.fill('evenodd');
    }
    // outline only: never tint the picture itself — a reference you are judging values from must not lie
    for (const [w, c] of [[3.4, 'rgba(0,0,0,0.75)'], [1.6, ACCENT]]) {
      ctx.lineWidth = w; ctx.strokeStyle = c;
      ctx.strokeRect(p.x, p.y, side, side);
    }
    // corner ticks
    const t = Math.min(14, side / 4);
    ctx.lineWidth = 2.6; ctx.strokeStyle = ACCENT;
    ctx.beginPath();
    for (const [cx, cy, dx, dy] of [[p.x, p.y, 1, 1], [p.x + side, p.y, -1, 1], [p.x, p.y + side, 1, -1], [p.x + side, p.y + side, -1, -1]]) {
      ctx.moveTo(cx, cy + dy * t); ctx.lineTo(cx, cy); ctx.lineTo(cx + dx * t, cy);
    }
    ctx.stroke();
    ctx.restore();
  }

  _drawMeasure() {
    const ctx = this.ctx;
    if (!this.measure.length && !this.drag?.seg) return;
    const list = this.drag?.seg ? [...this.measure, this.drag.seg] : this.measure;
    const unit = list[0] ? Math.hypot(list[0].b.x - list[0].a.x, list[0].b.y - list[0].a.y) : 1;
    ctx.save();
    ctx.font = '600 12px "Segoe UI", system-ui, sans-serif';
    list.forEach((m, i) => {
      const a = this.toScreen(m.a.x, m.a.y), b = this.toScreen(m.b.x, m.b.y);
      for (const [w, c] of [[4, 'rgba(0,0,0,0.7)'], [1.8, i === 0 ? '#4fc1b0' : '#ffffff']]) {
        ctx.lineWidth = w; ctx.strokeStyle = c; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      for (const p of [a, b]) {
        ctx.fillStyle = i === 0 ? '#4fc1b0' : '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      const len = Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y);
      let ang = deg(Math.atan2(-(m.b.y - m.a.y), m.b.x - m.a.x));
      if (ang > 90) ang -= 180; if (ang < -90) ang += 180; // fold to ±90 from horizontal
      const label = i === 0 ? 'unit = 1.00' : `${(len / unit).toFixed(2)} · ${Math.abs(ang).toFixed(0)}° ${Math.abs(ang) < 1 ? '' : ang > 0 ? 'rising' : 'falling'}`;
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const tw = ctx.measureText(label).width + 12;
      ctx.fillStyle = 'rgba(14,15,19,0.92)'; ctx.strokeStyle = i === 0 ? '#4fc1b0' : '#555b6b'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.roundRect(mx - tw / 2, my - 24, tw, 20, 6); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#f2efe8'; ctx.textAlign = 'center'; ctx.fillText(label, mx, my - 10);
    });
    ctx.restore();
  }

  _lightGeom() {
    if (!this.light) return null;
    const cx = this.iw / 2, cy = this.ih / 2, R = Math.min(this.iw, this.ih) * 0.28;
    const a = this.light.angle;
    return { c: this.toScreen(cx, cy), h: this.toScreen(cx + Math.cos(a) * R, cy + Math.sin(a) * R) };
  }

  _drawLight() {
    const g = this._lightGeom();
    if (!g) return;
    const ctx = this.ctx;
    ctx.save();
    const dx = g.h.x - g.c.x, dy = g.h.y - g.c.y, L = Math.hypot(dx, dy) || 1;
    ctx.setLineDash([7, 6]);
    for (const [w, c] of [[4, 'rgba(0,0,0,0.6)'], [1.8, '#ffe08a']]) {
      ctx.lineWidth = w; ctx.strokeStyle = c; ctx.beginPath(); ctx.moveTo(g.c.x, g.c.y); ctx.lineTo(g.h.x, g.h.y); ctx.stroke();
    }
    ctx.setLineDash([]);
    // little sun at the handle, rays pointing back at the scene
    ctx.translate(g.h.x, g.h.y);
    ctx.fillStyle = '#ffd25e'; ctx.strokeStyle = '#1b1405'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(0, 0, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.strokeStyle = '#ffd25e'; ctx.lineWidth = 2;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      ctx.beginPath(); ctx.moveTo(Math.cos(a) * 13, Math.sin(a) * 13); ctx.lineTo(Math.cos(a) * 18, Math.sin(a) * 18); ctx.stroke();
    }
    if (this.lightInteractive) {
      ctx.fillStyle = 'rgba(14,15,19,0.92)'; ctx.font = '600 11.5px "Segoe UI", system-ui, sans-serif'; ctx.textAlign = 'center';
      const t = this.light.manual ? 'light (yours)' : `light · ${Math.round((this.light.conf || 0) * 100)}% sure`;
      const w = ctx.measureText(t).width + 12;
      ctx.beginPath(); ctx.roundRect(-w / 2 - dx / L * 0, 22, w, 18, 6); ctx.fill();
      ctx.fillStyle = '#ffe9b0'; ctx.fillText(t, 0, 35);
    }
    ctx.restore();
  }

  /* ------------------------------------------------------------ input */

  _cursor() {
    if (this.drag?.mode === 'pan') return 'grabbing';
    if (this.tool === 'pan' || this.space) return 'grab';
    if (this.tool === 'measure') return 'crosshair';
    return 'crosshair';
  }

  _hitLight(x, y) {
    const g = this._lightGeom();
    return g && this.lightInteractive && Math.hypot(x - g.h.x, y - g.h.y) < 22;
  }

  _bind() {
    const c = this.c;
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!this.layer) return;
      if (e.altKey) { this.cb.onZoneWheel?.(e.deltaY < 0 ? 1 : -1); return; }
      this.zoomTo(this.scale * Math.exp(-e.deltaY * 0.0016), e.offsetX, e.offsetY);
    }, { passive: false });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      if (!this.layer) return;
      c.setPointerCapture(e.pointerId);
      const d = { x: e.offsetX, y: e.offsetY, tx: this.tx, ty: this.ty, moved: false, mode: 'maybe', button: e.button };
      if (e.button === 1 || e.button === 2 || this.tool === 'pan' || this.space) d.mode = 'pan';
      else if (this._hitLight(e.offsetX, e.offsetY)) d.mode = 'light';
      else if (this.tool === 'measure') { const p = this.toImage(e.offsetX, e.offsetY); d.mode = 'measure'; d.seg = { a: p, b: p }; }
      this.drag = d;
      c.style.cursor = this._cursor();
    });
    c.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d) {
        const p = this.toImage(e.offsetX, e.offsetY);
        this.cb.onHover?.(p.x, p.y, p.x >= 0 && p.y >= 0 && p.x < this.iw && p.y < this.ih);
        if (this._hitLight(e.offsetX, e.offsetY)) c.style.cursor = 'pointer'; else c.style.cursor = this._cursor();
        return;
      }
      const dx = e.offsetX - d.x, dy = e.offsetY - d.y;
      if (!d.moved && Math.hypot(dx, dy) > 4) d.moved = true;
      if (d.mode === 'maybe' && d.moved) { d.mode = 'pan'; c.style.cursor = this._cursor(); }
      if (d.mode === 'pan') {
        this.tx = d.tx + dx; this.ty = d.ty + dy; this.userMoved = true;
        this.cb.onView?.(); this.requestDraw();
      } else if (d.mode === 'light') {
        const ctr = this._lightGeom().c;
        const ang = Math.atan2(e.offsetY - ctr.y, e.offsetX - ctr.x);
        this.light = { ...this.light, angle: ang, manual: true };
        this.cb.onLightDrag?.(ang, false);
        this.requestDraw();
      } else if (d.mode === 'measure') {
        d.seg = { a: d.seg.a, b: this.toImage(e.offsetX, e.offsetY) };
        this.requestDraw();
      }
    });
    const end = (e) => {
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      c.style.cursor = this._cursor();
      if (d.mode === 'maybe' && !d.moved && d.button === 0) {
        const p = this.toImage(e.offsetX, e.offsetY);
        if (p.x >= 0 && p.y >= 0 && p.x < this.iw && p.y < this.ih) this.cb.onPick?.(p.x, p.y);
      } else if (d.mode === 'light') {
        this.cb.onLightDrag?.(this.light.angle, true);
      } else if (d.mode === 'measure') {
        const len = Math.hypot(d.seg.b.x - d.seg.a.x, d.seg.b.y - d.seg.a.y);
        if (len * this.scale > 6) { this.measure = [...this.measure, d.seg]; this.cb.onMeasure?.(this.measure); }
        this.requestDraw();
      }
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(e.target.tagName)) { this.space = true; this.c.style.cursor = this._cursor(); e.preventDefault(); }
    });
    window.addEventListener('keyup', (e) => { if (e.code === 'Space') { this.space = false; this.c.style.cursor = this._cursor(); } });
  }
}
