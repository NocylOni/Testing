/* DrumLight for Windows: browser UI. Talks to server.py (same origin). */
(function () {
  "use strict";
  const DL = window.DL;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (t) => { t = Math.max(0, t); const m = Math.floor(t / 60), s = Math.floor(t % 60); return m + ":" + String(s).padStart(2, "0"); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ================================================================ settings
  const DEFAULTS = {
    roleToPad: {}, midiMap: {}, latencyMs: 0, velMin: 4, lookahead: 1.8,
    windows: "normal", strict: false, speed: 1, guide: false, lastDiff: "medium",
  };
  const settings = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem("dl.settings") || "{}"));
  const saveSettings = () => localStorage.setItem("dl.settings", JSON.stringify(settings));

  // ================================================================ API
  async function api(path, opts = {}) {
    const r = await fetch(path, opts);
    let body = null;
    try { body = await r.json(); } catch (e) { body = null; }
    if (!r.ok) { const err = new Error((body && body.error) || r.statusText); err.status = r.status; throw err; }
    return body;
  }
  const mediaUrl = (name) => "/media/" + encodeURIComponent(name);

  // ================================================================ audio context (clicks)
  let actx = null;
  function audioCtx() {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === "suspended") actx.resume();
    return actx;
  }
  function click(when, low, gain = 0.35) {
    const c = audioCtx();
    const o = c.createOscillator(), g = c.createGain();
    o.frequency.value = low ? 110 : 1700;
    o.type = low ? "sine" : "square";
    g.gain.setValueAtTime(gain, when);
    g.gain.exponentialRampToValueAtTime(0.0001, when + (low ? 0.09 : 0.03));
    o.connect(g).connect(c.destination);
    o.start(when); o.stop(when + 0.1);
  }

  // ================================================================ MIDI input
  const input = { listeners: new Set(), access: null, devices: [], ccState: {}, last: "" };
  function emitPad(pad, perfMs, vel, raw) {
    for (const fn of input.listeners) fn(pad, perfMs, vel, raw);
  }
  function onMidiMessage(ev) {
    const t = ev.timeStamp || performance.now();
    for (const m of DL.parseMidi(ev.data)) {
      const key = m.kind + ":" + m.number;
      if (m.kind === "cc") {
        // treat a CC as a hit when it crosses 64 upwards (pedals on some kits)
        const prev = input.ccState[m.number] || 0;
        input.ccState[m.number] = m.value;
        if (!(prev < 64 && m.value >= 64)) continue;
      } else if (m.value < settings.velMin) continue;
      input.last = key + " vel " + m.value;
      if (learn.active) { learn.got(key); continue; }
      const pad = DL.padForMidi(settings, m.kind, m.number);
      if (pad) emitPad(pad, t, m.value, key);
    }
  }
  function refreshDevices() {
    if (!input.access) return;
    input.devices = [];
    input.access.inputs.forEach((i) => { i.onmidimessage = onMidiMessage; input.devices.push(i.name); });
    const el = $("midiStatus");
    if (input.devices.length) { el.textContent = "Kit: " + input.devices.join(", "); el.classList.add("on"); }
    else { el.textContent = "No MIDI device – keyboard works"; el.classList.remove("on"); }
    renderSettingsMidi();
  }
  async function initMidi() {
    if (!navigator.requestMIDIAccess) {
      $("midiStatus").textContent = "No Web MIDI here – use Chrome or Edge";
      return;
    }
    try {
      input.access = await navigator.requestMIDIAccess();
      input.access.onstatechange = refreshDevices;
      refreshDevices();
    } catch (e) {
      $("midiStatus").textContent = "MIDI not allowed: click the icon left of the address bar and allow MIDI devices, then reload";
    }
  }
  const KEYS = { KeyQ: "p1", KeyW: "p2", KeyE: "p3", KeyR: "p4", KeyT: "p5", KeyY: "p6", KeyF: "p7", KeyJ: "p8", KeyV: "hhpedal", Space: "kick" };
  document.addEventListener("keydown", (e) => {
    if (e.target.matches && e.target.matches("input[type=text], input[type=search], select")) return;
    if (e.repeat) return;
    if (KEYS[e.code] && (view === "play" || learn.active)) {
      e.preventDefault();
      if (learn.active) learn.gotPad(KEYS[e.code]); else emitPad(KEYS[e.code], e.timeStamp, 100, "key");
      return;
    }
    if (view === "play") {
      if (e.code === "KeyP" || e.code === "Escape") { e.preventDefault(); game && game.toggle(); }
      if (e.code === "ArrowLeft") { e.preventDefault(); game && game.seekBy(-5); }
      if (e.code === "ArrowRight") { e.preventDefault(); game && game.seekBy(5); }
    }
  });

  // ================================================================ router
  let view = "library", game = null, sync = null;
  function show(name) {
    for (const v of ["library", "play", "sync", "settings"]) $("view-" + v).classList.toggle("hidden", v !== name);
    view = name;
  }
  function route() {
    const h = decodeURIComponent(location.hash.slice(1) || "library");
    const [name, id] = [h.split("/")[0], h.split("/").slice(1).join("/")];
    if (game && name !== "play") { game.destroy(); game = null; }
    if (sync && name !== "sync") { sync.destroy(); sync = null; }
    if (name === "play" && id) { show("play"); openGame(id); }
    else if (name === "sync" && id) { show("sync"); openSync(id); }
    else if (name === "settings") { show("settings"); renderSettings(); }
    else { show("library"); loadLibrary(); }
  }
  window.addEventListener("hashchange", route);

  // ================================================================ library
  let songs = [], pollTimer = null, status = {};
  async function loadLibrary() {
    try {
      [songs, status] = await Promise.all([api("/api/songs"), api("/api/status")]);
    } catch (e) {
      $("songList").innerHTML = '<p class="note">Can\'t reach DrumLight\'s server. Is DrumLight.exe still running?</p>';
      return;
    }
    renderLibrary();
    clearTimeout(pollTimer);
    if (songs.some((s) => s.status === "converting") && view === "library") pollTimer = setTimeout(loadLibrary, 1500);
  }
  function renderLibrary() {
    const q = $("search").value.trim().toLowerCase();
    const list = songs.filter((s) => !q || (s.title + " " + s.artist).toLowerCase().includes(q));
    $("emptyNote").classList.toggle("hidden", songs.length > 0);
    const needsOmr = songs.some((s) => s.sheet && !s.score);
    const omr = $("omrNote");
    if (needsOmr && !status.audiveris) {
      omr.innerHTML = "PDF sheets need <b>Audiveris</b> (free) to be read. It isn't installed, or I can't find it. " +
        'Get the Windows installer from <a href="https://github.com/Audiveris/audiveris/releases" target="_blank">github.com/Audiveris/audiveris/releases</a>, ' +
        'then press Convert again (or set its path in <a href="#settings">Settings</a>). MusicXML and MIDI sheets work without it.';
      omr.classList.remove("hidden");
    } else omr.classList.add("hidden");
    $("songList").innerHTML = list.map((s) => {
      const id = encodeURIComponent(s.id);
      const files = [s.audio, s.score, s.sheet].filter(Boolean).map(esc).join(" · ");
      const best = bestScore(s.id);
      const acts = [];
      if (s.status === "ready") {
        acts.push(`<a class="button primary" href="#play/${id}">Play</a>`);
        acts.push(`<a class="button" href="#sync/${id}">Sync${s.synced ? " ✓" : ""}</a>`);
      }
      if (["needs-convert", "failed", "ready"].includes(s.status))
        acts.push(`<button data-convert="${esc(s.id)}">${s.status === "ready" ? "Re-convert" : "Convert"}</button>`);
      if (s.status === "ready" && !/\.midi?$/i.test(s.score || "")) acts.push(`<button data-fix="${esc(s.id)}">Fix drums</button>`);
      if (s.sheet) acts.push(`<a class="button" target="_blank" href="${mediaUrl(s.sheet)}">Sheet</a>`);
      if (s.status === "failed" && s.sheet && !s.score) acts.push(`<a class="button" target="_blank" href="/api/song/${id}/log">Log</a>`);
      if (s.status === "no-audio" || s.status === "no-sheet") acts.push(`<button data-addto="${esc(s.id)}">Add file…</button>`);
      return `<div class="song">
        <div class="t">${esc(s.title)}</div>
        ${s.artist ? `<div class="a">${esc(s.artist)}</div>` : ""}
        <div class="st ${esc(s.status)}">${esc(s.message || s.status)}${best ? " · best " + best : ""}</div>
        <div class="files">${files}</div>
        <div class="actions">${acts.join("")}</div>
      </div>`;
    }).join("");
  }
  $("search").addEventListener("input", renderLibrary);
  $("songList").addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.convert) {
      b.disabled = true;
      await api("/api/song/" + encodeURIComponent(b.dataset.convert) + "/convert", { method: "POST" });
      loadLibrary();
    }
    if (b.dataset.addto) openAdd(b.dataset.addto);
    if (b.dataset.fix) openFix(b.dataset.fix);
  });

  // ---------------------------------------------------------------- fix drums
  let fixId = null;
  async function openFix(id) {
    fixId = id;
    const enc = encodeURIComponent(id);
    const [chart, remap] = await Promise.all([api("/api/song/" + enc + "/chart"), api("/api/song/" + enc + "/remap")]);
    const song = songs.find((s) => s.id === id) || { title: id };
    $("fixTitle").textContent = song.title;
    $("fixMsg").textContent = "";
    const src = Object.entries(chart.sources || {}).sort((a, b) => b[1].count - a[1].count);
    if (!src.length) { $("fixList").innerHTML = '<p class="hint">Nothing to fix: this song has no sheet details.</p>'; }
    else {
      const opts = (sel) => ['<option value="">(ignore)</option>'].concat(DL.ROLES.map((r) =>
        `<option value="${r}" ${r === sel ? "selected" : ""}>${DL.ROLE_LABELS[r]}</option>`)).join("");
      $("fixList").innerHTML = '<span class="h">On the sheet</span><span class="h">notes</span><span class="h">plays</span>' +
        src.map(([label, info]) => {
          const cur = label in remap ? remap[label] : info.auto;
          return `<span class="lbl">${esc(label)}</span><span class="cnt">${info.count}</span>
            <select data-label="${esc(label)}" data-auto="${esc(info.auto)}" class="${cur !== info.auto ? "changed" : ""}">${opts(cur)}</select>`;
        }).join("");
    }
    $("fixDialog").classList.remove("hidden");
  }
  $("fixList").addEventListener("change", (e) => {
    const sel = e.target.closest("select"); if (sel) sel.classList.toggle("changed", sel.value !== sel.dataset.auto);
  });
  $("fixCancel").onclick = () => $("fixDialog").classList.add("hidden");
  $("fixReset").onclick = () => document.querySelectorAll("#fixList select").forEach((s) => { s.value = s.dataset.auto; s.classList.remove("changed"); });
  $("fixSave").onclick = async () => {
    const out = {};
    document.querySelectorAll("#fixList select").forEach((s) => { if (s.value !== s.dataset.auto) out[s.dataset.label] = s.value; });
    try {
      await api("/api/song/" + encodeURIComponent(fixId) + "/remap", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(out) });
      $("fixDialog").classList.add("hidden");
      loadLibrary();
    } catch (e) { $("fixMsg").textContent = "Couldn't save: " + e.message; }
  };
  $("btnFolder").addEventListener("click", async () => {
    const r = await api("/api/open-folder", { method: "POST" });
    if (!r.ok) alert("Songs folder: " + r.path);
  });
  function bestScore(id) {
    const all = JSON.parse(localStorage.getItem("dl.best") || "{}");
    const mine = DL.DIFFICULTIES.filter((d) => all[id + "|" + d]).map((d) => d[0].toUpperCase() + " " + all[id + "|" + d].stars + "★");
    return mine.join(" ");
  }

  // ---------------------------------------------------------------- add songs
  function openAdd(stem) {
    $("addDialog").classList.remove("hidden");
    $("addAudio").value = ""; $("addSheet").value = "";
    $("addName").value = stem || "";
    $("addMsg").textContent = "";
    $("addGo").disabled = false;
  }
  $("btnAdd").addEventListener("click", () => openAdd(""));
  $("addCancel").addEventListener("click", () => $("addDialog").classList.add("hidden"));
  const stemOf = (f) => f.name.replace(/\.[^.]+$/, "");
  for (const id of ["addAudio", "addSheet"]) {
    $(id).addEventListener("change", () => {
      const f = $(id).files[0];
      if (f && !$("addName").value.trim()) $("addName").value = stemOf(f);
    });
  }
  $("addGo").addEventListener("click", async () => {
    const files = [$("addAudio").files[0], $("addSheet").files[0]].filter(Boolean);
    const name = $("addName").value.trim().replace(/[<>:"/\\|?*]/g, "_");
    if (!files.length) { $("addMsg").textContent = "Pick at least one file."; return; }
    if (!name) { $("addMsg").textContent = "Give the song a name."; return; }
    $("addGo").disabled = true;
    let stem = null;
    try {
      for (const f of files) {
        const ext = (f.name.match(/\.[^.]+$/) || [""])[0].toLowerCase();
        $("addMsg").textContent = "Uploading " + f.name + "…";
        const r = await api("/api/upload?name=" + encodeURIComponent(name + ext), { method: "PUT", body: f });
        stem = r.saved.replace(/\.[^.]+$/, "");
      }
      $("addMsg").textContent = "Converting…";
      await api("/api/song/" + encodeURIComponent(stem) + "/convert", { method: "POST" });
      $("addDialog").classList.add("hidden");
      loadLibrary();
    } catch (e) {
      $("addMsg").textContent = "Upload failed: " + e.message;
      $("addGo").disabled = false;
    }
  });
  // drag and drop anywhere on the library
  $("view-library").addEventListener("dragover", (e) => e.preventDefault());
  $("view-library").addEventListener("drop", (e) => {
    e.preventDefault();
    const fs = [...e.dataTransfer.files];
    if (!fs.length) return;
    openAdd(stemOf(fs[0]));
    const audio = fs.find((f) => /\.(mp3|ogg|wav|m4a|flac|opus|aac)$/i.test(f.name));
    const sheet = fs.find((f) => /\.(pdf|png|jpe?g|tiff?|musicxml|mxl|xml|midi?)$/i.test(f.name));
    const put = (inputEl, f) => { if (!f) return; const dt = new DataTransfer(); dt.items.add(f); inputEl.files = dt.files; };
    put($("addAudio"), audio); put($("addSheet"), sheet);
  });

  // ================================================================ chart loading
  /** Chart notes moved into audio time: T = offset + t * stretch. */
  async function loadSong(id) {
    const [list, chart, sy] = await Promise.all([
      api("/api/songs"), api("/api/song/" + encodeURIComponent(id) + "/chart"),
      api("/api/song/" + encodeURIComponent(id) + "/sync"),
    ]);
    const song = list.find((s) => s.id === id);
    if (!song) throw new Error("Song not found");
    return { song, chart, sync: sy };
  }
  function notesFor(chart, diff, sy) {
    const raw = (chart.difficulties || {})[diff] || [];
    return raw.map(([t, role, vel]) => ({ t: sy.offset + t * sy.stretch, role, vel, pad: DL.padForRole(settings, role) }))
      .sort((a, b) => a.t - b.t);
  }

  // ================================================================ drawing the DD-75
  function fitCanvas(cv) {
    const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const w = Math.max(10, Math.round(r.width * dpr)), h = Math.max(10, Math.round(r.height * dpr));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    return { w, h, dpr };
  }
  /** Geometry of the kit inside a w×h box; pads at (x, y) in px with radius r. */
  function kitLayout(w, h) {
    const bodyW = Math.min(w * 0.94, h * 1.2);
    const bodyH = bodyW * 0.62;
    const ox = (w - bodyW) / 2, oy = (h - bodyH * 1.32) / 2;
    const pads = {};
    for (const p of DL.PAD_ORDER) {
      const d = DL.PADS[p];
      pads[p] = { x: ox + d.x * bodyW, y: oy + (1 - d.y) * bodyH, r: d.r * bodyW * 0.86 };
    }
    return { ox, oy, bodyW, bodyH, pads };
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  const roleOfPad = (pad) => {
    for (const r of DL.ROLES) if (DL.padForRole(settings, r) === pad) return r;
    return null;
  };
  /** state[pad] = {glow 0..1, color, approach 0..1 (1 = far), flash 0..1, label} */
  function drawKit(cv, state) {
    const { w, h, dpr } = fitCanvas(cv);
    const g = cv.getContext("2d");
    g.clearRect(0, 0, w, h);
    const L = kitLayout(w, h);
    roundRect(g, L.ox, L.oy, L.bodyW, L.bodyH, L.bodyW * 0.06);
    g.fillStyle = "#1b1b20"; g.fill(); g.strokeStyle = "#33333d"; g.lineWidth = 2 * dpr; g.stroke();
    g.fillStyle = "#555"; g.font = `${11 * dpr}px Segoe UI, sans-serif`; g.textAlign = "center";
    g.fillText("DD-75", L.ox + L.bodyW / 2, L.oy + L.bodyH * 0.1);
    for (const p of DL.PAD_ORDER) {
      const P = L.pads[p], s = state[p] || {}, role = roleOfPad(p);
      const col = (role && DL.ROLE_COLORS[role]) || "#888";
      g.save();
      if (DL.PADS[p].pedal) { roundRect(g, P.x - P.r * 1.1, P.y - P.r * 1.9, P.r * 2.2, P.r * 3.8, P.r * 0.4); }
      else { g.beginPath(); g.arc(P.x, P.y, P.r, 0, Math.PI * 2); }
      g.fillStyle = "#2a2a31"; g.fill();
      if (s.glow) {
        g.globalAlpha = Math.min(1, s.glow); g.fillStyle = s.color || col;
        g.shadowColor = s.color || col; g.shadowBlur = 25 * dpr; g.fill();
      }
      g.globalAlpha = 1; g.shadowBlur = 0;
      g.lineWidth = 3 * dpr; g.strokeStyle = col; g.stroke();
      if (s.flash) { g.globalAlpha = s.flash; g.fillStyle = "#fff"; g.fill(); g.globalAlpha = 1; }
      g.restore();
      if (s.approach !== undefined && s.approach >= 0 && !DL.PADS[p].pedal) {
        g.beginPath(); g.arc(P.x, P.y, P.r + s.approach * P.r * 0.6 + 2 * dpr, 0, Math.PI * 2);
        g.strokeStyle = s.color || col; g.globalAlpha = 1 - s.approach * 0.7; g.lineWidth = 3 * dpr; g.stroke(); g.globalAlpha = 1;
      }
      g.fillStyle = s.glow > 0.5 ? "#000" : "#ccc";
      g.font = `600 ${Math.max(9, P.r * 0.28) * 1}px Segoe UI, sans-serif`;
      const label = s.label !== undefined ? s.label : role ? DL.ROLE_LABELS[role] : DL.PADS[p].name;
      g.fillText(label, P.x, P.y + P.r * 0.1);
    }
    return L;
  }
  function padAt(cv, ev) {
    const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const x = (ev.clientX - r.left) * dpr, y = (ev.clientY - r.top) * dpr;
    const L = kitLayout(cv.width, cv.height);
    let best = null, bd = 1e9;
    for (const p of DL.PAD_ORDER) {
      const P = L.pads[p], d = Math.hypot(x - P.x, y - P.y);
      if (d < P.r * 1.6 && d < bd) { bd = d; best = p; }
    }
    return best;
  }

  // ================================================================ game
  async function openGame(id) {
    $("diffPick").classList.remove("hidden");
    $("results").classList.add("hidden");
    $("pickTitle").textContent = "Loading…"; $("diffButtons").innerHTML = ""; $("pickInfo").textContent = "";
    let data;
    try { data = await loadSong(id); }
    catch (e) { $("pickTitle").textContent = "Can't open this song"; $("pickInfo").textContent = e.message; return; }
    if (view !== "play") return;
    const { song, chart, sync: sy } = data;
    $("pickTitle").textContent = (song.artist ? song.artist + " – " : "") + song.title;
    const warn = (chart.warnings || []).slice(0, 3).join(" ");
    $("pickInfo").textContent = (song.synced ? "" : "Not synced yet: if notes and music drift apart, use Sync first. ") + warn;
    let diff = (chart.difficulties[settings.lastDiff] || []).length ? settings.lastDiff : "medium";
    const DESC = { easy: "kick, snare, cymbals on the beat", medium: "the groove, simplified", hard: "nearly everything", expert: "every note on the sheet" };
    const draw = () => {
      $("diffButtons").innerHTML = DL.DIFFICULTIES.map((d) => {
        const n = (chart.difficulties[d] || []).length;
        return `<button data-d="${d}" class="${d === diff ? "sel" : ""}" ${n ? "" : "disabled"}>${d[0].toUpperCase() + d.slice(1)} · ${n} notes<small>${DESC[d]}</small></button>`;
      }).join("");
    };
    draw();
    $("diffButtons").onclick = (e) => { const b = e.target.closest("button"); if (b) { diff = b.dataset.d; draw(); } };
    $("pickSpeed").value = String(settings.speed);
    $("pickMetronome").checked = settings.guide;
    $("pickGo").onclick = () => {
      settings.lastDiff = diff; settings.speed = +$("pickSpeed").value; settings.guide = $("pickMetronome").checked; saveSettings();
      $("diffPick").classList.add("hidden");
      if (game) game.destroy();
      game = new Game(song, chart, sy, diff);
    };
  }

  class Game {
    constructor(song, chart, sy, diff) {
      this.song = song; this.chart = chart; this.syncInfo = sy; this.diff = diff;
      this.notes = notesFor(chart, diff, sy);
      this.judge = new DL.Judge(this.notes, settings.windows, settings.strict);
      this.audio = new Audio(mediaUrl(song.audio));
      this.audio.preservesPitch = true;
      this.audio.preload = "auto";
      this.clock = new DL.SongClock(() => performance.now());
      this.rate = settings.speed;
      this.clock.setRate(this.rate);
      this.lead = 2.0;                              // count-in seconds before t = 0
      const first = this.notes.length ? this.notes[0].t : 0;
      this.clock.set(Math.min(0, first - this.lead) - 0.001);
      this.playing = false; this.ended = false;
      this.flash = {}; this.hitFx = []; this.lastJudge = { text: "", color: "", at: 0 };
      this.guideCursor = 0;
      this.duration = Math.max(1, this.notes.length ? this.notes[this.notes.length - 1].t + 2 : 10);
      this.audio.addEventListener("loadedmetadata", () => { this.duration = Math.max(this.duration, this.audio.duration || 0); });
      this.audio.addEventListener("ended", () => this.finish());
      $("hudTitle").textContent = (song.artist ? song.artist + " – " : "") + song.title + " · " + diff;
      $("cSpeed").value = String(this.rate);
      this.onPad = (pad, perfMs) => this.hit(pad, perfMs);
      input.listeners.add(this.onPad);
      this.bind();
      this.loop = this.loop.bind(this);
      this.raf = requestAnimationFrame(this.loop);
      this.play();
    }
    bind() {
      $("cPlay").onclick = () => this.toggle();
      $("cBack").onclick = () => this.seekBy(-5);
      $("cFwd").onclick = () => this.seekBy(5);
      $("cRestart").onclick = () => this.restart();
      $("cQuit").onclick = () => { location.hash = "#library"; };
      $("cSpeed").onchange = () => { this.setRate(+$("cSpeed").value); };
      $("cSeek").oninput = () => this.seek((+$("cSeek").value / 100) * this.duration);
      $("resRetry").onclick = () => this.restart();
      $("kit").onpointerdown = (e) => { const p = padAt($("kit"), e); if (p) emitPad(p, e.timeStamp, 100, "mouse"); };
    }
    now() { return this.clock.time(); }
    play() {
      audioCtx();
      this.playing = true; this.clock.start();
      this.guideCursor = DL_lower(this.notes, this.now());
      this.syncAudio(true);
      $("cPlay").textContent = "Pause";
    }
    pause() {
      this.playing = false; this.clock.pause(); this.audio.pause();
      $("cPlay").textContent = "Play";
    }
    toggle() { if (this.ended) return; this.playing ? this.pause() : this.play(); }
    setRate(r) { this.rate = r; this.clock.setRate(r); this.audio.playbackRate = r; settings.speed = r; saveSettings(); }
    seek(t) {
      t = Math.max(Math.min(0, this.notes.length ? this.notes[0].t - this.lead : 0), Math.min(t, this.duration));
      this.clock.set(t);
      this.judge.seek(t - settings.latencyMs / 1000);
      this.guideCursor = DL_lower(this.notes, t);
      this.syncAudio(true);
    }
    seekBy(d) { this.seek(this.now() + d); }
    restart() {
      $("results").classList.add("hidden");
      this.ended = false;
      this.judge = new DL.Judge(this.notes, settings.windows, settings.strict);
      this.clock.set(Math.min(0, (this.notes[0] ? this.notes[0].t : 0) - this.lead));
      this.guideCursor = 0;
      this.audio.pause();
      if (!this.playing) this.play(); else this.syncAudio(true);
    }
    /** Keep the <audio> element where the clock says. Before 0 it waits. */
    syncAudio(force) {
      const t = this.now();
      if (!this.playing || t < 0) {
        if (!this.audio.paused) this.audio.pause();
        if (force && t < 0) this.audio.currentTime = 0;
        return;
      }
      this.audio.playbackRate = this.rate;
      if (force || Math.abs(this.audio.currentTime - t) > 0.25) this.audio.currentTime = t;
      if (this.audio.paused && t < (this.audio.duration || 1e9)) {
        this.audio.play().catch(() => {});
      }
    }
    hit(pad, perfMs) {
      this.flash[pad] = 1;
      if (!this.playing) return;
      const t = this.clock.time(perfMs) - settings.latencyMs / 1000;
      const r = this.judge.hit(pad, t);
      const C = { perfect: ["PERFECT", "#40d966"], good: ["GOOD", "#ffd933"], ok: ["OK", "#ff8c1a"], overhit: ["", ""] }[r.grade];
      if (r.grade !== "overhit") {
        this.lastJudge = { text: C[0], color: C[1], at: performance.now() };
        this.hitFx.push({ i: r.index, at: performance.now() });
      }
    }
    loop() {
      this.raf = requestAnimationFrame(this.loop);
      if (this.playing) {
        const t = this.now();
        if (t >= 0) {
          if (this.audio.paused) this.syncAudio(false);
          else if (!this.audio.seeking && this.audio.readyState >= 2) this.clock.sync(this.audio.currentTime);
        }
        for (const i of this.judge.update(t - settings.latencyMs / 1000)) {
          this.lastJudge = { text: "MISS", color: "#f2333f", at: performance.now() };
        }
        if (settings.guide) this.scheduleGuide(t);
        if (t > this.duration + 0.5 && !this.ended) this.finish();
      }
      this.draw();
    }
    scheduleGuide(t) {
      const c = audioCtx();
      while (this.guideCursor < this.notes.length && this.notes[this.guideCursor].t < t + 0.15) {
        const n = this.notes[this.guideCursor++];
        if (n.t < t - 0.02) continue;
        click(c.currentTime + (n.t - t) / this.rate, n.role === "kick", 0.25);
      }
    }
    draw() {
      const t = this.now(), look = settings.lookahead;
      // ---- highway
      const cv = $("highway"), { w, h, dpr } = fitCanvas(cv), g = cv.getContext("2d");
      g.clearRect(0, 0, w, h);
      const lanes = DL.LANE_ORDER, lw = w / lanes.length, hitY = h * 0.86;
      for (let i = 0; i < lanes.length; i++) {
        const role = roleOfPad(lanes[i]);
        g.fillStyle = i % 2 ? "#0f0f13" : "#121217"; g.fillRect(i * lw, 0, lw, h);
        g.fillStyle = (role && DL.ROLE_COLORS[role]) || "#666";
        g.globalAlpha = 0.25 + 0.75 * (this.flash[lanes[i]] || 0);
        g.fillRect(i * lw + 3, hitY - 4 * dpr, lw - 6, 8 * dpr);
        g.globalAlpha = 1;
        g.fillStyle = "#888"; g.font = `${10 * dpr}px Segoe UI, sans-serif`; g.textAlign = "center";
        g.fillText(role ? DL.ROLE_LABELS[role] : "", (i + 0.5) * lw, h - 8 * dpr);
      }
      g.fillStyle = "rgba(255,255,255,.55)"; g.fillRect(0, hitY - 1 * dpr, w, 2 * dpr);
      // bar lines
      if (this.chart.measures) {
        g.strokeStyle = "#2a2a33"; g.lineWidth = 1 * dpr;
        for (const m of this.chart.measures) {
          const T = this.syncInfo.offset + m * this.syncInfo.stretch, y = hitY - ((T - t) / look) * hitY;
          if (y < 0 || y > h) continue;
          g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
        }
      }
      const laneIx = {}; lanes.forEach((p, i) => (laneIx[p] = i));
      const lo = DL_lower(this.notes, t - 0.3), hiT = t + look;
      const glow = {};
      for (let i = lo; i < this.notes.length && this.notes[i].t <= hiT; i++) {
        const n = this.notes[i], res = this.judge.result[i];
        if (res && res !== "miss") continue;
        const li = laneIx[n.pad]; if (li === undefined) continue;
        const y = hitY - ((n.t - t) / look) * hitY;
        const col = DL.ROLE_COLORS[n.role];
        g.globalAlpha = res === "miss" ? 0.25 : 1;
        g.fillStyle = col;
        const nh = (DL.PADS[n.pad].pedal ? 7 : 12) * dpr;
        roundRect(g, li * lw + 4, y - nh / 2, lw - 8, nh, 4 * dpr); g.fill();
        if (n.vel >= 110) { g.strokeStyle = "#fff"; g.lineWidth = 2 * dpr; g.stroke(); }
        g.globalAlpha = 1;
        // kit glow: the next note on each pad within the lookahead
        if (!res && !glow[n.pad]) {
          const a = Math.max(0, (n.t - t) / Math.min(look, 1.2));
          if (a <= 1) glow[n.pad] = { glow: 0.25 + 0.75 * (1 - a), color: col, approach: a };
        }
      }
      // hit sparks
      const nowMs = performance.now();
      this.hitFx = this.hitFx.filter((f) => nowMs - f.at < 250);
      for (const f of this.hitFx) {
        const n = this.notes[f.i], li = laneIx[n.pad]; if (li === undefined) continue;
        const k = (nowMs - f.at) / 250;
        g.globalAlpha = 1 - k; g.fillStyle = "#fff";
        g.fillRect(li * lw + 4 - k * 10, hitY - 8 * dpr - k * 10, lw - 8 + k * 20, 16 * dpr + k * 20);
        g.globalAlpha = 1;
      }
      if (t < 0) {
        g.fillStyle = "#fff"; g.font = `700 ${60 * dpr}px Segoe UI, sans-serif`; g.textAlign = "center";
        g.fillText(String(Math.ceil(-t)), w / 2, h / 2);
      }
      if (!this.playing && !this.ended) {
        g.fillStyle = "rgba(0,0,0,.5)"; g.fillRect(0, 0, w, h);
        g.fillStyle = "#fff"; g.font = `700 ${34 * dpr}px Segoe UI, sans-serif`; g.textAlign = "center";
        g.fillText("PAUSED", w / 2, h / 2);
      }
      // ---- kit
      const st = {};
      for (const p of DL.PAD_ORDER) {
        const f = this.flash[p] || 0;
        st[p] = Object.assign({ flash: f * 0.6 }, glow[p] || {});
        this.flash[p] = Math.max(0, f - 0.08);
      }
      drawKit($("kit"), st);
      // ---- HUD
      const J = this.judge, age = nowMs - this.lastJudge.at;
      $("hudJudge").textContent = age < 450 ? this.lastJudge.text : "";
      $("hudJudge").style.color = this.lastJudge.color;
      $("hudScore").textContent = `${J.score.toLocaleString()}  ·  combo ${J.combo}  ·  x${J.multiplier}  ·  ${(J.accuracy * 100).toFixed(0)}%`;
      $("cTime").textContent = fmt(t) + " / " + fmt(this.duration);
      if (document.activeElement !== $("cSeek")) $("cSeek").value = String(Math.max(0, (t / this.duration) * 100));
    }
    finish() {
      if (this.ended) return;
      this.judge.update(1e9);
      this.ended = true; this.pause();
      const J = this.judge, stars = J.stars();
      $("resTitle").textContent = J.practice ? "Practice run" : "Song complete";
      $("resStars").innerHTML = "★".repeat(stars) + "<span>" + "★".repeat(5 - stars) + "</span>";
      $("resBody").innerHTML = `<p class="big">${J.score.toLocaleString()} points · ${(J.accuracy * 100).toFixed(1)}%</p>
        <p class="hint">Perfect ${J.counts.perfect} · Good ${J.counts.good} · OK ${J.counts.ok} · Miss ${J.counts.miss} ·
        Extra hits ${J.overhits} · Best combo ${J.maxCombo}</p>
        ${J.practice ? '<p class="hint">You skipped around, so this score isn\'t saved.</p>' : ""}`;
      const err = J.meanErrorMs(), hits = J.counts.perfect + J.counts.good + J.counts.ok;
      const lb = $("resLatency");
      if (hits >= 20 && Math.abs(err) >= 15) {
        lb.classList.remove("hidden");
        lb.textContent = `You hit ${Math.abs(err).toFixed(0)} ms ${err > 0 ? "late" : "early"} on average. Adjust latency to ${Math.round(settings.latencyMs + err)} ms`;
        lb.onclick = () => { settings.latencyMs = Math.round(settings.latencyMs + err); saveSettings(); lb.classList.add("hidden"); };
      } else lb.classList.add("hidden");
      if (!J.practice && this.rate === 1) {
        const all = JSON.parse(localStorage.getItem("dl.best") || "{}"), key = this.song.id + "|" + this.diff;
        if (!all[key] || all[key].score < J.score) { all[key] = { score: J.score, stars }; localStorage.setItem("dl.best", JSON.stringify(all)); }
      }
      $("results").classList.remove("hidden");
    }
    destroy() {
      cancelAnimationFrame(this.raf);
      input.listeners.delete(this.onPad);
      this.audio.pause(); this.audio.removeAttribute("src"); this.audio.load();
    }
  }
  function DL_lower(notes, t) {
    let lo = 0, hi = notes.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (notes[m].t < t) lo = m + 1; else hi = m; }
    return lo;
  }

  // ================================================================ sync
  async function openSync(id) {
    $("syncTitle").textContent = "loading…";
    $("sAutoMsg").textContent = "";
    let data;
    try { data = await loadSong(id); }
    catch (e) { $("syncTitle").textContent = e.message; return; }
    if (view !== "sync") return;
    sync = new Sync(data);
  }
  class Sync {
    constructor({ song, chart, sync: sy }) {
      this.song = song; this.chart = chart;
      this.offset = sy.offset || 0; this.stretch = sy.stretch || 1;
      this.raw = chart.difficulties.expert || [];
      this.buffer = null; this.env = null; this.src = null; this.playing = false; this.viewT = 0;
      $("syncTitle").textContent = (song.artist ? song.artist + " – " : "") + song.title;
      this.bind(); this.update();
      this.loop = this.loop.bind(this);
      this.raf = requestAnimationFrame(this.loop);
      this.decoding = this.decode();
    }
    async decode() {
      $("sAutoMsg").textContent = "Loading audio…";
      try {
        const buf = await (await fetch(mediaUrl(this.song.audio))).arrayBuffer();
        this.buffer = await audioCtx().decodeAudioData(buf);
        const ch = this.buffer.getChannelData(0);
        let mono = ch;
        if (this.buffer.numberOfChannels > 1) {
          const c2 = this.buffer.getChannelData(1); mono = new Float32Array(ch.length);
          for (let i = 0; i < ch.length; i++) mono[i] = 0.5 * (ch[i] + c2[i]);
        }
        this.env = DL.onsetEnvelopes(mono, this.buffer.sampleRate, 512);
        $("sAutoMsg").textContent = "";
      } catch (e) {
        $("sAutoMsg").textContent = "Couldn't decode the audio: " + e.message;
      }
    }
    bind() {
      $("sAuto").onclick = () => this.auto();
      $("sPlay").onclick = () => this.play(this.viewT);
      $("sStop").onclick = () => this.stop();
      $("sSave").onclick = () => this.save();
      $("sTap").onclick = () => {
        if (!this.playing || !this.raw.length) return;
        this.offset = this.now() - this.raw[0][0] * this.stretch; this.update();
      };
      $("sMute").onchange = () => { if (this.gain) this.gain.gain.value = $("sMute").checked ? 0 : 1; };
      document.querySelectorAll("#view-sync [data-off]").forEach((b) => (b.onclick = () => { this.offset += +b.dataset.off; this.update(); }));
      document.querySelectorAll("#view-sync [data-st]").forEach((b) => (b.onclick = () => {
        // keep the note under the playhead where it is while stretching
        const anchorT = this.playing ? this.now() : this.viewT;
        const sheetT = (anchorT - this.offset) / this.stretch;
        this.stretch = Math.min(2, Math.max(0.5, this.stretch * +b.dataset.st));
        this.offset = anchorT - sheetT * this.stretch; this.update();
      }));
      $("syncCanvas").onclick = (e) => {
        const r = $("syncCanvas").getBoundingClientRect();
        const t = this.viewT - 2 + ((e.clientX - r.left) / r.width) * 10;
        if (this.playing) this.play(Math.max(0, t)); else this.viewT = Math.max(0, t);
      };
    }
    update() {
      $("sOffset").textContent = (this.offset >= 0 ? "+" : "") + this.offset.toFixed(3) + " s";
      const bpm = (this.chart.bpm || 120) / this.stretch;
      $("sBpm").textContent = bpm.toFixed(1) + " BPM (×" + this.stretch.toFixed(4) + ")";
      if (this.playing) this.cursor = DL_lower(this.notesAudio(), this.now());
    }
    notesAudio() { return this.raw.map(([t, role]) => ({ t: this.offset + t * this.stretch, role })); }
    now() { return this.playing ? this.startPos + (audioCtx().currentTime - this.startCtx) : this.viewT; }
    play(from) {
      if (!this.buffer) return;
      this.stop();
      const c = audioCtx();
      this.src = c.createBufferSource(); this.src.buffer = this.buffer;
      this.gain = c.createGain(); this.gain.gain.value = $("sMute").checked ? 0 : 1;
      this.src.connect(this.gain).connect(c.destination);
      this.startCtx = c.currentTime + 0.05; this.startPos = from;
      this.src.start(this.startCtx, from);
      this.playing = true;
      this.cursor = DL_lower(this.notesAudio(), from);
    }
    stop() {
      if (this.src) { try { this.src.stop(); } catch (e) { /* already stopped */ } this.src = null; }
      if (this.playing) this.viewT = this.now();
      this.playing = false;
    }
    async auto() {
      if (!this.raw.length) return;
      await this.decoding;
      if (!this.env) return;
      const btn = $("sAuto"); btn.disabled = true;
      const audioBpm = DL.estimateBpm(this.env.low.map((v, i) => v + this.env.high[i]), this.env.fps);
      const cands = DL.stretchCandidates(this.chart.bpm || 120, this.chart.tempo_found, audioBpm);
      let best = null;
      for (let i = 0; i < cands.length; i++) {
        $("sAutoMsg").textContent = `Listening… ${Math.round((100 * i) / cands.length)}%`;
        await sleep(0);
        const r = DL.autoSync(this.raw, this.env, { stretches: [cands[i]], maxNotes: 250, maxOffset: 45 });
        if (r && (!best || r.score > best.score)) best = r;
      }
      btn.disabled = false;
      if (!best) { $("sAutoMsg").textContent = "Couldn't find a match. Use Tap or the buttons."; return; }
      this.offset = best.offset; this.stretch = best.stretch; this.update();
      $("sAutoMsg").textContent = `Best match: starts at ${best.offset.toFixed(2)} s, confidence ${(best.score * 100).toFixed(0)}%. ` +
        (best.score < 0.25 ? "Low confidence: check by listening." : "Press Play and listen to the clicks.");
      this.viewT = Math.max(0, best.offset - 1);
    }
    async save() {
      await api("/api/song/" + encodeURIComponent(this.song.id) + "/sync", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ offset: this.offset, stretch: this.stretch }),
      });
      $("sAutoMsg").textContent = "Saved.";
    }
    loop() {
      this.raf = requestAnimationFrame(this.loop);
      const t = this.now();
      const notes = this.notesAudio();
      if (this.playing) {
        if (this.buffer && t > this.buffer.duration) this.stop();
        // schedule clicks slightly ahead
        if ($("sClick").checked) {
          const c = audioCtx();
          while (this.cursor < notes.length && notes[this.cursor].t < t + 0.15) {
            const n = notes[this.cursor++];
            if (n.t >= t - 0.02) click(this.startCtx + (n.t - this.startPos), n.role === "kick");
          }
          void c;
        }
        if (t > this.viewT + 7) this.viewT = t - 1;
        if (t < this.viewT - 2) this.viewT = t - 1;
      }
      $("sTime").textContent = fmt(t);
      // draw: a 10 s window starting 2 s before viewT
      const cv = $("syncCanvas"), { w, h, dpr } = fitCanvas(cv), g = cv.getContext("2d");
      g.clearRect(0, 0, w, h);
      const t0 = this.viewT - 2, span = 10, X = (tt) => ((tt - t0) / span) * w;
      if (this.env) {
        const f0 = Math.max(0, Math.floor(t0 * this.env.fps)), f1 = Math.min(this.env.low.length, Math.ceil((t0 + span) * this.env.fps));
        for (let f = f0; f < f1; f++) {
          const x = X(f / this.env.fps);
          g.fillStyle = "#ff8c1a"; g.fillRect(x, h * 0.5, Math.max(1, w / (span * this.env.fps)), -this.env.low[f] * h * 0.45);
          g.fillStyle = "#4099ff"; g.fillRect(x, h * 0.5, Math.max(1, w / (span * this.env.fps)), this.env.high[f] * h * 0.45);
        }
      } else {
        g.fillStyle = "#666"; g.font = `${13 * dpr}px Segoe UI`; g.fillText("Decoding audio…", 10 * dpr, 20 * dpr);
      }
      for (const n of notes) {
        if (n.t < t0 || n.t > t0 + span) continue;
        g.fillStyle = DL.ROLE_COLORS[n.role]; g.globalAlpha = 0.9;
        const x = X(n.t);
        g.fillRect(x - 1 * dpr, n.role === "kick" ? h * 0.05 : h * 0.55, 2 * dpr, h * 0.4);
        g.globalAlpha = 1;
      }
      g.fillStyle = "#fff"; g.fillRect(X(t) - 1, 0, 2 * dpr, h);
      g.fillStyle = "#777"; g.font = `${11 * dpr}px Segoe UI`;
      g.fillText("orange = low drums heard · blue = high drums heard · coloured lines = sheet notes · click to jump", 8 * dpr, h - 6 * dpr);
    }
    destroy() { this.stop(); cancelAnimationFrame(this.raf); }
  }

  // ================================================================ settings view
  const learn = {
    active: false, i: 0, order: DL.PAD_ORDER,
    start() {
      this.active = true; this.i = 0;
      $("learnBox").classList.remove("hidden");
      // drop old learned entries that point at pads we are about to relearn
      this.prompt();
    },
    prompt() {
      if (this.i >= this.order.length) return this.finish();
      const p = this.order[this.i];
      $("learnMsg").textContent = `Hit: ${DL.PADS[p].name} (${this.i + 1}/${this.order.length})`;
      const st = {}; st[p] = { glow: 1, color: "#f2333f" };
      drawKit($("learnKit"), st);
    },
    got(key) {
      const p = this.order[this.i];
      for (const k in settings.midiMap) if (settings.midiMap[k] === p) delete settings.midiMap[k];
      settings.midiMap[key] = p; saveSettings();
      $("learnLast").textContent = `${DL.PADS[p].name} ← ${key}`;
      this.i++; this.prompt();
    },
    gotPad() { /* keyboard during learning: treat as skip */ this.i++; this.prompt(); },
    finish() {
      this.active = false;
      $("learnBox").classList.add("hidden");
      renderSettings();
    },
  };
  $("btnLearn").onclick = () => learn.start();
  $("learnSkip").onclick = () => { learn.i++; learn.prompt(); };
  $("learnDone").onclick = () => learn.finish();
  $("btnLearnReset").onclick = () => { settings.midiMap = {}; saveSettings(); renderSettings(); };

  function renderSettingsMidi() {
    if (view !== "settings") return;
    const n = Object.keys(settings.midiMap).length;
    $("setMidi").innerHTML = (input.devices.length ? "Connected: <b>" + esc(input.devices.join(", ")) + "</b>." : "No MIDI device connected.") +
      ` ${n} learned pad${n === 1 ? "" : "s"}` + (n ? "" : " (using the standard General MIDI drum notes)") + "." +
      (input.last ? ` Last signal: <span class="mono">${esc(input.last)}</span>` : "");
  }
  async function renderSettings() {
    renderSettingsMidi();
    $("roleMap").innerHTML = DL.ROLES.map((r) => `<span style="color:${DL.ROLE_COLORS[r]}">${DL.ROLE_LABELS[r]}</span>
      <select data-role="${r}">${DL.PAD_ORDER.map((p) => `<option value="${p}" ${DL.padForRole(settings, r) === p ? "selected" : ""}>${DL.PADS[p].name}</option>`).join("")}</select>`).join("");
    $("roleMap").onchange = (e) => { const s = e.target.closest("select"); settings.roleToPad[s.dataset.role] = s.value; saveSettings(); };
    const bindRange = (id, key, out, f = (v) => v) => {
      $(id).value = settings[key]; $(out).textContent = f(settings[key]);
      $(id).oninput = () => { settings[key] = +$(id).value; $(out).textContent = f(settings[key]); saveSettings(); };
    };
    bindRange("setLatency", "latencyMs", "vLatency");
    bindRange("setVel", "velMin", "vVel");
    bindRange("setLook", "lookahead", "vLook", (v) => (+v).toFixed(1));
    $("setWin").value = settings.windows; $("setWin").onchange = () => { settings.windows = $("setWin").value; saveSettings(); };
    $("setStrict").checked = settings.strict; $("setStrict").onchange = () => { settings.strict = $("setStrict").checked; saveSettings(); };
    try {
      status = await api("/api/status");
      $("setOmrPath").value = status.audiveris_path || "";
      $("setOmr").innerHTML = status.audiveris ? "Found Audiveris: <span class='mono'>" + esc(status.audiveris) + "</span>"
        : "Audiveris not found. PDF sheets can't be read until it's installed (MusicXML/MIDI still work).";
    } catch (e) { $("setOmr").textContent = "Server not reachable."; }
  }
  $("setOmrSave").onclick = async () => {
    const r = await api("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ audiveris_path: $("setOmrPath").value }) });
    $("setOmr").textContent = r.audiveris ? "Found: " + r.audiveris : "Still not found at that path.";
  };
  // pads light up in settings when hit, so you can check the mapping
  input.listeners.add((pad) => {
    if (view === "settings" && !learn.active) {
      const st = {}; st[pad] = { glow: 1 };
      $("learnBox").classList.contains("hidden") || drawKit($("learnKit"), st);
      renderSettingsMidi();
    }
  });

  // ================================================================ start
  window.__drumlight = { get game() { return game; }, settings };   // for tests
  initMidi();
  route();
})();
