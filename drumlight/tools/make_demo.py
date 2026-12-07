"""Write a demo song (General MIDI): drums on channel 10 plus bass and
piano so the phone's built-in synth has something to play along with.

    python tools/make_demo.py            -> assets/songs/DrumLight - Demo Groove.mid
"""
import os
import sys

import mido

BPM = 96
TPB = 480
E = TPB // 2     # eighth note


def drum_bar(kind):
    """Return [(tick_in_bar, note, velocity)] for one 4/4 bar."""
    hits = []
    if kind == "intro":
        for i in range(4):
            hits.append((i * TPB, 42, 90))
            hits.append((i * TPB, 36 if i % 2 == 0 else 38, 110))
    elif kind == "groove":
        for i in range(8):
            hits.append((i * E, 42, 100 if i % 2 == 0 else 70))
        hits += [(0, 36, 115), (3 * E, 36, 95), (4 * E, 36, 110),
                 (2 * E, 38, 115), (6 * E, 38, 115)]
    elif kind == "ride":
        for i in range(4):
            hits.append((i * TPB, 51, 100))
            hits.append((i * TPB + E, 51, 70))
        hits += [(0, 36, 115), (2 * E, 38, 115), (4 * E, 36, 110), (5 * E, 36, 95),
                 (6 * E, 38, 115), (0, 44, 80), (4 * E, 44, 80)]
    elif kind == "busy":
        S = TPB // 4                      # sixteenth
        for i in range(16):
            hits.append((i * S, 42, 95 if i % 4 == 0 else 60))
        hits += [(0, 36, 115), (6 * S, 36, 100), (8 * S, 36, 110), (10 * S, 36, 95),
                 (4 * S, 38, 118), (12 * S, 38, 118), (7 * S, 38, 45), (15 * S, 38, 45)]
    elif kind == "fill":
        toms = [50, 50, 48, 48, 45, 45, 43, 43]
        for i, n in enumerate(toms):
            hits.append((i * E, n, 105))
        hits.append((0, 36, 110))
    elif kind == "crash":
        hits += [(0, 49, 120), (0, 36, 120)]
    return hits


SECTIONS = (["intro"] * 2 + ["groove"] * 7 + ["fill"] + ["groove"] * 3 + ["fill"]
            + ["ride"] * 7 + ["fill"] + ["busy"] * 7 + ["fill"]
            + ["groove"] * 3 + ["fill"] + ["crash"])

BASS = [40, 40, 43, 45]            # E E G A per bar, root notes
CHORDS = {40: [52, 55, 59], 43: [55, 59, 62], 45: [57, 60, 64]}


def build(path):
    mid = mido.MidiFile(ticks_per_beat=TPB)
    meta = mido.MidiTrack()
    meta.append(mido.MetaMessage("track_name", name="DrumLight Demo Groove", time=0))
    meta.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(BPM), time=0))
    mid.tracks.append(meta)

    events = []   # (abs_tick, msg)
    bar = 4 * TPB
    for b, kind in enumerate(SECTIONS):
        start = b * bar
        # A crash on the first beat after every fill.
        if b > 0 and SECTIONS[b - 1] == "fill" and kind != "crash":
            events.append((start, mido.Message("note_on", channel=9, note=49, velocity=120)))
        for t, n, v in drum_bar(kind):
            if kind != "intro" and kind != "fill" and t == 0 and n == 42 and b > 0 \
                    and SECTIONS[b - 1] == "fill":
                continue   # the crash replaces the hi-hat there
            events.append((start + t, mido.Message("note_on", channel=9, note=n, velocity=v)))
            events.append((start + t + 60, mido.Message("note_off", channel=9, note=n, velocity=0)))
        if kind in ("intro", "crash"):
            continue
        root = BASS[b % 4]
        for i in range(8):
            events.append((start + i * E, mido.Message("note_on", channel=0, note=root, velocity=90)))
            events.append((start + i * E + E - 20, mido.Message("note_off", channel=0, note=root)))
        for n in CHORDS[root]:
            events.append((start, mido.Message("note_on", channel=1, note=n, velocity=60)))
            events.append((start + bar - 20, mido.Message("note_off", channel=1, note=n)))

    track = mido.MidiTrack()
    track.append(mido.Message("program_change", channel=0, program=33, time=0))  # finger bass
    track.append(mido.Message("program_change", channel=1, program=4, time=0))   # e-piano
    events.sort(key=lambda e: (e[0], e[1].type == "note_on"))
    last = 0
    for tick, msg in events:
        track.append(msg.copy(time=tick - last))
        last = tick
    mid.tracks.append(track)
    mid.save(path)
    return path


if __name__ == "__main__":
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        here, "assets", "songs", "DrumLight - Demo Groove.mid")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    print("wrote", build(out))
