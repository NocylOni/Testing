// Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert");
const DL = require("../web/core.js");

test("judge windows, combo, overhits, misses", () => {
  const j = new DL.Judge([{ t: 1, pad: "a" }, { t: 2, pad: "a" }, { t: 3, pad: "b" }, { t: 4, pad: "b" }]);
  assert.equal(j.hit("a", 1.01).grade, "perfect");
  assert.equal(j.hit("a", 2.08).grade, "good");
  assert.equal(j.hit("a", 2.5).grade, "overhit");
  assert.equal(j.hit("a", 3.0).grade, "overhit");
  assert.equal(j.hit("b", 2.88).grade, "ok");
  assert.equal(j.combo, 3);
  assert.deepEqual(j.update(4.5), [3]);
  assert.equal(j.combo, 0);
  assert.equal(j.maxCombo, 3);
});

test("score multiplier", () => {
  const notes = Array.from({ length: 25 }, (_, i) => ({ t: i * 0.5, pad: "a" }));
  const j = new DL.Judge(notes);
  notes.forEach((n) => j.hit("a", n.t));
  assert.equal(j.score, 100 * (9 + 10 * 2 + 6 * 3));
  assert.equal(j.stars(), 5);
});

test("seek resets future notes and marks practice", () => {
  const j = new DL.Judge([{ t: 1, pad: "a" }, { t: 2, pad: "a" }, { t: 3, pad: "a" }]);
  j.hit("a", 1); j.hit("a", 2); j.update(5);
  j.seek(1.5);
  assert.ok(j.practice);
  assert.deepEqual(j.result, ["perfect", null, null]);
  assert.equal(j.hit("a", 2).grade, "perfect");
  assert.deepEqual(j.update(3.5), [2]);
});

test("midi parsing and mapping", () => {
  assert.deepEqual(DL.parseMidi([0x99, 38, 100]), [{ kind: "note", number: 38, value: 100 }]);
  assert.deepEqual(DL.parseMidi([0x99, 38, 0]), []);            // note-off as velocity 0
  assert.deepEqual(DL.parseMidi([0xb9, 4, 127]), [{ kind: "cc", number: 4, value: 127 }]);
  const s = { midiMap: {}, roleToPad: {} };
  assert.equal(DL.padForMidi(s, "note", 38), "p7");
  assert.equal(DL.padForMidi(s, "note", 36), "kick");
  s.midiMap["note:38"] = "p3";
  assert.equal(DL.padForMidi(s, "note", 38), "p3");
});

test("clock follows, pulls and snaps", () => {
  let now = 0;
  const c = new DL.SongClock(() => now);
  c.set(0); c.start();
  now = 1000;
  assert.ok(Math.abs(c.time() - 1) < 1e-9);
  c.sync(1.02);
  assert.ok(c.time() > 1 && c.time() < 1.02);
  c.sync(3);
  assert.ok(Math.abs(c.time() - 3) < 1e-9);
  c.setRate(0.5);
  now = 2000;
  assert.ok(Math.abs(c.time() - 3.5) < 1e-9);
});

function synthSong(sr, notes, offset, stretch, seconds) {
  // kicks = low thumps, others = noise bursts, plus a quiet pad of noise
  const x = new Float32Array(sr * seconds);
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < x.length; i++) x[i] = rnd() * 0.01;
  for (const [t, role] of notes) {
    const start = Math.round((offset + t * stretch) * sr);
    for (let k = 0; k < sr * 0.15 && start + k < x.length; k++) {
      const env = Math.exp(-k / (sr * (role === "kick" ? 0.05 : 0.02)));
      x[start + k] += role === "kick" ? Math.sin((2 * Math.PI * 60 * k) / sr) * env : rnd() * 0.6 * env;
    }
  }
  return x;
}

test("auto-sync recovers offset and stretch", () => {
  const sr = 22050;
  const notes = [];
  for (let b = 0; b < 32; b++) {                 // 8 bars of a rock beat at 120
    const t = b * 0.5;
    notes.push([t, "hihat"]);
    if (b % 4 === 0) notes.push([t, "kick"]);
    if (b % 4 === 2) notes.push([t, "snare"]);
    if (b % 8 === 5) notes.push([t + 0.25, "kick"]);   // syncopation breaks symmetry
  }
  notes.sort((a, b) => a[0] - b[0]);
  const x = synthSong(sr, notes, 3.217, 1.02, 25);
  const env = DL.onsetEnvelopes(x, sr, 256);
  const res = DL.autoSync(notes, env, { stretches: DL.stretchCandidates(120, true, 0), maxOffset: 10 });
  assert.ok(Math.abs(res.offset - 3.217) < 0.02, "offset " + res.offset);
  assert.ok(Math.abs(res.stretch - 1.02) < 0.006, "stretch " + res.stretch);
});

test("bpm estimate and stretch candidates when the sheet had no tempo", () => {
  const sr = 22050;
  const notes = [];
  for (let b = 0; b < 40; b++) notes.push([b * 0.5, b % 2 ? "snare" : "kick"]);   // 120 bpm on the sheet
  const x = synthSong(sr, notes, 1.0, 120 / 100, 28);                           // played at 100 bpm
  const env = DL.onsetEnvelopes(x, sr, 256);
  const bpm = DL.estimateBpm(env.low.map((v, i) => v + env.high[i]), env.fps);
  assert.ok(Math.abs(bpm - 100) < 3 || Math.abs(bpm - 200) < 6 || Math.abs(bpm - 50) < 2, "bpm " + bpm);
  const cands = DL.stretchCandidates(120, false, bpm);
  assert.ok(cands.some((c) => Math.abs(c - 1.2) < 0.01));
});
