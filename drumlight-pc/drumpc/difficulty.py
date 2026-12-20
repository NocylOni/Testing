"""Turn a full (expert) drum part into easier ones.

Used when a chart only has one difficulty (any plain MIDI file, auto
charts). Rock Band style files ship with hand-made difficulties and skip
this.

The rules imitate how a human would simplify a part:
  * fewer limbs at once (cap on simultaneous notes),
  * fewer notes per drum (a minimum gap per role),
  * fewer kinds of drums (exotic roles folded into common ones),
  * keep the downbeat-ish notes: when two notes are too close we keep the
    louder/more important one, not just the first.
"""
from __future__ import annotations

from drumpc.chart import (Note, KICK, SNARE, HIHAT, HHPEDAL, CRASH, CRASH2,
                        RIDE, TOM1, TOM2, TOM3)

# Which note survives when a chord has to shrink.
PRIORITY = [SNARE, KICK, CRASH, HIHAT, RIDE, TOM1, TOM2, TOM3, CRASH2, HHPEDAL]

# Gaps are in *beats* (quarter notes), so the same rules work at 70 and at
# 180 BPM: easy ~ quarter notes, medium ~ eighths, hard ~ sixteenths.
RULES = {
    # role_gap: min beats between two notes on the same drum
    # max_chord: limbs at once; chord_gap: min beats between any two hits
    "expert": dict(role_gap=0.0, max_chord=4, chord_gap=0.0, fold={}),
    "hard": dict(role_gap=0.22, max_chord=3, chord_gap=0.22,
                 fold={HHPEDAL: None}),
    "medium": dict(role_gap=0.45, max_chord=2, chord_gap=0.45,
                   fold={HHPEDAL: None, CRASH2: CRASH, TOM3: TOM2}),
    "easy": dict(role_gap=0.95, max_chord=2, chord_gap=0.95,
                 fold={HHPEDAL: None, CRASH2: CRASH, RIDE: HIHAT,
                       TOM1: SNARE, TOM2: SNARE, TOM3: SNARE}),
}

CHORD_WINDOW = 0.025   # notes closer than this are "played together"


def _chords(notes):
    """Group notes that happen at (nearly) the same instant."""
    groups = []
    for n in notes:
        if groups and n.time - groups[-1][0].time <= CHORD_WINDOW:
            groups[-1].append(n)
        else:
            groups.append([n])
    return groups


def _rank(n):
    return (PRIORITY.index(n.role), -n.velocity)


def generate(expert_notes, diff, beat=0.5):
    """``beat`` is the length of a quarter note in seconds."""
    beat = min(1.0, max(0.3, beat or 0.5))
    rule = dict(RULES[diff])
    rule["role_gap"] *= beat
    rule["chord_gap"] *= beat
    if diff == "expert":
        return list(expert_notes)

    # 1. fold or drop roles
    folded = []
    for n in expert_notes:
        role = rule["fold"].get(n.role, n.role)
        if role is None:
            continue
        folded.append(Note(n.time, role, n.velocity))
    folded.sort()

    out = []
    last_role_time = {}
    last_chord_time = -1e9
    for chord in _chords(folded):
        t = chord[0].time
        if t - last_chord_time < rule["chord_gap"]:
            # Too soon after the previous chord. Keep it only if it carries
            # a snare/kick accent that is clearly louder (a backbeat).
            # (Never closer than a sixteenth, though.)
            if t - last_chord_time < 0.24 * beat or \
                    not any(n.role in (SNARE, KICK) and n.velocity >= 100 for n in chord):
                continue
        # unique roles, best first
        seen = {}
        for n in sorted(chord, key=_rank):
            seen.setdefault(n.role, n)
        picked = []
        for n in seen.values():
            prev = last_role_time.get(n.role)
            if prev is not None and t - prev < rule["role_gap"]:
                continue
            picked.append(n)
            if len(picked) == rule["max_chord"]:
                break
        if not picked:
            continue
        for n in picked:
            last_role_time[n.role] = t
            out.append(Note(t, n.role, n.velocity))
        last_chord_time = t
    return out
