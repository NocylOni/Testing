import os
import sys

import mido
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core import library
from core.chart import (CRASH, HIHAT, KICK, RIDE, SNARE, TOM1, TOM2, Chart, Note,
                        load_chart, load_json, save_json)
from core.clock import SongClock
from core.config import Settings
from core.difficulty import generate
from core.scoring import GOOD, MISS, OK, PERFECT, Judge


def _write_mid(path, tracks, tpb=480, tempo=500000, extra_tempo=None):
    mid = mido.MidiFile(ticks_per_beat=tpb)
    meta = mido.MidiTrack()
    meta.append(mido.MetaMessage("set_tempo", tempo=tempo, time=0))
    if extra_tempo:
        tick, t = extra_tempo
        meta.append(mido.MetaMessage("set_tempo", tempo=t, time=tick))
    mid.tracks.append(meta)
    for name, events in tracks:
        tr = mido.MidiTrack()
        if name:
            tr.append(mido.MetaMessage("track_name", name=name, time=0))
        last = 0
        for tick, msg in sorted(events, key=lambda e: e[0]):
            tr.append(msg.copy(time=tick - last))
            last = tick
        mid.tracks.append(tr)
    mid.save(path)


def on(note, ch=9, vel=100):
    return mido.Message("note_on", note=note, velocity=vel, channel=ch)


def off(note, ch=9):
    return mido.Message("note_off", note=note, velocity=0, channel=ch)


# ---------------------------------------------------------------- charts

def test_gm_midi_with_tempo_change(tmp_path):
    p = str(tmp_path / "x.mid")
    # 120 bpm for one beat, then 60 bpm.
    _write_mid(p, [("Drums", [(0, on(36)), (480, on(38)), (960, on(42)), (960, on(60, ch=0))])],
               extra_tempo=(480, 1000000))
    ch = load_chart(p)
    notes = ch.notes["expert"]
    assert [(round(n.time, 3), n.role) for n in notes] == [(0.0, KICK), (0.5, SNARE), (1.5, HIHAT)]


def test_rock_band_difficulties_and_tom_markers(tmp_path):
    p = str(tmp_path / "notes.mid")
    ev = [
        (0, on(96, ch=0)), (0, on(97, ch=0)),           # expert kick + snare
        (480, on(98, ch=0)),                             # yellow cymbal -> hihat
        (960, on(110, ch=0)), (960, on(98, ch=0)),       # yellow tom -> tom1
        (1000, off(110, ch=0)),
        (1440, on(100, ch=0)),                           # green cymbal -> crash
        (0, on(60, ch=0)),                               # easy kick
    ]
    _write_mid(p, [("PART DRUMS", ev)])
    ch = load_chart(p)
    assert ch.authored == {"expert", "easy"}
    roles = [n.role for n in ch.notes["expert"]]
    assert roles == [KICK, SNARE, HIHAT, TOM1, CRASH]
    assert [n.role for n in ch.notes["easy"]] == [KICK]
    # medium wasn't authored, so it gets generated on demand
    assert ch.for_difficulty("medium")


def test_no_drums_raises(tmp_path):
    p = str(tmp_path / "x.mid")
    _write_mid(p, [("Piano", [(0, on(60, ch=0))])])
    with pytest.raises(ValueError):
        load_chart(p)


def test_json_roundtrip(tmp_path):
    c = Chart(title="T", artist="A")
    c.notes["expert"] = [Note(0.5, SNARE, 100), Note(1.0, KICK, 90)]
    p = str(tmp_path / "t.json")
    save_json(c, p, audio="t.mp3")
    c2 = load_json(p)
    assert [(n.time, n.role) for n in c2.notes["expert"]] == [(0.5, SNARE), (1.0, KICK)]


def test_demo_song_loads():
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    p = os.path.join(here, "assets", "songs", "DrumLight - Demo Groove.mid")
    if not os.path.exists(p):
        pytest.skip("run tools/make_demo.py")
    c = load_chart(p)
    counts = [len(c.for_difficulty(d)) for d in ("easy", "medium", "hard", "expert")]
    assert counts == sorted(counts) and counts[0] > 20


# ---------------------------------------------------------------- difficulty

def _busy_groove(bars=4):
    notes = []
    for i in range(bars * 16):           # 16ths at 120 bpm
        t = i * 0.125
        notes.append(Note(t, HIHAT, 90))
        if i % 8 == 0:
            notes.append(Note(t, KICK, 110))
        if i % 8 == 4:
            notes.append(Note(t, SNARE, 115))
        if i % 16 == 15:
            notes.append(Note(t, TOM2, 100))
            notes.append(Note(t, RIDE, 80))
    return sorted(notes)


def test_difficulties_get_sparser():
    ex = _busy_groove()
    sizes = {d: len(generate(ex, d)) for d in ("easy", "medium", "hard", "expert")}
    assert sizes["easy"] < sizes["medium"] < sizes["hard"] <= sizes["expert"]


def test_easy_keeps_backbeat_and_limits_roles():
    easy = generate(_busy_groove(), "easy")
    roles = {n.role for n in easy}
    assert roles <= {KICK, SNARE, HIHAT, CRASH}
    snares = [n for n in easy if n.role == SNARE]
    assert len(snares) >= 6      # every backbeat (8 in 4 bars) mostly survives


def test_chord_cap():
    ex = [Note(0.0, r, 100) for r in (KICK, SNARE, HIHAT, CRASH)]
    assert len(generate(ex, "medium")) == 2
    assert {n.role for n in generate(ex, "medium")} == {SNARE, KICK}


# ---------------------------------------------------------------- scoring

def test_judging_windows_and_combo():
    j = Judge([(1.0, "a"), (2.0, "a"), (3.0, "b"), (4.0, "b")])
    assert j.hit("a", 1.01)[0] == PERFECT
    assert j.hit("a", 2.08)[0] == GOOD
    assert j.hit("a", 2.5)[0] == "overhit"
    assert j.hit("a", 3.0)[0] == "overhit"            # wrong pad
    assert j.hit("b", 2.88)[0] == OK
    assert j.combo == 3
    assert j.update(4.5) == [3]
    assert j.result[3] == MISS and j.combo == 0 and j.max_combo == 3


def test_hit_picks_nearest_note():
    j = Judge([(1.0, "a"), (1.1, "a")])
    g, i = j.hit("a", 1.09)
    assert i == 1


def test_multiplier_and_score():
    j = Judge([(i * 0.5, "a") for i in range(25)])
    for i in range(25):
        j.hit("a", i * 0.5)
    # 9 at x1, 10 at x2, 6 at x3 (combo 10..19 -> x2, 20..25 -> x3)
    assert j.score == 100 * (9 * 1 + 10 * 2 + 6 * 3)
    assert j.accuracy == 1.0 and j.stars() == 5


def test_seek_resets_future_notes():
    j = Judge([(1.0, "a"), (2.0, "a"), (3.0, "a")])
    j.hit("a", 1.0)
    j.hit("a", 2.0)
    j.update(5.0)
    j.seek(1.5)
    assert j.practice
    assert j.result == [PERFECT, None, None]
    assert j.hit("a", 2.0)[0] == PERFECT
    assert j.update(2.5) == []
    assert j.update(3.5) == [2]


def test_mean_error():
    j = Judge([(1.0, "a"), (2.0, "a")])
    j.hit("a", 1.02)
    j.hit("a", 2.04)
    assert round(j.mean_error_ms()) == 30


# ---------------------------------------------------------------- clock

def test_clock_follows_and_snaps():
    now = [0.0]
    c = SongClock(now=lambda: now[0])
    c.set(0.0)
    c.start()
    now[0] = 1.0
    assert c.time() == pytest.approx(1.0)
    c.sync(1.02)                      # small error: pulled, not snapped
    assert 1.0 < c.time() < 1.02
    c.sync(3.0)                       # big jump: snap
    assert c.time() == pytest.approx(3.0)
    c.set_speed(0.5)
    now[0] = 2.0
    assert c.time() == pytest.approx(3.5)
    c.pause()
    now[0] = 9.0
    assert c.time() == pytest.approx(3.5)


# ---------------------------------------------------------------- library/settings

def _touch(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "wb").close()


def test_library_scan(tmp_path):
    root = str(tmp_path)
    cs = os.path.join(root, "CH", "Band - Tune")
    _touch(os.path.join(cs, "notes.mid"))
    _touch(os.path.join(cs, "song.ogg"))
    _touch(os.path.join(cs, "drums_1.ogg"))
    _touch(os.path.join(cs, "preview.ogg"))
    with open(os.path.join(cs, "song.ini"), "w") as f:
        f.write("[song]\nname = Tune\nartist = Band\ndelay = 120\n")
    _touch(os.path.join(root, "Artist - Hit.mp3"))
    _touch(os.path.join(root, "Artist - Hit.mid"))
    _touch(os.path.join(root, "Lonely.mid"))
    _touch(os.path.join(root, "NoChart.mp3"))
    songs = {s.title: s for s in library.scan([root])}
    assert set(songs) == {"Tune", "Hit", "Lonely"}
    t = songs["Tune"]
    assert t.kind == "rockband" and t.delay_ms == 120 and t.has_drum_stem
    assert len(t.audio) == 2      # preview excluded
    assert songs["Hit"].artist == "Artist" and songs["Hit"].kind == "midi"
    assert songs["Lonely"].kind == "midi-only" and songs["Lonely"].audio[0].endswith(".mid")


def test_settings_midi_mapping(tmp_path):
    st = Settings(str(tmp_path / "s.json"))
    assert st.pad_for_midi("note", 38) == "p7"         # GM snare -> default snare pad
    assert st.pad_for_midi("note", 36) == "kick"
    assert st.pad_for_midi("cc", 4) is None
    st.learn("note", 38, "p3")
    st.learn("cc", 4, "hhpedal")
    st2 = Settings(str(tmp_path / "s.json"))            # persisted
    assert st2.pad_for_midi("note", 38) == "p3"
    assert st2.pad_for_midi("cc", 4) == "hhpedal"
    st2.forget_pad("p3")
    assert st2.pad_for_midi("note", 38) == "p7"


def test_highscores(tmp_path):
    st = Settings(str(tmp_path / "s.json"))
    assert st.record_score("k", "easy", 100, 0.5, 2)
    assert not st.record_score("k", "easy", 50, 0.9, 4)
    assert st.best("k", "easy")["score"] == 100
