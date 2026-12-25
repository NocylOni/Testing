/* DrumLight core: pure logic, no DOM. Loaded by the page as a classic
   script (window.DL) and by Node for tests (module.exports). */
(function (root) {
  "use strict";

  const ROLES = ["kick", "snare", "hihat", "hhpedal", "crash", "crash2", "ride", "tom1", "tom2", "tom3"];
  const DIFFICULTIES = ["easy", "medium", "hard", "expert"];

  // DD-75 as seen by the player. x: 0 left..1 right, y: 0 bottom..1 top,
  // r: radius as a fraction of the body width. Pedals sit below the unit.
  const PADS = {
    p1: { x: 0.15, y: 0.88, r: 0.075, name: "Top left" },
    p2: { x: 0.25, y: 0.68, r: 0.080, name: "Left" },
    p3: { x: 0.43, y: 0.72, r: 0.090, name: "Centre left" },
    p4: { x: 0.62, y: 0.72, r: 0.090, name: "Centre right" },
    p5: { x: 0.79, y: 0.68, r: 0.075, name: "Right" },
    p6: { x: 0.86, y: 0.88, r: 0.068, name: "Top right" },
    p7: { x: 0.24, y: 0.34, r: 0.135, name: "Big left" },
    p8: { x: 0.79, y: 0.38, r: 0.115, name: "Big right" },
    hhpedal: { x: 0.36, y: -0.16, r: 0.06, name: "Hi-hat pedal", pedal: true },
    kick: { x: 0.64, y: -0.16, r: 0.06, name: "Kick pedal", pedal: true },
  };
  const PAD_ORDER = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "hhpedal", "kick"];
  // Highway lanes, left to right as the pads sit on the unit.
  const LANE_ORDER = ["p1", "p7", "p2", "hhpedal", "p3", "p4", "kick", "p5", "p8", "p6"];
  // The falling-notes track: hand pads in the order a drummer reads a kit
  // (cymbal, hi-hat, snare, toms, ride, cymbal). Pedals aren't lanes: the kick
  // is a line across the track, the hi-hat pedal a dash under the hi-hat side.
  const TRACK_LANES = ["p1", "p2", "p7", "p3", "p4", "p5", "p8", "p6"];

  const DEFAULT_ROLE_TO_PAD = {
    crash: "p1", hihat: "p2", tom1: "p3", tom2: "p4", tom3: "p5",
    crash2: "p6", snare: "p7", ride: "p8", hhpedal: "hhpedal", kick: "kick",
  };
  // Calm palette: metals warm (gold/brass), skins cool (pale to deep blue).
  const ROLE_COLORS = {
    kick: "#e08a4f", snare: "#ece7df", hihat: "#e6c35c", hhpedal: "#bfa25a",
    crash: "#f0a860", crash2: "#e9c48f", ride: "#8fcfc0", tom1: "#8fb8e8",
    tom2: "#6f97d6", tom3: "#5a78b8",
  };
  // Note symbols, after drum notation: x for hi-hat, circled x for crashes,
  // diamond for ride, round heads for snare and toms, a bar for pedals.
  const ROLE_SHAPES = {
    kick: "bar", hhpedal: "dash", snare: "snare", tom1: "head", tom2: "head", tom3: "head",
    hihat: "x", crash: "xcircle", crash2: "xcircle", ride: "diamond",
  };
  const ROLE_LABELS = {
    kick: "KICK", snare: "SNARE", hihat: "HI-HAT", hhpedal: "HH PEDAL", crash: "CRASH",
    crash2: "CRASH 2", ride: "RIDE", tom1: "TOM 1", tom2: "TOM 2", tom3: "FLOOR",
  };
  // General MIDI drum notes -> role (what the DD-75 sends with
  // "MIDI Note Number Auto Selection" on).
  const GM = {
    35: "kick", 36: "kick", 37: "snare", 38: "snare", 39: "snare", 40: "snare",
    42: "hihat", 46: "hihat", 22: "hihat", 26: "hihat", 44: "hhpedal",
    49: "crash", 57: "crash2", 52: "crash2", 55: "crash2", 51: "ride", 53: "ride", 59: "ride",
    48: "tom1", 50: "tom1", 45: "tom2", 47: "tom2", 41: "tom3", 43: "tom3",
  };

  // ------------------------------------------------------------ MIDI mapping
  function padForMidi(settings, kind, number) {
    const learned = (settings.midiMap || {})[kind + ":" + number];
    if (learned) return learned;
    if (kind === "note" && GM[number]) return padForRole(settings, GM[number]);
    return null;
  }
  function padForRole(settings, role) {
    return (settings.roleToPad || {})[role] || DEFAULT_ROLE_TO_PAD[role];
  }

  /** Parse raw MIDI bytes -> [{kind, number, value}] (note-ons and CCs). */
  function parseMidi(data) {
    const out = [];
    if (!data || data.length < 2) return out;
    const status = data[0] & 0xf0;
    if (status === 0x90 && data.length >= 3 && data[2] > 0) out.push({ kind: "note", number: data[1], value: data[2] });
    else if (status === 0xb0 && data.length >= 3) out.push({ kind: "cc", number: data[1], value: data[2] });
    return out;
  }

  // ------------------------------------------------------------ judging
  const WINDOWS = {
    normal: { perfect: 0.045, good: 0.090, ok: 0.135 },
    lenient: { perfect: 0.060, good: 0.120, ok: 0.180 },
  };
  const POINTS = { perfect: 100, good: 70, ok: 40, miss: 0 };
  const multiplierFor = (combo) => Math.min(4, 1 + Math.floor(combo / 10));

  function lowerBound(arr, x) {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < x) lo = m + 1; else hi = m; }
    return lo;
  }

  class Judge {
    /** notes: sorted [{t, pad}] */
    constructor(notes, windows = "normal", strict = false) {
      this.notes = notes;
      this.win = WINDOWS[windows] || WINDOWS.normal;
      this.maxWin = this.win.ok;
      this.strict = strict;
      this.result = new Array(notes.length).fill(null);
      this.err = new Array(notes.length).fill(null);
      this.byPad = {};
      notes.forEach((n, i) => {
        (this.byPad[n.pad] = this.byPad[n.pad] || { t: [], i: [] });
        this.byPad[n.pad].t.push(n.t); this.byPad[n.pad].i.push(i);
      });
      this.times = notes.map((n) => n.t);
      this.missCursor = 0;
      this.practice = false;
      this.score = 0; this.combo = 0; this.maxCombo = 0; this.overhits = 0;
      this.counts = { perfect: 0, good: 0, ok: 0, miss: 0 };
    }
    hit(pad, t) {
      const L = this.byPad[pad];
      let best = null;
      if (L) {
        let k = lowerBound(L.t, t - this.maxWin);
        for (; k < L.t.length && L.t[k] <= t + this.maxWin; k++) {
          const i = L.i[k];
          if (this.result[i] !== null) continue;
          const e = t - L.t[k];
          if (!best || Math.abs(e) < Math.abs(best.e)) best = { i, e };
          else if (Math.abs(e) > Math.abs(best.e)) break;
        }
      }
      if (!best) {
        this.overhits++;
        if (this.strict) this.combo = 0;
        return { grade: "overhit", index: -1 };
      }
      const a = Math.abs(best.e);
      const grade = a <= this.win.perfect ? "perfect" : a <= this.win.good ? "good" : "ok";
      this._apply(best.i, grade);
      this.err[best.i] = best.e;
      return { grade, index: best.i };
    }
    update(t) {
      const missed = [];
      while (this.missCursor < this.notes.length && this.notes[this.missCursor].t < t - this.maxWin) {
        const i = this.missCursor++;
        if (this.result[i] === null) { this._apply(i, "miss"); missed.push(i); }
      }
      return missed;
    }
    _apply(i, grade) {
      this.result[i] = grade;
      this.counts[grade]++;
      if (grade === "miss") { this.combo = 0; return; }
      this.combo++;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      this.score += POINTS[grade] * multiplierFor(this.combo);
    }
    seek(t) {
      this.practice = true;
      for (let i = 0; i < this.notes.length; i++) {
        if (this.notes[i].t >= t - this.maxWin) {
          if (this.result[i] !== null) this.counts[this.result[i]]--;
          this.result[i] = null; this.err[i] = null;
        }
      }
      this.missCursor = lowerBound(this.times, t - this.maxWin);
      this.combo = 0;
    }
    get judged() { return Object.values(this.counts).reduce((a, b) => a + b, 0); }
    get accuracy() {
      const j = this.judged;
      if (!j) return 0;
      let s = 0;
      for (const g in this.counts) s += POINTS[g] * this.counts[g];
      return s / (100 * j);
    }
    get multiplier() { return multiplierFor(this.combo); }
    stars() {
      const a = this.accuracy;
      return a >= 0.95 ? 5 : a >= 0.85 ? 4 : a >= 0.7 ? 3 : a >= 0.5 ? 2 : 1;
    }
    meanErrorMs() {
      const e = this.err.filter((x) => x !== null);
      return e.length ? (1000 * e.reduce((a, b) => a + b, 0)) / e.length : 0;
    }
  }

  // ------------------------------------------------------------ song clock
  class SongClock {
    constructor(now) { this.now = now; this.rate = 1; this.running = false; this.base = 0; this.wall = now(); }
    time(at) {
      at = at === undefined ? this.now() : at;
      return this.running ? this.base + ((at - this.wall) / 1000) * this.rate : this.base;
    }
    set(t) { this.base = t; this.wall = this.now(); }
    start() { this.set(this.time()); this.running = true; }
    pause() { this.set(this.time()); this.running = false; }
    setRate(r) { this.set(this.time()); this.rate = r; }
    sync(reported) {
      const err = reported - this.time();
      if (Math.abs(err) > 0.08) this.set(reported); else this.set(this.time() + err * 0.1);
    }
  }

  // ------------------------------------------------------------ audio analysis
  /** Onset envelopes from mono samples: one for low (kick) energy, one for
      everything else. Returns {low, high, fps}. */
  function onsetEnvelopes(samples, sr, hop = 512) {
    const n = Math.floor(samples.length / hop);
    const low = new Float32Array(n), high = new Float32Array(n);
    // two cascaded one-pole low-passes at ~150 Hz for the kick band;
    // a one-pole high-pass at ~2 kHz for cymbals/snare snap.
    const aLow = Math.exp((-2 * Math.PI * 150) / sr);
    const aHigh = Math.exp((-2 * Math.PI * 2000) / sr);
    let l1 = 0, l2 = 0, hp = 0, prevX = 0;
    let eLowPrev = 0, eHighPrev = 0;
    for (let f = 0; f < n; f++) {
      let eL = 0, eH = 0;
      for (let k = f * hop, end = k + hop; k < end; k++) {
        const x = samples[k];
        l1 = (1 - aLow) * x + aLow * l1;
        l2 = (1 - aLow) * l1 + aLow * l2;
        hp = aHigh * (hp + x - prevX);
        prevX = x;
        eL += l2 * l2; eH += hp * hp;
      }
      eL = Math.log1p(1000 * eL / hop); eH = Math.log1p(1000 * eH / hop);
      low[f] = Math.max(0, eL - eLowPrev); high[f] = Math.max(0, eH - eHighPrev);
      eLowPrev = eL; eHighPrev = eH;
    }
    return { low: normalise(low), high: normalise(high), fps: sr / hop };
  }
  function normalise(env) {
    // subtract a local mean so steady loud parts don't dominate, then scale
    const out = new Float32Array(env.length);
    const w = 16;
    let sum = 0;
    for (let i = 0; i < env.length; i++) {
      sum += env[i];
      if (i >= 2 * w) sum -= env[i - 2 * w];
      const mean = sum / Math.min(i + 1, 2 * w);
      out[i] = Math.max(0, env[i] - mean);
    }
    let max = 0;
    for (const v of out) if (v > max) max = v;
    if (max > 0) for (let i = 0; i < out.length; i++) out[i] /= max;
    // widen peaks by one frame so small timing errors still count
    const wide = new Float32Array(out.length);
    for (let i = 0; i < out.length; i++)
      wide[i] = Math.max(out[i], out[i - 1] || 0, out[i + 1] || 0);
    return wide;
  }

  /** Tempo of the audio from the onset envelope's autocorrelation (BPM). */
  function estimateBpm(env, fps, lo = 60, hi = 200) {
    let best = 0, bestLag = 0;
    const minLag = Math.floor((60 * fps) / hi), maxLag = Math.ceil((60 * fps) / lo);
    for (let lag = minLag; lag <= maxLag; lag++) {
      let s = 0;
      for (let i = lag; i < env.length; i++) s += env[i] * env[i - lag];
      // mild preference for 80-160 BPM (where most songs are notated)
      const bpm = (60 * fps) / lag;
      const w = bpm >= 80 && bpm <= 160 ? 1 : 0.85;
      if (s * w > best) { best = s * w; bestLag = lag; }
    }
    return bestLag ? (60 * fps) / bestLag : 0;
  }

  /** Find offset (s) and stretch that line chart notes up with the audio.
      notes: [[t, role, vel]] in sheet seconds. Returns {offset, stretch, score}. */
  function autoSync(notes, env, opts = {}) {
    const fps = env.fps;
    const use = notes.slice(0, opts.maxNotes || 400);
    if (!use.length) return null;
    const isLow = use.map((n) => n[1] === "kick");
    const maxOffset = opts.maxOffset !== undefined ? opts.maxOffset : 60;
    const minOffset = opts.minOffset !== undefined ? opts.minOffset : -5;
    const stretches = opts.stretches || [1];
    const F = env.low.length;
    let best = { score: -1, offset: 0, stretch: 1 };
    for (const s of stretches) {
      const pos = use.map((n) => n[0] * s * fps);
      const span = pos[pos.length - 1];
      const startF = Math.floor(minOffset * fps), endF = Math.ceil(Math.min(maxOffset * fps, F - span));
      for (let off = startF; off <= endF; off++) {
        let sc = 0, cnt = 0;
        for (let k = 0; k < pos.length; k++) {
          const f = Math.round(off + pos[k]);
          if (f < 0 || f >= F) continue;
          sc += isLow[k] ? env.low[f] : env.high[f];
          cnt++;
        }
        if (cnt < use.length * 0.6) continue;
        sc /= cnt;
        if (sc > best.score) best = { score: sc, offset: off / fps, stretch: s };
      }
    }
    return best;
  }

  function range(a, b, step) {
    const out = [];
    for (let x = a; x <= b + 1e-9; x += step) out.push(+x.toFixed(5));
    return out;
  }

  /** Stretch candidates: near 1 if the sheet had a tempo, else derived from
      the audio's tempo (allowing half/double-time readings). */
  function stretchCandidates(sheetBpm, tempoFound, audioBpm) {
    if (tempoFound || !audioBpm) return range(0.97, 1.03, 0.0025);
    const base = sheetBpm / audioBpm;
    const out = [];
    for (const k of [0.5, 1, 2]) {
      const c = base * k;
      if (c >= 0.5 && c <= 2) out.push(...range(c * 0.97, c * 1.03, c * 0.004));
    }
    return out.length ? out : range(0.97, 1.03, 0.0025);
  }

  const api = {
    ROLES, DIFFICULTIES, PADS, PAD_ORDER, LANE_ORDER, TRACK_LANES, DEFAULT_ROLE_TO_PAD, ROLE_COLORS, ROLE_SHAPES, ROLE_LABELS, GM,
    padForMidi, padForRole, parseMidi, Judge, SongClock, WINDOWS, multiplierFor,
    onsetEnvelopes, estimateBpm, autoSync, stretchCandidates,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.DL = api;
})(typeof window !== "undefined" ? window : globalThis);
