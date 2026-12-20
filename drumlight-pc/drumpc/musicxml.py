"""MusicXML drum part -> timed drum hits.

This is what a PDF becomes after OMR (Audiveris exports MusicXML), and what
MuseScore, Guitar Pro, Sibelius, Finale etc. export directly. Handles:

* .musicxml / .xml and compressed .mxl
* several voices (hands up, feet down) via <backup>/<forward>, chords
* repeats with 1st/2nd endings, D.C. / D.S. al Fine / al Coda
* one- and two-bar repeat signs (simile, "%"), very common in drum sheets
* tremolo rolls, accents, ghost notes, ties (no retrigger), grace notes
* tempo marks (<sound tempo>, metronome marks), tempo changes
* drum identification by instrument MIDI number when the file has one,
  otherwise by staff position + notehead (what OMR output gives you)
"""
from __future__ import annotations

import io
import re
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass, field

from drumpc.chart import (GM_DRUMS, Note, KICK, SNARE, HIHAT, HHPEDAL, CRASH,
                          CRASH2, RIDE, TOM1, TOM2, TOM3)

STEPS = "CDEFGAB"
X_HEADS = {"x", "cross", "circle-x", "circled", "circle dot", "slashed", "back slashed"}
DIAMOND = {"diamond", "inverted triangle", "triangle"}

DEFAULT_BPM = 120.0
ACCENT_VEL, NORMAL_VEL, GHOST_VEL = 118, 96, 45


def _pos(step, octave):
    return int(octave) * 7 + STEPS.index(step)


P = _pos   # readability below
# Staff position (percussion clef read as treble) -> role, for normal heads
# and for x-type heads. This is the common drum key used by Hal Leonard,
# Modern Drummer, MuseScore's default kit and Audiveris' default drum set.
NORMAL_MAP = {
    P("D", 4): KICK, P("E", 4): KICK, P("F", 4): KICK,
    P("G", 4): TOM3, P("A", 4): TOM3, P("B", 4): TOM2,
    P("C", 5): SNARE, P("D", 5): TOM2, P("E", 5): TOM1, P("F", 5): TOM1,
    P("G", 5): HIHAT, P("A", 5): CRASH, P("B", 5): CRASH2,
}
X_MAP = {
    P("C", 4): HHPEDAL, P("D", 4): HHPEDAL, P("E", 4): HHPEDAL, P("F", 4): HHPEDAL,
    P("C", 5): SNARE,          # cross-stick
    P("D", 5): RIDE, P("E", 5): RIDE, P("F", 5): RIDE,
    P("G", 5): HIHAT, P("A", 5): CRASH, P("B", 5): CRASH2, P("C", 6): CRASH2,
}


def role_from_position(step, octave, head):
    p = _pos(step, octave)
    head = (head or "normal").lower()
    if head in X_HEADS:
        if p in X_MAP:
            return X_MAP[p]
        return HHPEDAL if p < P("C", 5) else CRASH
    if head in DIAMOND:
        return RIDE if p <= P("A", 5) else CRASH
    if p in NORMAL_MAP:
        return NORMAL_MAP[p]
    return KICK if p < P("D", 4) else CRASH


@dataclass
class Score:
    notes: list = field(default_factory=list)        # [Note] in seconds
    measure_times: list = field(default_factory=list)  # start of each played measure (s)
    bpm: float = DEFAULT_BPM                          # first tempo found
    tempo_found: bool = False
    title: str = ""
    part_name: str = ""
    warnings: list = field(default_factory=list)
    # what the sheet said -> {"role": role used, "auto": role it would get, "count": n}
    sources: dict = field(default_factory=dict)


# ------------------------------------------------------------------ loading

def read_xml_bytes(path):
    """Return the score XML bytes from .musicxml/.xml/.mxl."""
    with open(path, "rb") as f:
        data = f.read()
    if data[:2] == b"PK":                    # .mxl is a zip
        z = zipfile.ZipFile(io.BytesIO(data))
        root_path = None
        if "META-INF/container.xml" in z.namelist():
            c = ET.fromstring(z.read("META-INF/container.xml"))
            for el in c.iter():
                if el.tag.endswith("rootfile") and el.get("full-path"):
                    root_path = el.get("full-path")
                    break
        if not root_path:
            root_path = next(n for n in z.namelist()
                             if n.lower().endswith((".xml", ".musicxml")) and not n.startswith("META-INF"))
        data = z.read(root_path)
    return data


def _strip_ns(root):
    for el in root.iter():
        if isinstance(el.tag, str) and "}" in el.tag:
            el.tag = el.tag.split("}", 1)[1]
    return root


def _text(el, path, default=None):
    x = el.find(path)
    return x.text.strip() if x is not None and x.text else default


# ------------------------------------------------------------------ part choice

def _part_score(part):
    """How drum-like is this part? (#unpitched notes, has percussion clef)."""
    unp = len(part.findall(".//note/unpitched"))
    perc = any((_text(c, "sign") or "").lower() == "percussion" for c in part.iter("clef"))
    return (unp + (1000 if perc else 0))


def _choose_part(root):
    parts = root.findall("part")
    if not parts:
        raise ValueError("No parts in this MusicXML file")
    names = {}
    for sp in root.iter("score-part"):
        names[sp.get("id")] = _text(sp, "part-name", "")
    best = max(parts, key=_part_score)
    if _part_score(best) == 0:
        named = [p for p in parts if "drum" in names.get(p.get("id"), "").lower()
                 or "perc" in names.get(p.get("id"), "").lower()]
        if named:
            best = named[0]
        elif len(parts) > 1:
            raise ValueError("Couldn't find a drum part (no percussion clef or unpitched notes)")
    return best, names.get(best.get("id"), "")


# Instrument names -> role. Checked in order; first match wins.
_NAME_RULES = [
    (("pedal hi", "foot hi", "hi hat pedal", "hi hat foot", "hh pedal"), "hhpedal"),
    (("hi hat", " hh "), "hihat"),
    (("crash 2", "crash cymbal 2", "china", "chinese", "splash"), "crash2"),
    (("crash",), "crash"),
    (("ride",), "ride"),
    (("bass drum", "kick"), "kick"),
    (("snare", "side stick", "rimshot", "cross stick", "clap"), "snare"),
    # GM: 41/43 floor toms, 45/47 low + low-mid, 48/50 hi-mid + high
    (("floor tom", "tom 3"), "tom3"),
    (("hi mid", "high mid", "high tom", "hi tom", "tom 1"), "tom1"),
    (("low tom", "low mid", "mid tom", "tom 2"), "tom2"),
    (("tom",), "tom1"),
]


def role_from_name(name):
    n = " " + re.sub(r"[_\-]+", " ", (name or "").lower()) + " "
    n = n.replace("hihat", "hi hat")
    for keys, role in _NAME_RULES:
        if any(k in n for k in keys):
            return role
    return None


def _instrument_names(root, part_id):
    names = {}
    for sp in root.iter("score-part"):
        if sp.get("id") == part_id:
            for si in sp.iter("score-instrument"):
                n = re.sub(r"[_]+", " ", _text(si, "instrument-name") or "").strip()
                if n:
                    names[si.get("id")] = n
    return names


def _position_label(step, octave, head):
    head = (head or "normal").lower()
    kind = "x-head" if head in ("x", "cross", "circle-x", "circle x") else (
        "note" if head == "normal" else head + " head")
    return "%s at %s%s" % (kind, step, octave)


def _instrument_roles(root, part_id):
    """score-instrument id -> role.

    The instrument *name* decides when it's a drum name we know: it can't be
    off by one. Otherwise <midi-unpitched>, which the MusicXML spec numbers
    1-128 (GM key + 1, as MuseScore writes it). Audiveris numbers it as the
    plain GM key, so its names (e.g. "Open_Hi_Hat" with 46) come first."""
    roles = {}
    for sp in root.iter("score-part"):
        if sp.get("id") != part_id:
            continue
        for si in sp.iter("score-instrument"):
            role = role_from_name(_text(si, "instrument-name"))
            if role:
                roles[si.get("id")] = role
        for mi in sp.iter("midi-instrument"):
            if mi.get("id") in roles:
                continue
            un = _text(mi, "midi-unpitched")
            if un and un.isdigit():
                role = GM_DRUMS.get(int(un) - 1)
                if role:
                    roles[mi.get("id")] = role
    return roles


# ------------------------------------------------------------------ measures

@dataclass
class _Measure:
    events: list            # (offset_quarters, role, velocity)
    length: float           # quarters
    tempos: list            # (offset_quarters, bpm)
    fwd_repeat: bool = False
    bwd_repeat: int = 0     # number of times to play (0 = no repeat)
    endings: set = None     # ending numbers this measure belongs to
    segno: bool = False
    coda: bool = False
    tocoda: bool = False
    fine: bool = False
    dacapo: bool = False
    dalsegno: bool = False
    simile: int = 0         # measure-repeat: repeat previous N measures


def _velocity(note):
    if note.find("notations/articulations/accent") is not None or \
            note.find("notations/articulations/strong-accent") is not None:
        return ACCENT_VEL
    nh = note.find("notehead")
    if nh is not None and nh.get("parentheses") == "yes":
        return GHOST_VEL
    if note.get("dynamics"):
        try:
            return max(20, min(127, int(float(note.get("dynamics")) * 90 / 100)))
        except ValueError:
            pass
    return NORMAL_VEL


def _parse_measures(part, inst_roles, warnings, inst_names=None, remap=None, sources=None):
    inst_names = inst_names or {}
    remap = remap or {}
    sources = {} if sources is None else sources
    divisions = 1
    measures = []
    current_beats = 4.0
    for m in part.findall("measure"):
        cursor = 0                # in divisions
        max_cursor = 0
        last_start = 0
        events, tempos = [], []
        meas = _Measure(events=[], length=0, tempos=[], endings=set())
        for el in m:
            tag = el.tag
            if tag == "attributes":
                d = _text(el, "divisions")
                if d:
                    divisions = max(1, int(float(d)))
                t = el.find("time")
                if t is not None and _text(t, "beats"):
                    try:
                        beats = sum(float(b) for b in _text(t, "beats").split("+"))
                        current_beats = beats * 4.0 / float(_text(t, "beat-type", "4"))
                    except ValueError:
                        pass
                for ms in el.iter("measure-repeat"):
                    if ms.get("type") == "start":
                        try:
                            meas.simile = int((ms.text or "1").strip() or 1)
                        except ValueError:
                            meas.simile = 1
                    elif ms.get("type") == "stop":
                        meas.simile = -1   # marks the end of a simile run
            elif tag == "backup":
                cursor -= int(float(_text(el, "duration", "0")))
            elif tag == "forward":
                cursor += int(float(_text(el, "duration", "0")))
                max_cursor = max(max_cursor, cursor)
            elif tag == "direction":
                snd = el.find("sound")
                off = cursor + int(float(_text(el, "offset", "0") or 0))
                if snd is not None:
                    _apply_sound(snd, meas, tempos, off / divisions)
                pm = el.find(".//metronome/per-minute")
                if pm is not None and pm.text and not (snd is not None and snd.get("tempo")):
                    try:
                        unit = _text(el, ".//metronome/beat-unit", "quarter")
                        factor = {"half": 2.0, "eighth": 0.5, "16th": 0.25}.get(unit, 1.0)
                        if el.find(".//metronome/beat-unit-dot") is not None:
                            factor *= 1.5
                        tempos.append((off / divisions, float(pm.text.strip()) * factor))
                    except ValueError:
                        pass
                for w in el.iter("words"):
                    _apply_words(w.text or "", meas)
                if el.find(".//segno") is not None:
                    meas.segno = True
                if el.find(".//coda") is not None:
                    meas.coda = True
            elif tag == "sound":
                _apply_sound(el, meas, tempos, cursor / divisions)
            elif tag == "barline":
                rep = el.find("repeat")
                if rep is not None:
                    if rep.get("direction") == "forward":
                        meas.fwd_repeat = True
                    elif rep.get("direction") == "backward":
                        meas.bwd_repeat = int(rep.get("times") or 2)
                end = el.find("ending")
                if end is not None and end.get("number"):
                    for n in end.get("number").replace(" ", "").split(","):
                        if n.isdigit():
                            meas.endings.add(int(n))
                if el.find("segno") is not None:
                    meas.segno = True
                if el.find("coda") is not None:
                    meas.coda = True
            elif tag == "note":
                is_chord = el.find("chord") is not None
                dur = int(float(_text(el, "duration", "0") or 0))
                start = last_start if is_chord else cursor
                if not is_chord:
                    last_start = cursor
                    cursor += dur
                    max_cursor = max(max_cursor, cursor)
                if el.find("rest") is not None or el.find("cue") is not None:
                    continue
                if el.find("grace") is not None:
                    continue          # flams/drags: the main note carries the beat
                tie_stop = any(t.get("type") == "stop" for t in el.findall("tie"))
                tie_start = any(t.get("type") == "start" for t in el.findall("tie"))
                if tie_stop and not tie_start:
                    continue
                role, name = None, None
                inst = el.find("instrument")
                if inst is not None:
                    role = inst_roles.get(inst.get("id"))
                    name = inst_names.get(inst.get("id"))
                unp = el.find("unpitched")
                pit = el.find("pitch")
                head = _text(el, "notehead", "normal")
                step = octv = None
                if unp is not None and _text(unp, "display-step"):
                    step, octv = _text(unp, "display-step"), _text(unp, "display-octave", "4")
                elif pit is not None and _text(pit, "step"):
                    step, octv = _text(pit, "step"), _text(pit, "octave", "4")
                if role is None and step:
                    role = role_from_position(step, octv, head)
                if role is None:
                    continue
                # what the sheet said, for the "Fix drums" list: name + place
                pos = _position_label(step, octv, head) if step else ""
                label = " · ".join(x for x in (name, pos) if x) or role
                src = sources.setdefault(label, {"auto": role, "role": role, "count": 0})
                src["count"] += 1
                if label in remap:
                    role = remap[label] or None
                    src["role"] = role or ""
                if role is None:
                    continue          # the player chose to ignore this sound
                vel = _velocity(el)
                q = start / divisions
                trem = el.find("notations/ornaments/tremolo")
                if trem is not None and (trem.get("type") or "single") == "single" and dur:
                    marks = int((trem.text or "3").strip() or 3)
                    step = 0.5 / (2 ** (marks - 1))   # 1 mark = 8ths, 2 = 16ths, 3 = 32nds
                    n = max(1, int(round((dur / divisions) / step)))
                    for k in range(n):
                        events.append((q + k * step, role, vel if k == 0 else GHOST_VEL + 20))
                else:
                    events.append((q, role, vel))
        written = max_cursor / divisions
        implicit = m.get("implicit") == "yes"
        meas.length = written if (implicit and written > 0) else max(written, current_beats)
        meas.events = sorted(events)
        meas.tempos = tempos
        measures.append(meas)
    _expand_simile(measures, warnings)
    return measures


def _apply_sound(snd, meas, tempos, at):
    if snd.get("tempo"):
        try:
            tempos.append((at, float(snd.get("tempo"))))
        except ValueError:
            pass
    if snd.get("segno"):
        meas.segno = True
    if snd.get("coda"):
        meas.coda = True
    if snd.get("tocoda"):
        meas.tocoda = True
    if snd.get("fine"):
        meas.fine = True
    if snd.get("dacapo") == "yes":
        meas.dacapo = True
    if snd.get("dalsegno"):
        meas.dalsegno = True


def _apply_words(text, meas):
    t = text.strip().lower().replace(".", "").replace(" ", "")
    if t in ("fine",):
        meas.fine = True
    elif t.startswith("dc") and len(t) <= 12:      # D.C., D.C. al Fine/Coda
        meas.dacapo = True
    elif t.startswith("ds") and len(t) <= 12:
        meas.dalsegno = True
    elif t in ("tocoda", "alcoda"):
        meas.tocoda = True


def _expand_simile(measures, warnings):
    """Fill one/two-bar repeat signs ("%") with the bars they repeat.

    MusicXML puts <measure-repeat type="start">N</measure-repeat> in the
    first repeated bar and type="stop" in the first bar *after* the run.
    """
    active = 0
    for i, m in enumerate(measures):
        if m.simile == -1:
            active = 0
        elif m.simile > 0:
            active = m.simile
        if not active:
            continue
        src = i - active
        if src < 0:
            warnings.append("A repeat sign at bar %d has nothing to repeat" % (i + 1))
            continue
        m.events = list(measures[src].events)
        m.length = measures[src].length


# ------------------------------------------------------------------ playback order

def play_order(measures, max_len=5000):
    """Unroll repeats, endings, D.C./D.S. into the order bars are played."""
    order = []
    i = 0
    n = len(measures)
    repeat_start = 0
    passes = {}            # backward-repeat bar index -> times already played
    pass_no = 1            # which ending we're on in the current section
    jumped = False         # after D.C./D.S. repeats are not taken again
    jump_used = False
    segno_at = 0
    while i < n and len(order) < max_len:
        m = measures[i]
        if m.fwd_repeat and not jumped:
            if repeat_start != i:
                pass_no = 1
            repeat_start = i
        if m.segno:
            segno_at = i
        if m.endings and pass_no not in m.endings and not jumped:
            i += 1
            continue
        if m.endings and jumped and max(m.endings) != max(_all_endings(measures, i)):
            i += 1         # after a jump, only the last ending is played
            continue
        order.append(i)
        if m.tocoda and jumped:
            j = next((k for k in range(i + 1, n) if measures[k].coda), None)
            if j is not None:
                i = j
                continue
        if m.fine and jumped:
            break
        if m.bwd_repeat and not jumped:
            done = passes.get(i, 1)
            if done < m.bwd_repeat:
                passes[i] = done + 1
                pass_no = done + 1
                i = repeat_start
                continue
            pass_no = 1
            repeat_start = i + 1
        if (m.dacapo or m.dalsegno) and not jump_used:
            jump_used = True
            jumped = True
            i = segno_at if m.dalsegno else 0
            continue
        i += 1
    return order


def _all_endings(measures, i):
    """All ending numbers in the run of ending bars containing bar i."""
    nums = set()
    a = i
    while a > 0 and measures[a - 1].endings:
        a -= 1
    b = i
    while b < len(measures) and measures[b].endings:
        nums |= measures[b].endings
        b += 1
    return nums or {1}


# ------------------------------------------------------------------ public

def parse(path, remap=None):
    """remap: {source label: role or "" to drop}, from the "Fix drums" screen."""
    root = _strip_ns(ET.fromstring(read_xml_bytes(path)))
    if root.tag == "score-timewise":
        raise ValueError("Timewise MusicXML isn't supported; export it as partwise")
    score = Score()
    score.title = (_text(root, "work/work-title") or _text(root, "movement-title") or "")
    part, score.part_name = _choose_part(root)
    roles = _instrument_roles(root, part.get("id"))
    measures = _parse_measures(part, roles, score.warnings, _instrument_names(root, part.get("id")),
                               remap, score.sources)
    if not measures:
        raise ValueError("The drum part has no measures")

    order = play_order(measures)
    bpm = None
    for m in measures:
        if m.tempos:
            bpm = m.tempos[0][1]
            break
    score.tempo_found = bpm is not None
    score.bpm = bpm or DEFAULT_BPM
    tempo = score.bpm
    t = 0.0                     # seconds at the start of the current bar
    notes = []
    for idx in order:
        m = measures[idx]
        score.measure_times.append(t)
        # tempo changes inside the bar split it into segments
        marks = sorted(m.tempos)
        seg_start_q, seg_start_t = 0.0, t
        segments = []
        cur = tempo
        for q, bpm_ in marks:
            segments.append((seg_start_q, q, cur, seg_start_t))
            seg_start_t += (q - seg_start_q) * 60.0 / cur
            seg_start_q, cur = q, bpm_
        segments.append((seg_start_q, float("inf"), cur, seg_start_t))
        for q, role, vel in m.events:
            for a, b, bp, st in segments:
                if a <= q < b:
                    notes.append(Note(round(st + (q - a) * 60.0 / bp, 5), role, vel))
                    break
        last_a, _, last_bpm, last_t = segments[-1]
        t = last_t + (m.length - last_a) * 60.0 / last_bpm
        tempo = last_bpm
    notes.sort()
    score.notes = notes
    if not notes:
        raise ValueError("No drum notes were recognised in the drum part")
    return score
