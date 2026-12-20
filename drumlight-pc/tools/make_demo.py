"""Write the demo song: a MusicXML drum sheet and a WAV that plays it.

The WAV deliberately starts 1.3 s late and runs 2% slower than the sheet's
tempo, the way a real recording never lines up with its sheet, so the demo
exercises Sync too.

    python tools/make_demo.py [songs_dir]
"""
import math
import os
import random
import struct
import sys
import wave

STEM = "DrumLight - Demo Groove"
BPM = 100
LEAD = 1.3          # seconds of silence before the first beat in the WAV
STRETCH = 1.02      # WAV is this much slower than the sheet
SR = 22050

# (display-step, octave, notehead) for the standard drum-set positions
POS = {
    "kick": ("F", 4, None), "snare": ("C", 5, None), "hihat": ("G", 5, "x"),
    "crash": ("A", 5, "x"), "ride": ("F", 5, "x"), "tom1": ("E", 5, None),
    "tom2": ("D", 5, None), "tom3": ("A", 4, None), "hhpedal": ("D", 4, "x"),
}


def bar_groove(variant):
    """List of (eighth_index 0..7, [roles]) for a 4/4 bar in eighths."""
    hits = {i: ["hihat"] for i in range(8)}
    for i in (0, 4):
        hits[i].append("kick")
    if variant:
        hits[5].append("kick")
    for i in (2, 6):
        hits[i].append("snare")
    return hits


def build():
    bars = []      # each bar: list of (start_div, dur_div, [roles]); divisions=4 per quarter
    for b in range(16):
        if b == 0:
            ev = {0: ["crash", "kick"]}
            ev.update({i: r for i, r in bar_groove(False).items() if i})
            bars.append([(i * 2, 2, r) for i, r in sorted(ev.items())])
        elif b in (7, 15):          # fill in sixteenths on beats 3-4
            ev = [(i * 2, 2, r) for i, r in sorted(bar_groove(False).items()) if i < 4]
            fill = ["snare", "snare", "tom1", "tom1", "tom2", "tom2", "tom3", "tom3"]
            ev += [(8 + k, 1, [fill[k]] + (["kick"] if k in (0, 4) else [])) for k in range(8)]
            bars.append(ev)
        elif b == 8:
            ev = {0: ["crash", "kick"]}
            ev.update({i: (["ride"] + [r for r in rs if r != "hihat"]) for i, rs in bar_groove(True).items() if i})
            bars.append([(i * 2, 2, r) for i, r in sorted(ev.items())])
        elif b > 8:
            ev = {i: (["ride"] + [r for r in rs if r != "hihat"]) for i, rs in bar_groove(b % 2 == 0).items()}
            bars.append([(i * 2, 2, r) for i, r in sorted(ev.items())])
        else:
            bars.append([(i * 2, 2, r) for i, r in sorted(bar_groove(b % 2 == 1).items())])
    bars.append([(0, 16, ["crash", "kick"])])     # final hit, whole note
    return bars


def musicxml(bars):
    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<score-partwise version="4.0">',
           '<work><work-title>Demo Groove</work-title></work>',
           '<part-list><score-part id="P1"><part-name>Drumset</part-name></score-part></part-list>',
           '<part id="P1">']
    types = {1: "16th", 2: "eighth", 4: "quarter", 8: "half", 16: "whole"}
    for i, bar in enumerate(bars):
        out.append('<measure number="%d">' % (i + 1))
        if i == 0:
            out.append('<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time>'
                       '<clef><sign>percussion</sign></clef></attributes>')
            out.append('<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit>'
                       '<per-minute>%d</per-minute></metronome></direction-type><sound tempo="%d"/></direction>' % (BPM, BPM))
        for start, dur, roles in bar:
            for k, role in enumerate(roles):
                step, octv, head = POS[role]
                out.append('<note>%s<unpitched><display-step>%s</display-step><display-octave>%d</display-octave></unpitched>'
                           '<duration>%d</duration><voice>1</voice><type>%s</type>%s</note>'
                           % ("<chord/>" if k else "", step, octv, dur, types[dur],
                              "<notehead>%s</notehead>" % head if head else ""))
        out.append('</measure>')
    out += ['</part>', '</score-partwise>']
    return "\n".join(out)


# ---------------------------------------------------------------- audio
def synth(role, rng):
    """Short drum sample as a list of floats."""
    n = int(SR * (0.9 if role in ("crash", "ride") else 0.35))
    out = []
    lp = 0.0
    for i in range(n):
        t = i / SR
        noise = rng.uniform(-1, 1)
        if role == "kick":
            f = 50 + 90 * math.exp(-t * 30)
            v = math.sin(2 * math.pi * f * t) * math.exp(-t * 9)
        elif role == "snare":
            v = 0.55 * noise * math.exp(-t * 18) + 0.4 * math.sin(2 * math.pi * 190 * t) * math.exp(-t * 25)
        elif role in ("hihat", "hhpedal"):
            v = (noise - lp) * math.exp(-t * (60 if role == "hihat" else 90)) * 0.5
            lp = 0.7 * lp + 0.3 * noise
        elif role in ("crash", "ride"):
            v = (noise - lp) * math.exp(-t * (3 if role == "crash" else 7)) * (0.45 if role == "crash" else 0.3)
            if role == "ride":
                v += 0.15 * math.sin(2 * math.pi * 3150 * t) * math.exp(-t * 6)
            lp = 0.6 * lp + 0.4 * noise
        else:   # toms
            f = {"tom1": 220, "tom2": 160, "tom3": 110}[role]
            v = math.sin(2 * math.pi * f * (1 + 0.3 * math.exp(-t * 20)) * t) * math.exp(-t * 10) * 0.8
        out.append(v)
    return out


def render(bars, path):
    rng = random.Random(7)
    samples = {r: synth(r, rng) for r in POS}
    q = 60.0 / BPM * STRETCH                     # seconds per quarter in the recording
    total = LEAD + len(bars) * 4 * q + 2.0
    buf = [0.0] * int(total * SR)

    def add(role, t, gain):
        s0 = int(t * SR)
        for i, v in enumerate(samples[role]):
            if s0 + i < len(buf):
                buf[s0 + i] += v * gain

    # bass line on each beat so the track isn't pure drums
    for b, bar in enumerate(bars):
        for start, _dur, roles in bar:
            t = LEAD + (b * 16 + start) / 4 * q
            for r in roles:
                add(r, t, 0.9 if start % 4 == 0 else 0.7)
        if b < len(bars) - 1:
            root = [55, 55, 73.4, 65.4][b % 4]
            for beat in range(4):
                t0 = LEAD + (b * 4 + beat) * q
                for i in range(int(q * 0.9 * SR)):
                    tt = i / SR
                    k = int((t0 + tt) * SR)
                    if k < len(buf):
                        buf[k] += 0.18 * math.sin(2 * math.pi * root * tt) * math.exp(-tt * 3)
    peak = max(abs(v) for v in buf) or 1
    with wave.open(path, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes(b"".join(struct.pack("<h", int(v / peak * 0.9 * 32767)) for v in buf))


def main(argv):
    out = argv[1] if len(argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "songs")
    os.makedirs(out, exist_ok=True)
    bars = build()
    with open(os.path.join(out, STEM + ".musicxml"), "w", encoding="utf-8") as f:
        f.write(musicxml(bars))
    render(bars, os.path.join(out, STEM + ".wav"))
    print("Wrote demo to", os.path.abspath(out))


if __name__ == "__main__":
    main(sys.argv)
